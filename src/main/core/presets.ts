import { randomUUID } from 'node:crypto'
import type {
  Preset,
  PresetBundle,
  TweakDefinition,
  TweakHistoryEntry,
  TweakState
} from '../../../shared/types'
import { readJson, writeJson } from './store'
import { TWEAKS } from './tweaks'
import { log } from './logger'
import { runElevated, runPowerShell } from './executor'

const PRESETS_KEY = 'presets'
const FAVORITES_KEY = 'preset-favorites'
const HISTORY_KEY = 'tweak-history'
const STATES_KEY = 'tweak-states'

const MAX_TEXT = 200
const MAX_ID = 120
const MAX_TWEAKS = 500
const MAX_PRESETS = 200
const MAX_HISTORY = 60

const VALID_IDS = new Set(TWEAKS.map((tweak) => tweak.id))
const BY_ID = new Map<string, TweakDefinition>(
  TWEAKS.map((tweak) => [tweak.id, tweak] as [string, TweakDefinition])
)

interface BuiltinSeed {
  id: string
  name: string
  description: string
  tweakIds: string[]
}

// Todos os IDs abaixo existem em tweaks.ts ou tweaks-extra.ts.
const BUILTINS: BuiltinSeed[] = [
  {
    id: 'builtin-performance',
    name: 'Desempenho',
    description: 'Prioriza desempenho: plano alto, efeitos visuais reduzidos, Game DVR e notificações limitadas, HAGS e mouse sem aceleração.',
    tweakIds: [
      'power-high-plan',
      'perf-visual-fx',
      'perf-game-dvr',
      'game-mode-global',
      'game-hags',
      'game-mouse-acceleration',
      'perf-background-apps',
      'game-foreground-lock',
      'visual-taskbar-animations',
      'visual-listview-alpha',
      'visual-aero-peek',
      'disk-trim',
      'disk-ntfs-last-access'
    ]
  },
  {
    id: 'builtin-privacy',
    name: 'Privacidade',
    description: 'Reduz a coleta de dados: telemetria, DiagTrack, CEIP, câmera, microfone, localização, área de transferência, busca e rastreamento de apps.',
    tweakIds: [
      'privacy-telemetry',
      'svc-diagtrack',
      'svc-wer',
      'privacy-ceip',
      'privacy-edge-telemetry',
      'privacy-location',
      'svc-geolocation',
      'privacy-camera',
      'svc-camera-frame',
      'privacy-microphone',
      'privacy-clipboard-cloud',
      'privacy-cortana',
      'privacy-start-tracking',
      'privacy-app-launch-tracking',
      'privacy-ad-id',
      'privacy-feedback',
      'system-recent-files'
    ]
  },
  {
    id: 'builtin-gaming',
    name: 'Jogos',
    description: 'Menos interrupções ao jogar: Game Bar, Game DVR, notificações, foco imediato, serviços da Xbox e mouse sem aceleração.',
    tweakIds: [
      'perf-game-bar',
      'perf-game-dvr',
      'game-mode-global',
      'game-toast-notifications',
      'game-foreground-lock',
      'service-xbox-gamebar',
      'svc-xbox-monitor',
      'svc-gaming-services',
      'game-mouse-acceleration',
      'game-hags',
      'perf-background-apps'
    ]
  },
  {
    id: 'builtin-balanced',
    name: 'Equilibrado',
    description: 'Poucos ajustes leves: mantém animações, transparência, extensões e segundos no relógio, sem alterar energia ou segurança.',
    tweakIds: [
      'visual-animations',
      'visual-transparency',
      'visual-file-extensions',
      'visual-tooltips',
      'taskbar-clock-seconds'
    ]
  },
  {
    id: 'builtin-minimal',
    name: 'Mínimo',
    description: 'Apenas o essencial do Explorador: arquivos ocultos, extensões de arquivo, segundos no relógio e dicas de ferramentas.',
    tweakIds: [
      'explorer-hidden-files',
      'visual-file-extensions',
      'taskbar-clock-seconds',
      'visual-tooltips'
    ]
  }
]

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
}

/** Mantém apenas ajustes que existem de fato, sem duplicatas. */
function validIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of value) {
    if (typeof id !== 'string' || !VALID_IDS.has(id) || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length >= MAX_TWEAKS) break
  }
  return result
}

function readFavorites(): Record<string, boolean> {
  const raw = readJson<Record<string, boolean>>(FAVORITES_KEY, {})
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

/** Presets próprios; entradas de built-in nunca são gravadas nesta chave. */
function storedPresets(): Preset[] {
  const raw = readJson<Preset[]>(PRESETS_KEY, [])
  if (!Array.isArray(raw)) return []
  const result: Preset[] = []
  for (const value of raw as unknown[]) {
    if (!value || typeof value !== 'object') continue
    const item = value as Record<string, unknown>
    const id = typeof item['id'] === 'string' ? item['id'].trim().slice(0, MAX_ID) : ''
    if (!id || id.startsWith('builtin-')) continue
    const name = text(item['name'])
    if (!name) continue
    result.push({
      id,
      name,
      description: text(item['description']),
      tweakIds: validIds(item['tweakIds']),
      builtin: false,
      favorite: item['favorite'] === true,
      createdAt: text(item['createdAt'], 40) || new Date().toISOString()
    })
    if (result.length >= MAX_PRESETS) break
  }
  return result
}

export function listPresets(): Preset[] {
  const favorites = readFavorites()
  const builtins: Preset[] = BUILTINS.map((seed) => ({
    id: seed.id,
    name: seed.name,
    description: seed.description,
    tweakIds: validIds(seed.tweakIds),
    builtin: true,
    favorite: favorites[seed.id] === true
  }))
  return [...builtins, ...storedPresets()]
}

export function savePreset(preset: Preset): Preset[] {
  if (!preset || typeof preset !== 'object' || !text(preset.name)) {
    log('warn', 'presets', 'Preset ignorado: nome vazio.')
    return listPresets()
  }

  const all = storedPresets()
  const existingId = typeof preset.id === 'string' ? preset.id.trim().slice(0, MAX_ID) : ''
  const isBuiltinId = existingId.startsWith('builtin-')
  const id = existingId && !isBuiltinId ? existingId : uniqueId('preset')
  const index = all.findIndex((item) => item.id === id)
  const previous = index >= 0 ? all[index] : null

  const saved: Preset = {
    id,
    name: text(preset.name),
    description: text(preset.description),
    tweakIds: validIds(preset.tweakIds),
    builtin: false,
    favorite: previous ? previous.favorite === true : preset.favorite === true,
    createdAt: previous?.createdAt || text(preset.createdAt, 40) || new Date().toISOString()
  }

  if (index >= 0) all[index] = saved
  else all.push(saved)
  writeJson(PRESETS_KEY, all.slice(0, MAX_PRESETS))
  if (isBuiltinId) log('warn', 'presets', `ID reservado ${existingId} substituído por ${saved.id}.`)
  log('info', 'presets', `Preset salvo: ${saved.name}`)
  return listPresets()
}

export function removePreset(id: string): Preset[] {
  if (typeof id !== 'string' || !id || id.startsWith('builtin-')) return listPresets()
  writeJson(PRESETS_KEY, storedPresets().filter((preset) => preset.id !== id))

  const favorites = readFavorites()
  if (Object.prototype.hasOwnProperty.call(favorites, id)) {
    delete favorites[id]
    writeJson(FAVORITES_KEY, favorites)
  }
  log('info', 'presets', `Preset removido: ${id}`)
  return listPresets()
}

export function toggleFavorite(id: string): Preset[] {
  if (typeof id !== 'string' || !id) return listPresets()

  if (id.startsWith('builtin-')) {
    const favorites = readFavorites()
    favorites[id] = favorites[id] !== true
    writeJson(FAVORITES_KEY, favorites)
    return listPresets()
  }

  const all = storedPresets()
  const index = all.findIndex((preset) => preset.id === id)
  if (index < 0) return listPresets()
  all[index].favorite = all[index].favorite !== true
  writeJson(PRESETS_KEY, all)
  return listPresets()
}

export function serializePresets(presets = listPresets()): string {
  const bundle: PresetBundle = { format: 'nexus-presets', version: 1, presets }
  return JSON.stringify(bundle, null, 2)
}

/** Importa sem executar comandos e sem aceitar IDs reservados de fora. */
export function parsePresetBundle(raw: string): Preset[] {
  try {
    const data: unknown = JSON.parse(raw)
    let source: unknown[] = []
    if (Array.isArray(data)) {
      source = data
    } else if (data && typeof data === 'object') {
      const bundle = data as Record<string, unknown>
      if (bundle['format'] !== 'nexus-presets' || bundle['version'] !== 1) return []
      if (Array.isArray(bundle['presets'])) source = bundle['presets']
    } else {
      return []
    }

    const result: Preset[] = []
    const used = new Set<string>()
    for (const value of source) {
      if (result.length >= MAX_PRESETS) break
      if (!value || typeof value !== 'object') continue
      const item = value as Record<string, unknown>
      const name = text(item['name'])
      if (!name) continue

      let id = typeof item['id'] === 'string' ? item['id'].trim().slice(0, MAX_ID) : ''
      if (id.startsWith('builtin-')) id = `import-${id}`
      if (!id || used.has(id)) id = uniqueId('import')
      used.add(id)

      result.push({
        id,
        name,
        description: text(item['description']),
        tweakIds: validIds(item['tweakIds']),
        builtin: false,
        favorite: item['favorite'] === true,
        createdAt: text(item['createdAt'], 40) || new Date().toISOString()
      })
    }
    return result
  } catch {
    return []
  }
}

export function mergePresets(incoming: Preset[]): Preset[] {
  if (!Array.isArray(incoming)) return listPresets()
  const all = storedPresets()
  for (const preset of incoming) {
    if (!preset || typeof preset !== 'object') continue
    const id = typeof preset.id === 'string' ? preset.id.trim().slice(0, MAX_ID) : ''
    if (!id || id.startsWith('builtin-') || preset.builtin) continue
    if (!text(preset.name)) continue
    const entry: Preset = {
      id,
      name: text(preset.name),
      description: text(preset.description),
      tweakIds: validIds(preset.tweakIds),
      builtin: false,
      favorite: preset.favorite === true,
      createdAt: text(preset.createdAt, 40) || new Date().toISOString()
    }
    const index = all.findIndex((item) => item.id === id)
    if (index >= 0) all[index] = entry
    else all.push(entry)
  }
  writeJson(PRESETS_KEY, all.slice(0, MAX_PRESETS))
  return listPresets()
}

function copyState(state: TweakState): TweakState {
  const result: TweakState = {}
  if (!state || typeof state !== 'object') return result
  for (const [id, value] of Object.entries(state)) {
    if (typeof value === 'boolean') result[id] = value
  }
  return result
}

function readHistory(): TweakHistoryEntry[] {
  const raw = readJson<unknown>(HISTORY_KEY, [])
  if (!Array.isArray(raw)) return []
  return raw.filter((entry): entry is TweakHistoryEntry =>
    !!entry && typeof entry === 'object' && typeof (entry as TweakHistoryEntry).id === 'string'
  )
}

export function recordHistory(
  action: 'apply' | 'revert',
  label: string,
  ids: string[],
  before: TweakState,
  after: TweakState
): TweakHistoryEntry[] {
  const history = readHistory()
  const entry: TweakHistoryEntry = {
    id: uniqueId('h'),
    at: new Date().toISOString(),
    action,
    label: text(label),
    ids: Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === 'string').slice(0, MAX_TWEAKS)
      : [],
    before: copyState(before),
    after: copyState(after)
  }
  history.push(entry)
  const trimmed = history.slice(-MAX_HISTORY)
  writeJson(HISTORY_KEY, trimmed)
  log('info', 'presets', `Histórico registrado (${action}): ${entry.label}`)
  return trimmed
}

export function listHistory(): TweakHistoryEntry[] {
  return readHistory()
}

export function clearHistory(): TweakHistoryEntry[] {
  writeJson(HISTORY_KEY, [])
  return []
}

/** Restaura o estado anterior de cada tweak registrado na entrada. */
export async function undoHistory(id: string): Promise<{ ok: boolean; history: TweakHistoryEntry[] }> {
  const history = readHistory()
  const entry = history.find((item) => item.id === id)
  if (!entry) return { ok: false, history }

  let ok = true
  for (const tweakId of entry.ids) {
    const tweak = BY_ID.get(tweakId)
    if (!tweak) {
      ok = false
      log('warn', 'presets', `Desfazer ignorado: tweak desconhecido ${tweakId}.`)
      continue
    }

    const wasActive = entry.before[tweakId] === true
    const isActive = entry.after[tweakId] === true
    if (wasActive === isActive) continue
    const commands = isActive ? tweak.revert : tweak.apply

    for (const command of commands) {
      const result = tweak.admin ? await runElevated(command) : await runPowerShell(command)
      if (!result.success) {
        ok = false
        log('error', 'presets', `Falha ao desfazer ${tweak.name}: ${result.stderr || 'erro ao executar'}`)
      }
    }
  }

  if (!ok) {
    // Campos locais de diagnostico: shared/types.ts nao e alterado.
    const failed = entry as TweakHistoryEntry & {
      undoFailedAt?: string
      undoError?: string
    }
    failed.undoFailedAt = new Date().toISOString()
    failed.undoError = 'Reversao incompleta: estados nao foram atualizados.'
    writeJson(HISTORY_KEY, history)
    log('error', 'presets', `Falha ao desfazer ${entry.label}: estados anteriores preservados (podem existir alteracoes parciais).`)
    return { ok: false, history: readHistory() }
  }

  entry.undone = true
  writeJson(HISTORY_KEY, history)

  const states = readJson<TweakState>(STATES_KEY, {})
  writeJson(STATES_KEY, { ...states, ...copyState(entry.before) })
  log('success', 'presets', `Desfeito: ${entry.label}`)
  return { ok: true, history: readHistory() }
}
