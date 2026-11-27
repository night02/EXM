import { useEffect, useMemo, useState } from 'react'
import {
  Search, RefreshCw, CheckCircle2, XCircle, AlertTriangle,
  ShieldAlert, Play, RotateCcw, Save, Eye, ClipboardCheck
} from 'lucide-react'
import type {
  Category, TweakDefinition, TweakState, TweakRunResult, TweakConflict
} from '../../../shared/types'
import { CATEGORY_LABELS } from '../../../shared/constants'
import type { Notify } from '../App'

interface Props {
  notify: Notify
  confirmBeforeApply: boolean
}

const CATEGORIES: Array<Category | 'all'> = [
  'all', 'system', 'visual', 'explorer', 'performance', 'power', 'network',
  'privacy', 'services', 'gaming', 'security', 'updates'
]

export default function Tweaks({ notify, confirmBeforeApply }: Props) {
  const [definitions, setDefinitions] = useState<TweakDefinition[]>([])
  const [states, setStates] = useState<TweakState>({})
  const [category, setCategory] = useState<Category | 'all'>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [verify, setVerify] = useState(true)
  const [lastRun, setLastRun] = useState<TweakRunResult | null>(null)
  const [conflicts, setConflicts] = useState<TweakConflict[]>([])

  const load = async () => {
    const [list, current] = await Promise.all([
      window.api.tweaks.list(),
      window.api.tweaks.states()
    ])
    setDefinitions(list)
    setStates(current)
  }

  useEffect(() => { void load() }, [])

  const visible = useMemo(() => definitions.filter((t) => {
    const matchCategory = category === 'all' || t.category === category
    const text = `${t.name} ${t.description}`.toLowerCase()
    return matchCategory && text.includes(query.toLowerCase())
  }), [definitions, category, query])

  const counts = useMemo(() => {
    const result: Record<string, number> = {}
    definitions.forEach((t) => { result[t.category] = (result[t.category] || 0) + 1 })
    return result
  }, [definitions])

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const run = async (revert: boolean, dryRun = false) => {
    const ids = [...selected]
    if (!ids.length) {
      notify('Selecione pelo menos um tweak.', 'error')
      return
    }
    const affected = definitions.filter((t) => ids.includes(t.id))
    if (!dryRun) {
      const detected = await window.api.tweaks.detectConflicts(ids)
      setConflicts(detected)
      if (detected.length && !window.confirm(
        `Atenção: ${detected.length} conflito(s) detectado(s):\n\n` +
        detected.map((c) => {
          const a = definitions.find((t) => t.id === c.a)?.name || c.a
          const b = definitions.find((t) => t.id === c.b)?.name || c.b
          return `• ${a} ↔ ${b}: ${c.reason}`
        }).join('\n') +
        '\n\nDeseja continuar mesmo assim?'
      )) return
    }
    if (!dryRun && confirmBeforeApply && !window.confirm(
      `${revert ? 'Reverter' : 'Aplicar'} ${ids.length} tweak(s)?\n\n` +
      affected.map((t) => `• ${t.name}${t.admin ? ' (requer admin)' : ''}`).join('\n')
    )) return

    setBusy(true)
    try {
      const options = { dryRun, verify: verify && !dryRun }
      const outcome = revert
        ? await window.api.tweaks.revert(ids, options)
        : await window.api.tweaks.apply(ids, options)
      setLastRun(outcome)
      if (dryRun) {
        notify(`${outcome.previews.length} tweak(s) simulados. Nenhuma alteração foi feita.`, 'success')
        return
      }
      const failed = outcome.results.filter((r) => !r.success)
      const mismatches = outcome.verifications.filter((v) => !v.ok)
      if (outcome.rolledBack) notify('Falha parcial: alterações foram revertidas automaticamente.', 'error')
      else if (failed.length) notify(`${failed.length} comando(s) falharam. Veja os logs.`, 'error')
      else if (mismatches.length) notify(`${mismatches.length} tweak(s) não atingiram o estado esperado.`, 'error')
      else notify(`${ids.length} tweak(s) ${revert ? 'revertido(s)' : 'aplicado(s)'} com sucesso.`, 'success')
      await load()
      setSelected(new Set())
    } catch (error) {
      notify(`Erro: ${String(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const refreshStates = async () => {
    setRefreshing(true)
    try {
      const next = await window.api.tweaks.refreshStates()
      setStates(next)
      notify('Estados atualizados a partir do sistema.', 'success')
    } finally {
      setRefreshing(false)
    }
  }

  const selectedActive = [...selected].filter((id) => states[id]).length
  const selectedInactive = selected.size - selectedActive

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{definitions.length} tweaks disponíveis</strong>
          <span>{Object.values(states).filter(Boolean).length} ativos no momento</span>
        </div>
        <button className="btn ghost" onClick={() => void refreshStates()} disabled={refreshing}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Verificar estado real
        </button>
      </section>

      <section className="panel">
        <div className="filter-row">
          <div className="search-box">
            <Search size={16} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar tweak…" />
          </div>
          <div className="tabs-inline">
            {CATEGORIES.map((c) => (
              <button key={c} className={category === c ? 'active' : ''} onClick={() => setCategory(c)}>
                {c === 'all' ? 'Todos' : CATEGORY_LABELS[c]}
                <span>{c === 'all' ? definitions.length : (counts[c] || 0)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="bulk-bar">
          <span><b>{selected.size}</b> selecionado(s) — {selectedActive} ativo(s), {selectedInactive} inativo(s)</span>
          <div className="bulk-actions">
            <label className="toggle-label">
              <input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} />
              <span><ClipboardCheck size={13} /> Pós-verificar</span>
            </label>
            <button className="btn ghost" disabled={!selected.size} onClick={() => setSelected(new Set())}>Limpar</button>
            <button className="btn ghost" disabled={busy || !selected.size} onClick={() => void run(false, true)}>
              <Eye size={15} /> Simular
            </button>
            <button className="btn secondary" disabled={busy || !selected.size} onClick={() => void run(true)}>
              <RotateCcw size={15} /> Reverter
            </button>
            <button className="btn primary" disabled={busy || !selected.size} onClick={() => void run(false)}>
              <Play size={15} /> {busy ? 'Aplicando…' : 'Aplicar'}
            </button>
          </div>
        </div>

        {lastRun && (
          <div className="run-result">
            <div className="run-result-head">
              <strong>
                {lastRun.dryRun ? 'Simulação — comandos que seriam executados' : 'Resultado da execução'}
              </strong>
              {lastRun.backupCreated && <span className="badge reboot">backup automático criado</span>}
              {lastRun.rolledBack && <span className="badge impact-high">rollback executado</span>}
              {conflicts.length > 0 && <span className="badge impact-medium">{conflicts.length} conflito(s)</span>}
              <button className="btn ghost small" onClick={() => setLastRun(null)}>Fechar</button>
            </div>
            {conflicts.map((c, i) => (
              <p className="hint" key={i}>
                <AlertTriangle size={13} />
                {definitions.find((t) => t.id === c.a)?.name || c.a} ↔ {definitions.find((t) => t.id === c.b)?.name || c.b}: {c.reason}
              </p>
            ))}
            {lastRun.changes.filter((c) => c.before !== c.after).length > 0 && (
              <details className="diff-box">
                <summary>Diferenças antes/depois ({lastRun.changes.filter((c) => c.before !== c.after).length})</summary>
                {lastRun.changes.filter((c) => c.before !== c.after).map((c, i) => (
                  <code key={i}>{c.path} :: {c.valueName} — {c.before ?? '(ausente)'} → {c.after ?? '(ausente)'}</code>
                ))}
              </details>
            )}
            {lastRun.previews.map((p) => (
              <div className="run-result-item" key={p.id}>
                <div className="run-result-title">
                  <strong>{p.name}</strong>
                  <span className={`badge impact-${p.impact}`}>{p.impact}</span>
                  {p.admin && <span className="badge admin">admin</span>}
                </div>
                {p.commands.map((command, i) => <code key={i}>{command}</code>)}
                {lastRun.verifications.find((v) => v.id === p.id) && (
                  <span className={`badge ${lastRun.verifications.find((v) => v.id === p.id)?.ok ? 'on' : 'off'}`}>
                    {lastRun.verifications.find((v) => v.id === p.id)?.ok
                      ? 'verificado'
                      : `divergente (esperado ${lastRun.verifications.find((v) => v.id === p.id)?.expected ? 'ativo' : 'inativo'})`}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="tweak-list">
          {visible.length === 0 && <p className="empty">Nenhum tweak encontrado para este filtro.</p>}
          {visible.map((tweak) => {
            const active = !!states[tweak.id]
            const isSelected = selected.has(tweak.id)
            return (
              <div
                key={tweak.id}
                className={`tweak-row ${isSelected ? 'selected' : ''}`}
                onClick={() => toggle(tweak.id)}
              >
                <input type="checkbox" checked={isSelected} onChange={() => toggle(tweak.id)} onClick={(e) => e.stopPropagation()} />
                <div className="tweak-info">
                  <div className="tweak-title">
                    <strong>{tweak.name}</strong>
                    <span className={`badge ${active ? 'on' : 'off'}`}>
                      {active ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                      {active ? 'Ativo' : 'Inativo'}
                    </span>
                    <span className={`badge impact-${tweak.impact}`}>{tweak.impact}</span>
                    {tweak.admin && <span className="badge admin"><ShieldAlert size={12} /> admin</span>}
                    {tweak.reboot && <span className="badge reboot"><RefreshCw size={12} /> reboot</span>}
                  </div>
                  <p>{tweak.description}</p>
                </div>
                <span className="category-tag">{CATEGORY_LABELS[tweak.category]}</span>
              </div>
            )
          })}
        </div>
      </section>

      <p className="hint"><Save size={13} /> Os estados são lidos do registro/serviços reais. Sempre crie um backup antes de alterações com impacto alto.</p>
      <p className="hint"><AlertTriangle size={13} /> Tweaks marcados como admin solicitam confirmação do UAC quando o app não está elevado.</p>
    </div>
  )
}
