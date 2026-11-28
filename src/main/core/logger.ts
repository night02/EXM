import { BrowserWindow } from 'electron'
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { LogEntry } from '../../../shared/types'
import { userDataDir } from './paths'

let window: BrowserWindow | null = null
let logFile = ''
let pendingLines: string[] = []
let flushTimer: NodeJS.Timeout | null = null

export function initLogger(): void {
  const dir = join(userDataDir(), 'logs')
  mkdirSync(dir, { recursive: true })
  logFile = join(dir, 'nexus.log')
}

export function bindLoggerWindow(win: BrowserWindow): void {
  window = win
}

export function logPath(): string {
  return logFile
}

/** Agrupa linhas em uma unica escrita para nao fazer uma syscall por log. */
export function flushLog(): void {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!pendingLines.length || !logFile) return
  const chunk = pendingLines.join('')
  pendingLines = []
  try {
    appendFileSync(logFile, chunk, 'utf8')
  } catch {
    /* pasta de log pode nao existir durante o bootstrap */
  }
}

export function log(level: LogEntry['level'], scope: string, message: string): void {
  const entry: LogEntry = {
    time: new Date().toISOString(),
    level,
    scope,
    message: String(message).trim()
  }
  pendingLines.push(`[${entry.time}] [${level.toUpperCase()}] [${scope}] ${entry.message}\n`)
  if (!flushTimer) flushTimer = setTimeout(flushLog, 200)
  if (window && !window.isDestroyed()) {
    window.webContents.send('log:line', entry)
  }
  if (level === 'error') console.error(`[${scope}] ${entry.message}`)
  else console.log(`[${scope}] ${entry.message}`)
}

export function readLog(limit = 300): LogEntry[] {
  flushLog()
  if (!existsSync(logFile)) return []
  const lines = readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean)
  return lines.slice(-limit).map((line) => {
    const m = /^\[([^\]]+)\] \[(\w+)\] \[([^\]]+)\] (.*)$/.exec(line)
    if (!m) return { time: '', level: 'info', scope: 'log', message: line }
    return {
      time: m[1],
      level: m[2].toLowerCase() as LogEntry['level'],
      scope: m[3],
      message: m[4]
    }
  })
}
