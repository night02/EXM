import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bookmark, BookmarkCheck, CheckCircle2, Download, History, Play,
  Plus, RotateCcw, Save, Search, Star, Trash2, Upload, XCircle
} from 'lucide-react'
import type {
  Category, Preset, TweakDefinition, TweakHistoryEntry, TweakRunResult
} from '../../../shared/types'
import { CATEGORY_LABELS } from '../../../shared/constants'
import type { Notify } from '../App'
import ConfirmDialog, { countRisk, riskDetails } from '../components/ConfirmDialog'
import type { ConfirmOptions } from '../components/ConfirmDialog'
import { LoadError, LoadingNotice } from '../components/LoadState'
import { errorText } from '../format'

interface Props {
  notify: Notify
}

const CATEGORIES: Array<Category | 'all'> = [
  'all', 'system', 'visual', 'explorer', 'performance', 'power', 'network',
  'privacy', 'services', 'gaming', 'security', 'updates'
]

export default function Presets({ notify }: Props) {
  const [presets, setPresets] = useState<Preset[]>([])
  const [history, setHistory] = useState<TweakHistoryEntry[]>([])
  const [definitions, setDefinitions] = useState<TweakDefinition[]>([])
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [tweakQuery, setTweakQuery] = useState('')
  const [tweakCategory, setTweakCategory] = useState<Category | 'all'>('all')
  const [lastRun, setLastRun] = useState<TweakRunResult | null>(null)
  const [initialLoading, setInitialLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null)

  const load = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    try {
      const [list, logEntries, tweaks] = await Promise.all([
        window.api.presets.list(),
        window.api.presets.history(),
        window.api.tweaks.list()
      ])
      setPresets(list)
      setHistory(logEntries)
      setDefinitions(tweaks)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao carregar presets: ${errorText(error)}`, 'error')
    } finally {
      if (initial) setInitialLoading(false)
    }
  }, [notify])

  useEffect(() => { void load(true) }, [load])

  const nameOf = (id: string) => definitions.find((tweak) => tweak.id === id)?.name || id

  const visibleTweaks = useMemo(() => definitions.filter((tweak) => {
    const matchCategory = tweakCategory === 'all' || tweak.category === tweakCategory
    const text = `${tweak.name} ${tweak.description}`.toLowerCase()
    return matchCategory && text.includes(tweakQuery.toLowerCase())
  }), [definitions, tweakCategory, tweakQuery])

  const apply = async (preset: Preset) => {
    if (!preset.tweakIds.length) {
      notify('Este preset não possui tweaks.', 'error')
      return
    }
    setBusy(true)
    setLastRun(null)
    try {
      const conflicts = await window.api.tweaks.detectConflicts(preset.tweakIds)
      if (conflicts.length) {
        notify(`${conflicts.length} conflito(s) detectado(s). A aplicação continuará.`, 'error')
      }
      const outcome = await window.api.tweaks.apply(preset.tweakIds, { verify: true })
      setLastRun(outcome)
      const failures = outcome.results.filter((result) => !result.success)
      const failureMessage = failures.map((result) => result.stderr?.trim()).find(Boolean) || ''
      if (outcome.rolledBack) notify('Execução interrompida e estado anterior restaurado.', 'error')
      else if (failureMessage) notify(failureMessage, 'error')
      else if (failures.length) notify(`${failures.length} comando(s) falharam. Veja o resultado abaixo.`, 'error')
      else if (outcome.verifications.some((item) => !item.ok)) {
        notify('Alguns tweaks não atingiram o estado esperado. Veja o resultado.', 'error')
      } else notify(`Preset "${preset.name}" aplicado.`, 'success')
      await load()
    } catch (error) {
      notify(`Erro: ${errorText(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const askApply = (preset: Preset) => {
    if (!preset.tweakIds.length) {
      notify('Este preset não possui tweaks.', 'error')
      return
    }
    const risk = countRisk(preset.tweakIds, definitions)
    setConfirm({
      title: `Aplicar preset "${preset.name}"?`,
      description: 'O preset aplicará todas as alterações listadas neste computador. Um backup automático é criado se houver tweaks com impacto alto ou que exijam administrador.',
      details: riskDetails(risk),
      confirmLabel: 'Aplicar preset',
      danger: risk.high > 0 || risk.admin > 0,
      onConfirm: () => apply(preset)
    })
  }

  const save = async () => {
    if (!name.trim()) {
      notify('Informe um nome para o preset.', 'error')
      return
    }
    if (!selected.size) {
      notify('Selecione pelo menos um tweak.', 'error')
      return
    }
    const preset: Preset = {
      id: `custom-${Date.now().toString(36)}`,
      name: name.trim().slice(0, 200),
      description: description.trim().slice(0, 200),
      tweakIds: [...selected]
    }
    try {
      setPresets(await window.api.presets.save(preset))
      setName('')
      setDescription('')
      setSelected(new Set())
      notify('Preset salvo.', 'success')
    } catch (error) {
      notify(`Erro ao salvar preset: ${errorText(error)}`, 'error')
    }
  }

  const askRemove = (preset: Preset) => {
    setConfirm({
      title: `Excluir o preset "${preset.name}"?`,
      description: 'O preset será removido da lista. Os tweaks que ele já aplicou não serão revertidos e o histórico permanece disponível.',
      details: [`${preset.tweakIds.length} tweak(s) referenciados.`],
      confirmLabel: 'Excluir preset',
      danger: true,
      onConfirm: async () => {
        try {
          setPresets(await window.api.presets.remove(preset.id))
          notify('Preset excluído.', 'success')
        } catch (error) {
          notify(`Falha ao excluir preset: ${errorText(error)}`, 'error')
        }
      }
    })
  }

  const askClearHistory = () => {
    setConfirm({
      title: 'Limpar histórico de alterações?',
      description: 'Todos os registros de aplicação, reversão e desfazer serão apagados deste painel. Não será possível desfazer operações antigas depois disso; os estados atuais dos tweaks não mudam.',
      details: [`${history.length} entrada(s) serão removidas.`],
      confirmLabel: 'Limpar histórico',
      danger: true,
      onConfirm: async () => {
        try {
          setHistory(await window.api.presets.clearHistory())
          notify('Histórico limpo.', 'success')
        } catch (error) {
          notify(`Falha ao limpar histórico: ${errorText(error)}`, 'error')
        }
      }
    })
  }

  const undo = async (id: string) => {
    setBusy(true)
    try {
      const result = await window.api.presets.undo(id)
      if (result.ok) notify('Alteração desfeita.', 'success')
      else notify('Não foi possível desfazer completamente. Veja os logs.', 'error')
      await load()
    } catch (error) {
      notify(`Falha ao desfazer: ${errorText(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const exportPresets = async () => {
    try {
      const result = await window.api.presets.export()
      notify(result.saved ? `${result.count} preset(s) exportados.` : 'Exportação cancelada.',
        result.saved ? 'success' : 'info')
    } catch (error) {
      notify(`Falha ao exportar presets: ${errorText(error)}`, 'error')
    }
  }

  const importPresets = async () => {
    try {
      const result = await window.api.presets.import()
      if (result.status === 'canceled') {
        notify('Importação cancelada.', 'info')
        return
      }
      if (result.status === 'invalid') {
        notify('Nenhum preset válido encontrado no arquivo selecionado.', 'error')
        return
      }
      await load()
      notify(result.imported
        ? `${result.imported} preset(s) importados.`
        : 'Nenhum novo preset foi importado.',
      result.imported ? 'success' : 'info')
    } catch (error) {
      notify(`Falha ao importar presets: ${errorText(error)}`, 'error')
    }
  }

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleFavorite = async (preset: Preset) => {
    try {
      setPresets(await window.api.presets.toggleFavorite(preset.id))
    } catch (error) {
      notify(`Falha ao atualizar favorito: ${errorText(error)}`, 'error')
    }
  }

  const selectVisible = () => {
    setSelected((prev) => new Set([...prev, ...visibleTweaks.map((tweak) => tweak.id)]))
  }

  const failures = lastRun?.results.filter((result) => !result.success) ?? []

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{loadError ? '—' : presets.length} presets disponíveis</strong>
          <span>Perfis prontos e personalizados, aplicáveis em um clique</span>
        </div>
        <div className="bulk-actions">
          <button className="btn ghost" onClick={() => void exportPresets()}><Download size={15} /> Exportar</button>
          <button className="btn ghost" onClick={() => void importPresets()}><Upload size={15} /> Importar</button>
        </div>
      </section>

      {initialLoading && <LoadingNotice label="Carregando presets, tweaks e histórico…" />}
      <LoadError error={loadError} label="os presets" onRetry={() => void load(true)} />

      <section className="panel">
        <h3>Presets</h3>
        {!loadError && presets.length === 0 && !initialLoading && (
          <p className="empty">Nenhum preset salvo. Crie um personalizado abaixo.</p>
        )}
        <div className="preset-grid">
          {!loadError && presets.map((preset) => (
            <article className={`preset-card ${preset.favorite ? 'favorite' : ''}`} key={preset.id}>
              <header>
                <div>
                  <strong>{preset.name}</strong>
                  {preset.builtin && <span className="badge">nativo</span>}
                </div>
                <button
                  className="icon-btn"
                  title={preset.favorite ? 'Remover dos favoritos' : 'Favoritar'}
                  onClick={() => void toggleFavorite(preset)}
                >
                  {preset.favorite ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                </button>
              </header>
              <p>{preset.description || 'Sem descrição.'}</p>
              <footer>
                <span>{preset.tweakIds.length} tweak(s)</span>
                <div className="bulk-actions">
                  {!preset.builtin && (
                    <button className="icon-btn" title="Excluir preset" onClick={() => askRemove(preset)}>
                      <Trash2 size={15} />
                    </button>
                  )}
                  <button className="btn primary small" disabled={busy} onClick={() => askApply(preset)}>
                    <Play size={14} /> Aplicar
                  </button>
                </div>
              </footer>
            </article>
          ))}
        </div>
      </section>

      <section className="panel">
        <h3><Plus size={16} /> Criar preset personalizado</h3>
        <div className="form-row">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Nome do preset" maxLength={200} />
          <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Descrição (opcional)" maxLength={200} />
          <button className="btn secondary" disabled={busy || !name.trim() || !selected.size} onClick={() => void save()}>
            <Save size={15} /> Salvar
          </button>
        </div>
        <div className="filter-row compact">
          <div className="search-box">
            <Search size={16} />
            <input
              value={tweakQuery}
              onChange={(event) => setTweakQuery(event.target.value)}
              placeholder="Buscar tweak para o preset…"
            />
          </div>
          <select value={tweakCategory} onChange={(event) => setTweakCategory(event.target.value as Category | 'all')}>
            {CATEGORIES.map((item) => (
              <option value={item} key={item}>{item === 'all' ? 'Todas as categorias' : CATEGORY_LABELS[item]}</option>
            ))}
          </select>
          <button className="btn ghost" disabled={!visibleTweaks.length} onClick={selectVisible}>
            Selecionar os {visibleTweaks.length} visíveis
          </button>
          <button className="btn ghost" disabled={!selected.size} onClick={() => setSelected(new Set())}>Limpar seleção</button>
        </div>
        <div className="preset-picker">
          {initialLoading && <LoadingNotice label="Carregando tweaks…" />}
          {!initialLoading && !loadError && visibleTweaks.length === 0 && (
            <p className="empty">Nenhum tweak corresponde ao filtro.</p>
          )}
          {!loadError && visibleTweaks.map((tweak) => (
            <label key={tweak.id} className={selected.has(tweak.id) ? 'picked' : ''}>
              <input type="checkbox" checked={selected.has(tweak.id)} onChange={() => toggle(tweak.id)} />
              <span>{tweak.name}</span>
            </label>
          ))}
        </div>
        <p className="hint">
          Mostrando {visibleTweaks.length} de {definitions.length} tweaks. {selected.size} selecionado(s).
        </p>
      </section>

      {lastRun && (
        <section className="panel">
          <div className="run-result-head">
            <strong>Resultado da última aplicação</strong>
            {lastRun.rolledBack && <span className="badge impact-high">rollback executado</span>}
            {lastRun.backupCreated && <span className="badge reboot">backup automático</span>}
            <button className="btn ghost small" onClick={() => setLastRun(null)}>Fechar</button>
          </div>
          {lastRun.conflicts.map((conflict, index) => (
            <p className="hint" key={index}><XCircle size={13} /> {nameOf(conflict.a)} ↔ {nameOf(conflict.b)}: {conflict.reason}</p>
          ))}
          {failures.map((failure, index) => (
            <p className="hint error-line" key={`failure-${index}`}>
              <XCircle size={13} />
              <span>{failure.stderr?.trim() || `Comando falhou (código ${failure.code ?? 'desconhecido'}).`}</span>
              {failure.stdout?.trim() && <code>{failure.stdout.trim()}</code>}
            </p>
          ))}
          {lastRun.verifications.filter((item) => !item.ok).map((item) => (
            <p className="hint" key={item.id}><XCircle size={13} /> {item.name}: estado divergente</p>
          ))}
          {lastRun.verifications.length > 0 && lastRun.verifications.every((item) => item.ok) && (
            <p className="hint"><CheckCircle2 size={13} /> Todos os tweaks verificados com sucesso.</p>
          )}
        </section>
      )}

      <section className="panel">
        <div className="run-result-head">
          <h3><History size={16} /> Histórico de alterações</h3>
          <button className="btn ghost small" onClick={askClearHistory} disabled={!history.length}>
            Limpar histórico
          </button>
        </div>
        {initialLoading && <LoadingNotice label="Carregando histórico…" />}
        {!loadError && !initialLoading && history.length === 0 && (
          <p className="empty">Nenhuma alteração registrada ainda.</p>
        )}
        {!loadError && history.map((entry) => (
          <div className="history-row" key={entry.id}>
            <div>
              <strong>{entry.action === 'apply' ? 'Aplicação' : entry.action === 'revert' ? 'Reversão' : 'Desfazer'}: {entry.label}</strong>
              <span>{new Date(entry.at).toLocaleString('pt-BR')} — {entry.ids.length} tweak(s)</span>
            </div>
            <div className="bulk-actions">
              {entry.undone
                ? <span className="badge off"><RotateCcw size={12} /> desfeito</span>
                : <button className="btn ghost small" disabled={busy} onClick={() => void undo(entry.id)}>
                    <RotateCcw size={13} /> Desfazer
                  </button>}
            </div>
          </div>
        ))}
        {history.length > 0 && <p className="hint"><Star size={13} /> O histórico guarda até 60 operações e fica apenas neste computador.</p>}
      </section>

      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
