import type { ExecResult, RemovedPackage, UwpPackage } from '../../../shared/types'
import { runElevated, runPowerShell } from './executor'
import { readJson, writeJson } from './store'
import { log } from './logger'

const DEFAULT_PROTECTED = [
  'Microsoft.WindowsCalculator',
  'Microsoft.Windows.Photos',
  'Microsoft.WindowsNotepad',
  'Microsoft.WindowsTerminal',
  'Microsoft.StorePurchaseApp',
  'Microsoft.WindowsStore',
  'Microsoft.Xbox.TCUI',
  'Microsoft.NET.Native.Framework',
  'Microsoft.NET.Native.Runtime',
  'Microsoft.VCLibs',
  'Microsoft.UI.Xaml',
  'Microsoft.WebWebView2Runtime',
  'Microsoft.WindowsAppRuntime'
]

const MANIFEST = 'removed-packages'
const WHITELIST_KEY = 'debloat-whitelist'
const MARKER = '__NX_REMOVED__'
const RESTORE_MARKER = '__NX_RESTORED__'

export function getProtected(): string[] {
  const custom = readJson<string[]>(WHITELIST_KEY, [])
  return [...new Set([...DEFAULT_PROTECTED, ...(Array.isArray(custom) ? custom : [])])]
}

export function setProtected(names: string[]): string[] {
  const cleaned = [...new Set((Array.isArray(names) ? names : [])
    .map((n) => String(n).trim())
    .filter((n) => n.length > 0 && n.length <= 200))]
  writeJson(WHITELIST_KEY, cleaned)
  log('info', 'debloat', `Lista de protecao atualizada: ${cleaned.length} pacote(s).`)
  return getProtected()
}

function escapeLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function literalList(values: string[]): string {
  return values.map(escapeLiteral).join(',')
}

function listRemoved(): RemovedPackage[] {
  const entries = readJson<RemovedPackage[]>(MANIFEST, [])
  return Array.isArray(entries) ? entries : []
}

function saveRemoved(entries: RemovedPackage[]): void {
  writeJson(MANIFEST, entries)
}

export async function listPackages(allUsers = false): Promise<UwpPackage[]> {
  const skip = getProtected().map(escapeLiteral).join(',')
  const script = `
$skip = @(${skip})
$all = ${allUsers ? '$true' : '$false'}
$items = @()
$provisioned = @()
if ($all) {
  $provisioned = @(Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue)
  $items += $provisioned
}
$items += @(Get-AppxPackage -ErrorAction SilentlyContinue)
$provisionedNames = @($provisioned | ForEach-Object { $_.PackageFullName })
$seen = @()
$result = @()
foreach ($p in $items) {
  if (-not $p.Name -or ($skip | Where-Object { $_ -eq $p.Name })) { continue }
  if ($seen -contains $p.PackageFullName) { continue }
  $seen += $p.PackageFullName
  $scope = if ($provisionedNames -contains $p.PackageFullName) { 'allUsers' } else { 'user' }
  $result += [pscustomobject]@{
    name = $p.Name
    displayName = if ($p.PackageFullName) { $p.PackageFullName.Split('_')[0] } else { $p.Name }
    publisher = $p.Publisher
    sizeMb = 0
    scope = $scope
  }
}
$result | ConvertTo-Json -Compress -Depth 3
`
  const result = await runPowerShell(script, 90000)
  if (!result.success || !result.stdout.trim()) return []
  try {
    const parsed = JSON.parse(result.stdout.trim())
    const list = Array.isArray(parsed) ? parsed as UwpPackage[] : [parsed as UwpPackage]
    return list.map((item) => ({ ...item, scope: item.scope === 'allUsers' ? 'allUsers' : 'user' }))
  } catch {
    return []
  }
}

/** Remove pacotes e guarda os dados necessários para tentar restaurá-los depois. */
export async function removePackages(names: string[], allUsers = false): Promise<ExecResult> {
  if (!names.length) return { success: true, stdout: 'Nenhum pacote selecionado.', stderr: '' }
  const protectedNames = getProtected()
  const blocked = names.filter((n) => protectedNames.some((p) => n.toLowerCase().startsWith(p.toLowerCase())))
  if (blocked.length) {
    return { success: false, stdout: '', stderr: `Pacotes protegidos nao podem ser removidos: ${blocked.join(', ')}` }
  }

  const allFlag = allUsers ? ' -AllUsers' : ''
  const scope = allUsers ? 'allUsers' : 'user'
  const script = `
$items = @()
foreach ($n in @(${literalList(names)})) {
  foreach ($p in @(Get-AppxPackage -Name $n${allFlag} -ErrorAction SilentlyContinue)) {
    $items += [pscustomobject]@{
      name = $p.Name
      packageFullName = $p.PackageFullName
      publisher = $p.Publisher
      installLocation = $p.InstallLocation
      removedAt = (Get-Date).ToISOString()
      scope = '${scope}'
    }
  }
}
foreach ($p in $items) {
  try {
    Remove-AppxPackage -Package $p.packageFullName${allFlag} -ErrorAction Stop
    Write-Output ("Removido: " + $p.name)
  }
  catch { Write-Warning ("Falha ao remover " + $p.name + ": " + $_.Exception.Message) }
}
Write-Output ("${MARKER}" + (@($items) | ConvertTo-Json -Compress -Depth 3))
`
  const result = await runElevated(script)
  if (result.success) {
    const match = new RegExp(`${MARKER}(.+)`).exec(result.stdout)
    if (match) {
      try {
        const parsed = JSON.parse(match[1].trim())
        const captured: RemovedPackage[] = Array.isArray(parsed) ? parsed : [parsed]
        const current = listRemoved().filter((e) => !captured.some((c) => c.packageFullName === e.packageFullName))
        saveRemoved([...current, ...captured])
        log('info', 'debloat', `Manifesto de reversão atualizado: ${captured.length} pacote(s).`)
      } catch {
        log('warn', 'debloat', 'Não foi possível salvar o manifesto de reversão dos pacotes removidos.')
      }
    }
  }
  return result
}

export function getRemoved(): RemovedPackage[] {
  return listRemoved()
}

/** Tenta re-registrar pacotes removidos usando o AppxManifest.xml original. */
export async function restorePackages(names?: string[]): Promise<ExecResult> {
  const all = listRemoved()
  const targets = names && names.length
    ? all.filter((e) => names.includes(e.name) || names.includes(e.packageFullName))
    : all
  if (!targets.length) {
    return { success: true, stdout: 'Nenhum pacote removido registrado para restauração.', stderr: '' }
  }

  const encoded = Buffer.from(JSON.stringify(targets), 'utf8').toString('base64')
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))
$items = @($json | ConvertFrom-Json)
$restored = @()
$failed = @()
foreach ($i in $items) {
  $manifest = Join-Path ([string]$i.installLocation) 'AppxManifest.xml'
  if (-not (Test-Path $manifest)) {
    $failed += (([string]$i.name) + ': AppxManifest.xml nao encontrado')
    continue
  }
  try {
    Add-AppxPackage -Register $manifest -ErrorAction Stop
    $restored += ([string]$i.name)
  } catch {
    $failed += (([string]$i.name) + ': ' + $_.Exception.Message)
  }
}
Write-Output ("${RESTORE_MARKER}" + (@($restored) | ConvertTo-Json -Compress))
Write-Output ("__NX_FAILED__" + (@($failed) | ConvertTo-Json -Compress))
`
  const result = await runElevated(script, 300000)
  if (result.success) {
    const restoredMatch = new RegExp(`${RESTORE_MARKER}(.+)`).exec(result.stdout)
    if (restoredMatch) {
      try {
        const parsed = JSON.parse(restoredMatch[1].trim())
        const restored: string[] = Array.isArray(parsed) ? parsed : [parsed]
        if (restored.length) {
          saveRemoved(listRemoved().filter((e) => !restored.includes(e.name)))
          log('info', 'debloat', `Pacotes re-registrados: ${restored.join(', ')}`)
        }
      } catch {
        log('warn', 'debloat', 'Não foi possível ler o resultado da restauração de pacotes.')
      }
    }
  }
  const failedMatch = /__NX_FAILED__(.+)/.exec(result.stdout)
  const failures = failedMatch ? failedMatch[1].trim() : ''
  return {
    success: result.success && (!failures || failures === '[]'),
    stdout: result.stdout.split('\n').filter((line) => !line.startsWith('__NX_')).join('\n').trim(),
    stderr: [result.stderr, failures === '[]' ? '' : failures].filter(Boolean).join('\n')
  }
}

export function forgetRemoved(name: string): RemovedPackage[] {
  const next = listRemoved().filter((e) => e.name !== name && e.packageFullName !== name)
  saveRemoved(next)
  return next
}

export async function cleanTemp(): Promise<ExecResult> {
  const script = `
$paths = @(
  (Join-Path $env:TEMP '*'),
  'C:\\Windows\\Temp\\*',
  'C:\\Windows\\SoftwareDistribution\\Download\\*'
)
$count = 0
foreach ($p in $paths) {
  try {
    Get-ChildItem -Path $p -Force -Recurse -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer } | ForEach-Object {
      try { Remove-Item $_.FullName -Force -ErrorAction Stop; $count++ } catch {}
    }
  } catch {}
}
try { ipconfig /flushdns | Out-Null } catch {}
Write-Output ("Arquivos temporarios removidos: " + $count)
`
  return runElevated(script, 300000)
}
