import type { ExecResult, GameProfile, RunningGame } from '../../../shared/types'
import { readJson, writeJson } from './store'
import { runElevated, runPowerShell } from './executor'
import { log } from './logger'

const STORE_KEY = 'game-profiles'
const WATCH_INTERVAL_MS = 2500

const PLANS: Record<GameProfile['powerPlan'], string> = {
  balanced: '381b4222-f694-41f0-9685-ff5bb260df2e',
  high: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c',
  ultimate: 'e9a42b02-d5df-448d-aa00-03f14749eb61'
}

const PRIORITY: Record<GameProfile['processPriority'], string> = {
  normal: 'Normal',
  above: 'AboveNormal',
  high: 'High'
}

const GAME_DVR_KEY = 'HKCU:\\System\\GameConfigStore'
const GAME_BAR_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR'
const NOTIFICATIONS_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications\\Settings'

interface GameSystemState {
  powerScheme: string | null
  gameDvr: number | null
  gameBar: number | null
  notifications: number | null
}

interface GameSession {
  profileId: string
  startedAt: string
  previous: GameSystemState
}

/**
 * Extensao local de perfis importados. `shared/types.ts` nao e alterado: o campo
 * extra preserva o opt-in explicito para executar customCommands automaticamente.
 */
interface ImportedGameProfile extends GameProfile {
  allowAutoCustomCommands?: boolean
}

const sessions = new Map<string, GameSession>()
let watcherTimer: NodeJS.Timeout | null = null
let watcherEnabled = false
let watcherBusy = false
let watcherQueue: Promise<void> = Promise.resolve()
let emitState: (profileId: string, active: boolean) => void = () => {}

/** Serializa tick, ativacoes manuais e desativacoes na mesma fila do watchdog. */
function enqueueWatcherTask<T>(task: () => Promise<T>): Promise<T> {
  const result = watcherQueue.then(task, task)
  watcherQueue = result.then(() => undefined, () => undefined)
  return result
}

/** Liga o envio de eventos para o renderer (chamado pelo processo principal). */
export function bindGameStateEmitter(fn: (profileId: string, active: boolean) => void): void {
  emitState = fn
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function normalizePath(value: string): string {
  return value.toLowerCase().replace(/\//g, '\\').replace(/^"|"$/g, '').trim()
}

/** Converte `HKCU:\...` (PowerShell) para `HKCU\...` (reg.exe). */
function toRegPath(path: string): string {
  return path.replace(/^HKCU:\\/, 'HKCU\\')
}

function parseJson<T>(raw: string, fallback: T): T {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return fallback
  try {
    return JSON.parse(raw.slice(start, end + 1)) as T
  } catch {
    return fallback
  }
}

export function listProfiles(): GameProfile[] {
  return readJson<GameProfile[]>(STORE_KEY, [])
}

/** Serializa os perfis para um arquivo JSON portátil. */
export function serializeProfiles(profiles = listProfiles()): string {
  return JSON.stringify({ format: 'nexus-game-profiles', version: 1, profiles }, null, 2)
}

/** Valida e normaliza perfis importados, descartando entradas inválidas. */
export function parseProfileBundle(raw: string): GameProfile[] {
  try {
    const data = JSON.parse(raw) as { profiles?: unknown }
    const source = Array.isArray(data?.profiles) ? data.profiles : Array.isArray(data) ? data : []
    const plans: GameProfile['powerPlan'][] = ['balanced', 'high', 'ultimate']
    const priorities: GameProfile['processPriority'][] = ['normal', 'above', 'high']
    const result: ImportedGameProfile[] = []
    for (const entry of source) {
      if (!entry || typeof entry !== 'object') continue
      const p = entry as Partial<ImportedGameProfile>
      if (typeof p.name !== 'string' || !p.name.trim()) continue
      const customCommands = typeof p.customCommands === 'string' ? p.customCommands.slice(0, 20000) : ''
      const explicitOptIn = p.allowAutoCustomCommands === true
      result.push({
        id: typeof p.id === 'string' && p.id ? p.id : `import-${Date.now()}-${result.length}`,
        name: p.name.slice(0, 120),
        exePath: typeof p.exePath === 'string' ? p.exePath.slice(0, 1024) : '',
        powerPlan: plans.includes(p.powerPlan as GameProfile['powerPlan']) ? p.powerPlan! : 'balanced',
        processPriority: priorities.includes(p.processPriority as GameProfile['processPriority']) ? p.processPriority! : 'normal',
        disableGameBar: !!p.disableGameBar,
        disableNotifications: !!p.disableNotifications,
        customCommands,
        // Importados com comandos customizados exigem opt-in explicito no perfil.
        autoApply: p.autoApply !== false && (!customCommands.trim() || explicitOptIn),
        ...(explicitOptIn ? { allowAutoCustomCommands: true } : {}),
        titleMatch: typeof p.titleMatch === 'string' ? p.titleMatch.slice(0, 200) : ''
      })
    }
    return result
  } catch {
    return []
  }
}

/** Mescla perfis importados com os atuais, sobrescrevendo IDs iguais. */
export function mergeProfiles(incoming: GameProfile[]): GameProfile[] {
  const all = listProfiles()
  let disabled = 0
  for (const profile of incoming) {
    const item = profile as ImportedGameProfile
    const customCommands = typeof profile.customCommands === 'string' ? profile.customCommands : ''
    const explicitOptIn = item.allowAutoCustomCommands === true
    const autoApply = profile.autoApply !== false && (!customCommands.trim() || explicitOptIn)
    if (!autoApply && customCommands.trim()) disabled++
    const entry: ImportedGameProfile = {
      ...profile,
      autoApply,
      ...(explicitOptIn ? { allowAutoCustomCommands: true } : {})
    }
    const index = all.findIndex((p) => p.id === profile.id)
    if (index >= 0) all[index] = entry
    else all.push(entry)
  }
  if (disabled) {
    log('warn', 'game', `${disabled} perfil(is) importado(s) com customCommands ficou(aram) sem aplicacao automatica (opt-in explicito necessario).`)
  }
  writeJson(STORE_KEY, all)
  if (watcherEnabled && !watcherTimer) startWatcher()
  return all
}

export function saveProfile(profile: GameProfile): GameProfile[] {
  const all = listProfiles()
  const index = all.findIndex((p) => p.id === profile.id)
  const previous = index >= 0 ? all[index] as ImportedGameProfile : null
  const optIn = previous?.allowAutoCustomCommands === true ||
    (profile as ImportedGameProfile).allowAutoCustomCommands === true
  const saved: ImportedGameProfile = {
    ...profile,
    autoApply: profile.autoApply !== false,
    ...(optIn ? { allowAutoCustomCommands: true } : {})
  }
  if (index >= 0) all[index] = saved
  else all.push(saved)
  writeJson(STORE_KEY, all)
  log('info', 'game', `Perfil salvo: ${profile.name}`)
  if (watcherEnabled && !watcherTimer) startWatcher()
  return all
}

export async function deleteProfile(id: string): Promise<GameProfile[]> {
  await enqueueWatcherTask(async () => {
    // Reverifica na fila: o tick pode ter encerrado/criado a sessao enquanto esperavamos.
    if (sessions.has(id)) await deactivate(id)
  })
  const all = listProfiles().filter((p) => p.id !== id)
  writeJson(STORE_KEY, all)
  return all
}

export async function listRunning(): Promise<RunningGame[]> {
  const script = `
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.MainWindowTitle -ne '' } | ForEach-Object {
  [pscustomobject]@{ pid = $_.Id; name = $_.ProcessName; path = $_.Path; title = [string]$_.MainWindowTitle }
} | ConvertTo-Json -Compress -Depth 2
`
  const result = await runPowerShell(script, 30000)
  if (!result.success || !result.stdout.trim()) return []
  try {
    const parsed = JSON.parse(result.stdout.trim())
    return (Array.isArray(parsed) ? parsed : [parsed]) as RunningGame[]
  } catch {
    return []
  }
}

interface ProcessEntry { path: string; title: string }

interface WatchCriteria { paths: string[]; titles: string[] }

/** Somente perfis com deteccao automatica e algum criterio precisam de watchdog. */
function watchCriteria(): WatchCriteria {
  const paths: string[] = []
  const titles: string[] = []
  for (const profile of listProfiles()) {
    // Perfis ativados manualmente tambem precisam de monitor para restaurar ao sair.
    if (profile.autoApply === false && !sessions.has(profile.id)) continue
    if (profile.exePath) paths.push(normalizePath(profile.exePath))
    const title = profile.titleMatch?.trim().toLowerCase()
    if (title) titles.push(title)
  }
  return { paths, titles }
}

/** Filtra no PowerShell: antes a lista inteira de processos voltava para o Electron a cada 2,5s. */
async function listProcessEntries(criteria: WatchCriteria): Promise<ProcessEntry[]> {
  const paths = criteria.paths.map(psQuote).join(', ')
  const titles = criteria.titles.map(psQuote).join(', ')
  const script = `
$paths = @(${paths})
$titles = @(${titles})
Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $p = $_
  if (-not $p.Path) { return $false }
  $np = $p.Path.ToLower().Replace('/', '\\').Trim('"').Trim()
  if ($paths -contains $np) { return $true }
  if ($titles.Count -gt 0) {
    $t = ([string]$p.MainWindowTitle).ToLower()
    foreach ($needle in $titles) { if ($t.Contains($needle)) { return $true } }
  }
  $false
} | ForEach-Object { [pscustomobject]@{ path = $_.Path; title = [string]$_.MainWindowTitle } } | ConvertTo-Json -Compress -Depth 2
`
  const result = await runPowerShell(script, 30000)
  if (!result.success || !result.stdout.trim()) return []
  try {
    const parsed = JSON.parse(result.stdout.trim())
    const list = Array.isArray(parsed) ? parsed : [parsed]
    return list.filter((p): p is ProcessEntry => !!p && typeof p.path === 'string')
      .map((p) => ({ path: p.path, title: typeof p.title === 'string' ? p.title : '' }))
  } catch {
    return []
  }
}

const captureStateScript = `
$ErrorActionPreference = 'SilentlyContinue'
function Get-Dword($path, $name) {
  try { return [int](Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name }
  catch { return $null }
}
$scheme = $null
$raw = (powercfg /getactivescheme | Out-String)
if ($raw -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
  $scheme = $Matches[1].ToLower()
}
[pscustomobject]@{
  powerScheme = $scheme
  gameDvr = Get-Dword ${psQuote(GAME_DVR_KEY)} 'GameDVR_Enabled'
  gameBar = Get-Dword ${psQuote(GAME_BAR_KEY)} 'WindowsGameRecordingEnabled'
  notifications = Get-Dword ${psQuote(NOTIFICATIONS_KEY)} 'NOC_GLOBAL_SETTING_TOASTS_ENABLED'
} | ConvertTo-Json -Compress
`

async function captureState(): Promise<GameSystemState> {
  const result = await runPowerShell(captureStateScript, 30000)
  return parseJson<GameSystemState>(result.stdout, {
    powerScheme: null, gameDvr: null, gameBar: null, notifications: null
  })
}

async function restoreState(previous: GameSystemState): Promise<void> {
  const elevated: string[] = []
  const local: string[] = []

  // Nao ha "ausencia" de plano ativo: sem plano capturado nao ha o que restaurar.
  if (previous.powerScheme && /^[0-9a-f-]{36}$/i.test(previous.powerScheme)) {
    elevated.push(`powercfg -setactive ${previous.powerScheme} | Out-Null`)
  }

  const dwords: Array<{ path: string; name: string; value: number | null | undefined }> = [
    { path: toRegPath(GAME_DVR_KEY), name: 'GameDVR_Enabled', value: previous.gameDvr },
    { path: toRegPath(GAME_BAR_KEY), name: 'WindowsGameRecordingEnabled', value: previous.gameBar },
    { path: toRegPath(NOTIFICATIONS_KEY), name: 'NOC_GLOBAL_SETTING_TOASTS_ENABLED', value: previous.notifications }
  ]
  for (const { path, name, value } of dwords) {
    // Valor ausente (null/undefined) deve ser apagado, nao mantido como 0.
    local.push(value == null
      ? `reg delete ${psQuote(path)} /v ${name} /f 2>$null | Out-Null`
      : `reg add ${psQuote(path)} /v ${name} /t REG_DWORD /d ${value} /f | Out-Null`)
  }

  if (elevated.length) await runElevated(elevated.join('\n'))
  if (local.length) await runPowerShell(local.join('\n'))
}

/**
 * Aplicacao usada tanto pelo watchdog quanto pela ativacao manual (IPC).
 * Captura o estado ANTES de aplicar e registra a sessao para que deactivate()
 * restaure o sistema e o overlay/renderer recebam o evento de perfil ativo.
 */
async function applyProfile(profileId: string): Promise<ExecResult[]> {
  const profile = listProfiles().find((p) => p.id === profileId)
  if (!profile) return [{ success: false, stdout: '', stderr: 'Perfil nao encontrado.' }]

  const captured = await captureState()
  if (!sessions.has(profileId)) {
    sessions.set(profileId, {
      profileId,
      startedAt: new Date().toISOString(),
      previous: captured
    })
    // Perfil manual tambem precisa do tick para restaurar quando o processo sair.
    if (watcherEnabled && !watcherTimer) startWatcher()
  }
  emitState(profileId, true)

  const results: ExecResult[] = []
  log('info', 'game', `Ativando perfil: ${profile.name}`)

  results.push(await runElevated(`powercfg -setactive ${PLANS[profile.powerPlan]} | Out-Null`))

  if (profile.exePath) {
    const target = JSON.stringify(profile.exePath)
    results.push(await runPowerShell(`
$target = ${target}
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target } | ForEach-Object {
  try { $_.PriorityClass = '${PRIORITY[profile.processPriority]}' } catch {}
}
Write-Output 'Prioridade aplicada aos processos correspondentes.'
`))
  }

  if (profile.disableGameBar) {
    results.push(await runPowerShell(`
$paths = @(${psQuote(GAME_DVR_KEY)}, ${psQuote(GAME_BAR_KEY)})
foreach ($p in $paths) {
  if (-not (Test-Path -LiteralPath $p)) { New-Item -Path $p -Force | Out-Null }
}
reg add 'HKCU\\System\\GameConfigStore' /v GameDVR_Enabled /t REG_DWORD /d 0 /f | Out-Null
reg add 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' /v WindowsGameRecordingEnabled /t REG_DWORD /d 0 /f | Out-Null
Write-Output 'Game Bar desativado.'
`))
  }

  if (profile.disableNotifications) {
    results.push(await runPowerShell(`
$key = ${psQuote(NOTIFICATIONS_KEY)}
if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
reg add $key /v NOC_GLOBAL_SETTING_TOASTS_ENABLED /t REG_DWORD /d 0 /f | Out-Null
Write-Output 'Notificacoes desativadas.'
`))
  }

  if (profile.customCommands.trim()) {
    results.push(await runPowerShell(profile.customCommands, 120000))
  }

  return results
}

/** Ativacao manual: usa a mesma fila do watchdog para nao correr com tick/desativacao. */
export async function activate(profileId: string): Promise<ExecResult[]> {
  return enqueueWatcherTask(() => applyProfile(profileId))
}

async function deactivate(profileId: string): Promise<void> {
  if (!sessions.has(profileId)) return
  const session = sessions.get(profileId)!
  const profile = listProfiles().find((p) => p.id === profileId)
  log('info', 'game', `Jogo encerrado: ${profile?.name || profileId} — restaurando estado anterior`)
  await restoreState(session.previous)
  sessions.delete(profileId)
  emitState(profileId, false)
  log('success', 'game', `Estado restaurado apos ${profile?.name || profileId}`)
}

async function runTick(): Promise<void> {
  try {
    if (!watcherEnabled) return
    const criteria = watchCriteria()
    if (!criteria.paths.length && !criteria.titles.length) return
    const entries = await listProcessEntries(criteria)
    const paths = new Set(entries.map((e) => normalizePath(e.path)))
    for (const profile of listProfiles()) {
      const hasSession = sessions.has(profile.id)
      if (profile.autoApply === false && !hasSession) continue
      const key = profile.exePath ? normalizePath(profile.exePath) : ''
      let running = !!key && paths.has(key)
      const titleNeedle = profile.titleMatch?.trim().toLowerCase()
      if (!running && titleNeedle) {
        running = entries.some((e) => e.title.toLowerCase().includes(titleNeedle))
      }
      // Recheca na fila: ativacao manual/deleteProfile podem mudar a sessao.
      if (running && !hasSession) {
        log('info', 'game', `Jogo detectado: ${profile.name} — aplicando perfil automaticamente`)
        const results = await applyProfile(profile.id)
        if (results.some((r) => !r.success)) {
          log('warn', 'game', `Algumas acoes falharam ao ativar ${profile.name}`)
        }
      } else if (!running && hasSession) {
        await deactivate(profile.id)
      }
    }
  } catch (error) {
    log('error', 'game', `Watchdog: ${String(error)}`)
  }
}

async function tick(): Promise<void> {
  if (watcherBusy) return
  watcherBusy = true
  try {
    await enqueueWatcherTask(runTick)
  } finally {
    watcherBusy = false
  }
}

export function startWatcher(): void {
  watcherEnabled = true
  if (watcherTimer) return
  const criteria = watchCriteria()
  if (!criteria.paths.length && !criteria.titles.length) {
    log('info', 'game', 'Monitor de jogos aguardando perfil com deteccao automatica')
    return
  }
  watcherTimer = setInterval(() => void tick(), WATCH_INTERVAL_MS)
  log('info', 'game', 'Monitor automatico de jogos ativado')
}

export async function stopWatcher(): Promise<void> {
  watcherEnabled = false
  if (watcherTimer) {
    clearInterval(watcherTimer)
    watcherTimer = null
  }
  await enqueueWatcherTask(async () => {
    for (const id of [...sessions.keys()]) {
      // Pode ter sido desativado por deleteProfile enquanto esperavamos a vez.
      if (sessions.has(id)) await deactivate(id)
    }
  })
  log('info', 'game', 'Monitor automatico de jogos desativado')
}

export function isWatcherRunning(): boolean {
  return watcherTimer !== null
}

export function getActiveSessions(): string[] {
  return [...sessions.keys()]
}
