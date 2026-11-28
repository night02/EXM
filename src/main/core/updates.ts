import { app } from 'electron'
import { get as httpsGet } from 'node:https'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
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
const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024
const JSON_CACHE_TTL_MS = 30 * 60 * 1000

interface CachedJson {
  etag?: string
  body: Record<string, unknown>
  at: number
}

/** Cache em memoria por sessao: evita consumir o rate limit da API a cada 10 minutos. */
const jsonCache = new Map<string, CachedJson>()

/** Unicos hosts autorizados a servir o instalador (incluindo redirects). */
const ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
  // Destino real dos assets de release (redirect de github.com).
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export interface UpdateInfo {
  version: string
  assetName: string
  /** Ausente quando a release nao tem instalador verificavel: downloadUpdate lanca erro. */
  downloadUrl?: string
  /** SHA256 em hex, sem o prefixo "sha256:". */
  digest?: string
  releaseUrl: string
  notes?: string
}

interface ParsedVersion {
  core: number[]
  pre: string[]
}

function parseVersion(raw: string): ParsedVersion {
  const clean = String(raw || '').trim().replace(/^v/i, '')
  const withoutBuild = clean.split('+')[0] || ''
  const dash = withoutBuild.indexOf('-')
  const coreText = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild
  const preText = dash >= 0 ? withoutBuild.slice(dash + 1) : ''
  const core = coreText.split('.').map((part) => {
    const value = Number.parseInt(part, 10)
    return Number.isFinite(value) ? value : 0
  })
  const pre = preText ? preText.split('.').filter(Boolean) : []
  return { core, pre }
}

/** Compara identificadores de pre-release: numericos < alfabeticos, semver simplificado. */
function comparePrerelease(current: string[], latest: string[]): number {
  if (!current.length || !latest.length) {
    if (current.length === latest.length) return 0
    return current.length ? 1 : -1
  }
  const total = Math.max(current.length, latest.length)
  for (let i = 0; i < total; i++) {
    const a = current[i]
    const b = latest[i]
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNum = /^\d+$/.test(a)
    const bNum = /^\d+$/.test(b)
    if (aNum && bNum) {
      const diff = Number(a) - Number(b)
      if (diff !== 0) return diff > 0 ? 1 : -1
    } else if (aNum) return -1
    else if (bNum) return 1
    else if (a !== b) return a > b ? 1 : -1
  }
  return 0
}

/** Compara todos os componentes numericos e trata pre-release explicitamente. */
export function isNewerVersion(current: string, latest: string): boolean {
  const a = parseVersion(current)
  const b = parseVersion(latest)
  const total = Math.max(a.core.length, b.core.length)
  for (let i = 0; i < total; i++) {
    const av = a.core[i] ?? 0
    const bv = b.core[i] ?? 0
    if (bv > av) return true
    if (bv < av) return false
  }
  // Core igual: "1.0.0" e mais novo que "1.0.0-beta.1".
  return comparePrerelease(a.pre, b.pre) < 0
}

interface HttpOptions {
  timeoutMs?: number
  maxRedirects?: number
  maxBytes?: number
  etag?: string
  allowNotModified?: boolean
}

function assertAllowedUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('URL de atualizacao invalida.')
  }
  if (url.protocol !== 'https:') throw new Error('A atualizacao exige HTTPS.')
  if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(`Host de download nao permitido: ${url.hostname}`)
  }
  return url
}

/** GET HTTPS com redirect validado, timeout e limite de tamanho. */
function httpsRequest(url: string, options: HttpOptions = {}): Promise<IncomingMessage | null> {
  const timeoutMs = options.timeoutMs ?? 10000
  const redirects = options.maxRedirects ?? 3
  const maxBytes = options.maxBytes ?? MAX_DOWNLOAD_BYTES

  return new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = assertAllowedUrl(url)
    } catch (error) {
      reject(error)
      return
    }

    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: 'application/vnd.github+json'
    }
    if (options.etag) headers['If-None-Match'] = options.etag

    const request = httpsGet(parsed.toString(), { headers, timeout: timeoutMs }, (response) => {
      const status = response.statusCode ?? 0
      if (status === 304 && options.allowNotModified) {
        response.resume()
        resolve(null)
        return
      }
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume()
        if (redirects <= 0) {
          reject(new Error('Muitos redirecionamentos.'))
          return
        }
        let next = ''
        try {
          next = assertAllowedUrl(new URL(response.headers.location, parsed).toString()).toString()
        } catch (error) {
          reject(error)
          return
        }
        httpsRequest(next, { ...options, maxRedirects: redirects - 1 }).then(resolve, reject)
        return
      }
      if (status !== 200) {
        response.resume()
        reject(new Error(`HTTP ${status}`))
        return
      }
      const length = Number(response.headers['content-length'])
      if (Number.isFinite(length) && length > maxBytes) {
        response.resume()
        reject(new Error('Arquivo excede o tamanho maximo permitido.'))
        return
      }
      response.setTimeout(timeoutMs, () => response.destroy(new Error('Tempo limite ao ler a resposta.')))
      resolve(response)
    })
    request.on('timeout', () => request.destroy(new Error('Tempo limite na consulta.')))
    request.on('error', reject)
  })
}

/** Usa ETag/304 quando possivel; devolve o corpo em cache quando nada mudou. */
async function httpsJsonCached(url: string): Promise<Record<string, unknown>> {
  const cached = jsonCache.get(url)
  const fresh = cached && Date.now() - cached.at < JSON_CACHE_TTL_MS ? cached : undefined
  const response = await httpsRequest(url, {
    timeoutMs: 10000,
    etag: fresh?.etag,
    allowNotModified: true
  })
  if (!response) {
    if (fresh) return fresh.body
    jsonCache.delete(url)
    throw new Error('304 sem corpo em cache.')
  }
  const body = await readJsonBody(response)
  jsonCache.set(url, {
    etag: response.headers.etag ?? fresh?.etag,
    body,
    at: Date.now()
  })
  return body
}

async function readJsonBody(response: IncomingMessage): Promise<Record<string, unknown>> {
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

/** Aceita "sha256:<hex>" (GitHub) e, por robustez, o mesmo digest em base64. */
function normalizeDigest(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const raw = value.trim().replace(/^sha256:/i, '')
  if (/^[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase()
  if (/^[A-Za-z0-9+/]{43}=$/.test(raw)) return Buffer.from(raw, 'base64').toString('hex')
  return undefined
}

function isExeUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false
  try {
    return assertAllowedUrl(value).pathname.toLowerCase().endsWith('.exe')
  } catch {
    return false
  }
}

/** "0.5.8" tambem casa com "0_5_8" ou "0-5-8" no nome do asset. */
function hasVersionInName(name: string, version: string): boolean {
  const clean = version.trim().replace(/^v/i, '')
  if (!clean) return false
  const body = clean.split('').map((char) => {
    if (char === '.') return '[._-]?'
    return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
  const pattern = new RegExp(`(?:^|[^0-9])v?${body}(?![0-9A-Za-z])`, 'i')
  return pattern.test(name)
}

/** Escolhe o instalador da versao da tag, nunca um .exe aleatorio da release. */
function selectReleaseAsset(assets: unknown, version: string): {
  assetName: string
  downloadUrl: string
  digest: string
} | null {
  const chosen = asRecordArray(assets).find((item) => {
    const name = typeof item.name === 'string' ? item.name : ''
    return /setup.*\.exe$/i.test(name)
      && hasVersionInName(name, version)
      && isExeUrl(item.browser_download_url)
      && !!normalizeDigest(item.digest)
  })
  if (!chosen) return null
  return {
    assetName: chosen.name as string,
    downloadUrl: chosen.browser_download_url as string,
    digest: normalizeDigest(chosen.digest)!
  }
}

/** Ultima release publica do GitHub (se houver). */
async function readRelease(): Promise<UpdateInfo | null> {
  const release = await httpsJsonCached(LATEST_URL)
  const tag = typeof release.tag_name === 'string' ? release.tag_name : ''
  const version = tag.replace(/^v/i, '').trim()
  if (!version || !isNewerVersion(app.getVersion(), version)) return null

  const releaseUrl = typeof release.html_url === 'string' ? release.html_url : RELEASES_URL
  const notes = typeof release.body === 'string' ? release.body.slice(0, 1200) : undefined
  const asset = selectReleaseAsset(release.assets, version)
  if (!asset) {
    // Sem asset com versao e digest conferidos: sem URL de download.
    return { version, assetName: '', releaseUrl, notes }
  }

  return {
    version,
    assetName: asset.assetName,
    downloadUrl: asset.downloadUrl,
    digest: asset.digest,
    releaseUrl,
    notes
  }
}

/** Manifest versionado no repositorio, usado APENAS se a API de releases falhar. */
async function readManifest(): Promise<UpdateInfo | null> {
  const manifest = await httpsJsonCached(MANIFEST_URL)
  const version = typeof manifest.version === 'string'
    ? manifest.version.replace(/^v/i, '').trim()
    : ''
  if (!version || !isNewerVersion(app.getVersion(), version)) return null

  // O manifesto nao traz digest: nunca autoriza auto-instalacao.
  return {
    version,
    assetName: '',
    releaseUrl: RELEASES_URL,
    notes: typeof manifest.notes === 'string' ? manifest.notes.slice(0, 1200) : undefined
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

/** Consulta releases; so consulta o manifesto quando a API falha (erro/404). */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    return await retry(() => readRelease(), 2)
  } catch (error) {
    log('warn', 'updates', `Falha ao consultar Releases: ${String(error)}`)
  }
  try {
    return await retry(() => readManifest(), 2)
  } catch (error) {
    log('warn', 'updates', `Falha ao consultar version.json: ${String(error)}`)
  }
  return null
}

/** Baixa uma tentativa para arquivo temporario, limitando tamanho e calculando o hash. */
async function downloadOnce(url: string, tempPath: string): Promise<string> {
  const hash = createHash('sha256')
  let total = 0
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length
      if (total > MAX_DOWNLOAD_BYTES) {
        callback(new Error('Instalador excede o limite de 150 MB.'))
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    }
  })

  try {
    const response = await httpsRequest(url, {
      timeoutMs: 60000,
      maxBytes: MAX_DOWNLOAD_BYTES
    })
    if (!response) throw new Error('Resposta vazia ao baixar o instalador.')
    await pipeline(response, limiter, createWriteStream(tempPath))
    return hash.digest('hex')
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

/** Valida cabecalho MZ e assinatura PE antes de aceitar o arquivo. */
async function validatePeHeader(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (info.size < 0x40 + 24) throw new Error('Instalador invalido: arquivo muito pequeno.')
    const header = Buffer.alloc(0x40)
    const read = await handle.read(header, 0, header.length, 0)
    if (read.bytesRead < header.length || header.readUInt16LE(0) !== 0x5a4d) {
      throw new Error('Instalador invalido: cabecalho MZ ausente.')
    }
    const peOffset = header.readUInt32LE(0x3c)
    if (peOffset < 0x40 || peOffset > info.size - 24) {
      throw new Error('Instalador invalido: offset PE invalido.')
    }
    const signature = Buffer.alloc(4)
    const peRead = await handle.read(signature, 0, 4, peOffset)
    if (peRead.bytesRead < 4 || signature.toString('binary') !== 'PE\0\0') {
      throw new Error('Instalador invalido: assinatura PE ausente.')
    }
  } finally {
    await handle.close()
  }
}

/** Baixa, valida SHA256 e PE, e so entao renomeia para o caminho final. */
export async function downloadUpdate(info: UpdateInfo): Promise<string> {
  const url = info.downloadUrl
  const expected = normalizeDigest(info.digest)
  if (!url || !isExeUrl(url) || !expected) {
    throw new Error('Release sem instalador verificado (digest SHA256 ausente). Abra a pagina de releases.')
  }
  assertAllowedUrl(url)

  const safeVersion = info.version.replace(/[^0-9A-Za-z.-]/g, '_')
  const destination = join(app.getPath('temp'), `Nexus Optimizer Setup ${safeVersion}.exe`)
  const tempPath = `${destination}.${process.pid}.${Date.now()}.part`

  const actual = await retry(() => downloadOnce(url, tempPath), 2)
  if (actual !== expected) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw new Error('SHA256 do instalador nao confere com a release; download descartado.')
  }

  try {
    await validatePeHeader(tempPath)
    await rm(destination, { force: true }).catch(() => {})
    await rename(tempPath, destination)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }

  log('success', 'updates', `Instalador verificado: ${destination}`)
  return destination
}

export function releasesPage(): string {
  return RELEASES_URL
}

/** Superficie minima para testes unitarios; nao usar em codigo de producao. */
export const __testing = {
  assertAllowedUrl,
  normalizeDigest,
  hasVersionInName,
  selectReleaseAsset,
  httpsRequest,
  httpsJsonCached,
  clearJsonCache: () => jsonCache.clear()
}
