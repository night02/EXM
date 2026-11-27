import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataDir } from './paths'

function fileFor(name: string): string {
  return join(dataDir(), `${name}.json`)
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
  const file = fileFor(name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}
