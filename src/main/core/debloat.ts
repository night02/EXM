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

/**
 * Tipos locais: shared/types.ts nao e alterado. `scope: 'provisioned'` identifica
 * pacotes removidos para novos usuarios, e os contadores explicam falhas parciais.
 */
type RemovedPackageEntry = Omit<RemovedPackage, 'scope'> & {
  scope?: 'user' | 'allUsers' | 'provisioned'
  packageName?: string
}

export interface RemovePackagesResult extends ExecResult {
  removed: number
  failed: number
  failures: string[]
}

function publicEntry(entry: RemovedPackageEntry): RemovedPackage {
  const { packageName: _packageName, ...rest } = entry
  return { ...rest, scope: entry.scope === 'provisioned' ? 'allUsers' : entry.scope }
}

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

function listRemoved(): RemovedPackageEntry[] {
  const entries = readJson<RemovedPackageEntry[]>(MANIFEST, [])
  return Array.isArray(entries) ? entries : []
}

function saveRemoved(entries: RemovedPackageEntry[]): void {
  writeJson(MANIFEST, entries)
}

export async function listPackages(allUsers = false): Promise<UwpPackage[]> {
  const skip = getProtected().map(escapeLiteral).join(',')
  const script = `
$skip = @(${skip})
$all = ${allUsers ? '$true' : '$false'}
$items = @()
$provisioned = @()
$online = @()
if ($all) {
  $provisioned = @(Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue)
  $items += $provisioned
  $online = @(Get-AppxProvisionedPackage -Online -ErrorAction SilentlyContinue)
  foreach ($q in $online) {
    if (-not $q.DisplayName) { continue }
    $items += [pscustomobject]@{
      Name = $q.DisplayName
      PackageFullName = $q.PackageName
      Publisher = $q.Publisher
    }
  }
}
$items += @(Get-AppxPackage -ErrorAction SilentlyContinue)
$provisionedNames = @($provisioned | ForEach-Object { $_.PackageFullName }) + @($online | ForEach-Object { $_.PackageName })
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

/** Remove pacotes (e, quando allUsers, o provisionamento) e guarda dados de reversao. */
export async function removePackages(names: string[], allUsers = false): Promise<RemovePackagesResult> {
  if (!names.length) {
    return { success: true, stdout: 'Nenhum pacote selecionado.', stderr: '', removed: 0, failed: 0, failures: [] }
  }
  const protectedNames = getProtected()
  const blocked = names.filter((n) => protectedNames.some((p) => n.toLowerCase().startsWith(p.toLowerCase())))
  if (blocked.length) {
    const message = `Pacotes protegidos nao podem ser removidos: ${blocked.join(', ')}`
    return { success: false, stdout: '', stderr: message, removed: 0, failed: blocked.length, failures: [message] }
  }

  const allFlag = allUsers ? ' -AllUsers' : ''
  const scope = allUsers ? 'allUsers' : 'user'
  const provisionFlag = allUsers ? '$true' : '$false'
  const script = `
$removed = @()
$failed = @()
$items = @()
foreach ($n in @(${literalList(names)})) {
  $found = @(Get-AppxPackage -Name $n${allFlag} -ErrorAction SilentlyContinue)
  if (-not $found.Count) { $failed += ($n + ': pacote nao encontrado') }
  foreach ($p in $found) {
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
# Provisionamento: remove tambem para usuarios novos (exige elevacao).
if (${provisionFlag}) {
  foreach ($n in @(${literalList(names)})) {
    $found = @(Get-AppxProvisionedPackage -Online -ErrorAction SilentlyContinue | Where-Object {
      $_.DisplayName -eq $n -or $_.PackageName -like ($n + '_*')
    })
    foreach ($p in $found) {
      $item = [pscustomobject]@{
        name = [string]$p.DisplayName
        packageFullName = [string]$p.PackageName
        publisher = [string]$p.Publisher
        installLocation = ''
        removedAt = (Get-Date).ToISOString()
        scope = 'provisioned'
      }
      try {
        Remove-AppxProvisionedPackage -Online -PackageName $p.PackageName -ErrorAction Stop
        $removed += $item
        Write-Output ("Removido para novos usuarios: " + $item.name)
      }
      catch {
        $failed += (([string]$p.DisplayName) + ': ' + $_.Exception.Message)
        Write-Warning ("Falha ao remover provisionado " + $p.DisplayName + ": " + $_.Exception.Message)
      }
    }
  }
}
foreach ($p in $items) {
  try {
    Remove-AppxPackage -Package $p.packageFullName${allFlag} -ErrorAction Stop
    $removed += $p
    Write-Output ("Removido: " + $p.name)
  }
  catch {
    $failed += (([string]$p.name) + ': ' + $_.Exception.Message)
    Write-Warning ("Falha ao remover " + $p.name + ": " + $_.Exception.Message)
  }
}
Write-Output ("${MARKER}" + (@($removed) | ConvertTo-Json -Compress -Depth 3))
Write-Output ("__NX_OK_COUNT__" + $removed.Count)
Write-Output ("__NX_FAIL_LIST__" + (@($failed) | ConvertTo-Json -Compress))
`
  const result = await runElevated(script)
  const failures: string[] = []
  const failMatch = /__NX_FAIL_LIST__(.+)/.exec(result.stdout)
  if (failMatch) {
    try {
      const parsed = JSON.parse(failMatch[1].trim())
      const list = Array.isArray(parsed) ? parsed : [parsed]
      failures.push(...list.filter((value): value is string => typeof value === 'string'))
    } catch {
      failures.push('Nao foi possivel ler as falhas de remocao.')
    }
  }
  const countMatch = /__NX_OK_COUNT__(\d+)/.exec(result.stdout)
  const removedCount = countMatch ? Number(countMatch[1]) : 0

  // Somente pacotes efetivamente removidos entram no manifesto de reversao.
  const match = new RegExp(`${MARKER}(.+)`).exec(result.stdout)
  if (result.success && match) {
    try {
      const parsed = JSON.parse(match[1].trim())
      const captured: RemovedPackageEntry[] = Array.isArray(parsed) ? parsed : [parsed]
      const current = listRemoved().filter((e) => !captured.some((c) => c.packageFullName === e.packageFullName))
      saveRemoved([...current, ...captured])
      log('info', 'debloat', `Manifesto de reversão atualizado: ${captured.length} pacote(s).`)
    } catch {
      log('warn', 'debloat', 'Não foi possível salvar o manifesto de reversão dos pacotes removidos.')
    }
  }
  if (!result.success) failures.push(result.stderr || 'falha ao executar a remocao')

  return {
    ...result,
    success: result.success && removedCount > 0 && failures.length === 0,
    stdout: result.stdout.split(/\r?\n/).filter((line) => !line.startsWith('__NX_')).join('\n').trim(),
    stderr: [...(result.stderr ? [result.stderr] : []), ...failures].join('\n'),
    removed: removedCount,
    failed: failures.length,
    failures
  }
}

export function getRemoved(): RemovedPackage[] {
  return listRemoved().map(publicEntry)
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
  if ($i.scope -eq 'provisioned') {
    $failed += (([string]$i.name) + ': pacote provisionado — re-registro exige o .appx original (Add-AppxProvisionedPackage)')
    continue
  }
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
    stdout: result.stdout.split(/\r?\n/).filter((line) => !line.startsWith('__NX_')).join('\n').trim(),
    stderr: [result.stderr, failures === '[]' ? '' : failures].filter(Boolean).join('\n')
  }
}

export function forgetRemoved(name: string): RemovedPackage[] {
  const next = listRemoved().filter((e) => e.name !== name && e.packageFullName !== name)
  saveRemoved(next)
  return next.map(publicEntry)
}

export async function cleanTemp(): Promise<ExecResult> {
  const script = `
$paths = @(
  (Join-Path $env:TEMP '*'),
  'C:\\Windows\\Temp\\*',
  'C:\\Windows\\SoftwareDistribution\\Download\\*'
)
# O diretorio de Update esta bloqueado enquanto wuauserv esta ativo.
$wuStoppedByUs = $false
try {
  $wu = Get-Service -Name wuauserv -ErrorAction Stop
  if ($wu.Status.ToString() -eq 'Running') {
    Stop-Service -Name wuauserv -Force -ErrorAction Stop
    $wuStoppedByUs = $true
  }
}
catch { Write-Warning ("Nao foi possivel parar wuauserv: " + $_.Exception.Message) }
$count = 0
$locked = 0
foreach ($p in $paths) {
  try {
    Get-ChildItem -Path $p -Force -Recurse -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer } | ForEach-Object {
      try { Remove-Item $_.FullName -Force -ErrorAction Stop; $count++ }
      catch { $locked++ }
    }
  } catch {}
}
if ($wuStoppedByUs) {
  try { Start-Service -Name wuauserv -ErrorAction Stop }
  catch { Write-Warning ("Nao foi possivel reiniciar wuauserv: " + $_.Exception.Message) }
}
try { ipconfig /flushdns | Out-Null } catch {}
Write-Output ("Arquivos temporarios removidos: " + $count)
Write-Output ("__NX_CLEAN_REMOVED__" + $count)
Write-Output ("__NX_CLEAN_LOCKED__" + $locked)
`
  const result = await runElevated(script, 300000)
  const lockedMatch = /__NX_CLEAN_LOCKED__(\d+)/.exec(result.stdout)
  const locked = lockedMatch ? Number(lockedMatch[1]) : 0
  if (locked > 0) {
    log('warn', 'debloat', `Limpeza concluida com ${locked} arquivo(s) bloqueado(s) — provavelmente em uso pelo Windows Update ou por outro processo.`)
  }
  return {
    ...result,
    stdout: result.stdout.split(/\r?\n/).filter((line) => !line.startsWith('__NX_')).join('\n').trim(),
    stderr: [result.stderr, locked > 0
      ? `Aviso: ${locked} arquivo(s) bloqueado(s) nao foram removidos (podem estar em uso pelo Windows Update).`
      : ''].filter(Boolean).join('\n')
  }
}
