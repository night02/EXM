import { app } from 'electron'
import { spawn, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { log, logPath } from './logger'

const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`

/**
 * Aplica o instalador baixado com o app fechado e relanca o executavel.
 * Uma tarefa unica do Agendador de Tarefas eh usada porque processos filhos
 * normais sao encerrados quando o Electron fecha.
 */
export function applyUpdateAndRestart(installerPath: string, version: string): void {
  if (!app.isPackaged) return

  const exePath = app.getPath('exe')
  const targetDir = dirname(exePath)
  const scriptPath = join(app.getPath('temp'), 'Nexus Optimizer Updater.ps1')
  const taskName = `Nexus Optimizer Update ${version.replace(/[^0-9A-Za-z.]/g, '')} ${Date.now()}`

  const script = `
$taskName = ${psQuote(taskName)}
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

try {
  Write-Step "Instalando $version em $targetDir."
  $process = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$targetDir") -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw ("Instalador retornou " + $process.ExitCode) }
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

& schtasks.exe /Delete /TN $taskName /F 2>$null | Out-Null
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`

  writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8')

  const taskCommand = `"powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${scriptPath}"`
  const create = spawnSync('schtasks.exe', [
    '/Create', '/TN', taskName, '/TR', taskCommand,
    '/SC', 'ONCE', '/SD', '01/01/2030', '/ST', '00:00', '/F'
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000 })

  if (create.status !== 0) {
    log('warn', 'updates', `Agendador indisponível; usando processo destacado: ${create.stderr?.trim() || create.error || ''}`)
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath
    ], { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', (error) => log('error', 'updates', `Falha ao iniciar o atualizador: ${String(error)}`))
    child.unref()
    return
  }

  const run = spawnSync('schtasks.exe', ['/Run', '/TN', taskName], {
    encoding: 'utf8', windowsHide: true, timeout: 15000
  })
  if (run.status !== 0) {
    log('error', 'updates', `Falha ao disparar o atualizador: ${run.stderr?.trim() || run.error || ''}`)
    return
  }

  log('info', 'updates', `Aplicando versão ${version} em segundo plano; o app será reiniciado.`)
}
