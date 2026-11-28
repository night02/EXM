import { app } from 'electron'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  AppSettings,
  BatteryHealth,
  BackupRecord,
  DiagnosticsReport,
  DiskHealth,
  GameProfile,
  TweakHistoryEntry,
  TweakState
} from '../../../shared/types'
import { isAdmin, runElevated, runPowerShell } from './executor'
import { isPortable, userDataDir } from './paths'
import { getHardwareInfo, getSensors } from './hardware'
import { log, readLog } from './logger'
import { readJson } from './store'

/** Script unico para discos: troca silenciosa evita ruidos em maquinas sem Storage. */
const diskScript = `
$ErrorActionPreference = 'SilentlyContinue'
$rows = @()
try {
  Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
    $disk = $_
    $counter = $disk | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue
    $wear = $null
    $hours = $null
    $temp = $null
    $written = $null
    if ($null -ne $counter) {
      $wear = $counter.WearLevelingCount
      if ($null -eq $wear) { $wear = $counter.MediaWearout }
      $hours = $counter.PowerOnHours
      $temp = $counter.Temperature
      if ($null -ne $counter.TotalBytesWritten) {
        $written = [math]::Round([double]$counter.TotalBytesWritten / 1GB, 1)
      }
    }
    if ($null -ne $wear) { $wear = [double]$wear }
    if ($null -ne $hours) { $hours = [double]$hours }
    if ($null -ne $temp) { $temp = [double]$temp }
    $media = if ($null -ne $disk.MediaType) { [string]$disk.MediaType } else { $null }
    $status = if ($null -ne $disk.HealthStatus) { [string]$disk.HealthStatus } else { $null }
    $rows += [pscustomobject]@{
      name = [string]$disk.FriendlyName
      mediaType = $media
      health = $status
      wear = $wear
      powerOnHours = $hours
      temperature = $temp
      totalWrittenGb = $written
    }
  }
} catch {}
if ($rows.Count -eq 0) { '[]' } else { @($rows) | ConvertTo-Json -Compress -Depth 4 }
`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/** Extrai JSON util de uma saida que pode conter avisos do PowerShell. */
function extractJson(raw: string): unknown {
  for (const pair of [['[', ']'], ['{', '}']]) {
    const open = pair[0]
    const close = pair[1]
    const start = raw.indexOf(open)
    const end = raw.lastIndexOf(close)
    if (start < 0 || end <= start) continue
    try {
      return JSON.parse(raw.slice(start, end + 1)) as unknown
    } catch {
      /* tenta o outro delimitador */
    }
  }
  return null
}

function asText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length === 0) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Saude dos discos fisicos via Storage Reliability Counters (cache de 60s). */
const DISK_CACHE_MS = 60 * 1000
let cachedDisks: DiskHealth[] | null = null
let disksAt = 0
let pendingDisks: Promise<DiskHealth[]> | null = null

export function getDiskHealth(): Promise<DiskHealth[]> {
  if (cachedDisks && Date.now() - disksAt < DISK_CACHE_MS) return Promise.resolve(cachedDisks)
  if (pendingDisks) return pendingDisks
  pendingDisks = (async () => {
    let disks: DiskHealth[] = []
    try {
      const result = await runPowerShell(diskScript, 30000)
      const parsed = extractJson(result.stdout)
      const rows = isUnknownArray(parsed)
        ? parsed
        : isRecord(parsed) ? [parsed] : []

      for (const row of rows) {
        if (!isRecord(row)) continue
        const name = asText(row.name)
        if (!name) continue
        disks.push({
          name,
          mediaType: asText(row.mediaType),
          health: asText(row.health),
          wear: asNumber(row.wear),
          powerOnHours: asNumber(row.powerOnHours),
          temperature: asNumber(row.temperature),
          totalWrittenGb: asNumber(row.totalWrittenGb)
        })
      }
    } catch (error) {
      log('warn', 'monitoring', 'Falha ao consultar saude dos discos: ' + String(error))
    }
    cachedDisks = disks
    disksAt = Date.now()
    return disks
  })().finally(() => { pendingDisks = null })
  return pendingDisks
}

function batteryPath(): string {
  return join(userDataDir(), 'battery-report.xml')
}

function emptyBattery(reportPath: string): BatteryHealth {
  return {
    present: false,
    designCapacityMwh: null,
    fullChargeCapacityMwh: null,
    healthPercent: null,
    cycleCount: null,
    reportPath
  }
}

let batteryElevationTried = false
const BATTERY_CACHE_MS = 10 * 60 * 1000
let cachedBattery: { path: string; mtimeMs: number; value: BatteryHealth } | null = null
let pendingBattery: Promise<BatteryHealth> | null = null

function batteryReportFresh(path: string): boolean {
  try {
    return Date.now() - statSync(path).mtimeMs < BATTERY_CACHE_MS
  } catch {
    return false
  }
}

/** Gera e interpreta o XML do powercfg totalmente na maquina local. */
export function getBatteryHealth(): Promise<BatteryHealth> {
  const reportPath = batteryPath()
  const absent = emptyBattery(reportPath)
  if (pendingBattery) return pendingBattery

  try {
    const mtimeMs = statSync(reportPath).mtimeMs
    if (cachedBattery && cachedBattery.path === reportPath &&
        cachedBattery.mtimeMs === mtimeMs && batteryReportFresh(reportPath)) {
      return Promise.resolve(cachedBattery.value)
    }
  } catch {
    /* relatorio ainda nao existe */
  }

  pendingBattery = (async () => {
    try {
    // Aspas simples no caminho precisam ser duplicadas para o literal do PowerShell.
    const safePath = reportPath.replace(/'/g, "''")
    const generateScript =
      `$ErrorActionPreference = 'SilentlyContinue'\n` +
      `$path = '` + safePath + `'\n` +
      `$dir = Split-Path -Parent $path\n` +
      `if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }\n` +
      `if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }\n` +
      `powercfg /batteryreport /xml /output "$path" 2>$null | Out-Null\n` +
      `if (Test-Path -LiteralPath $path) { 'OK' } else { 'MISSING' }\n`

    if (!batteryReportFresh(reportPath)) {
      let result = await runPowerShell(generateScript, 30000)
      if ((!result.success || !existsSync(reportPath)) && !batteryElevationTried) {
        batteryElevationTried = true
        result = await runElevated(generateScript, 60000)
      }
      if (!existsSync(reportPath)) {
        const detail = result.stderr.trim()
        log('warn', 'monitoring', 'Relatorio de bateria indisponivel' + (detail ? ': ' + detail : ''))
        return absent
      }
    }

    // O XML ja foi gerado localmente; interpretar em JS evita outro processo PowerShell.
    const xml = readFileSync(reportPath, 'utf8')
    const field = (name: string): number | null => {
      const match = new RegExp(`<${name}\\s*>([^<]*)<\\/${name}\\s*>`, 'i').exec(xml)
      return match ? asNumber(match[1]) : null
    }
    const design = field('DesignCapacity')
    const full = field('FullChargeCapacity')
    const present = design !== null && full !== null && full > 0
    const healthPercent = present && design !== null && design > 0 && full !== null
      ? Math.round((full / design) * 100)
      : null

    const value: BatteryHealth = {
      present,
      designCapacityMwh: design,
      fullChargeCapacityMwh: full,
      healthPercent,
      cycleCount: field('CycleCount'),
      reportPath
    }
    try {
      cachedBattery = { path: reportPath, mtimeMs: statSync(reportPath).mtimeMs, value }
    } catch {
      /* relatorio pode ter sido removido */
    }
    return value
    } catch (error) {
      log('warn', 'monitoring', 'Falha ao interpretar relatorio de bateria: ' + String(error))
      return absent
    }
  })().finally(() => { pendingBattery = null })
  return pendingBattery
}

const defaultSettings: AppSettings = {
  theme: 'dark',
  runAtStartup: false,
  minimizeToTray: false,
  gameAutoDetect: true,
  persistentWatchdog: false,
  gameOverlay: false,
  tempAlertC: 85
}

/** Filtra uma lista persisted mantendo o tipo estreitado. */
function typedList<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
  if (!isUnknownArray(value)) return []
  return value.filter(guard)
}

function isGameProfile(value: unknown): value is GameProfile {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
}

function isBackupRecord(value: unknown): value is BackupRecord {
  return isRecord(value) && typeof value.id === 'string' &&
    typeof value.name === 'string' && typeof value.createdAt === 'string'
}

function isHistoryEntry(value: unknown): value is TweakHistoryEntry {
  return isRecord(value) && typeof value.id === 'string' && typeof value.at === 'string' &&
    (value.action === 'apply' || value.action === 'revert' || value.action === 'undo') &&
    typeof value.label === 'string'
}

/** Snapshot sincrono usado pelo relatorio e pela exportacao. */
export async function buildDiagnostics(): Promise<DiagnosticsReport> {
  const rawSettings = readJson<unknown>('settings', {})
  const stored = isRecord(rawSettings) ? rawSettings : {}
  const settings: AppSettings = { ...defaultSettings, ...(stored as Partial<AppSettings>) }

  const tweaks: TweakState = {}
  const rawTweaks = readJson<unknown>('tweak-states', {})
  if (isRecord(rawTweaks)) {
    for (const [id, enabled] of Object.entries(rawTweaks)) {
      if (typeof enabled === 'boolean') tweaks[id] = enabled
    }
  }

  const profiles = typedList(readJson<unknown>('game-profiles', []), isGameProfile)
  const backups = typedList(readJson<unknown>('backups', []), isBackupRecord)
  const history = typedList(readJson<unknown>('tweak-history', []), isHistoryEntry)

  let portable = false
  try {
    portable = existsSync(join(dirname(app.getPath('exe')), 'portable-mode.json'))
  } catch {
    portable = false
  }

  return {
    generatedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    admin: isAdmin(),
    portable,
    settings,
    hardware: await getHardwareInfo(),
    sensors: await getSensors(),
    tweaks,
    profiles,
    backups,
    history,
    logs: readLog(40)
  }
}

function numberText(value: number | null | undefined, suffix = ''): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) + suffix : 'N/A'
}

function yesNo(value: boolean): string {
  return value ? 'Sim' : 'Nao'
}

/** Relatorio textual em pt-BR, sem enviar dados para fora. */
export function formatDiagnostics(report: DiagnosticsReport): string {
  const lines: string[] = []
  lines.push('=== NEXUS OPTIMIZER - RELATORIO DE DIAGNOSTICO ===')
  lines.push('Gerado em: ' + report.generatedAt)
  lines.push('Versao: ' + report.appVersion)
  lines.push('')

  lines.push('--- SISTEMA ---')
  lines.push('Sistema operacional: ' + report.hardware.os)
  lines.push('Administrador: ' + yesNo(report.admin))
  lines.push('Portatil: ' + yesNo(report.portable))
  lines.push('Tema: ' + report.settings.theme)
  lines.push('Iniciar com o Windows: ' + yesNo(report.settings.runAtStartup))
  lines.push('Minimizar para bandeja: ' + yesNo(report.settings.minimizeToTray))
  lines.push('Deteccao automatica de jogos: ' + yesNo(report.settings.gameAutoDetect))
  lines.push('Watchdog persistente: ' + yesNo(report.settings.persistentWatchdog))
  lines.push('Overlay de jogo: ' + yesNo(report.settings.gameOverlay))
  lines.push('Alerta de temperatura: ' + numberText(report.settings.tempAlertC, ' C'))
  lines.push('')

  lines.push('--- HARDWARE ---')
  lines.push('CPU: ' + report.hardware.cpu + ' (' + report.hardware.cpuCores + ' nucleos)')
  lines.push('GPU: ' + (report.hardware.gpu.length ? report.hardware.gpu.join(', ') : 'N/A'))
  lines.push('RAM: ' + numberText(report.hardware.ramGb, ' GB'))
  lines.push('Placa-mae: ' + report.hardware.motherboard)
  lines.push('BIOS: ' + report.hardware.bios)
  if (report.hardware.disks.length === 0) lines.push('Discos: N/A')
  for (const disk of report.hardware.disks) {
    lines.push('Disco: ' + disk.name + ' | ' + numberText(disk.sizeGb, ' GB') +
      ' | livre: ' + numberText(disk.freeGb, ' GB'))
  }
  if (report.hardware.network.length === 0) lines.push('Rede: N/A')
  for (const nic of report.hardware.network) {
    lines.push('Rede: ' + nic.name + ' | ' + nic.mac + ' | ' + nic.speed)
  }
  lines.push('')

  lines.push('--- SENSORES ---')
  lines.push('Fonte: ' + report.sensors.source)
  lines.push('Temperatura CPU: ' + numberText(report.sensors.cpuTemp, ' C'))
  lines.push('Temperatura GPU: ' + numberText(report.sensors.gpuTemp, ' C'))
  lines.push('Carga CPU: ' + numberText(report.sensors.cpuLoad, '%'))
  lines.push('Carga GPU: ' + numberText(report.sensors.gpuLoad, '%'))
  lines.push('RAM em uso: ' + numberText(report.sensors.ramUsedGb, ' GB'))
  lines.push('Ventoinha CPU: ' + numberText(report.sensors.cpuFan, ' RPM'))
  lines.push('Ventoinha GPU: ' + numberText(report.sensors.gpuFan, ' RPM'))
  lines.push('')

  lines.push('--- TWEAKS ATIVOS ---')
  const active = Object.entries(report.tweaks)
    .filter((entry) => entry[1] === true)
    .map((entry) => entry[0])
  lines.push(active.length ? active.join(', ') : 'Nenhum')
  lines.push('')

  lines.push('--- PERFIS ---')
  if (report.profiles.length === 0) lines.push('Nenhum')
  for (const profile of report.profiles) {
    lines.push('- ' + profile.name + ' (' + profile.id + ') | exe: ' + profile.exePath +
      ' | energia: ' + profile.powerPlan + ' | prioridade: ' + profile.processPriority +
      ' | auto: ' + yesNo(profile.autoApply === true))
  }
  lines.push('')

  lines.push('--- BACKUPS ---')
  if (report.backups.length === 0) lines.push('Nenhum')
  for (const backup of report.backups) {
    lines.push('- ' + backup.name + ' | ' + backup.createdAt +
      ' | tipo: ' + (backup.kind || 'manual') +
      ' | integridade: ' + (backup.integrity || 'nao verificada'))
  }
  lines.push('')

  lines.push('--- HISTORICO (ULTIMAS 10 ENTRADAS) ---')
  const history = report.history.slice(-10)
  if (history.length === 0) lines.push('Nenhum')
  for (const entry of history) {
    lines.push('- ' + entry.at + ' [' + entry.action + '] ' + entry.label +
      ' | ids: ' + (entry.ids.length ? entry.ids.join(', ') : 'nenhum'))
  }
  lines.push('')

  lines.push('--- LOGS (ULTIMAS 40 LINHAS) ---')
  const logs = report.logs.slice(-40)
  if (logs.length === 0) lines.push('Nenhum')
  for (const entry of logs) {
    lines.push('[' + entry.time + '] [' + entry.level.toUpperCase() + '] [' +
      entry.scope + '] ' + entry.message)
  }
  lines.push('')

  lines.push('Nexus Optimizer — 100% local, nenhum dado enviado')
  return lines.join('\n')
}
