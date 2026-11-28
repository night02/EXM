import { app } from 'electron'
import { get as httpsGet } from 'node:https'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { IncomingMessage } from 'node:http'
import { log } from './logger'

const REPO = 'night02/EXM'
const BRANCH = 'main'
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`
const MANIFEST_URL = `${RAW_BASE}version.json`
const RELEASES_URL = `https://github.com/${REPO}/releases`
const USER_AGENT = 'Nexus Optimizer Update Checker'

export interface UpdateInfo {
  version: string
  assetName: string
  downloadUrl: string
  releaseUrl: string
  notes: string
}

/** Compara versões simples no formato X.Y.Z (ignora prefixo "v" e sufixos). */
export function isNewerVersion(current: string, latest: string): boolean {
  const parse = (raw: string): number[] => raw
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((part) => {
      const value = Number.parseInt(part, 10)
      return Number.isFinite(value) ? value : 0
    })

  const a = parse(current)
  const b = parse(latest)
  for (let i = 0; i < 3; i++) {
    if ((b[i] ?? 0) > (a[i] ?? 0)) return true
    if ((b[i] ?? 0) < (a[i] ?? 0)) return false
  }
  return false
}

interface HttpOptions {
  timeoutMs?: number
  maxRedirects?: number
}

/** GET HTTPS com redirect controlado e timeout, sem enviar dados da maquina. */
function httpsRequest(url: string, options: HttpOptions = {}): Promise<IncomingMessage> {
  const timeoutMs = options.timeoutMs ?? 10000
  const redirects = options.maxRedirects ?? 3

  return new Promise((resolve, reject) => {
    const request = httpsGet(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' },
      timeout: timeoutMs
    }, (response) => {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume()
        if (redirects <= 0) {
          reject(new Error('Muitos redirecionamentos.'))
          return
        }
        const next = new URL(response.headers.location, url).toString()
        httpsRequest(next, { ...options, maxRedirects: redirects - 1 }).then(resolve, reject)
        return
      }
      if (status !== 200) {
        response.resume()
        reject(new Error(`HTTP ${status}`))
        return
      }
      response.setTimeout(timeoutMs, () => response.destroy(new Error('Tempo limite ao ler a resposta.')))
      resolve(response)
    })
    request.on('timeout', () => request.destroy(new Error('Tempo limite na consulta.')))
    request.on('error', reject)
  })
}

async function httpsJson(url: string): Promise<Record<string, unknown>> {
  const response = await httpsRequest(url, { timeoutMs: 10000 })
  let raw = ''
  response.setEncoding('utf8')
  for await (const chunk of response) {
    raw += chunk
    if (raw.length > 2_000_000) throw new Error('Resposta muito grande.')
  }
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object') throw new Error('JSON invalido.')
  return parsed as Record<string, unknown>
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Record<string, unknown> =>
    !!item && typeof item === 'object'
  )
}

/** Ultima release publica do GitHub (se houver). */
async function readRelease(): Promise<UpdateInfo | null> {
  const release = await httpsJson(LATEST_URL)
  const tag = typeof release.tag_name === 'string' ? release.tag_name : ''
  const version = tag.replace(/^v/i, '')
  if (!version || !isNewerVersion(app.getVersion(), version)) return null

  const assets = asRecordArray(release.assets)
  const exe = assets.find((item) => typeof item.name === 'string' && /\.exe$/i.test(item.name))
  const setup = assets.find((item) => typeof item.name === 'string' && /setup.*\.exe$/i.test(item.name))
  const chosen = setup || exe

  return {
    version,
    assetName: typeof chosen?.name === 'string' ? chosen.name : '',
    downloadUrl: typeof chosen?.browser_download_url === 'string'
      ? chosen.browser_download_url
      : RELEASES_URL,
    releaseUrl: typeof release.html_url === 'string' ? release.html_url : RELEASES_URL,
    notes: typeof release.body === 'string' ? release.body.slice(0, 1200) : ''
  }
}

/** Manifest simples versionado no repositorio, util quando nao ha Release publicada. */
async function readManifest(): Promise<UpdateInfo | null> {
  const manifest = await httpsJson(MANIFEST_URL)
  const version = typeof manifest.version === 'string' ? manifest.version.replace(/^v/i, '') : ''
  if (!version || !isNewerVersion(app.getVersion(), version)) return null

  const setupPath = typeof manifest.setup === 'string' && manifest.setup.trim()
    ? manifest.setup.trim().replace(/^\/+/, '')
    : ''
  const downloadUrl = setupPath
    ? `${RAW_BASE}${setupPath.split('/').map(encodeURIComponent).join('/')}`
    : RELEASES_URL

  return {
    version,
    assetName: setupPath.split('/').pop() || '',
    downloadUrl,
    releaseUrl: `https://github.com/${REPO}`,
    notes: typeof manifest.notes === 'string' ? manifest.notes.slice(0, 1200) : ''
  }
}

/** Tenta novamente em caso de queda TLS comum em redes caseiras. */
async function retry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn()
    } catch (error) {
      last = error
      if (attempt < attempts) {
        log('warn', 'updates', `Tentativa ${attempt} falhou; repetindo: ${String(error)}`)
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
      }
    }
  }
  throw last
}

/** Consulta releases e, em seguida, o manifest versionado. Nada e enviado. */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    const info = await retry(() => readRelease(), 2)
    if (info) return info
  } catch (error) {
    log('warn', 'updates', `Falha ao consultar Releases: ${String(error)}`)
  }
  try {
    const info = await retry(() => readManifest(), 2)
    if (info) return info
  } catch (error) {
    log('warn', 'updates', `Falha ao consultar version.json: ${String(error)}`)
  }
  return null
}

/** Baixa o instalador para a pasta temporaria do Windows. */
export async function downloadUpdate(info: UpdateInfo): Promise<string> {
  const destination = join(app.getPath('temp'), `Nexus Optimizer Setup ${info.version}.exe`)
  await retry(async () => {
    const response = await httpsRequest(info.downloadUrl, { timeoutMs: 60000 })
    await pipeline(response, createWriteStream(destination))
  })
  log('success', 'updates', `Instalador baixado: ${destination}`)
  return destination
}

export function releasesPage(): string {
  return RELEASES_URL
}
