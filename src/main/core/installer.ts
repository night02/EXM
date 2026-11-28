import { app } from 'electron'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { log, logPath } from './logger'
import { dataDir, userDataDir } from './paths'

const TASK_PREFIX = 'Nexus Optimizer Update '
const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`

/** Contrato lido pelo main no startup via readJson('update-result', ...). */
export interface UpdateResult {
  ok: boolean
  version: string
  error?: string
  at: string
}

/** Caminho principal, na raiz do diretorio de dados do usuario. */
export function updateResultPath(): string {
  return join(userDataDir(), 'update-result.json')
}

/** Espelho no diretorio usado por readJson() (store.ts -> dataDir()). */
export function updateResultStorePath(): string {
  return join(dataDir(), 'update-result.json')
}

function resultFiles(): string[] {
  return [updateResultPath(), updateResultStorePath()]
}

/** Escreve o resultado em ambos os caminhos para atender leitura direta e readJson. */
export function writeUpdateResult(result: UpdateResult): void {
  const payload = JSON.stringify(result)
  for (const file of resultFiles()) {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, payload, 'utf8')
    } catch (error) {
      log('warn', 'updates', `Falha ao registrar resultado da atualizacao em ${file}: ${String(error)}`)
    }
  }
}

export function readUpdateResult(): UpdateResult | null {
  for (const file of resultFiles()) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && typeof (parsed as UpdateResult).ok === 'boolean') {
        return parsed as UpdateResult
      }
    } catch {
      /* arquivo ausente ou invalido */
    }
  }
  return null
}

/** Remove tarefas orphanadas de atualizacoes anteriores. */
function cleanupOrphanTasks(): void {
  const query = spawnSync('schtasks.exe', ['/Query', '/FO', 'CSV', '/NH'], {
    encoding: 'utf8', windowsHide: true, timeout: 15000
  })
  if (query.status !== 0 || !query.stdout) return
  const names = query.stdout.split(/\r?\n/).map((line) => {
    const match = /^"((?:[^"]|"")*)"/.exec(line.trim())
    return match ? match[1].replace(/""/g, '"') : ''
  })
  for (const name of names) {
    if (!name.startsWith(TASK_PREFIX)) continue
    spawnSync('schtasks.exe', ['/Delete', '/TN', name, '/F'], {
      encoding: 'utf8', windowsHide: true, timeout: 15000
    })
  }
}

/** Agenda a tarefa para daqui a alguns minutos, no formato de locale do Windows. */
function scheduleWhen(): { sd: string; st: string } {
  const date = new Date(Date.now() + 2 * 60 * 1000)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase()
  const dayFirst = /^(pt|en-gb|fr|de|es|it|nl)/.test(locale)
  const sd = dayFirst
    ? `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`
    : `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`
  return { sd, st: `${pad(date.getHours())}:${pad(date.getMinutes())}` }
}

async function startDetached(scriptPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath
    ], { detached: true, stdio: 'ignore', windowsHide: true })
    let settled = false
    const finish = (ok: boolean, error?: unknown): void => {
      if (settled) return
      settled = true
      if (!ok) log('error', 'updates', `Falha ao iniciar o atualizador: ${String(error)}`)
      resolve(ok)
    }
    child.once('spawn', () => finish(true))
    child.once('error', (error) => finish(false, error))
    child.unref()
  })
}

/**
 * Aplica o instalador baixado com o app fechado e relanca o executavel.
 * Retorna true somente se o agendador/atualizador foi disparado com sucesso.
 */
export async function applyUpdateAndRestart(installerPath: string, version: string): Promise<boolean> {
  if (!app.isPackaged) return false

  const fail = (message: string): false => {
    log('error', 'updates', message)
    writeUpdateResult({ ok: false, version, error: message, at: new Date().toISOString() })
    return false
  }

  if (process.platform !== 'win32') return fail('Atualizador automatico disponivel apenas no Windows.')

  if (!installerPath || !existsSync(installerPath)) {
    return fail('Instalador nao encontrado; atualizacao abortada.')
  }

  const exePath = app.getPath('exe')
  const targetDir = dirname(exePath)
  const scriptPath = join(app.getPath('temp'), 'Nexus Optimizer Updater.ps1')
  const statusFile = updateResultPath()
  const statusMirror = updateResultStorePath()
  for (const file of [statusFile, statusMirror]) mkdirSync(dirname(file), { recursive: true })

  const taskName = `${TASK_PREFIX}${version.replace(/[^0-9A-Za-z.]/g, '')} ${Date.now()}`
  const { sd, st } = scheduleWhen()

  try {
    cleanupOrphanTasks()
  } catch (error) {
    log('warn', 'updates', `Falha ao limpar tarefas orfas: ${String(error)}`)
  }

  const script = `
$taskName = ${psQuote(taskName)}
$installer = ${psQuote(installerPath)}
$targetDir = ${psQuote(targetDir)}
$exePath = ${psQuote(exePath)}
$version = ${psQuote(version)}
$logFile = ${psQuote(logPath())}
$statusFile = ${psQuote(statusFile)}
$statusMirror = ${psQuote(statusMirror)}

function Write-Step([string]$Message) {
  $line = '[{0}] [INFO] [updater] {1}' -f (Get-Date -Format o), $Message
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
}

function Write-Result([bool]$Ok, [string]$ErrorMessage) {
  $result = [ordered]@{ ok = $Ok; version = $version; at = (Get-Date -Format o) }
  if (-not $Ok -and $ErrorMessage) { $result['error'] = $ErrorMessage }
  $json = $result | ConvertTo-Json -Compress
  $encoding = [System.Text.UTF8Encoding]::new($false)
  foreach ($file in @($statusFile, $statusMirror)) {
    try { [System.IO.File]::WriteAllText($file, $json, $encoding) } catch { }
  }
}

Write-Step "Atualizador iniciado para a versao $version"
Remove-Item -LiteralPath $statusFile -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $statusMirror -Force -ErrorAction SilentlyContinue
$targetDirFull = [System.IO.Path]::GetFullPath($targetDir)

try {
  $deadline = (Get-Date).AddSeconds(60)
  do {
    $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      try {
        if ($_.ProcessName -notlike 'Nexus Optimizer*') { return $false }
        $path = $_.Path
        if (-not $path) { return $false }
        $full = [System.IO.Path]::GetFullPath($path)
        return $full.StartsWith(
          $targetDirFull + [System.IO.Path]::DirectorySeparatorChar,
          [System.StringComparison]::OrdinalIgnoreCase
        )
      } catch { return $false }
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
    $message = $_.Exception.Message
    Write-Step ("Falha na instalacao: " + $message)
    Write-Result $false $message
    return
  }

  if (Test-Path -LiteralPath $exePath) {
    Start-Process -FilePath $exePath -WorkingDirectory $targetDir
    Write-Step "Aplicativo relancado."
    Write-Result $true ''
  } else {
    $message = "Nao foi possivel relancar: executavel nao encontrado."
    Write-Step $message
    Write-Result $false $message
  }
} finally {
  & schtasks.exe /Delete /TN $taskName /F 2>$null | Out-Null
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
`

  try {
    writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8')
  } catch (error) {
    return fail(`Falha ao escrever o script do atualizador: ${String(error)}`)
  }

  const taskCommand = `"powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${scriptPath}"`
  try {
    const create = spawnSync('schtasks.exe', [
      '/Create', '/TN', taskName, '/TR', taskCommand,
      '/SC', 'ONCE', '/SD', sd, '/ST', st, '/F'
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000 })

    if (create.status === 0) {
      const run = spawnSync('schtasks.exe', ['/Run', '/TN', taskName], {
        encoding: 'utf8', windowsHide: true, timeout: 15000
      })
      if (run.status !== 0) {
        spawnSync('schtasks.exe', ['/Delete', '/TN', taskName, '/F'], {
          encoding: 'utf8', windowsHide: true, timeout: 15000
        })
        return fail(`Falha ao disparar o atualizador: ${run.stderr?.trim() || run.error || ''}`)
      }
    } else {
      log('warn', 'updates', `Agendador indisponivel; usando processo destacado: ${create.stderr?.trim() || create.error || ''}`)
      spawnSync('schtasks.exe', ['/Delete', '/TN', taskName, '/F'], {
        encoding: 'utf8', windowsHide: true, timeout: 15000
      })
      if (!await startDetached(scriptPath)) {
        return fail('Falha ao iniciar o atualizador em processo destacado.')
      }
    }
  } catch (error) {
    return fail(`Falha ao agendar o atualizador: ${String(error)}`)
  }

  log('info', 'updates', `Aplicando versao ${version} em segundo plano; o app sera reiniciado.`)
  return true
}
