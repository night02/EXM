const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const projectRoot = path.resolve(__dirname, '..')
const sourceFile = path.join(projectRoot, 'src', 'main', 'core', 'tweaks.ts')
const compiledFile = path.join(os.tmpdir(), `nx-tweaks-under-test-${process.pid}.cjs`)

const compiled = ts.transpileModule(fs.readFileSync(sourceFile, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true
  }
}).outputText
fs.writeFileSync(compiledFile, compiled, 'utf8')

const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === './tweaks-extra') return { EXTRA_TWEAKS: [] }
  if (request === './tweaks-equivalents') return { EQUIVALENT_TWEAKS: [] }
  return originalLoad.call(this, request, parent, isMain)
}

const { TWEAKS } = require(compiledFile)
const byId = (id) => TWEAKS.find((tweak) => tweak.id === id)

test('todos os tweaks tem id, apply, revert e check', () => {
  assert.ok(TWEAKS.length > 0)
  for (const tweak of TWEAKS) {
    assert.ok(tweak.id, 'tweak sem id')
    assert.ok(tweak.name, `tweak ${tweak.id} sem nome`)
    assert.ok(Array.isArray(tweak.apply) && tweak.apply.length > 0, `tweak ${tweak.id} sem apply`)
    assert.ok(Array.isArray(tweak.revert) && tweak.revert.length > 0, `tweak ${tweak.id} sem revert`)
    assert.equal(typeof tweak.check, 'string', `tweak ${tweak.id} sem check`)
  }
  assert.equal(new Set(TWEAKS.map((tweak) => tweak.id)).size, TWEAKS.length, 'ids duplicados')
})

test('net-lso verifica todas as placas ativas sem depender de texto localizado', () => {
  const lso = byId('net-lso')
  assert.ok(lso)
  assert.match(lso.check, /Get-NetAdapterLso/)
  assert.match(lso.check, /IPv4Enabled/)
  assert.match(lso.check, /IPv6Enabled/)
  assert.match(lso.check, /Status -eq 'Up'/)
  assert.doesNotMatch(lso.check, /DisplayValue/)
  assert.doesNotMatch(lso.check, /Large Send Offload/)
})

test('check de registro usa igualdade exata, nao substring', () => {
  const animations = byId('visual-animations')
  assert.ok(animations)
  assert.match(animations.check, /-ceq/)
  assert.match(animations.check, /\[regex\]::Escape/)
  assert.doesNotMatch(animations.check, /-match \$raw/)
})
