import { useCallback, useEffect, useRef, useState } from 'react'
import {
  LayoutDashboard, SlidersHorizontal, Trash2, Gamepad2, Cpu,
  Archive, Settings as SettingsIcon, ShieldCheck, ShieldAlert,
  Minus, Square, X, RefreshCw, CheckCircle2, AlertCircle, Info, Sparkles
} from 'lucide-react'
import type { AppSettings, LogEntry, TweakState } from '../../shared/types'
import Dashboard from './panels/Dashboard'
import Tweaks from './panels/Tweaks'
import Presets from './panels/Presets'
import Debloat from './panels/Debloat'
import GameMode from './panels/GameMode'
import Hardware from './panels/Hardware'
import Backups from './panels/Backups'
import SettingsPanel from './panels/SettingsPanel'
import { LoadError, LoadingNotice } from './components/LoadState'
import { errorText } from './format'

export type Tab = 'dashboard' | 'tweaks' | 'presets' | 'debloat' | 'game' | 'hardware' | 'backups' | 'settings'
export type Notify = (message: string, kind?: 'info' | 'success' | 'error') => void

interface Toast {
  id: number
  message: string
  kind: 'info' | 'success' | 'error'
}

const NAV_GROUPS: Array<{
  label: string
  items: Array<{ id: Tab; label: string; icon: typeof LayoutDashboard }>
}> = [
  {
    label: 'Painel de controle',
    items: [
      { id: 'dashboard', label: 'Visão geral', icon: LayoutDashboard },
      { id: 'tweaks', label: 'Tweaks', icon: SlidersHorizontal },
      { id: 'presets', label: 'Presets', icon: Sparkles },
      { id: 'debloat', label: 'Limpeza', icon: Trash2 }
    ]
  },
  {
    label: 'Desempenho',
    items: [
      { id: 'game', label: 'Game Mode', icon: Gamepad2 },
      { id: 'hardware', label: 'Hardware', icon: Cpu }
    ]
  },
  {
    label: 'Manutenção',
    items: [
      { id: 'backups', label: 'Backups', icon: Archive },
      { id: 'settings', label: 'Configurações', icon: SettingsIcon }
    ]
  }
]

export default function App() {
  const [tab, setTab] = useState<Tab>('dashboard')
  const [settings, setSettings] = useState<AppSettings>({
    theme: 'dark', runAtStartup: false,
    minimizeToTray: false, gameAutoDetect: true,
    persistentWatchdog: false, gameOverlay: false, tempAlertC: 85
  })
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null)
  const [tweakStates, setTweakStates] = useState<TweakState>({})
  const [tweakCount, setTweakCount] = useState<number | null>(null)
  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [logsClearedAt, setLogsClearedAt] = useState<number | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [bootLoading, setBootLoading] = useState(true)
  const [bootError, setBootError] = useState<string | null>(null)
  const [bootAttempt, setBootAttempt] = useState(0)
  const toastSeq = useRef(0)
  const logBuffer = useRef<LogEntry[]>([])
  const logFlushTimer = useRef<number | null>(null)
  const logsClearedRef = useRef<number | null>(null)

  useEffect(() => { logsClearedRef.current = logsClearedAt }, [logsClearedAt])

  const notify = useCallback<Notify>((message, kind = 'info') => {
    const id = ++toastSeq.current
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }])
    // Falhas também ficam registradas no painel de logs, além do toast.
    if (kind === 'error' && logsClearedRef.current === null) {
      const entry: LogEntry = {
        time: new Date().toISOString(), level: 'error', scope: 'interface', message
      }
      setLogs((prev) => [...prev, entry].slice(-200))
    }
    // Erros permanecem até dispensa explícita; avisos comuns expiram em 4,2 s.
    if (kind !== 'error') {
      window.setTimeout(() => setToasts((prev) => prev.filter((toast) => toast.id !== id)), 4200)
    }
  }, [])

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id))
  }, [])

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    try {
      setSettings(await window.api.settings.set(patch))
    } catch (error) {
      notify(`Falha ao salvar configuração: ${errorText(error)}`, 'error')
    }
  }, [notify])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setBootLoading(true)
      setBootError(null)
      try {
        const [nextSettings, admin, savedLogs, states, version] = await Promise.all([
          window.api.settings.get(),
          window.api.system.isAdmin(),
          window.api.system.readLog(),
          window.api.tweaks.states(),
          window.api.system.version()
        ])
        if (cancelled) return
        setSettings(nextSettings)
        setIsAdmin(admin)
        setLogs(savedLogs)
        setTweakStates(states)
        setAppVersion(version)
      } catch (error) {
        if (!cancelled) setBootError(errorText(error))
      } finally {
        if (!cancelled) setBootLoading(false)
      }
      // A contagem vem do IPC; se falhar, exibimos "indisponível" em vez de um número fixo.
      void window.api.tweaks.list()
        .then((list) => { if (!cancelled) setTweakCount(list.length) })
        .catch(() => { if (!cancelled) setTweakCount(null) })
    }
    void load()
    return () => { cancelled = true }
  }, [bootAttempt])

  useEffect(() => {
    const offLog = window.api.onLog((entry) => {
      logBuffer.current.push(entry)
      if (logFlushTimer.current !== null) return
      logFlushTimer.current = window.setTimeout(() => {
        const batch = logBuffer.current.splice(0)
        if (logsClearedRef.current === null) {
          setLogs((prev) => [...prev, ...batch].slice(-200))
        }
        logFlushTimer.current = null
      }, 250)
    })
    const offSettings = window.api.onSettings((next) => setSettings(next))
    const offStates = window.api.onTweaksStatesChanged((next) => setTweakStates(next))
    return () => {
      offLog()
      offSettings()
      offStates()
      if (logFlushTimer.current !== null) window.clearTimeout(logFlushTimer.current)
    }
  }, [])

  const clearLogsView = useCallback(() => {
    setLogs([])
    logBuffer.current = []
    setLogsClearedAt(Date.now())
  }, [])

  const resumeLogs = useCallback(async () => {
    setLogsClearedAt(null)
    logBuffer.current = []
    try {
      setLogs(await window.api.system.readLog())
      notify('Vista ao vivo retomada.', 'success')
    } catch (error) {
      notify(`Falha ao retomar logs: ${errorText(error)}`, 'error')
    }
  }, [notify])

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])

  const titles: Record<Tab, string> = {
    dashboard: 'Visão geral',
    tweaks: 'Tweaks de sistema',
    presets: 'Presets e histórico',
    debloat: 'Limpeza e debloat',
    game: 'Game Mode',
    hardware: 'Hardware e sensores',
    backups: 'Backup e restauração',
    settings: 'Configurações'
  }

  const hasErrorToast = toasts.some((toast) => toast.kind === 'error')

  return (
    <div className="app">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark"><Cpu size={18} strokeWidth={2.4} /></span>
          <span className="brand-name">NEXUS <b>OPTIMIZER</b></span>
          <span className="brand-version">{appVersion ? `v${appVersion}` : 'versão indisponível'}</span>
        </div>
        <div className="titlebar-drag" />
        <div className="window-controls">
          <button title="Minimizar" onClick={() => void window.api.window.minimize()}><Minus size={15} /></button>
          <button title="Maximizar" onClick={() => void window.api.window.maximize()}><Square size={13} /></button>
          <button className="close" title="Fechar" onClick={() => void window.api.window.close()}><X size={16} /></button>
        </div>
      </header>

      <div className="shell">
        <aside className="sidebar">
          <nav>
            {NAV_GROUPS.map((group) => (
              <div key={group.label}>
                <span className="nav-section-label">{group.label}</span>
                {group.items.map(({ id, label, icon: Icon }) => (
                  <button key={id} className={`nav-item ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
                    <Icon size={18} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-footer">
            <div className={`admin-badge ${isAdmin === null ? 'checking' : isAdmin ? 'ok' : 'warn'}`}>
              {isAdmin === null
                ? <RefreshCw size={16} className="spin" />
                : isAdmin ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
              <span>
                {isAdmin === null
                  ? 'Verificando privilégios…'
                  : isAdmin ? 'Executando como administrador' : 'Sem privilégios elevados'}
              </span>
            </div>
            <p>Sem login • sem telemetria</p>
          </div>
        </aside>

        <main className="content">
          <div className="page-heading">
            <div>
              <span className="eyebrow">Nexus Optimizer</span>
              <h1>{titles[tab]}</h1>
              <p>
                A rede é usada apenas para verificar versões e baixar o instalador de atualizações.
                Nenhum dado do computador é enviado.
              </p>
            </div>
            <div className="heading-status">
              <span className="status-chip ok"><CheckCircle2 size={13} /> Sem telemetria</span>
              <span className="status-chip">
                <Cpu size={13} /> {tweakCount === null ? 'tweaks indisponíveis' : `${tweakCount} tweaks`}
              </span>
            </div>
          </div>

          {bootLoading && <LoadingNotice label="Carregando configurações, privilégios e logs…" />}
          <LoadError
            error={bootError}
            label="os dados iniciais"
            onRetry={() => setBootAttempt((value) => value + 1)}
          />

          {tab === 'dashboard' && (
            <Dashboard onNavigate={setTab} notify={notify} settings={settings} />
          )}
          {tab === 'tweaks' && (
            <Tweaks
              notify={notify}
              states={tweakStates}
              onStatesChange={setTweakStates}
            />
          )}
          {tab === 'presets' && <Presets notify={notify} />}
          {tab === 'debloat' && <Debloat notify={notify} />}
          {tab === 'game' && (
            <GameMode
              notify={notify}
              autoDetect={settings.gameAutoDetect}
              onToggleAutoDetect={(enabled) => void updateSettings({ gameAutoDetect: enabled })}
            />
          )}
          {tab === 'hardware' && <Hardware notify={notify} />}
          {tab === 'backups' && <Backups notify={notify} />}
          {tab === 'settings' && (
            <SettingsPanel
              settings={settings}
              version={appVersion}
              logs={logs}
              logsClearedAt={logsClearedAt}
              onClearLogs={clearLogsView}
              onResumeLogs={() => void resumeLogs()}
              updateSettings={updateSettings}
              notify={notify}
            />
          )}
        </main>
      </div>

      <div
        className="toast-stack"
        aria-live={hasErrorToast ? 'assertive' : 'polite'}
        aria-atomic="false"
      >
        {toasts.map((toast) => (
          <div className={`toast ${toast.kind}`} key={toast.id} role={toast.kind === 'error' ? 'alert' : 'status'}>
            {toast.kind === 'success' ? <CheckCircle2 size={17} /> :
              toast.kind === 'error' ? <AlertCircle size={17} /> : <Info size={17} />}
            <span>{toast.message}</span>
            <button
              className="toast-close"
              title="Fechar notificação"
              aria-label="Fechar notificação"
              onClick={() => dismissToast(toast.id)}
            ><X size={14} /></button>
          </div>
        ))}
      </div>
      <div className="refresh-hint"><RefreshCw size={12} /> Atualização automática ativa</div>
    </div>
  )
}
