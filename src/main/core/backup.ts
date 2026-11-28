import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  BackupRecord,
  ExecResult,
  SystemSnapshot,
  TweakState
} from '../../../shared/types'
import { readJson, writeJson } from './store'
import { userDataDir } from './paths'
import { runElevated, runPowerShell } from './executor'
import { log } from './logger'

const STORE_KEY = 'backups'

const HKCU_REGISTRY_KEYS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\AutoplayHandlers',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications',
  'HKCU\\Control Panel\\Desktop',
  'HKCU\\Control Panel\\Desktop\\WindowMetrics',
  'HKCU\\System\\GameConfigStore',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications\\Settings',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Search',
  'HKCU\\Software\\Microsoft\\Windows\\DWM',
  'HKCU\\Control Panel\\Mouse',
  'HKCU\\Software\\Clipboard',
  'HKCU\\Software\\Policies\\Microsoft\\Edge',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\DeliveryOptimization\\Settings',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
]

const HKLM_REGISTRY_KEYS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power',
  'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DriverSearching',
  'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\System',
  'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows Defender\\Real-Time Protection',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard\\Scenarios\\HypervisorEnforcedCodeIntegrity',
  'HKLM\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy\\StandardProfile',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers',
  'HKLM\\SOFTWARE\\Microsoft\\SQMClient\\Windows',
  'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Error Reporting',
  'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\SystemRestore',
  'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters',
  'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Dnscache\\Parameters',
  'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Lsa'
]

const TRACKED_SERVICES = [
  'SysMain', 'Dnscache', 'DiagTrack', 'XboxGipSvc', 'WSearch', 'Spooler', 'w32time',
  'WpnService', 'BITS', 'lfsvc', 'FrameServer', 'xgmservice', 'GamingServices',
  'RemoteRegistry', 'TlntSvr', 'SNMP', 'PcaSvc', 'WerSvc', 'iphlpsvc', 'lmhosts'
]

const USB_SUSPEND_GUID = '2a737441-1930-4402-8d77-b2bebba308a3'
const USB_SUSPEND_VALUE = '48e6b7a6-50f5-4782-a9d4-53bb8f07e226'

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function backupRoot(): string {
  return join(userDataDir(), 'backups')
}

export function list(): BackupRecord[] {
  return readJson<BackupRecord[]>(STORE_KEY, [])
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

const snapshotScript = `
$ErrorActionPreference = 'SilentlyContinue'
$names = @(${TRACKED_SERVICES.map(psQuote).join(',')})
$services = @(Get-Service | Where-Object { $names -contains $_.Name } | ForEach-Object {
  [pscustomobject]@{
    name = $_.Name
    startType = $_.StartType.ToString()
    status = $_.Status.ToString()
  }
})
$scheme = $null
$rawScheme = (powercfg /getactivescheme | Out-String)
if ($rawScheme -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
  $scheme = $Matches[1].ToLower()
}
$hibernate = $null
try {
  $hibernate = [int](Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power' -Name HibernateEnabled -ErrorAction Stop).HibernateEnabled
} catch {}
$usb = $null
try {
  $q = (powercfg /q SCHEME_CURRENT ${USB_SUSPEND_GUID} ${USB_SUSPEND_VALUE} | Out-String)
  if ($q -match '0x([0-9a-fA-F]{8})') { $usb = [Convert]::ToInt32($Matches[1], 16) }
} catch {}
$tcp = $null
try {
  $t = (netsh int tcp show global | Out-String)
  if ($t -match 'Auto-Tuning Level\\s*:\\s*(\\w+)') { $tcp = $Matches[1].ToLower() }
} catch {}
[pscustomobject]@{
  services = @($services)
  powerScheme = $scheme
  hibernateEnabled = $(if ($null -eq $hibernate) { $null } else { [bool]$hibernate })
  usbSelectiveSuspendAc = $usb
  tcpAutotuning = $tcp
} | ConvertTo-Json -Depth 4 -Compress
`

async function captureSystem(): Promise<SystemSnapshot> {
  const result = await runPowerShell(snapshotScript, 45000)
  return parseJson<SystemSnapshot>(result.stdout, {
    services: [], powerScheme: null, hibernateEnabled: null,
    usbSelectiveSuspendAc: null, tcpAutotuning: null
  })
}

export async function create(
  name: string,
  tweakState: TweakState,
  kind: 'manual' | 'auto' = 'manual'
): Promise<BackupRecord> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  const dir = join(backupRoot(), id)
  mkdirSync(dir, { recursive: true })

  const files: string[] = []

  // Chaves do usuario atual: nao exigem elevacao.
  const hkcuCommands = HKCU_REGISTRY_KEYS.map((key, i) => {
    const file = join(dir, `key-${i}.reg`)
    return `reg export ${psQuote(key)} ${psQuote(file)} /y 2>$null | Out-Null`
  })
  await runPowerShell(hkcuCommands.join('\n'), 60000)
  HKCU_REGISTRY_KEYS.forEach((_key, i) => {
    const file = join(dir, `key-${i}.reg`)
    if (existsSync(file)) files.push(file)
  })

  // Chaves de sistema e configuracoes de servico/energia: uma unica elevacao.
  const hklmCommands = HKLM_REGISTRY_KEYS.map((key, i) => {
    const file = join(dir, `hklm-${i}.reg`)
    return `reg export ${psQuote(key)} ${psQuote(file)} /y 2>$null | Out-Null`
  })
  const elevationResult = await runElevated(hklmCommands.join('\n'), 90000)
  if (!elevationResult.success) {
    log('warn', 'backup', `Exportacao HKLM sem elevacao: ${elevationResult.stderr || 'UAC negado'}`)
  }
  HKLM_REGISTRY_KEYS.forEach((_key, i) => {
    const file = join(dir, `hklm-${i}.reg`)
    if (existsSync(file)) files.push(file)
  })

  const system = await captureSystem()
  writeFileSync(join(dir, 'system.json'), JSON.stringify(system, null, 2), 'utf8')
  writeFileSync(join(dir, 'tweak-state.json'), JSON.stringify(tweakState, null, 2), 'utf8')
  const size = [...files, join(dir, 'system.json'), join(dir, 'tweak-state.json')]
    .filter((f) => existsSync(f))
    .reduce((sum, f) => sum + statSync(f).size, 0)

  const record: BackupRecord = {
    id,
    name: name.trim() || (kind === 'auto'
      ? `Auto ${new Date().toLocaleString('pt-BR')}`
      : `Backup ${new Date().toLocaleString('pt-BR')}`),
    createdAt: new Date().toISOString(),
    files,
    tweakState,
    size,
    kind,
    system
  }
  const all = list()
  all.unshift(record)
  writeJson(STORE_KEY, all.slice(0, 40))
  log('success', 'backup', `Backup ${kind === 'auto' ? 'automatico' : 'criado'}: ${record.name}`)
  return record
}

/**
 * Monta todos os comandos que precisam de elevacao em um unico script.
 *
 * LIMITACAO: `reg import` reaplica os valores presentes no arquivo .reg, mas nao
 * apaga chaves/valores criados DEPOIS do backup. Uma restauracao pode deixar
 * residuos de alteracoes posteriores; isso e avisado no log de restore().
 */
function elevatedRestoreCommands(record: BackupRecord): string[] {
  const commands: string[] = []
  const system = record.system

  for (const file of record.files.filter((f) => basename(f).startsWith('hklm-'))) {
    if (existsSync(file)) commands.push(`reg import ${psQuote(file)} 2>$null | Out-Null`)
  }

  if (system) {
    for (const service of system.services) {
      if (!service.name) continue
      commands.push(`try { Set-Service -Name ${psQuote(service.name)} -StartupType ${psQuote(service.startType)} -ErrorAction Stop } catch { Write-Warning ('Servico ' + ${psQuote(service.name)} + ': ' + $_.Exception.Message) }`)
      if (service.status === 'Running') {
        commands.push(`try { Start-Service -Name ${psQuote(service.name)} -ErrorAction SilentlyContinue } catch {}`)
      } else if (service.status === 'Stopped') {
        commands.push(`try { Stop-Service -Name ${psQuote(service.name)} -Force -ErrorAction SilentlyContinue } catch {}`)
      }
    }
    if (system.powerScheme && /^[0-9a-f-]{36}$/i.test(system.powerScheme)) {
      commands.push(`powercfg -setactive ${system.powerScheme} | Out-Null`)
    }
    if (system.hibernateEnabled !== null) {
      commands.push(`powercfg -h ${system.hibernateEnabled ? 'on' : 'off'} | Out-Null`)
    }
    if (system.usbSelectiveSuspendAc !== null) {
      commands.push(`powercfg /setacvalueindex SCHEME_CURRENT ${USB_SUSPEND_GUID} ${USB_SUSPEND_VALUE} ${system.usbSelectiveSuspendAc} | Out-Null`)
      commands.push(`powercfg /S SCHEME_CURRENT | Out-Null`)
    }
    if (system.tcpAutotuning && /^[a-z]+$/.test(system.tcpAutotuning)) {
      commands.push(`netsh int tcp set global autotuninglevel=${system.tcpAutotuning} | Out-Null`)
    }
  }

  return commands
}

export async function restore(id: string): Promise<ExecResult[]> {
  const record = list().find((b) => b.id === id)
  if (!record) return [{ success: false, stdout: '', stderr: 'Backup nao encontrado.' }]

  const results: ExecResult[] = []

  const hkcuCommands = record.files
    .filter((file) => basename(file).startsWith('key-') && existsSync(file))
    .map((file) => `reg import ${psQuote(file)} 2>$null | Out-Null`)
  if (hkcuCommands.length) {
    results.push(await runPowerShell(hkcuCommands.join('\n'), 60000))
  }

  const elevated = elevatedRestoreCommands(record)
  if (elevated.length) {
    results.push(await runElevated(elevated.join('\n'), 240000))
  }

  const stateFile = join(backupRoot(), record.id, 'tweak-state.json')
  if (existsSync(stateFile)) {
    writeJson('tweak-states', JSON.parse(readFileSync(stateFile, 'utf8')) as TweakState)
  }

  const failed = results.filter((result) => !result.success)
  if (results.length > 0 && failed.length === 0) {
    log('success', 'backup', `Backup restaurado: ${record.name}`)
  } else {
    const detail = failed.map((result) => result.stderr || 'falha ao executar').join('; ')
    log('error', 'backup', `Falha ao restaurar backup ${record.name}: ${detail || 'nenhum comando de restauracao executado.'}`)
  }
  log('warn', 'backup', `Aviso: reg import nao apaga valores/chaves criados depois do backup de ${record.name}; alteracoes posteriores podem permanecer apos a restauracao.`)
  return results
}

/** Confere se todos os arquivos do backup existem e tem conteudo valido. */
export function verify(id: string): { ok: boolean; issues: string[] } {
  const all = list()
  const index = all.findIndex((b) => b.id === id)
  if (index < 0) return { ok: false, issues: ['Backup não encontrado.'] }
  const record = all[index]
  const dir = join(backupRoot(), id)
  const issues: string[] = []

  if (!record.files.length) issues.push('Nenhum arquivo de registry foi registrado.')
  for (const file of record.files) {
    const label = basename(file)
    if (!existsSync(file)) {
      issues.push(`Arquivo ausente: ${label}`)
      continue
    }
    const raw = readFileSync(file)
    if (raw.length === 0) {
      issues.push(`Arquivo vazio: ${label}`)
      continue
    }
    if (label.endsWith('.reg')) {
      // reg.exe exporta em UTF-16LE; aceita tambem UTF-8 por seguranca.
      const head = raw.toString('utf8').slice(0, 300) + raw.toString('utf16le').slice(0, 300)
      if (!/Windows Registry Editor Version 5\.00/i.test(head)) {
        issues.push(`Cabeçalho de registry invalido: ${label}`)
      }
    }
  }

  for (const name of ['system.json', 'tweak-state.json']) {
    const file = join(dir, name)
    if (!existsSync(file)) {
      issues.push(`Arquivo ausente: ${name}`)
      continue
    }
    try {
      JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      issues.push(`JSON invalido: ${name}`)
    }
  }

  all[index].integrity = issues.length ? 'issues' : 'ok'
  writeJson(STORE_KEY, all)
  if (issues.length) log('warn', 'backup', `Integridade de ${record.name}: ${issues.join('; ')}`)
  return { ok: issues.length === 0, issues }
}

export function remove(id: string): BackupRecord[] {
  const all = list().filter((b) => b.id !== id)
  writeJson(STORE_KEY, all)
  rmSync(join(backupRoot(), id), { recursive: true, force: true })
  return all
}

export function backupFileName(file: string): string {
  return basename(file)
}
