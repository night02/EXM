import { useCallback, useEffect, useState } from 'react'
import {
  Bookmark, BookmarkCheck, CheckCircle2, Download, History, Play,
  Plus, RotateCcw, Save, Star, Trash2, Upload, XCircle
} from 'lucide-react'
import type {
  Preset, TweakDefinition, TweakHistoryEntry, TweakRunResult
} from '../../../shared/types'
import type { Notify } from '../App'

interface Props {
  notify: Notify
  confirmBeforeApply: boolean
}

export default function Presets({ notify, confirmBeforeApply }: Props) {
  const [presets, setPresets] = useState<Preset[]>([])
  const [history, setHistory] = useState<TweakHistoryEntry[]>([])
  const [definitions, setDefinitions] = useState<TweakDefinition[]>([])
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [lastRun, setLastRun] = useState<TweakRunResult | null>(null)

  const load = useCallback(async () => {
    const [list, logEntries, tweaks] = await Promise.all([
      window.api.presets.list(),
      window.api.presets.history(),
      window.api.tweaks.list()
    ])
    setPresets(list)
    setHistory(logEntries)
    setDefinitions(tweaks)
  }, [])

  useEffect(() => { void load() }, [load])

  const nameOf = (id: string) => definitions.find((t) => t.id === id)?.name || id

  const apply = async (preset: Preset) => {
    if (!preset.tweakIds.length) {
      notify('Este preset não possui tweaks.', 'error')
      return
    }
    if (confirmBeforeApply && !window.confirm(
      `Aplicar o preset "${preset.name}" com ${preset.tweakIds.length} tweak(s)?\n\n` +
      preset.tweakIds.slice(0, 12).map((id) => `• ${nameOf(id)}`).join('\n') +
      (preset.tweakIds.length > 12 ? `\n… e mais ${preset.tweakIds.length - 12}` : '')
    )) return
    setBusy(true)
    try {
      const conflicts = await window.api.tweaks.detectConflicts(preset.tweakIds)
      if (conflicts.length && !window.confirm(
        `Atenção: ${conflicts.length} conflito(s) detectado(s):\n\n` +
        conflicts.map((c) => `${nameOf(c.a)} ↔ ${nameOf(c.b)}: ${c.reason}`).join('\n') +
        '\n\nDeseja continuar mesmo assim?'
      )) return
      const outcome = await window.api.tweaks.apply(preset.tweakIds, { verify: true })
      setLastRun(outcome)
      if (outcome.rolledBack) notify('Execução interrompida e estado anterior restaurado.', 'error')
      else if (outcome.verifications.some((v) => !v.ok)) {
        notify('Alguns tweaks não atingiram o estado esperado. Veja o resultado.', 'error')
      } else notify(`Preset "${preset.name}" aplicado.`, 'success')
      await load()
    } catch (error) {
      notify(`Erro: ${String(error)}`, 'error')
    } finally {
      setBusy(false)
    }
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
      notify(`Erro: ${String(error)}`, 'error')
    }
  }

  const undo = async (id: string) => {
    setBusy(true)
    try {
      const result = await window.api.presets.undo(id)
      if (result.ok) notify('Alteração desfeita.', 'success')
      else notify('Não foi possível desfazer completamente. Veja os logs.', 'error')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const exportPresets = async () => {
    const result = await window.api.presets.export()
    if (result.saved) notify(`${result.count} preset(s) exportados.`, 'success')
  }

  const importPresets = async () => {
    const result = await window.api.presets.import()
    if (result.imported) {
      await load()
      notify(`${result.imported} preset(s) importados.`, 'success')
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

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{presets.length} presets disponíveis</strong>
          <span>Perfis prontos e personalizados, aplicáveis em um clique</span>
        </div>
        <div className="bulk-actions">
          <button className="btn ghost" onClick={() => void exportPresets()}><Download size={15} /> Exportar</button>
          <button className="btn ghost" onClick={() => void importPresets()}><Upload size={15} /> Importar</button>
        </div>
      </section>

      <section className="panel">
        <h3>Presets</h3>
        <div className="preset-grid">
          {presets.map((preset) => (
            <article className={`preset-card ${preset.favorite ? 'favorite' : ''}`} key={preset.id}>
              <header>
                <div>
                  <strong>{preset.name}</strong>
                  {preset.builtin && <span className="badge">nativo</span>}
                </div>
                <button
                  className="icon-btn"
                  title={preset.favorite ? 'Remover dos favoritos' : 'Favoritar'}
                  onClick={() => void window.api.presets.toggleFavorite(preset.id).then(setPresets)}
                >
                  {preset.favorite ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                </button>
              </header>
              <p>{preset.description || 'Sem descrição.'}</p>
              <footer>
                <span>{preset.tweakIds.length} tweak(s)</span>
                <div className="bulk-actions">
                  {!preset.builtin && (
                    <button
                      className="icon-btn"
                      title="Excluir preset"
                      onClick={() => void window.api.presets.remove(preset.id).then(setPresets)}
                    ><Trash2 size={15} /></button>
                  )}
                  <button className="btn primary small" disabled={busy} onClick={() => void apply(preset)}>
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
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome do preset" maxLength={200} />
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Descrição (opcional)" maxLength={200} />
          <button className="btn secondary" disabled={busy || !name.trim() || !selected.size} onClick={() => void save()}>
            <Save size={15} /> Salvar
          </button>
        </div>
        <div className="preset-picker">
          {definitions.slice(0, 40).map((tweak) => (
            <label key={tweak.id} className={selected.has(tweak.id) ? 'picked' : ''}>
              <input type="checkbox" checked={selected.has(tweak.id)} onChange={() => toggle(tweak.id)} />
              <span>{tweak.name}</span>
            </label>
          ))}
        </div>
        <p className="hint">Mostrando os primeiros 40 tweaks. Use a aba Tweaks para inspecionar os demais antes de salvar.</p>
      </section>

      {lastRun && (
        <section className="panel">
          <div className="run-result-head">
            <strong>Resultado da última aplicação</strong>
            {lastRun.rolledBack && <span className="badge impact-high">rollback executado</span>}
            {lastRun.backupCreated && <span className="badge reboot">backup automático</span>}
            <button className="btn ghost small" onClick={() => setLastRun(null)}>Fechar</button>
          </div>
          {lastRun.conflicts.map((c, i) => (
            <p className="hint" key={i}><XCircle size={13} /> {nameOf(c.a)} ↔ {nameOf(c.b)}: {c.reason}</p>
          ))}
          {lastRun.verifications.filter((v) => !v.ok).map((v) => (
            <p className="hint" key={v.id}><XCircle size={13} /> {v.name}: estado divergente</p>
          ))}
          {lastRun.verifications.length > 0 && lastRun.verifications.every((v) => v.ok) && (
            <p className="hint"><CheckCircle2 size={13} /> Todos os tweaks verificados com sucesso.</p>
          )}
        </section>
      )}

      <section className="panel">
        <div className="run-result-head">
          <h3><History size={16} /> Histórico de alterações</h3>
          <button className="btn ghost small" onClick={() => void window.api.presets.clearHistory().then(setHistory)}>
            Limpar histórico
          </button>
        </div>
        {history.length === 0 && <p className="empty">Nenhuma alteração registrada ainda.</p>}
        {history.map((entry) => (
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
    </div>
  )
}
