import { useCallback, useEffect, useRef, useState } from 'react'
import {
  LayoutDashboard, SlidersHorizontal, Trash2, Gamepad2, Cpu,
  Archive, Settings as SettingsIcon, ShieldCheck, ShieldAlert,
  Minus, Square, X, RefreshCw, CheckCircle2, AlertCircle, Info, Sparkles
} from 'lucide-react'
import type { AppSettings, LogEntry } from '../../shared/types'
import Dashboard from './panels/Dashboard'
import Tweaks from './panels/Tweaks'
import Presets from './panels/Presets'
import Debloat from './panels/Debloat'
import GameMode from './panels/GameMode'
import Hardware from './panels/Hardware'
import Backups from './panels/Backups'
import SettingsPanel from './panels/SettingsPanel'

export type Tab = 'dashboard' | 'tweaks' | 'presets' | 'debloat' | 'game' | 'hardware' | 'backups' | 'settings'
export type Notify = (message: string, kind?: 'info' | 'success' | 'error') => void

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
  const [isAdmin, setIsAdmin] = useState(false)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [toast, setToast] = useState<{ message: string; kind: string } | null>(null)
  const toastTimer = useRef<number | null>(null)
  const logBuffer = useRef<LogEntry[]>([])
  const logFlushTimer = useRef<number | null>(null)

  const notify = useCallback<Notify>((message, kind = 'info') => {
    setToast({ message, kind })
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 4200)
  }, [])

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    try {
      setSettings(await window.api.settings.set(patch))
    } catch (error) {
      notify(`Falha ao salvar configuração: ${String(error)}`, 'error')
    }
  }, [notify])

  useEffect(() => {
    void window.api.settings.get().then(setSettings)
    void window.api.system.isAdmin().then(setIsAdmin)
    void window.api.system.readLog().then(setLogs)
    const offLog = window.api.onLog((entry) => {
      logBuffer.current.push(entry)
      if (logFlushTimer.current !== null) return
      logFlushTimer.current = window.setTimeout(() => {
        const batch = logBuffer.current.splice(0)
        setLogs((prev) => [...prev, ...batch].slice(-200))
        logFlushTimer.current = null
      }, 250)
    })
    const offSettings = window.api.onSettings((next) => setSettings(next))
    return () => {
      offLog()
      offSettings()
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
      if (logFlushTimer.current !== null) window.clearTimeout(logFlushTimer.current)
    }
  }, [])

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

  return (
    <div className="app">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark"><Cpu size={18} strokeWidth={2.4} /></span>
          <span className="brand-name">NEXUS <b>OPTIMIZER</b></span>
          <span className="brand-version">v0.5.8</span>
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
            <div className={`admin-badge ${isAdmin ? 'ok' : 'warn'}`}>
              {isAdmin ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
              <span>{isAdmin ? 'Executando como administrador' : 'Sem privilégios elevados'}</span>
            </div>
            <p>Sem login • sem telemetria</p>
          </div>
        </aside>

        <main className="content">
          <div className="page-heading">
            <div>
              <span className="eyebrow">Nexus Optimizer</span>
              <h1>{titles[tab]}</h1>
              <p>Ajustes locais, backups e monitoramento em um só lugar. A única conexão externa é a verificação de versão.</p>
            </div>
            <div className="heading-status">
              <span className="status-chip ok"><CheckCircle2 size={13} /> Sem telemetria</span>
              <span className="status-chip"><Cpu size={13} /> 111 tweaks</span>
            </div>
          </div>

          {tab === 'dashboard' && <Dashboard onNavigate={setTab} notify={notify} />}
          {tab === 'tweaks' && <Tweaks notify={notify} />}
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
            <SettingsPanel settings={settings} logs={logs} updateSettings={updateSettings} notify={notify} />
          )}
        </main>
      </div>

      {toast && (
        <div className={`toast ${toast.kind}`}>
          {toast.kind === 'success' ? <CheckCircle2 size={17} /> :
            toast.kind === 'error' ? <AlertCircle size={17} /> : <Info size={17} />}
          <span>{toast.message}</span>
        </div>
      )}
      <div className="refresh-hint"><RefreshCw size={12} /> Atualização automática ativa</div>
    </div>
  )
}
