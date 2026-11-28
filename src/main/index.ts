import { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain, dialog, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import type {
  AppSettings,
  ExecResult,
  TweakState,
  BackupRecord,
  GameProfile,
  RunningGame,
  HardwareInfo,
  SensorInfo,
  UwpPackage,
  RemovedPackage,
  LogEntry,
  TweakDefinition,
  TweakPreview,
  TweakRunOptions,
  TweakRunResult,
  TweakVerification,
  TweakChange,
  TweakConflict
} from '../../shared/types'
import { initLogger, log, logPath, bindLoggerWindow, readLog, flushLog } from './core/logger'
import { readJson, writeJson } from './core/store'
import { isAdmin, runPowerShell, runElevated } from './core/executor'
import { TWEAKS } from './core/tweaks'
import { getHardwareInfo, getSensors } from './core/hardware'
import {
  listPackages, removePackages, cleanTemp,
  getRemoved, restorePackages, forgetRemoved,
  getProtected, setProtected
} from './core/debloat'
import {
  listProfiles, saveProfile, deleteProfile, listRunning, activate,
  startWatcher, stopWatcher, bindGameStateEmitter, getActiveSessions,
  serializeProfiles, parseProfileBundle, mergeProfiles
} from './core/game'
import { create as createBackup, list as listBackups, restore as restoreBackup, remove as removeBackup, verify as verifyBackup } from './core/backup'
import { detectConflicts } from './core/conflicts'
import {
  listPresets, savePreset, removePreset, toggleFavorite,
  serializePresets, parsePresetBundle, mergePresets,
  recordHistory, listHistory, clearHistory, undoHistory
} from './core/presets'
import { getDiskHealth, getBatteryHealth, buildDiagnostics, formatDiagnostics } from './core/monitoring'
import { isPortable } from './core/paths'
import { checkForUpdate, downloadUpdate } from './core/updates'
import { applyUpdateAndRestart, readUpdateResult, writeUpdateResult } from './core/installer'

const SETTINGS_KEY = 'settings'
const STATES_KEY = 'tweak-states'
const ORIGINALS_KEY = 'tweak-originals'
const UPDATE_RESULT_KEY = 'update-result'

interface OriginalValue {
  path: string
  name: string
  type: string
  value: string | null
}

interface UpdateStatus {
  status: 'checking' | 'downloading' | 'installing' | 'done' | 'error'
  version?: string
  message?: string
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  runAtStartup: false,
  minimizeToTray: false,
  gameAutoDetect: true,
  persistentWatchdog: false,
  gameOverlay: false,
  tempAlertC: 85
}

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let alertTimer: NodeJS.Timeout | null = null
let lastAlertAt = 0
let updateBusy = false
let lastNotifiedVersion = ''
let notifiedErrorVersions = new Set<string>()
let checkErrorNotified = false
let lastUpdateFailureNotified = false
let cachedSettings: AppSettings | null = null
let watcherStartTimer: NodeJS.Timeout | null = null
let updateInitTimer: NodeJS.Timeout | null = null
let updateTimer: NodeJS.Timeout | null = null
let alertBusy = false
const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000

function appIcon(): string {
  return join(__dirname, '../../build/icon.ico')
}

function getSettings(): AppSettings {
  if (!cachedSettings) {
    cachedSettings = { ...DEFAULT_SETTINGS, ...readJson<Partial<AppSettings>>(SETTINGS_KEY, {}) }
  }
  return cachedSettings
}

/** Persiste e mantem o cache em sincronia com o disco. */
function saveSettings(next: AppSettings): AppSettings {
  writeJson(SETTINGS_KEY, next)
  cachedSettings = next
  return next
}

function getStates(): TweakState {
  return readJson<TweakState>(STATES_KEY, {})
}

/** IDs recebidos do renderer podem ser malformados: nunca confie neles. */
function cleanIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return []
  const known = new Set(TWEAKS.map((t) => t.id))
  return ids.filter((id): id is string => typeof id === 'string' && known.has(id))
}

function getOriginals(): Record<string, OriginalValue> {
  return readJson<Record<string, OriginalValue>>(ORIGINALS_KEY, {})
}

/** Nunca persista lixo recebido pelo IPC. */
function sanitizeSettingsPatch(patch: unknown): Partial<AppSettings> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {}
  const raw = patch as Record<string, unknown>
  const next: Partial<AppSettings> = {}
  if (raw.theme === 'dark' || raw.theme === 'light') next.theme = raw.theme
  for (const key of [
    'runAtStartup', 'minimizeToTray', 'gameAutoDetect', 'persistentWatchdog',
    'gameOverlay'
  ] as const) {
    if (typeof raw[key] === 'boolean') next[key] = raw[key] as boolean
  }
  if (typeof raw.tempAlertC === 'number' && Number.isFinite(raw.tempAlertC)) {
    next.tempAlertC = Math.min(120, Math.max(30, Math.round(raw.tempAlertC)))
  }
  return next
}

function emitUpdateStatus(status: UpdateStatus): void {
  mainWindow?.webContents.send('update:status', status)
}

/** Executa os checks em lotes paralelos: antes eram 105 processos PowerShell por atualização. */
async function runChecks(ids: string[]): Promise<Map<string, boolean>> {
  const values = new Map<string, boolean>()
  const unique = [...new Set(ids.filter((id) => TWEAKS.some((t) => t.id === id)))]
  const chunkSize = 25
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += chunkSize) {
    chunks.push(unique.slice(i, i + chunkSize))
  }
  await Promise.all(chunks.map(async (chunk) => {
    const script = chunk.map((id) => {
      const check = TWEAKS.find((t) => t.id === id)!.check
      return `try { $__nx = $(${check}) | Select-Object -Last 1; if ("$__nx" -eq '1') { Write-Output '__NX__${id}=1' } else { Write-Output '__NX__${id}=0' } } catch { Write-Output '__NX__${id}=0' }`
    }).join('\n')
    const exec = await runPowerShell(script, 120000)
    if (!exec.success) return
    for (const line of exec.stdout.split(/\r?\n/)) {
      const match = /^__NX__(.+)=([01])\s*$/.exec(line.trim())
      if (match) values.set(match[1], match[2] === '1')
    }
  }))
  return values
}

async function refreshStates(): Promise<TweakState> {
  const checks = await runChecks(TWEAKS.map((t) => t.id))
  const previous = getStates()
  const result: TweakState = {}
  // Um chunk que falhou não pode transformar todos os seus tweaks em "inativos".
  for (const tweak of TWEAKS) {
    result[tweak.id] = checks.has(tweak.id)
      ? checks.get(tweak.id)!
      : (previous[tweak.id] ?? false)
  }
  writeJson(STATES_KEY, result)
  return result
}

async function autoBackupBefore(ids: string[], revert = false): Promise<'none' | 'ok' | 'failed'> {
  const risky = ids
    .map((id) => TWEAKS.find((t) => t.id === id))
    .filter((t): t is TweakDefinition => !!t && (t.impact === 'high' || !!t.admin))
  if (!risky.length) return 'none'

  try {
    const record = await createBackup(
      `${revert ? 'Auto revert' : 'Auto'}: ${risky.map((t) => t.name).join(', ')}`.slice(0, 120),
      getStates(),
      'auto'
    )
    mainWindow?.webContents.send('backup:created', { ...record, kind: 'auto' })
    return 'ok'
  } catch (error) {
    log('error', 'backup', `Falha no backup automatico: ${String(error)}`)
    return 'failed'
  }
}

function previewTweaks(ids: string[], revert = false): TweakPreview[] {
  return ids
    .map((id) => TWEAKS.find((t) => t.id === id))
    .filter((t): t is TweakDefinition => !!t)
    .map((tweak) => ({
      id: tweak.id,
      name: tweak.name,
      impact: tweak.impact,
      admin: !!tweak.admin,
      reboot: !!tweak.reboot,
      commands: [...(revert ? tweak.revert : tweak.apply)]
    }))
}

interface RegTarget {
  key: string
  path: string
  name: string
  type: string
  value: string
  ownerId: string
  ownerName: string
}

const REG_ADD_RE = /reg add "([^"]+)" \/v "([^"]+)" \/t (\w+) \/d (\S+) \/f/

function regTargets(previews: TweakPreview[]): RegTarget[] {
  const map = new Map<string, RegTarget>()
  for (const preview of previews) {
    for (const command of preview.commands) {
      const match = REG_ADD_RE.exec(command)
      if (!match) continue
      const [, path, name, type, value] = match
      const key = `${path}|${name}`
      if (!map.has(key)) {
        map.set(key, { key, path, name, type, value, ownerId: preview.id, ownerName: preview.name })
      }
    }
  }
  return [...map.values()]
}

async function readRegValues(targets: RegTarget[]): Promise<{
  values: Map<string, string | null>
  failed: Set<string>
}> {
  const values = new Map<string, string | null>()
  const failed = new Set<string>()
  if (!targets.length) return { values, failed }
  const chunkSize = 20
  const chunks: RegTarget[][] = []
  for (let i = 0; i < targets.length; i += chunkSize) {
    chunks.push(targets.slice(i, i + chunkSize))
  }
  await Promise.all(chunks.map(async (chunk) => {
    const script = chunk.map((target, i) => {
      const name = target.name.replace(/'/g, "''")
      return `try {\n` +
        `  $o = (reg query "${target.path}" /v "${target.name}" 2>$null | Out-String)\n` +
        `  $line = @($o -split '\\r?\\n' | Where-Object { $_.Trim().StartsWith('${name}') })[0]\n` +
        `  if ($line -match '^\\s*(.+?)\\s{2,}(REG_\\w+)\\s{2,}(.*)$') { Write-Output ('__NXREG__${i}=' + $Matches[3].Trim()) }\n` +
        `  else { Write-Output '__NXREG__${i}=' }\n` +
        `} catch { Write-Output '__NXREG__${i}=' }`
    }).join('\n')
    const result = await runPowerShell(script, 60000)
    if (!result.success) {
      for (const target of chunk) failed.add(target.key)
      return
    }
    const seen = new Set<number>()
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^__NXREG__(\d+)=(.*)$/.exec(line.trim())
      if (!match) continue
      const index = Number(match[1])
      seen.add(index)
      const target = chunk[index]
      if (target) values.set(target.key, match[2] || null)
    }
    chunk.forEach((target, i) => { if (!seen.has(i)) failed.add(target.key) })
  }))
  return { values, failed }
}

async function restoreRegValues(
  targets: RegTarget[],
  before: Map<string, string | null>,
  failed: Set<string> = new Set()
): Promise<string[]> {
  const errors: string[] = []
  const commands = targets.slice().reverse().flatMap((target) => {
    // Leitura falhou: não sabemos se o valor existia. Nunca apague por chute.
    if (failed.has(target.key)) return []
    const previous = before.get(target.key) ?? null
    return previous === null
      ? `reg delete "${target.path}" /v "${target.name}" /f 2>$null | Out-Null`
      : `reg add "${target.path}" /v "${target.name}" /t ${target.type} /d ${JSON.stringify(previous)} /f | Out-Null`
  })
  if (commands.length) {
    const result = await runPowerShell(commands.join('\n'), 60000)
    if (!result.success) errors.push(result.stderr || 'falha ao restaurar registro')
  }
  return errors
}

type ApplyOptions = TweakRunOptions & { allowNoBackup?: boolean }

// Reverter sem valor original conhecido pode reativar recursos perigosos.
const DANGEROUS_REVERT = new Set(['security-smb1', 'security-guest-account', 'disk-trim', 'system-uac'])

async function applyTweaksAsync(ids: string[], revert = false, options: ApplyOptions = {}): Promise<TweakRunResult> {
  const previews = previewTweaks(ids, revert)
  const results: ExecResult[] = []
  const verifications: TweakVerification[] = []
  const changes: TweakChange[] = []
  const conflicts = detectConflicts(ids)
  const changedIds: string[] = []
  const dryRun = !!options.dryRun
  let rolledBack = false

  const abort = (message: string, backupCreated = false): TweakRunResult => {
    log('error', 'tweaks', `${message} Nenhuma alteração foi feita.`)
    results.push({ success: false, stdout: '', stderr: message })
    return { results, verifications, previews, changes, conflicts, dryRun: false, rolledBack: false, backupCreated, changedIds }
  }

  if (dryRun) {
    log('info', 'tweaks', `Simulação de ${previews.length} tweak(s) — nenhuma alteração foi feita.`)
    for (const preview of previews) {
      for (const command of preview.commands) {
        results.push({ success: true, stdout: `[dry-run] ${command}`, stderr: '' })
      }
    }
    return { results, verifications, previews, changes, conflicts, dryRun, rolledBack, backupCreated: false, changedIds }
  }

  const targets = regTargets(previews)
  const read = targets.length
    ? await readRegValues(targets)
    : { values: new Map<string, string | null>(), failed: new Set<string>() }
  const before = read.values
  if (read.failed.size) {
    return abort(`Não foi possível ler ${read.failed.size} valor(es) de registro antes de aplicar.`)
  }

  const backupStatus = await autoBackupBefore(ids, revert)
  if (backupStatus === 'failed' && !options.allowNoBackup) {
    return abort('Falha ao criar o backup automático. A operação foi cancelada por segurança.')
  }
  const backupCreated = backupStatus === 'ok'
  const originals = getOriginals()
  const states = getStates()
  const statesBefore = { ...states }
  const executedTargets: RegTarget[] = []
  const appliedPreviews: TweakPreview[] = []
  const executedIndices = new Map<string, number[]>()

  outer: for (const preview of previews) {
    const tweak = TWEAKS.find((t) => t.id === preview.id)
    if (!tweak) continue
    log('info', 'tweaks', `${revert ? 'Revertendo' : 'Aplicando'}: ${tweak.name}`)
    let ok = true

    for (const [index, command] of preview.commands.entries()) {
      const match = REG_ADD_RE.exec(command)
      let actualCommand = command

      if (revert && match) {
        const [, path, name] = match
        const original = originals[`${path}|${name}`]
        if (original) {
          actualCommand = original.value === null
            ? `reg delete "${original.path}" /v "${original.name}" /f 2>$null | Out-Null`
            : `reg add "${original.path}" /v "${original.name}" /t ${original.type} /d ${JSON.stringify(original.value)} /f | Out-Null`
        } else if (DANGEROUS_REVERT.has(preview.id)) {
          log('warn', 'tweaks', `${tweak.name}: revert ignorado — não há valor original registrado.`)
          results.push({
            success: false,
            stdout: '',
            stderr: 'Não há valor original registrado; reverter poderia reativar um recurso sensível. Aplique o tweak primeiro ou use um backup.'
          })
          ok = false
          break
        }
      }

      const indices = executedIndices.get(preview.id) ?? []
      indices.push(index)
      executedIndices.set(preview.id, indices)
      const result = tweak.admin ? await runElevated(actualCommand) : await runPowerShell(actualCommand)
      results.push(result)
      if (!result.success) {
        ok = false
        log('error', 'tweaks', `${tweak.name}: ${result.stderr || 'falha ao executar'}`)
      }
      if (match) {
        const [, path, name] = match
        const target = targets.find((t) => t.path === path && t.name === name)
        if (target) executedTargets.push(target)
      }
      if (!ok) break
    }

    if (!ok) {
      rolledBack = true
      const rollbackIds = [...appliedPreviews.map((p) => p.id), preview.id].reverse()
      const rollbackErrors: string[] = []
      for (const id of rollbackIds) {
        const rollbackTweak = TWEAKS.find((t) => t.id === id)
        if (!rollbackTweak) continue
        const opposite = revert ? rollbackTweak.apply : rollbackTweak.revert
        // Desfaz apenas comandos que realmente chegaram a ser executados.
        for (const index of executedIndices.get(id) ?? []) {
          const command = opposite[index]
          if (!command) continue
          const result = rollbackTweak.admin
            ? await runElevated(command)
            : await runPowerShell(command)
          results.push(result)
          if (!result.success) rollbackErrors.push(result.stderr || command)
        }
      }
      rollbackErrors.push(...await restoreRegValues(executedTargets, before, read.failed))
      if (rollbackErrors.length) {
        log('error', 'tweaks', `Falha(s) no rollback: ${rollbackErrors.join(' | ')}`)
        results.push({ success: false, stdout: '', stderr: `Rollback incompleto: ${rollbackErrors.join(' | ')}` })
      }
      for (const key of Object.keys(states)) delete states[key]
      Object.assign(states, statesBefore)
      changedIds.length = 0
      log('warn', 'tweaks', `${tweak.name}: lote interrompido e estado anterior restaurado.`)
      break outer
    }

    appliedPreviews.push(preview)
    states[preview.id] = !revert
    changedIds.push(preview.id)
    log('success', 'tweaks', `${tweak.name}: ${revert ? 'revertido' : 'aplicado'}`)
  }
  if (!revert && executedTargets.length) {
    for (const target of executedTargets) {
      originals[target.key] = {
        path: target.path,
        name: target.name,
        type: target.type,
        value: before.has(target.key) ? before.get(target.key)! : null
      }
    }
    writeJson(ORIGINALS_KEY, originals)
  }
  if (revert && executedTargets.length) {
    const remaining = { ...originals }
    for (const target of executedTargets) delete remaining[target.key]
    writeJson(ORIGINALS_KEY, remaining)
  }

  writeJson(STATES_KEY, states)
  if (changedIds.length) {
    const label = changedIds
      .map((id) => TWEAKS.find((t) => t.id === id)?.name || id)
      .slice(0, 3)
      .join(', ')
    recordHistory(revert ? 'revert' : 'apply', label, changedIds, statesBefore, states)
  }

  if (targets.length) {
    const after = await readRegValues(targets)
    for (const target of targets) {
      changes.push({
        id: target.ownerId,
        name: target.ownerName,
        path: target.path,
        valueName: target.name,
        before: before.get(target.key) ?? null,
        after: after.values.get(target.key) ?? null
      })
    }
  }

  if (options.verify && changedIds.length) {
    const checks = await runChecks(changedIds)
    for (const id of changedIds) {
      const tweak = TWEAKS.find((t) => t.id === id)
      if (!tweak) continue
      if (!checks.has(id)) {
        log('warn', 'tweaks', `Pós-verificação de ${tweak.name} indisponível (check falhou).`)
        continue
      }
      const actual = checks.get(id)!
      const expected = !revert
      const item: TweakVerification = { id, name: tweak.name, expected, actual, ok: actual === expected }
      verifications.push(item)
      log(item.ok ? 'success' : 'warn', 'tweaks',
        `Pós-verificação de ${tweak.name}: ${item.ok ? 'OK' : `esperado ${expected ? 'ativo' : 'inativo'}, encontrado ${actual ? 'ativo' : 'inativo'}`}`)
    }
  }

  return { results, verifications, previews, changes, conflicts, dryRun, rolledBack, backupCreated, changedIds }
}

function registerIpc(): void {
  const handle = <T>(channel: string, fn: (...args: any[]) => T | Promise<T>): void => {
    ipcMain.handle(channel, (_event, ...args) => fn(...args))
  }

  handle('tweaks:list', () => TWEAKS)
  handle('tweaks:states', () => getStates())
  handle('tweaks:refresh', () => refreshStates())
  handle('tweaks:preview', (ids: unknown, revert?: boolean) => previewTweaks(cleanIds(ids), revert))
  handle('tweaks:conflicts', (ids: unknown) => detectConflicts(cleanIds(ids)))
  handle('tweaks:apply', async (ids: unknown, options?: ApplyOptions) => {
    const result = await applyTweaksAsync(cleanIds(ids), false, options)
    if (result.changedIds.length) mainWindow?.webContents.send('tweaks:statesChanged', getStates())
    return result
  })
  handle('tweaks:revert', async (ids: unknown, options?: ApplyOptions) => {
    const result = await applyTweaksAsync(cleanIds(ids), true, options)
    if (result.changedIds.length) mainWindow?.webContents.send('tweaks:statesChanged', getStates())
    return result
  })

  handle('presets:list', () => listPresets())
  handle('presets:save', (preset) => savePreset(preset))
  handle('presets:remove', (id: string) => removePreset(id))
  handle('presets:favorite', (id: string) => toggleFavorite(id))
  handle('presets:export', async () => {
    const presets = listPresets()
    const save = await dialog.showSaveDialog({
      title: 'Exportar presets',
      defaultPath: join(app.getPath('documents'), 'nexus-presets.json'),
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (save.canceled || !save.filePath) return { saved: false, count: presets.length }
    writeFileSync(save.filePath, serializePresets(presets), 'utf8')
    log('info', 'presets', `${presets.length} preset(s) exportado(s).`)
    return { saved: true, count: presets.length }
  })
  handle('presets:import', async () => {
    const open = await dialog.showOpenDialog({
      title: 'Importar presets',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (open.canceled || !open.filePaths.length) {
      return { imported: 0, presets: listPresets(), status: 'canceled' as const }
    }
    try {
      const incoming = parsePresetBundle(readFileSync(open.filePaths[0], 'utf8'))
      return { imported: incoming.length, presets: mergePresets(incoming), status: 'ok' as const }
    } catch (error) {
      log('error', 'presets', `Falha ao importar: ${String(error)}`)
      return { imported: 0, presets: listPresets(), status: 'invalid' as const }
    }
  })
  handle('presets:history', () => listHistory())
  handle('presets:undo', async (id: string) => {
    const outcome = await undoHistory(id)
    if (outcome.ok) mainWindow?.webContents.send('tweaks:statesChanged', getStates())
    return outcome
  })
  handle('presets:clearHistory', () => clearHistory())

  handle('system:info', (): Promise<HardwareInfo> => getHardwareInfo())
  handle('system:sensors', (): Promise<SensorInfo> => getSensors())
  handle('system:diskHealth', () => getDiskHealth())
  handle('system:batteryHealth', () => getBatteryHealth())
  handle('system:isAdmin', () => isAdmin())
  handle('system:isPortable', () => isPortable())
  handle('system:version', () => app.getVersion())
  handle('system:exportDiagnostics', async () => {
    const report = await buildDiagnostics()
    const save = await dialog.showSaveDialog({
      title: 'Exportar diagnóstico',
      defaultPath: join(app.getPath('documents'), `nexus-diagnostico-${Date.now()}.txt`),
      filters: [
        { name: 'Texto', extensions: ['txt'] },
        { name: 'JSON', extensions: ['json'] }
      ]
    })
    if (save.canceled || !save.filePath) return { ok: false, saved: false }
    try {
      writeFileSync(save.filePath,
        save.filePath.toLowerCase().endsWith('.json')
          ? JSON.stringify(report, null, 2)
          : formatDiagnostics(report), 'utf8')
      log('success', 'system', `Diagnóstico exportado: ${save.filePath}`)
      return { ok: true, saved: true, path: save.filePath }
    } catch (error) {
      log('error', 'system', `Falha ao exportar diagnóstico: ${String(error)}`)
      return { ok: false, saved: false, error: String(error) }
    }
  })
  handle('system:openLogs', async () => {
    const p = logPath()
    if (!existsSync(p)) return { ok: false, error: 'Arquivo de log ainda não existe.' }
    const error = await shell.openPath(p)
    return error ? { ok: false, path: p, error } : { ok: true, path: p }
  })
  handle('system:readLog', (limit: number) => readLog(limit) as LogEntry[])

  handle('update:check', async () => {
    emitUpdateStatus({ status: 'checking' })
    try {
      const info = await checkForUpdate()
      emitUpdateStatus({ status: 'done', version: info?.version })
      return info
    } catch (error) {
      emitUpdateStatus({ status: 'error', message: String(error) })
      throw error
    }
  })
  handle('update:install', async () => autoUpdate(true))

  handle('debloat:list', (allUsers?: boolean): Promise<UwpPackage[]> => listPackages(!!allUsers))
  handle('debloat:remove', (names: string[], allUsers?: boolean) => removePackages(names, !!allUsers))
  handle('debloat:listRemoved', (): Promise<RemovedPackage[]> => Promise.resolve(getRemoved()))
  handle('debloat:restore', (names?: string[]) => restorePackages(names))
  handle('debloat:forget', (name: string): Promise<RemovedPackage[]> => Promise.resolve(forgetRemoved(name)))
  handle('debloat:protected', () => getProtected())
  handle('debloat:setProtected', (names: string[]) => setProtected(names))
  handle('debloat:cleanTemp', () => cleanTemp())

  handle('game:listRunning', (): Promise<RunningGame[]> => listRunning())
  handle('game:listProfiles', () => listProfiles())
  handle('game:saveProfile', (profile: GameProfile) => saveProfile(profile))
  handle('game:deleteProfile', (id: string) => deleteProfile(id))
  handle('game:activate', (id: string) => activate(id))
  handle('game:activeSessions', () => getActiveSessions())

  handle('game:exportProfiles', async () => {
    const profiles = listProfiles()
    const save = await dialog.showSaveDialog({
      title: 'Exportar perfis de jogo',
      defaultPath: join(app.getPath('documents'), 'nexus-game-profiles.json'),
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (save.canceled || !save.filePath) return { saved: false, count: profiles.length }
    writeFileSync(save.filePath, serializeProfiles(profiles), 'utf8')
    log('info', 'game', `${profiles.length} perfil(is) exportado(s).`)
    return { saved: true, count: profiles.length }
  })

  handle('game:importProfiles', async () => {
    const open = await dialog.showOpenDialog({
      title: 'Importar perfis de jogo',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (open.canceled || !open.filePaths.length) return { imported: 0, profiles: listProfiles() }
    try {
      const incoming = parseProfileBundle(readFileSync(open.filePaths[0], 'utf8'))
      const profiles = mergeProfiles(incoming)
      log('info', 'game', `${incoming.length} perfil(is) importado(s).`)
      return { imported: incoming.length, profiles }
    } catch (error) {
      log('error', 'game', `Falha ao importar perfis: ${String(error)}`)
      return { imported: 0, profiles: listProfiles() }
    }
  })

  handle('backup:create', async (name: string) => {
    const record = await createBackup(name, getStates(), 'manual')
    mainWindow?.webContents.send('backup:created', { ...record, kind: 'manual' })
    return record
  })
  handle('backup:list', (): BackupRecord[] => listBackups())
  handle('backup:restore', async (id: string) => {
    const result = await restoreBackup(id)
    mainWindow?.webContents.send('tweaks:statesChanged', getStates())
    return result
  })
  handle('backup:verify', (id: string) => verifyBackup(id))
  handle('backup:remove', (id: string): BackupRecord[] => removeBackup(id))

  handle('settings:get', () => getSettings())
  handle('settings:set', async (rawPatch: unknown) => {
    const patch = sanitizeSettingsPatch(rawPatch)
    const previous = getSettings()
    const next = saveSettings({ ...previous, ...patch })
    if (patch.runAtStartup !== undefined && patch.runAtStartup !== previous.runAtStartup) {
      app.setLoginItemSettings({ openAtLogin: next.runAtStartup })
    }
    mainWindow?.webContents.send('settings:changed', next)
    if (patch.gameAutoDetect !== undefined || patch.persistentWatchdog !== undefined ||
        patch.minimizeToTray !== undefined) buildTrayMenu()
    if (patch.gameAutoDetect !== undefined && patch.gameAutoDetect !== previous.gameAutoDetect) {
      if (next.gameAutoDetect) startWatcher()
      else await stopWatcher()
    }
    if (patch.gameOverlay !== undefined && patch.gameOverlay !== previous.gameOverlay) {
      if (next.gameOverlay) createOverlay()
      else closeOverlay()
    }
    if (patch.tempAlertC !== undefined && patch.tempAlertC !== previous.tempAlertC) {
      log('info', 'system', `Limite de temperatura alterado para ${patch.tempAlertC}°C`)
    }
    return next
  })

  handle('window:minimize', () => mainWindow?.minimize())
  handle('window:maximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  handle('window:close', () => mainWindow?.close())
}

function updateWatcherSetting(enabled: boolean): void {
  const settings = getSettings()
  const next = saveSettings({ ...settings, gameAutoDetect: enabled })
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('settings:changed', next)
  }
  if (enabled) startWatcher()
  else void stopWatcher()
  buildTrayMenu()
}

function buildTrayMenu(): void {
  if (!tray) return
  const settings = getSettings()
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: 'Abrir Nexus Optimizer',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) createWindow()
        else {
          mainWindow.show()
          mainWindow.focus()
        }
      }
    },
    {
      label: 'Minimizar para bandeja',
      enabled: !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible(),
      click: () => mainWindow?.hide()
    },
    { type: 'separator' },
    {
      label: `Detecção de jogos: ${settings.gameAutoDetect ? 'ativada' : 'desativada'}`,
      click: () => updateWatcherSetting(!settings.gameAutoDetect)
    },
    {
      label: `Watchdog persistente: ${settings.persistentWatchdog ? 'sim' : 'não'}`,
      click: () => {
        const next = saveSettings({ ...settings, persistentWatchdog: !settings.persistentWatchdog })
        mainWindow?.webContents.send('settings:changed', next)
        buildTrayMenu()
      }
    },
    {
      label: `Minimizar ao fechar: ${settings.minimizeToTray ? 'sim' : 'não'}`,
      click: () => {
        const next = saveSettings({ ...settings, minimizeToTray: !settings.minimizeToTray })
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('settings:changed', next)
        }
        buildTrayMenu()
      }
    },
    { type: 'separator' },
    {
      label: 'Atualizar agora',
      click: () => { void autoUpdate(true) }
    },
    {
      label: 'Sair',
      click: () => {
        quitting = true
        app.quit()
      }
    }
  ]))
}

function rendererUrl(query = ''): string {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) return `${devUrl}${query}`
  const file = pathToFileURL(join(__dirname, '../renderer/index.html')).toString()
  return `${file}${query}`
}

/** Avisa o usuario de forma visivel que o instalador foi aberto. */
async function notifyUpdate(message: string, detail: string, kind: 'info' | 'error' = 'info'): Promise<void> {
  const options: Electron.MessageBoxOptions = {
    type: kind,
    title: kind === 'error' ? 'Nexus Optimizer — falha na atualização' : 'Nexus Optimizer — atualização',
    message,
    detail,
    buttons: ['OK'],
    noLink: true
  }
  if (mainWindow && !mainWindow.isDestroyed()) await dialog.showMessageBox(mainWindow, options)
  else await dialog.showMessageBox(options)
}

/** Baixa e instala a versão mais nova, sem pedir permissão. */
async function autoUpdate(manual = false): Promise<boolean> {
  if (updateBusy) return false
  updateBusy = true
  emitUpdateStatus({ status: 'checking' })
  try {
    const info = await checkForUpdate()
    if (!info) {
      emitUpdateStatus({ status: 'done' })
      return false
    }
    // Marca antes de tentar: um erro não pode reabrir o aviso a cada 10 minutos.
    if (!manual && (lastNotifiedVersion === info.version || notifiedErrorVersions.has(info.version))) return false
    if (!manual) notifiedErrorVersions.add(info.version)

    log('info', 'updates', `Versão ${info.version} encontrada; atualizando automaticamente.`)
    tray?.displayBalloon({
      title: 'Nexus Optimizer — atualização automática',
      content: `Versão ${info.version} sendo baixada e instalada.`
    })

    try {
      emitUpdateStatus({ status: 'downloading', version: info.version })
      const installer = await downloadUpdate(info)
      lastNotifiedVersion = info.version

      if (app.isPackaged && !isPortable()) {
        tray?.displayBalloon({
          title: 'Nexus Optimizer — atualização automática',
          content: `Versão ${info.version} baixada. O app será reiniciado para concluir a instalação.`
        })
        emitUpdateStatus({ status: 'installing', version: info.version })
        await new Promise((resolve) => setTimeout(resolve, 1500))
        const launched = await applyUpdateAndRestart(installer, info.version)
        if (!launched) throw new Error('Não foi possível iniciar o atualizador em segundo plano.')
        emitUpdateStatus({ status: 'done', version: info.version })
        flushLog()
        app.exit(0)
        return true
      }

      const failure = await shell.openPath(installer)
      if (failure) throw new Error(failure)
      log('success', 'updates', `Instalador da versão ${info.version} aberto automaticamente.`)
      emitUpdateStatus({ status: 'done', version: info.version })
      await notifyUpdate(
        `Nexus Optimizer ${info.version} pronto para instalar`,
        'O instalador foi aberto automaticamente. Conclua a instalação na janela do Windows que apareceu.'
      )
      return true
    } catch (error) {
      log('error', 'updates', `Falha na atualização automática: ${String(error)}`)
      emitUpdateStatus({ status: 'error', version: info.version, message: String(error) })
      await notifyUpdate(
        'Não foi possível atualizar automaticamente',
        `${String(error)}\n\nA página de releases do projeto será aberta.`,
        'error'
      )
      await shell.openExternal(info.releaseUrl)
    }
  } catch (error) {
    log('error', 'updates', `Falha ao verificar atualização: ${String(error)}`)
    emitUpdateStatus({ status: 'error', message: String(error) })
    if (!checkErrorNotified) {
      checkErrorNotified = true
      await notifyUpdate(
        'Não foi possível verificar atualizações',
        `${String(error)}\n\nTente novamente pelo menu "Atualizar agora".`,
        'error'
      )
    }
  } finally {
    updateBusy = false
  }
  return false
}

/** Mostra uma única vez o resultado de uma atualização que terminou com o app fechado. */
function notifyLastUpdateResult(): void {
  if (lastUpdateFailureNotified) return
  lastUpdateFailureNotified = true
  const result = readUpdateResult()
  if (!result) return
  if (result.ok) {
    writeUpdateResult({ ok: true, version: result.version, at: new Date().toISOString() })
    return
  }
  log('error', 'updates', `Atualização ${result.version} falhou: ${result.error || 'erro desconhecido'}`)
  // Evita retry automático da mesma versão; o botão manual continua disponível.
  lastNotifiedVersion = result.version
  notifiedErrorVersions.add(result.version)
  writeUpdateResult({ ok: true, version: result.version, at: new Date().toISOString() })
  emitUpdateStatus({ status: 'error', version: result.version, message: result.error })
  void notifyUpdate(
    'A atualização anterior não foi concluída',
    `${result.error || 'Erro desconhecido'}\n\nUse "Atualizar agora" no menu da bandeja para tentar novamente.`,
    'error'
  )
}

function sendOverlay(data: { visible: boolean; profileId?: string }): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  overlayWindow.webContents.send('overlay:data', data)
  if (data.visible && !overlayWindow.isVisible()) overlayWindow.show()
  if (!data.visible && overlayWindow.isVisible()) overlayWindow.hide()
}

function createOverlay(): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) return
  overlayWindow = new BrowserWindow({
    width: 230,
    height: 88,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  overlayWindow.setIgnoreMouseEvents(true)
  overlayWindow.webContents.once('did-finish-load', () => {
    sendOverlay({ visible: getActiveSessions().length > 0 })
  })
  void overlayWindow.loadURL(rendererUrl('?overlay=1'))
  overlayWindow.on('closed', () => { overlayWindow = null })
}

function closeOverlay(): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.removeAllListeners('closed')
    overlayWindow.close()
  }
  overlayWindow = null
}

function startTemperatureAlerts(): void {
  if (alertTimer) return
  alertTimer = setInterval(() => {
    if (alertBusy) return
    alertBusy = true
    void getSensors().then((sensors) => {
      const threshold = getSettings().tempAlertC || 85
      const hottest = Math.max(sensors.cpuTemp ?? 0, sensors.gpuTemp ?? 0)
      const now = Date.now()
      if (hottest >= threshold && now - lastAlertAt > 5 * 60 * 1000 && tray) {
        lastAlertAt = now
        tray.displayBalloon({
          title: 'Nexus Optimizer — temperatura alta',
          content: `Temperatura detectada: ${hottest.toFixed(0)}°C (limite ${threshold}°C).`
        })
        log('warn', 'system', `Temperatura alta: ${hottest.toFixed(0)}°C`)
      }
    }).catch((error) => log('warn', 'system', `Alerta de temperatura: ${String(error)}`))
      .finally(() => { alertBusy = false })
  }, 30000)
  log('info', 'system', `Alerta de temperatura ativado (${getSettings().tempAlertC}°C)`)
}

function persistentWatchdogEnabled(): boolean {
  const settings = getSettings()
  return settings.persistentWatchdog && settings.gameAutoDetect
}

function createTray(): void {
  if (tray) return
  tray = new Tray(nativeImage.createFromPath(appIcon()))
  tray.setToolTip('Nexus Optimizer')
  tray.on('double-click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    else if (mainWindow.isVisible()) mainWindow.focus()
    else {
      mainWindow.show()
      mainWindow.focus()
    }
  })
  buildTrayMenu()
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    icon: appIcon(),
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 600,
    show: false,
    frame: false,
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  bindLoggerWindow(mainWindow)
  bindGameStateEmitter((profileId, active) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('game:state', { profileId, active })
    }
    sendOverlay({ visible: active, profileId })
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('close', (event) => {
    if (!quitting && (getSettings().minimizeToTray || persistentWatchdogEnabled())) {
      event.preventDefault()
      mainWindow?.hide()
      buildTrayMenu()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    buildTrayMenu()
  })

  void mainWindow.loadURL(rendererUrl())
}

app.whenReady().then(() => {
  initLogger()
  Menu.setApplicationMenu(null)
  registerIpc()
  app.setLoginItemSettings({ openAtLogin: getSettings().runAtStartup })
  createWindow()
  createTray()
  notifyLastUpdateResult()
  if (getSettings().gameOverlay) createOverlay()
  startTemperatureAlerts()
  log('info', 'app', `Nexus Optimizer iniciado (admin: ${isAdmin()}, portátil: ${isPortable()})`)
  // Watchdog e update ficam fora do caminho critico de exibicao da janela.
  watcherStartTimer = setTimeout(() => {
    if (getSettings().gameAutoDetect) startWatcher()
  }, 1500)
  updateInitTimer = setTimeout(() => { void autoUpdate() }, 2500)
  updateTimer = setInterval(() => { void autoUpdate() }, UPDATE_CHECK_INTERVAL_MS)

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    else mainWindow.show()
  })
})

app.on('before-quit', () => {
  quitting = true
  if (alertTimer) clearInterval(alertTimer)
  if (watcherStartTimer) clearTimeout(watcherStartTimer)
  if (updateInitTimer) clearTimeout(updateInitTimer)
  if (updateTimer) clearInterval(updateTimer)
  closeOverlay()
  flushLog()
})

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') return
  if (quitting) {
    void stopWatcher().finally(() => app.exit(0))
    return
  }
  if (persistentWatchdogEnabled()) {
    log('info', 'game', 'Watchdog persistente ativo: aplicativo permanece na bandeja.')
    return
  }
  void stopWatcher().finally(() => app.quit())
})
