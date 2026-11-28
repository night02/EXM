import { exec, execSync } from 'node:child_process'
import { promisify } from 'node:util'
import type { ExecResult } from '../../../shared/types'

const execAsync = promisify(exec)

let cachedAdmin: boolean | null = null

/** Checagem unica no startup; o resultado fica em cache para nao repetir `net session`. */
export function isAdmin(): boolean {
  if (cachedAdmin !== null) return cachedAdmin
  if (process.platform !== 'win32') return (cachedAdmin = false)
  try {
    execSync('net session', { stdio: 'ignore', windowsHide: true, timeout: 3000 })
    cachedAdmin = true
  } catch {
    cachedAdmin = false
  }
  return cachedAdmin
}

function encodePowerShell(script: string): string {
  return Buffer.from(`$ErrorActionPreference='Stop';\n${script}`, 'utf16le').toString('base64')
}

function normalize(error: unknown): ExecResult {
  const e = error as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string; code?: number }
  return {
    success: false,
    stdout: e.stdout ? String(e.stdout) : '',
    stderr: e.stderr ? String(e.stderr) : e.message || String(error),
    code: e.code
  }
}

/** Executa PowerShell sem elevacao (pode escrever apenas no HKCU). */
export async function runPowerShell(script: string, timeout = 120000): Promise<ExecResult> {
  const cmd = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShell(script)}`
  try {
    const { stdout, stderr } = await execAsync(cmd, {
      windowsHide: true,
      timeout,
      maxBuffer: 16 * 1024 * 1024
    })
    return { success: true, stdout: String(stdout), stderr: String(stderr) }
  } catch (error) {
    return normalize(error)
  }
}

/** Executa PowerShell pedindo elevacao via UAC quando necessario. */
export async function runElevated(script: string, timeout = 180000): Promise<ExecResult> {
  if (isAdmin()) return runPowerShell(script, timeout)

  const sudo = require('sudo-prompt') as {
    exec: (command: string, options: { name: string }, callback: (error: Error | null, stdout?: string, stderr?: string) => void) => void
  }
  const cmd = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShell(script)}`

  return new Promise<ExecResult>((resolve) => {
    sudo.exec(cmd, { name: 'Nexus Optimizer' }, (error, stdout, stderr) => {
      if (error) {
        resolve({ success: false, stdout: stdout || '', stderr: stderr || error.message })
        return
      }
      resolve({ success: true, stdout: stdout || '', stderr: stderr || '' })
    })
  })
}
