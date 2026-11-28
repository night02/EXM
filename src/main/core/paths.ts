import { app } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * electron-builder (target portable) extrai o app para uma pasta temporaria.
 * PORTABLE_EXECUTABLE_DIR aponta para a pasta do .exe original.
 */
function externalDir(): string {
  return process.env['PORTABLE_EXECUTABLE_DIR'] || dirname(app.getPath('exe'))
}

/** Modo portatil: arquivo portable-mode.json vazio ao lado do executavel. */
export function isPortable(): boolean {
  return !!process.env['PORTABLE_EXECUTABLE_DIR'] ||
    existsSync(join(externalDir(), 'portable-mode.json')) ||
    existsSync(join(dirname(app.getPath('exe')), 'portable-mode.json'))
}

/** Pasta onde ficam dados, backups e logs. */
export function userDataDir(): string {
  return isPortable() ? join(externalDir(), 'Nexus Optimizer Data') : app.getPath('userData')
}

export function dataDir(): string {
  return join(userDataDir(), 'data')
}
