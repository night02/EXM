import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Search, RefreshCw, CheckCircle2, XCircle, AlertTriangle,
  ShieldAlert, Play, RotateCcw, Save, Eye, ClipboardCheck, CheckSquare2
} from 'lucide-react'
import type {
  Category, TweakDefinition, TweakState, TweakRunResult
} from '../../../shared/types'
import { CATEGORY_LABELS } from '../../../shared/constants'
import type { Notify } from '../App'
import ConfirmDialog, { countRisk, riskDetails } from '../components/ConfirmDialog'
import type { ConfirmOptions } from '../components/ConfirmDialog'
import { LoadError, LoadingNotice } from '../components/LoadState'
import { IMPACT_LABELS, errorText } from '../format'

interface Props {
  notify: Notify
  states: TweakState
  onStatesChange: (states: TweakState) => void
}

const CATEGORIES: Array<Category | 'all'> = [
  'all', 'system', 'visual', 'explorer', 'performance', 'power', 'network',
  'privacy', 'services', 'gaming', 'security', 'updates'
]

export default function Tweaks({ notify, states, onStatesChange }: Props) {
  const [definitions, setDefinitions] = useState<TweakDefinition[]>([])
  const [category, setCategory] = useState<Category | 'all'>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [verify, setVerify] = useState(true)
  const [lastRun, setLastRun] = useState<TweakRunResult | null>(null)
  const [initialLoading, setInitialLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null)

  const load = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    try {
      const [list, current] = await Promise.all([
        window.api.tweaks.list(),
        window.api.tweaks.states()
      ])
      setDefinitions(list)
      onStatesChange(current)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao carregar tweaks: ${errorText(error)}`, 'error')
    } finally {
      if (initial) setInitialLoading(false)
    }
  }, [notify, onStatesChange])

  useEffect(() => { void load(true) }, [load])

  const visible = useMemo(() => definitions.filter((tweak) => {
    const matchCategory = category === 'all' || tweak.category === category
    const text = `${tweak.name} ${tweak.description}`.toLowerCase()
    return matchCategory && text.includes(query.toLowerCase())
  }), [definitions, category, query])

  const counts = useMemo(() => {
    const result: Record<string, number> = {}
    definitions.forEach((tweak) => { result[tweak.category] = (result[tweak.category] || 0) + 1 })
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

  const selectVisible = () => {
    setSelected((prev) => new Set([...prev, ...visible.map((tweak) => tweak.id)]))
  }

  const run = async (revert: boolean, dryRun = false) => {
    const ids = [...selected]
    if (!ids.length) {
      notify('Selecione pelo menos um tweak.', 'error')
      return
    }
    setBusy(true)
    setLastRun(null)
    try {
      if (!dryRun) {
        const detected = await window.api.tweaks.detectConflicts(ids)
        if (detected.length) {
          notify(`${detected.length} conflito(s) detectado(s). A aplicação continuará; veja os detalhes abaixo.`, 'error')
        }
      }
      const options = { dryRun, verify: verify && !dryRun }
      const outcome = revert
        ? await window.api.tweaks.revert(ids, options)
        : await window.api.tweaks.apply(ids, options)
      setLastRun(outcome)
      if (dryRun) {
        notify(`${outcome.previews.length} tweak(s) simulados. Nenhuma alteração foi feita.`, 'success')
        return
      }
      const failures = outcome.results.filter((result) => !result.success)
      const failureMessage = failures.map((result) => result.stderr?.trim()).find(Boolean) || ''
      const mismatches = outcome.verifications.filter((item) => !item.ok)
      if (outcome.rolledBack) notify('Falha parcial: alterações foram revertidas automaticamente.', 'error')
      // Uma operação abortada por falha de backup/leitura vem como ExecResult sem sucesso.
      else if (failureMessage) notify(failureMessage, 'error')
      else if (failures.length) notify(`${failures.length} comando(s) falharam. Veja os detalhes abaixo.`, 'error')
      else if (mismatches.length) notify(`${mismatches.length} tweak(s) não atingiram o estado esperado.`, 'error')
      else notify(`${ids.length} tweak(s) ${revert ? 'revertido(s)' : 'aplicado(s)'} com sucesso.`, 'success')
      await load()
      setSelected(new Set())
    } catch (error) {
      notify(`Erro: ${errorText(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const askRun = (revert: boolean) => {
    const ids = [...selected]
    if (!ids.length) {
      notify('Selecione pelo menos um tweak.', 'error')
      return
    }
    const risk = countRisk(ids, definitions)
    setConfirm({
      title: revert ? 'Reverter tweaks selecionados?' : 'Aplicar tweaks selecionados?',
      description: revert
        ? 'As configurações selecionadas voltam ao estado padrão do Windows neste computador. Você pode desfazer depois pelo histórico de alterações.'
        : 'Os comandos serão executados neste computador. Um backup automático é criado quando há tweaks com impacto alto ou que exigem administrador.',
      details: riskDetails(risk),
      confirmLabel: revert ? 'Reverter agora' : 'Aplicar agora',
      danger: !revert && (risk.high > 0 || risk.admin > 0),
      onConfirm: () => run(revert)
    })
  }

  const refreshStates = async () => {
    setRefreshing(true)
    try {
      const next = await window.api.tweaks.refreshStates()
      onStatesChange(next)
      notify('Estados atualizados a partir do sistema.', 'success')
    } catch (error) {
      notify(`Falha ao verificar o estado real: ${errorText(error)}`, 'error')
    } finally {
      setRefreshing(false)
    }
  }

  const selectedActive = [...selected].filter((id) => states[id]).length
  const selectedInactive = selected.size - selectedActive
  const failures = lastRun?.results.filter((result) => !result.success) ?? []
  const shownConflicts = lastRun?.conflicts ?? []

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{loadError ? '—' : definitions.length} tweaks disponíveis</strong>
          <span>{Object.values(states).filter(Boolean).length} ativos no momento</span>
        </div>
        <button className="btn ghost" onClick={() => void refreshStates()} disabled={refreshing || initialLoading}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Verificar estado real
        </button>
      </section>

      {initialLoading && <LoadingNotice label="Carregando tweaks e estados…" />}
      <LoadError error={loadError} label="os tweaks" onRetry={() => void load(true)} />

      <section className="panel">
        <div className="filter-row">
          <div className="search-box">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar tweak…" />
          </div>
          <div className="tabs-inline">
            {CATEGORIES.map((item) => (
              <button key={item} className={category === item ? 'active' : ''} onClick={() => setCategory(item)}>
                {item === 'all' ? 'Todos' : CATEGORY_LABELS[item]}
                <span>{item === 'all' ? definitions.length : (counts[item] || 0)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="bulk-bar">
          <span><b>{selected.size}</b> selecionado(s) — {selectedActive} ativo(s), {selectedInactive} inativo(s)</span>
          <div className="bulk-actions">
            <button className="btn ghost" disabled={!visible.length} onClick={selectVisible}>
              <CheckSquare2 size={15} /> Selecionar os {visible.length} visíveis
            </button>
            <label className="toggle-label">
              <input type="checkbox" checked={verify} onChange={(event) => setVerify(event.target.checked)} />
              <span><ClipboardCheck size={13} /> Pós-verificar</span>
            </label>
            <button className="btn ghost" disabled={!selected.size} onClick={() => setSelected(new Set())}>Limpar</button>
            <button className="btn ghost" disabled={busy || !selected.size} onClick={() => void run(false, true)}>
              <Eye size={15} /> Simular
            </button>
            <button className="btn secondary" disabled={busy || !selected.size} onClick={() => askRun(true)}>
              <RotateCcw size={15} /> Reverter
            </button>
            <button className="btn primary" disabled={busy || !selected.size} onClick={() => askRun(false)}>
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
              {shownConflicts.length > 0 && <span className="badge impact-medium">{shownConflicts.length} conflito(s)</span>}
              <button className="btn ghost small" onClick={() => setLastRun(null)}>Fechar</button>
            </div>
            {shownConflicts.map((conflict, index) => (
              <p className="hint" key={index}>
                <AlertTriangle size={13} />
                {definitions.find((tweak) => tweak.id === conflict.a)?.name || conflict.a} ↔{' '}
                {definitions.find((tweak) => tweak.id === conflict.b)?.name || conflict.b}: {conflict.reason}
              </p>
            ))}
            {failures.map((failure, index) => (
              <p className="hint error-line" key={`failure-${index}`}>
                <XCircle size={13} />
                <span>{failure.stderr?.trim() || `Comando falhou (código ${failure.code ?? 'desconhecido'}).`}</span>
                {failure.stdout?.trim() && <code>{failure.stdout.trim()}</code>}
              </p>
            ))}
            {lastRun.changes.filter((change) => change.before !== change.after).length > 0 && (
              <details className="diff-box">
                <summary>Diferenças antes/depois ({lastRun.changes.filter((change) => change.before !== change.after).length})</summary>
                {lastRun.changes.filter((change) => change.before !== change.after).map((change, index) => (
                  <code key={index}>{change.path} :: {change.valueName} — {change.before ?? '(ausente)'} → {change.after ?? '(ausente)'}</code>
                ))}
              </details>
            )}
            {lastRun.previews.map((preview) => (
              <div className="run-result-item" key={preview.id}>
                <div className="run-result-title">
                  <strong>{preview.name}</strong>
                  <span className={`badge impact-${preview.impact}`}>{IMPACT_LABELS[preview.impact]}</span>
                  {preview.admin && <span className="badge admin">exige admin</span>}
                  {preview.reboot && <span className="badge reboot">reinicia</span>}
                </div>
                {preview.commands.map((command, index) => <code key={index}>{command}</code>)}
                {lastRun.verifications.find((item) => item.id === preview.id) && (
                  <span className={`badge ${lastRun.verifications.find((item) => item.id === preview.id)?.ok ? 'on' : 'off'}`}>
                    {lastRun.verifications.find((item) => item.id === preview.id)?.ok
                      ? 'verificado'
                      : `divergente (esperado ${lastRun.verifications.find((item) => item.id === preview.id)?.expected ? 'ativo' : 'inativo'})`}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="tweak-list">
          {initialLoading && <LoadingNotice label="Carregando lista de tweaks…" />}
          {!initialLoading && !loadError && visible.length === 0 && (
            <p className="empty">Nenhum tweak encontrado para este filtro.</p>
          )}
          {!loadError && visible.map((tweak) => {
            const active = !!states[tweak.id]
            const isSelected = selected.has(tweak.id)
            return (
              <div
                key={tweak.id}
                className={`tweak-row ${isSelected ? 'selected' : ''}`}
                onClick={() => toggle(tweak.id)}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggle(tweak.id)}
                  onClick={(event) => event.stopPropagation()}
                />
                <div className="tweak-info">
                  <div className="tweak-title">
                    <strong>{tweak.name}</strong>
                    <span className={`badge ${active ? 'on' : 'off'}`}>
                      {active ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                      {active ? 'Ativo' : 'Inativo'}
                    </span>
                    <span className={`badge impact-${tweak.impact}`}>{IMPACT_LABELS[tweak.impact]}</span>
                    {tweak.admin && <span className="badge admin"><ShieldAlert size={12} /> exige admin</span>}
                    {tweak.reboot && <span className="badge reboot"><RefreshCw size={12} /> reinicia</span>}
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
      <p className="hint"><AlertTriangle size={13} /> Tweaks marcados como "exige admin" solicitam confirmação do UAC quando o app não está elevado.</p>

      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
