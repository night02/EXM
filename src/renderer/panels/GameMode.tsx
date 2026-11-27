import { useEffect, useState } from 'react'
import {
  Gamepad2, Plus, Trash2, Save, Play, RefreshCw, Crosshair,
  Gauge, BellOff, MonitorOff, Terminal, Radar, Zap, Download, Upload
} from 'lucide-react'
import type { GameProfile, RunningGame } from '../../../shared/types'
import type { Notify } from '../App'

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

  const load = async () => {
    const [saved, processes, active] = await Promise.all([
      window.api.game.listProfiles(),
      window.api.game.listRunning(),
      window.api.game.activeSessions()
    ])
    setProfiles(saved)
    setRunning(processes)
    setActiveIds(active)
  }

  useEffect(() => { void load() }, [])

  useEffect(() => {
    const offGameState = window.api.onGameState((state) => {
      setActiveIds((prev) => state.active
        ? [...new Set([...prev, state.profileId])]
        : prev.filter((id) => id !== state.profileId))
      const profile = profiles.find((p) => p.id === state.profileId)
      notify(
        state.active
          ? `Jogo detectado: ${profile?.name || 'perfil'} — perfil aplicado.`
          : `${profile?.name || 'Perfil'} encerrado — estado restaurado.`,
        'success'
      )
    })
    return () => offGameState()
  }, [notify, profiles])

  const save = async () => {
    if (!draft.name.trim()) { notify('Informe um nome para o perfil.', 'error'); return }
    try {
      setProfiles(await window.api.game.saveProfile(draft))
      notify('Perfil salvo.', 'success')
      setDraft(blankProfile())
      setEditing(false)
    } catch (error) {
      notify(`Falha ao salvar: ${String(error)}`, 'error')
    }
  }

  const activate = async (id: string) => {
    setBusy(true)
    setActiveId(id)
    try {
      const results = await window.api.game.activate(id)
      const failed = results.filter((r) => !r.success)
      notify(failed.length
        ? `${failed.length} ação(ões) falharam. Veja os logs.`
        : 'Perfil ativado — plano de energia e prioridade aplicados.',
        failed.length ? 'error' : 'success')
    } finally {
      setBusy(false)
      setActiveId(null)
    }
  }

  const exportProfiles = async () => {
    const outcome = await window.api.game.exportProfiles()
    notify(outcome.saved
      ? `${outcome.count} perfil(is) exportado(s).`
      : 'Exportação cancelada.', outcome.saved ? 'success' : 'info')
  }

  const importProfiles = async () => {
    const outcome = await window.api.game.importProfiles()
    if (outcome.imported) {
      setProfiles(outcome.profiles)
      notify(`${outcome.imported} perfil(is) importado(s).`, 'success')
    } else notify('Nenhum perfil válido importado.', 'error')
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

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{profiles.length} perfil(is) salvo(s) • {activeIds.length} em sessão</strong>
          <span>{running.length} processo(s) com janela detectado(s)</span>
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
          <span className="muted">{autoDetect ? 'Watchdog ativo' : 'Watchdog desligado'}</span>
          <button className="btn ghost" onClick={() => void load()}>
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

      <section className="panel watchdog-card">
        <div className="action-icon"><Radar size={21} /></div>
        <div>
          <h2>Modo reativo</h2>
          <p>
            O monitor verifica os executáveis a cada 2,5 s. Quando um jogo vinculado inicia, o perfil é
            aplicado; ao fechar, o plano de energia, Game Bar e notificações voltam ao estado anterior.
            Perfis sem caminho de executável ou com autoaplicação desligada são ignorados.
          </p>
        </div>
        <span className={`badge ${autoDetect ? 'on' : 'off'}`}>
          <Zap size={12} /> {autoDetect ? 'ativo' : 'inativo'}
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
            <input value={draft.name} placeholder="Ex.: Cyberpunk 2077" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="wide">
            <span>Caminho do executável</span>
            <input value={draft.exePath} placeholder="C:\Jogos\game.exe" onChange={(e) => setDraft({ ...draft, exePath: e.target.value })} />
          </label>
          <label className="wide">
            <span><Radar size={13} /> Texto no título da janela (opcional)</span>
            <input value={draft.titleMatch ?? ''} placeholder="Ex.: Counter-Strike" onChange={(e) => setDraft({ ...draft, titleMatch: e.target.value })} />
          </label>
          <label>
            <span><Gauge size={13} /> Plano de energia</span>
            <select value={draft.powerPlan} onChange={(e) => setDraft({ ...draft, powerPlan: e.target.value as GameProfile['powerPlan'] })}>
              <option value="balanced">Equilibrado</option>
              <option value="high">Alto desempenho</option>
              <option value="ultimate">Desempenho máximo</option>
            </select>
          </label>
          <label>
            <span><Crosshair size={13} /> Prioridade do processo</span>
            <select value={draft.processPriority} onChange={(e) => setDraft({ ...draft, processPriority: e.target.value as GameProfile['processPriority'] })}>
              <option value="normal">Normal</option>
              <option value="above">Acima do normal</option>
              <option value="high">Alta</option>
            </select>
          </label>
          <label className="toggle-label">
            <input type="checkbox" checked={draft.disableGameBar} onChange={(e) => setDraft({ ...draft, disableGameBar: e.target.checked })} />
            <span><MonitorOff size={13} /> Desativar Game Bar / DVR</span>
          </label>
          <label className="toggle-label">
            <input type="checkbox" checked={draft.disableNotifications} onChange={(e) => setDraft({ ...draft, disableNotifications: e.target.checked })} />
            <span><BellOff size={13} /> Silenciar notificações</span>
          </label>
          <label className="toggle-label">
            <input type="checkbox" checked={draft.autoApply !== false} onChange={(e) => setDraft({ ...draft, autoApply: e.target.checked })} />
            <span><Radar size={13} /> Aplicar automaticamente ao detectar o jogo</span>
          </label>
          <label className="wide">
            <span><Terminal size={13} /> Comandos PowerShell personalizados</span>
            <textarea rows={3} value={draft.customCommands} placeholder="Comandos executados ao ativar o perfil" onChange={(e) => setDraft({ ...draft, customCommands: e.target.value })} />
          </label>
        </div>
        <div className="form-actions">
          <button className="btn primary" onClick={() => void save()}><Save size={15} /> Salvar perfil</button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Perfis salvos</h2></div>
        {profiles.length === 0 && <p className="empty">Nenhum perfil salvo ainda.</p>}
        <div className="profile-list">
          {profiles.map((profile) => (
            <div className="profile-row" key={profile.id}>
              <div className="profile-main">
                <strong>{profile.name}</strong>
                <small>
                  {profile.exePath || 'Sem executável vinculado'}
                  {profile.titleMatch ? ` • título: ${profile.titleMatch}` : ''}
                </small>
              </div>
              {profile.autoApply !== false && profile.exePath && (
                <span className="badge reboot"><Radar size={12} /> auto</span>
              )}
              {activeIds.includes(profile.id) && (
                <span className="badge on"><Zap size={12} /> em sessão</span>
              )}
              <span className="badge">{profile.powerPlan}</span>
              <span className="badge">{profile.processPriority}</span>
              <button className="btn ghost small" onClick={() => { setDraft(profile); setEditing(true) }}>Editar</button>
              <button
                className="btn ghost small danger-text"
                onClick={async () => {
                  setProfiles(await window.api.game.deleteProfile(profile.id))
                  if (draft.id === profile.id) { setDraft(blankProfile()); setEditing(false) }
                }}
              ><Trash2 size={14} /></button>
              <button className="btn primary small" disabled={busy} onClick={() => void activate(profile.id)}>
                <Play size={14} /> {activeId === profile.id ? 'Ativando…' : 'Ativar'}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Processos em execução</h2><span className="muted">clique para vincular ao formulário</span></div>
        <div className="process-grid">
          {running.length === 0 && <p className="empty">Nenhum processo com janela detectado.</p>}
          {running.slice(0, 40).map((game) => (
            <button key={game.pid} className="process-chip" onClick={() => pickProcess(game)}>
              <Gamepad2 size={14} />
              <span><strong>{game.name}</strong><small>{game.path}</small></span>
              <Plus size={13} />
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
