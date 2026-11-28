const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const ts = require('typescript')

const projectRoot = path.resolve(__dirname, '..')
const sourceFile = path.join(projectRoot, 'src', 'main', 'core', 'updates.ts')
const compiledFile = path.join(os.tmpdir(), `nx-updates-under-test-${process.pid}.cjs`)
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-update-tests-'))

const compiled = ts.transpileModule(fs.readFileSync(sourceFile, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true
  }
}).outputText
fs.writeFileSync(compiledFile, compiled, 'utf8')

const requests = []
let responder = () => { throw new Error('Responder de teste nao definido.') }

class FakeResponse {
  constructor({ statusCode = 200, headers = {}, body = '' } = {}) {
    this.statusCode = statusCode
    this.headers = headers
    this.body = body
  }

  setEncoding() { return this }
  resume() { return this }
  setTimeout() { return this }
  destroy() { return this }

  async *[Symbol.asyncIterator]() {
    if (this.body) yield Buffer.from(this.body)
  }
}

const fakeHttps = {
  get(url, options, callback) {
    requests.push({ url, options })
    const response = responder(url, options, requests.length)
    const request = new EventEmitter()
    request.destroy = () => {}
    queueMicrotask(() => callback(response))
    return request
  }
}

const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'node:https') return fakeHttps
  if (request === 'electron') {
    return { app: { getVersion: () => '0.5.10', getPath: () => tempDir } }
  }
  if (request === './logger') return { log: () => {} }
  return originalLoad.call(this, request, parent, isMain)
}

const updates = require(compiledFile)

beforeEach(() => {
  requests.length = 0
  responder = () => { throw new Error('Responder de teste nao definido.') }
  updates.__testing.clearJsonCache()
})

test('isNewerVersion compara todos os componentes e pre-release', () => {
  const newer = updates.isNewerVersion
  assert.equal(newer('0.5.9', '0.5.10'), true)
  assert.equal(newer('0.5.10', '0.5.9'), false)
  assert.equal(newer('1.2', '1.2.0'), false)
  assert.equal(newer('1.0.0', '1.0.0-beta.2'), true)
  assert.equal(newer('1.0.0-beta.2', '1.0.0-beta.10'), true)
  assert.equal(newer('1.0.0-beta.2', '1.0.0'), false)
  assert.equal(newer('1.0.0+build.1', '1.0.1'), true)
})

test('normalizeDigest aceita hex do GitHub e base64, rejeita lixo', () => {
  const normalize = updates.__testing.normalizeDigest
  const hex = 'a'.repeat(64)
  assert.equal(normalize(`sha256:${hex.toUpperCase()}`), hex)
  assert.equal(normalize(hex), hex)
  assert.equal(normalize('not-a-digest'), undefined)
  assert.equal(normalize(null), undefined)
})

test('selectReleaseAsset ignora versao errada, HTML e asset sem digest', () => {
  const digest = `sha256:${'b'.repeat(64)}`
  const good = {
    name: 'Nexus.Optimizer.Setup.0.5.9.exe',
    browser_download_url: 'https://github.com/night02/EXM/releases/download/v0.5.9/Nexus.Optimizer.Setup.0.5.9.exe',
    digest
  }
  const old = { ...good, name: 'Nexus.Optimizer.Setup.0.5.8.exe' }
  const html = { ...good, name: 'notes.html', browser_download_url: 'https://github.com/night02/EXM/releases/download/v0.5.9/notes.html' }
  const noDigest = { ...good, digest: null }

  const selected = updates.__testing.selectReleaseAsset([old, html, noDigest, good], '0.5.9')
  assert.equal(selected.assetName, good.name)
  assert.equal(selected.digest, 'b'.repeat(64))
  assert.equal(updates.__testing.selectReleaseAsset([old, html, noDigest], '0.5.9'), null)
})

test('hasVersionInName tolera separadores sem casar versoes parciais', () => {
  const has = updates.__testing.hasVersionInName
  assert.equal(has('Nexus.Optimizer.Setup.0.5.9.exe', '0.5.9'), true)
  assert.equal(has('Nexus.Optimizer.Setup.0_5_9.exe', '0.5.9'), true)
  assert.equal(has('Nexus.Optimizer.Setup.0-5-9.exe', '0.5.9'), true)
  assert.equal(has('Nexus.Optimizer.Setup.0.5.90.exe', '0.5.9'), false)
})

test('assertAllowedUrl aceita o host real dos assets e bloqueia HTTP/hostes externos', () => {
  const checkUrl = updates.__testing.assertAllowedUrl
  assert.doesNotThrow(() => checkUrl('https://release-assets.githubusercontent.com/setup.exe'))
  assert.doesNotThrow(() => checkUrl('https://github.com/night02/EXM/releases/latest'))
  assert.throws(() => checkUrl('http://github.com/setup.exe'), /HTTPS/)
  assert.throws(() => checkUrl('https://evil.example/setup.exe'), /Host de download nao permitido/)
})

test('httpsRequest segue redirect para release-assets.githubusercontent.com', async () => {
  responder = (url, options, index) => index === 1
    ? new FakeResponse({ statusCode: 302, headers: { location: 'https://release-assets.githubusercontent.com/setup.exe' } })
    : new FakeResponse({ statusCode: 200, headers: {}, body: 'ok' })

  const response = await updates.__testing.httpsRequest('https://api.github.com/repos/night02/EXM/releases/latest')
  assert.equal(response.statusCode, 200)
  assert.equal(requests.length, 2)
  assert.match(requests[1].url, /^https:\/\/release-assets\.githubusercontent\.com\//)
})

test('httpsRequest rejeita redirect para host nao permitido', async () => {
  responder = (url, options, index) => index === 1
    ? new FakeResponse({ statusCode: 302, headers: { location: 'https://evil.example/setup.exe' } })
    : new FakeResponse({ statusCode: 200 })

  await assert.rejects(
    () => updates.__testing.httpsRequest('https://api.github.com/repos/night02/EXM/releases/latest'),
    /Host de download nao permitido/
  )
  assert.equal(requests.length, 1)
})

test('httpsJsonCached reusa o corpo em 304 e envia If-None-Match', async () => {
  const url = 'https://api.github.com/repos/night02/EXM/releases/latest'
  const body = { tag_name: 'v0.5.10', assets: [] }
  responder = (requested, options, index) => index === 1
    ? new FakeResponse({ statusCode: 200, headers: { etag: '"rev-10"' }, body: JSON.stringify(body) })
    : new FakeResponse({ statusCode: 304, headers: { etag: '"rev-10"' } })

  const first = await updates.__testing.httpsJsonCached(url)
  const second = await updates.__testing.httpsJsonCached(url)

  assert.deepEqual(first, body)
  assert.deepEqual(second, body)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].options.headers['If-None-Match'], undefined)
  assert.equal(requests[1].options.headers['If-None-Match'], '"rev-10"')
})
