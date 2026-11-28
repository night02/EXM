import { app } from 'electron'
import { spawn } from 'node:child_process'
import { dirname } from 'node:path'
import { log, logPath } from './logger'

const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`

/**
 * Aplica o instalador baixado com o app fechado e relanca o executavel.
 * O script rota fora do Electron porque um .exe em uso nao pode ser substituido.
 */
export function applyUpdateAndRestart(installerPath: string, version: string): void {
  if (!app.isPackaged) return

  const exePath = app.getPath('exe')
  const targetDir = dirname(exePath)
  const script = `
$installer = ${psQuote(installerPath)}
$targetDir = ${psQuote(targetDir)}
$exePath = ${psQuote(exePath)}
$version = ${psQuote(version)}
$logFile = ${psQuote(logPath())}

function Write-Step([string]$Message) {
  $line = '[{0}] [INFO] [updater] {1}' -f (Get-Date -Format o), $Message
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
}

Write-Step "Atualizador iniciado para a versao $version"
$deadline = (Get-Date).AddSeconds(60)
do {
  $running = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
    try { $path = $_.Path } catch { $path = $null }
    if ($path -and $path.StartsWith($targetDir, [StringComparison]::OrdinalIgnoreCase)) { $_ }
  })
  if ($running.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $deadline)

if ($running.Count -gt 0) {
  Write-Step "Encerrando $($running.Count) processo(s) residual(is)."
  $running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

$installed = $false
try {
  Write-Step "Instalando $version em $targetDir."
  $process = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$targetDir") -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw ("Instalador retornou " + $process.ExitCode) }
  $installed = $true
  Write-Step "Instalacao concluida."
  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
} catch {
  Write-Step ("Falha na instalacao: " + $_.Exception.Message)
}

if (Test-Path -LiteralPath $exePath) {
  Start-Process -FilePath $exePath -WorkingDirectory $targetDir
  Write-Step "Aplicativo relancado."
} else {
  Write-Step "Nao foi possivel relancar: executavel nao encontrado."
}
`

  const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, 'utf16le').toString('base64')
  log('info', 'updates', `Aplicando versão ${version} em segundo plano; o app será reiniciado.`)
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded
  ], { detached: true, stdio: 'ignore', windowsHide: true })
  child.once('error', (error) => log('error', 'updates', `Falha ao iniciar o atualizador: ${String(error)}`))
  child.unref()
}
