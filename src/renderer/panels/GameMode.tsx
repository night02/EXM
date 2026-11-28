import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Gamepad2, Plus, Trash2, Save, Play, RefreshCw, Crosshair,
  Gauge, BellOff, MonitorOff, Terminal, Radar, Zap, Download, Upload, Search
} from 'lucide-react'
import type { GameProfile, RunningGame } from '../../../shared/types'
import type { Notify } from '../App'
import ConfirmDialog from '../components/ConfirmDialog'
import type { ConfirmOptions } from '../components/ConfirmDialog'
import { LoadError, LoadingNotice } from '../components/LoadState'
import { PRIORITY_LABELS, POWER_LABELS, errorText } from '../format'

interface Props {
  notify: Notify
  autoDetect: boolean
  onToggleAutoDetect: (enabled: boolean) => void
}

const blankProfile = (): GameProfile => ({
  id: `p-${Date.now().toString(36)}`,
  name: '',
  exePath: '',
  titleMatch: '',
  powerPlan: 'high',
  processPriority: 'above',
  disableGameBar: true,
  disableNotifications: true,
  customCommands: '',
  autoApply: true
})

export default function GameMode({ notify, autoDetect, onToggleAutoDetect }: Props) {
  const [profiles, setProfiles] = useState<GameProfile[]>([])
  const [running, setRunning] = useState<RunningGame[]>([])
  const [draft, setDraft] = useState<GameProfile>(blankProfile())
  const [editing, setEditing] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [activeIds, setActiveIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [processQuery, setProcessQuery] = useState('')
  const [initialLoading, setInitialLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null)

  const load = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    try {
      const [saved, processes, active] = await Promise.all([
        window.api.game.listProfiles(),
        window.api.game.listRunning(),
        window.api.game.activeSessions()
      ])
      setProfiles(saved)
      setRunning(processes)
      setActiveIds(active)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao carregar perfis e processos: ${errorText(error)}`, 'error')
    } finally {
      if (initial) setInitialLoading(false)
    }
  }, [notify])

  useEffect(() => { void load(true) }, [load])

  useEffect(() => {
    const offGameState = window.api.onGameState((state) => {
      setActiveIds((prev) => state.active
        ? [...new Set([...prev, state.profileId])]
        : prev.filter((id) => id !== state.profileId))
      const profile = profiles.find((item) => item.id === state.profileId)
      notify(
        state.active
          ? `Jogo detectado: ${profile?.name || 'perfil'} — perfil aplicado.`
          : `${profile?.name || 'Perfil'} encerrado — estado restaurado.`,
        'success'
      )
    })
    return () => offGameState()
  }, [notify, profiles])

  const visibleProcesses = useMemo(() => running.filter((game) =>
    `${game.name} ${game.path} ${game.title}`.toLowerCase().includes(processQuery.toLowerCase())
  ), [running, processQuery])

  const save = async () => {
    if (!draft.name.trim()) { notify('Informe um nome para o perfil.', 'error'); return }
    try {
      setProfiles(await window.api.game.saveProfile(draft))
      notify('Perfil salvo.', 'success')
      setDraft(blankProfile())
      setEditing(false)
    } catch (error) {
      notify(`Falha ao salvar: ${errorText(error)}`, 'error')
    }
  }

  const activate = async (id: string) => {
    setBusy(true)
    setActiveId(id)
    try {
      const results = await window.api.game.activate(id)
      const failed = results.filter((result) => !result.success)
      const failureMessage = failed.map((result) => result.stderr?.trim()).find(Boolean)
      notify(failureMessage || (failed.length
        ? `${failed.length} ação(ões) falharam. Veja os logs.`
        : 'Perfil ativado — plano de energia e prioridade aplicados.'),
      failed.length ? 'error' : 'success')
    } catch (error) {
      notify(`Falha ao ativar perfil: ${errorText(error)}`, 'error')
    } finally {
      setBusy(false)
      setActiveId(null)
    }
  }

  const exportProfiles = async () => {
    try {
      const outcome = await window.api.game.exportProfiles()
      notify(outcome.saved
        ? `${outcome.count} perfil(is) exportado(s).`
        : 'Exportação cancelada.', outcome.saved ? 'success' : 'info')
    } catch (error) {
      notify(`Falha ao exportar perfis: ${errorText(error)}`, 'error')
    }
  }

  const importProfiles = async () => {
    try {
      const outcome = await window.api.game.importProfiles()
      if (outcome.imported) {
        setProfiles(outcome.profiles)
        notify(`${outcome.imported} perfil(is) importado(s).`, 'success')
      } else notify('Nenhum perfil válido importado.', 'error')
    } catch (error) {
      notify(`Falha ao importar perfis: ${errorText(error)}`, 'error')
    }
  }

  const pickProcess = (game: RunningGame) => {
    setDraft((prev) => ({
      ...prev,
      name: prev.name || game.name,
      exePath: game.path,
      titleMatch: prev.titleMatch || game.title || ''
    }))
    notify(`Caminho de ${game.name} copiado para o formulário.`, 'success')
  }

  const askDelete = (profile: GameProfile) => {
    setConfirm({
      title: `Excluir perfil "${profile.name}"?`,
      description: 'O perfil será removido da lista e não será mais detectado automaticamente. Nenhuma alteração já aplicada ao Windows é revertida por isso.',
      confirmLabel: 'Excluir perfil',
      danger: true,
      onConfirm: async () => {
        try {
          setProfiles(await window.api.game.deleteProfile(profile.id))
          if (draft.id === profile.id) { setDraft(blankProfile()); setEditing(false) }
          notify('Perfil excluído.', 'success')
        } catch (error) {
          notify(`Falha ao excluir perfil: ${errorText(error)}`, 'error')
        }
      }
    })
  }

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>
            {loadError ? '—' : profiles.length} perfil(is) salvo(s) • {activeIds.length} em sessão
          </strong>
          <span>{loadError ? '—' : running.length} processo(s) com janela detectado(s)</span>
        </div>
        <div className="bulk-actions">
          <button
            className={`switch ${autoDetect ? 'on' : ''}`}
            role="switch"
            aria-checked={autoDetect}
            aria-label="Detecção automática de jogos"
            title="Detecção automática de jogos"
            onClick={() => onToggleAutoDetect(!autoDetect)}
          ><i /></button>
          <span className="muted">
            Detecção automática de jogos {autoDetect ? 'ativa' : 'desativada'}
          </span>
          <button className="btn ghost" disabled={initialLoading} onClick={() => void load()}>
            <RefreshCw size={15} /> Atualizar
          </button>
          <button className="btn ghost" onClick={() => void exportProfiles()}>
            <Download size={15} /> Exportar
          </button>
          <button className="btn ghost" onClick={() => void importProfiles()}>
            <Upload size={15} /> Importar
          </button>
        </div>
      </section>

      {initialLoading && <LoadingNotice label="Carregando perfis e processos…" />}
      <LoadError error={loadError} label="os perfis de jogo" onRetry={() => void load(true)} />

      <section className="panel watchdog-card">
        <div className="action-icon"><Radar size={21} /></div>
        <div>
          <h2>Detecção automática de jogos</h2>
          <p>
            O monitor verifica os executáveis a cada 2,5 s. Quando um jogo vinculado inicia, o perfil é
            aplicado; ao fechar, o plano de energia, Game Bar e notificações voltam ao estado anterior.
            Perfis sem executável ou texto de título vinculado e com aplicação automática desligada são ignorados.
          </p>
        </div>
        <span className={`badge ${autoDetect ? 'on' : 'off'}`}>
          <Zap size={12} /> {autoDetect ? 'ativa' : 'desativada'}
        </span>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2><Gamepad2 size={17} /> {editing ? 'Editar perfil' : 'Novo perfil'}</h2>
          {editing && <button className="btn ghost" onClick={() => { setDraft(blankProfile()); setEditing(false) }}>Cancelar</button>}
        </div>
        <div className="form-grid">
          <label>
            <span>Nome do perfil</span>
            <input value={draft.name} placeholder="Ex.: Cyberpunk 2077" onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <label className="wide">
            <span>Caminho do executável</span>
            <input value={draft.exePath} placeholder="C:\Jogos\game.exe" onChange={(event) => setDraft({ ...draft, exePath: event.target.value })} />
          </label>
          <label className="wide">
            <span><Radar size={13} /> Texto no título da janela (opcional)</span>
            <input value={draft.titleMatch ?? ''} placeholder="Ex.: Counter-Strike" onChange={(event) => setDraft({ ...draft, titleMatch: event.target.value })} />
          </label>
          <label>
            <span><Gauge size={13} /> Plano de energia</span>
            <select value={draft.powerPlan} onChange={(event) => setDraft({ ...draft, powerPlan: event.target.value as GameProfile['powerPlan'] })}>
              <option value="balanced">{POWER_LABELS.balanced}</option>
              <option value="high">{POWER_LABELS.high}</option>
              <option value="ultimate">{POWER_LABELS.ultimate}</option>
            </select>
          </label>
          <label>
            <span><Crosshair size={13} /> Prioridade do processo</span>
            <select value={draft.processPriority} onChange={(event) => setDraft({ ...draft, processPriority: event.target.value as GameProfile['processPriority'] })}>
              <option value="normal">{PRIORITY_LABELS.normal}</option>
              <option value="above">{PRIORITY_LABELS.above}</option>
              <option value="high">{PRIORITY_LABELS.high}</option>
            </select>
          </label>
          <label className="toggle-label">
            <input type="checkbox" checked={draft.disableGameBar} onChange={(event) => setDraft({ ...draft, disableGameBar: event.target.checked })} />
            <span><MonitorOff size={13} /> Desativar Game Bar / DVR</span>
          </label>
          <label className="toggle-label">
            <input type="checkbox" checked={draft.disableNotifications} onChange={(event) => setDraft({ ...draft, disableNotifications: event.target.checked })} />
            <span><BellOff size={13} /> Silenciar notificações</span>
          </label>
          <label className="toggle-label">
            <input type="checkbox" checked={draft.autoApply !== false} onChange={(event) => setDraft({ ...draft, autoApply: event.target.checked })} />
            <span><Radar size={13} /> Aplicar automaticamente ao detectar o jogo</span>
          </label>
          <label className="wide">
            <span><Terminal size={13} /> Comandos PowerShell personalizados</span>
            <textarea rows={3} value={draft.customCommands} placeholder="Comandos executados ao ativar o perfil" onChange={(event) => setDraft({ ...draft, customCommands: event.target.value })} />
          </label>
        </div>
        <div className="form-actions">
          <button className="btn primary" onClick={() => void save()}><Save size={15} /> Salvar perfil</button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Perfis salvos</h2></div>
        {initialLoading && <LoadingNotice label="Carregando perfis…" />}
        {!loadError && !initialLoading && profiles.length === 0 && <p className="empty">Nenhum perfil salvo ainda.</p>}
        <div className="profile-list">
          {!loadError && profiles.map((profile) => {
            const hasTrigger = !!(profile.exePath?.trim() || profile.titleMatch?.trim())
            const canAuto = hasTrigger && profile.autoApply !== false
            return (
              <div className="profile-row" key={profile.id}>
                <div className="profile-main">
                  <strong>{profile.name}</strong>
                  <small>
                    {profile.exePath || 'Sem executável vinculado'}
                    {profile.titleMatch ? ` • título: ${profile.titleMatch}` : ''}
                  </small>
                </div>
                <span
                  className={`badge ${canAuto ? 'reboot' : 'off'} auto-badge`}
                  title={canAuto
                    ? 'Detecção automática de jogos ativa para este perfil.'
                    : 'Detecção automática de jogos indisponível: vincule um executável ou um texto do título e ative a aplicação automática.'}
                  aria-disabled={!canAuto}
                >
                  <Radar size={12} /> {canAuto ? 'auto' : 'auto indisponível'}
                </span>
                {activeIds.includes(profile.id) && (
                  <span className="badge on"><Zap size={12} /> em sessão</span>
                )}
                <span className="badge">{POWER_LABELS[profile.powerPlan]}</span>
                <span className="badge">{PRIORITY_LABELS[profile.processPriority]}</span>
                <button className="btn ghost small" onClick={() => { setDraft(profile); setEditing(true) }}>Editar</button>
                <button className="btn ghost small danger-text" title="Excluir perfil" onClick={() => askDelete(profile)}>
                  <Trash2 size={14} />
                </button>
                <button className="btn primary small" disabled={busy} onClick={() => void activate(profile.id)}>
                  <Play size={14} /> {activeId === profile.id ? 'Ativando…' : 'Ativar'}
                </button>
              </div>
            )
          })}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Processos em execução</h2>
          <span className="muted">
            {visibleProcesses.length} de {running.length} — clique para vincular ao formulário
          </span>
        </div>
        <div className="filter-row compact">
          <div className="search-box">
            <Search size={16} />
            <input
              value={processQuery}
              onChange={(event) => setProcessQuery(event.target.value)}
              placeholder="Buscar processo ou título…"
            />
          </div>
        </div>
        <div className="process-grid">
          {initialLoading && <LoadingNotice label="Carregando processos…" />}
          {!loadError && !initialLoading && visibleProcesses.length === 0 && (
            <p className="empty">Nenhum processo com janela corresponde à busca.</p>
          )}
          {!loadError && visibleProcesses.map((game) => (
            <button key={game.pid} className="process-chip" onClick={() => pickProcess(game)}>
              <Gamepad2 size={14} />
              <span><strong>{game.name}</strong><small>{game.path}</small></span>
              <Plus size={13} />
            </button>
          ))}
        </div>
      </section>

      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
