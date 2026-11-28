import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { dataDir } from './paths'

function fileFor(name: string): string {
  return join(dataDir(), `${name}.json`)
}

interface PendingWrite {
  task: () => void
}

interface WriteQueue {
  active: boolean
  pending: PendingWrite[]
  errors: unknown[]
}

const writeQueues = new Map<string, WriteQueue>()

/**
 * Mutex sincrono por chave. A API publica continua sincrona: a escrita que detem
 * o lock roda imediatamente e as demais (por exemplo, chamadas reentrantes) sao
 * drenadas em FIFO antes de liberar a chave. Nenhuma leitura ve arquivo pela metade
 * porque o commit usa renameSync atomico.
 */
function withWriteLock(name: string, task: () => void): void {
  const queue: WriteQueue = writeQueues.get(name) ?? { active: false, pending: [], errors: [] }
  writeQueues.set(name, queue)

  if (queue.active) {
    queue.pending.push({ task })
    return
  }

  queue.active = true
  try {
    task()
    while (queue.pending.length) {
      const next = queue.pending.shift()!
      try {
        next.task()
      } catch (error) {
        queue.errors.push(error)
      }
    }
  } finally {
    queue.active = false
    if (!queue.pending.length) writeQueues.delete(name)
  }

  if (queue.errors.length) {
    const first = queue.errors[0]
    queue.errors.length = 0
    throw first
  }
}

export function readJson<T>(name: string, fallback: T): T {
  const file = fileFor(name)
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function writeJson<T>(name: string, value: T): void {
  withWriteLock(name, () => {
    const file = fileFor(name)
    const dir = dirname(file)
    mkdirSync(dir, { recursive: true })
    const temp = join(dir, `.${basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      // Nunca sobrescreve o destino diretamente: o rename e atomico no Windows.
      writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8')
      renameSync(temp, file)
    } catch (error) {
      try {
        rmSync(temp, { force: true })
      } catch {
        // Nada mais a fazer: o arquivo temporario pode ja ter sido removido.
      }
      throw error
    }
  })
}
