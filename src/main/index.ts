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
import { applyUpdateAndRestart } from './core/installer'

const SETTINGS_KEY = 'settings'
const STATES_KEY = 'tweak-states'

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
  const result: TweakState = {}
  for (const tweak of TWEAKS) result[tweak.id] = checks.get(tweak.id) ?? false
  writeJson(STATES_KEY, result)
  return result
}

async function autoBackupBefore(ids: string[]): Promise<boolean> {
  const risky = ids
    .map((id) => TWEAKS.find((t) => t.id === id))
    .filter((t): t is TweakDefinition => !!t && (t.impact === 'high' || !!t.admin))
  if (!risky.length) return false

  try {
    const record = await createBackup(
      `Auto: ${risky.map((t) => t.name).join(', ')}`.slice(0, 120),
      getStates(),
      'auto'
    )
    mainWindow?.webContents.send('backup:created', record)
    return true
  } catch (error) {
    log('error', 'backup', `Falha no backup automatico: ${String(error)}`)
    return false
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

async function readRegValues(targets: RegTarget[]): Promise<Map<string, string | null>> {
  const values = new Map<string, string | null>()
  if (!targets.length) return values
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
    if (!result.success) return
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^__NXREG__(\d+)=(.*)$/.exec(line.trim())
      if (!match) continue
      const target = chunk[Number(match[1])]
      if (target) values.set(target.key, match[2] || null)
    }
  }))
  return values
}

async function restoreRegValues(targets: RegTarget[], before: Map<string, string | null>): Promise<void> {
  const commands = targets.slice().reverse().map((target) => {
    const previous = before.get(target.key) ?? null
    return previous === null
      ? `reg delete "${target.path}" /v "${target.name}" /f 2>$null | Out-Null`
      : `reg add "${target.path}" /v "${target.name}" /t ${target.type} /d ${JSON.stringify(previous)} /f | Out-Null`
  })
  if (commands.length) await runPowerShell(commands.join('\n'), 60000)
}

/** Comandos que desfazem um tweak durante um rollback em lote. */
function rollbackCommands(id: string, revert: boolean): string[] {
  const tweak = TWEAKS.find((t) => t.id === id)
  if (!tweak) return []
  return revert ? [...tweak.apply] : [...tweak.revert]
}

async function applyTweaksAsync(ids: string[], revert = false, options: TweakRunOptions = {}): Promise<TweakRunResult> {
  const previews = previewTweaks(ids, revert)
  const results: ExecResult[] = []
  const verifications: TweakVerification[] = []
  const changes: TweakChange[] = []
  const conflicts = detectConflicts(ids)
  const changedIds: string[] = []
  const dryRun = !!options.dryRun
  let rolledBack = false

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
  const before = targets.length ? await readRegValues(targets) : new Map<string, string | null>()
  const backupCreated = revert ? false : await autoBackupBefore(ids)
  const states = getStates()
  const statesBefore = { ...states }
  const executedTargets: RegTarget[] = []
  const appliedPreviews: TweakPreview[] = []

  outer: for (const preview of previews) {
    const tweak = TWEAKS.find((t) => t.id === preview.id)
    if (!tweak) continue
    log('info', 'tweaks', `${revert ? 'Revertendo' : 'Aplicando'}: ${tweak.name}`)
    let ok = true

    for (const command of preview.commands) {
      const match = REG_ADD_RE.exec(command)
      const result = tweak.admin ? await runElevated(command) : await runPowerShell(command)
      results.push(result)
      if (!result.success) {
        ok = false
        log('error', 'tweaks', `${tweak.name}: ${result.stderr || 'falha ao executar'}`)
        if (match) {
          const [, path, name] = match
          const target = targets.find((t) => t.path === path && t.name === name)
          if (target) executedTargets.push(target)
        }
        break
      }
      if (match) {
        const [, path, name] = match
        const target = targets.find((t) => t.path === path && t.name === name)
        if (target) executedTargets.push(target)
      }
    }

    if (!ok) {
      rolledBack = true
      const rollbackIds = new Set([...appliedPreviews.map((p) => p.id), preview.id])
      for (const id of rollbackIds) {
        const rollbackTweak = TWEAKS.find((t) => t.id === id)
        for (const command of rollbackCommands(id, revert)) {
          const result = rollbackTweak?.admin
            ? await runElevated(command)
            : await runPowerShell(command)
          results.push(result)
        }
      }
      await restoreRegValues(executedTargets, before)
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
        after: after.get(target.key) ?? null
      })
    }
  }

  if (options.verify && changedIds.length) {
    const checks = await runChecks(changedIds)
    for (const id of changedIds) {
      const tweak = TWEAKS.find((t) => t.id === id)
      if (!tweak) continue
      const actual = checks.get(id) ?? false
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
  handle('tweaks:preview', (ids: string[], revert?: boolean) => previewTweaks(ids, revert))
  handle('tweaks:conflicts', (ids: string[]) => detectConflicts(ids))
  handle('tweaks:apply', (ids: string[], options?: TweakRunOptions) => applyTweaksAsync(ids, false, options))
  handle('tweaks:revert', (ids: string[], options?: TweakRunOptions) => applyTweaksAsync(ids, true, options))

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
    if (open.canceled || !open.filePaths.length) return { imported: 0, presets: listPresets() }
    try {
      const incoming = parsePresetBundle(readFileSync(open.filePaths[0], 'utf8'))
      return { imported: incoming.length, presets: mergePresets(incoming) }
    } catch (error) {
      log('error', 'presets', `Falha ao importar: ${String(error)}`)
      return { imported: 0, presets: listPresets() }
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
    if (save.canceled || !save.filePath) return { saved: false }
    writeFileSync(save.filePath,
      save.filePath.toLowerCase().endsWith('.json')
        ? JSON.stringify(report, null, 2)
        : formatDiagnostics(report), 'utf8')
    log('success', 'system', `Diagnóstico exportado: ${save.filePath}`)
    return { saved: true, path: save.filePath }
  })
  handle('system:openLogs', async () => {
    const p = logPath()
    if (existsSync(p)) await shell.openPath(p)
  })
  handle('system:readLog', (limit: number) => readLog(limit) as LogEntry[])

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
    mainWindow?.webContents.send('backup:created', record)
    return record
  })
  handle('backup:list', (): BackupRecord[] => listBackups())
  handle('backup:restore', (id: string) => restoreBackup(id))
  handle('backup:verify', (id: string) => verifyBackup(id))
  handle('backup:remove', (id: string): BackupRecord[] => removeBackup(id))

  handle('settings:get', () => getSettings())
  handle('settings:set', async (patch: Partial<AppSettings>) => {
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

/** Baixa e abre o instalador da versão mais nova, sem pedir permissão. */
async function autoUpdate(manual = false): Promise<void> {
  if (updateBusy) return
  updateBusy = true
  try {
    const info = await checkForUpdate()
    if (!info) return
    if (!manual && lastNotifiedVersion === info.version) return

    log('info', 'updates', `Versão ${info.version} encontrada; atualizando automaticamente.`)
    if (tray) {
      tray.displayBalloon({
        title: 'Nexus Optimizer — atualização automática',
        content: `Versão ${info.version} sendo baixada e instalada.`
      })
    }

    try {
      const installer = await downloadUpdate(info)
      lastNotifiedVersion = info.version

      if (app.isPackaged && !isPortable()) {
        tray?.displayBalloon({
          title: 'Nexus Optimizer — atualização automática',
          content: `Versão ${info.version} baixada. O app será reiniciado para concluir a instalação.`
        })
        await new Promise((resolve) => setTimeout(resolve, 1500))
        applyUpdateAndRestart(installer, info.version)
        flushLog()
        app.exit(0)
        return
      }

      const failure = await shell.openPath(installer)
      if (failure) throw new Error(failure)
      log('success', 'updates', `Instalador da versão ${info.version} aberto automaticamente.`)
      await notifyUpdate(
        `Nexus Optimizer ${info.version} pronto para instalar`,
        'O instalador foi aberto automaticamente. Conclua a instalação na janela do Windows que apareceu.'
      )
    } catch (error) {
      log('error', 'updates', `Falha na atualização automática: ${String(error)}`)
      await notifyUpdate(
        'Não foi possível abrir o instalador',
        `${String(error)}\n\nA página de releases do projeto será aberta.`,
        'error'
      )
      await shell.openExternal(info.releaseUrl)
    }
  } catch (error) {
    log('error', 'updates', `Falha ao verificar atualização: ${String(error)}`)
    await notifyUpdate(
      'Não foi possível verificar atualizações',
      `${String(error)}\n\nTente novamente pelo menu "Atualizar agora".`,
      'error'
    )
  } finally {
    updateBusy = false
  }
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
    minWidth: 980,
    minHeight: 640,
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
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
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
