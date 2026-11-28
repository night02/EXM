import { useEffect, useRef, useState } from 'react'
import {
  Settings as SettingsIcon, Moon, Sun, LogIn,
  FolderOpen, TerminalSquare, Trash2, RefreshCw, Gamepad2,
  MonitorPlay, ThermometerSun, FileDown, Package
} from 'lucide-react'
import type { AppSettings, LogEntry } from '../../../shared/types'
import type { Notify } from '../App'

interface Props {
  settings: AppSettings
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  logs: LogEntry[]
  notify: Notify
}

export default function SettingsPanel({ settings, updateSettings, logs, notify }: Props) {
  const [recentLogs, setRecentLogs] = useState<LogEntry[]>(logs)
  const [logQuery, setLogQuery] = useState('')
  const [logLevel, setLogLevel] = useState<'all' | LogEntry['level']>('all')
  const [tempAlert, setTempAlert] = useState(settings.tempAlertC || 85)
  const tempTimer = useRef<number | null>(null)

  useEffect(() => { setRecentLogs(logs.slice(-200).reverse()) }, [logs])
  useEffect(() => { setTempAlert(settings.tempAlertC || 85) }, [settings.tempAlertC])
  useEffect(() => () => {
    if (tempTimer.current !== null) window.clearTimeout(tempTimer.current)
  }, [])

  const changeTemperature = (value: number) => {
    setTempAlert(value)
    if (tempTimer.current !== null) window.clearTimeout(tempTimer.current)
    tempTimer.current = window.setTimeout(() => {
      tempTimer.current = null
      void updateSettings({ tempAlertC: value })
    }, 300)
  }

  const filteredLogs = recentLogs.filter((entry) => {
    const matchLevel = logLevel === 'all' || entry.level === logLevel
    const text = `${entry.level} ${entry.scope} ${entry.message}`.toLowerCase()
    return matchLevel && text.includes(logQuery.toLowerCase())
  })

  const rows = [
    {
      icon: settings.theme === 'dark' ? Moon : Sun,
      label: 'Tema escuro',
      description: 'Alterna entre os temas claro e escuro da interface.',
      checked: settings.theme === 'dark',
      change: (v: boolean) => void updateSettings({ theme: v ? 'dark' : 'light' })
    },
    {
      icon: LogIn,
      label: 'Iniciar com o Windows',
      description: 'Adiciona o aplicativo aos itens de inicialização do usuário atual.',
      checked: settings.runAtStartup,
      change: (v: boolean) => void updateSettings({ runAtStartup: v })
    },
    {
      icon: FolderOpen,
      label: 'Minimizar para bandeja ao fechar',
      description: 'O botão X esconde a janela; use o ícone na bandeja ou o menu de contexto para sair.',
      checked: settings.minimizeToTray,
      change: (v: boolean) => void updateSettings({ minimizeToTray: v })
    },
    {
      icon: Gamepad2,
      label: 'Detecção automática de jogos',
      description: 'Aplica o perfil quando o executável do jogo inicia e restaura o estado anterior ao fechar.',
      checked: settings.gameAutoDetect,
      change: (v: boolean) => void updateSettings({ gameAutoDetect: v })
    },
    {
      icon: Gamepad2,
      label: 'Watchdog persistente (opt-in)',
      description: 'Mantém o monitor de jogos ativo mesmo após fechar a janela; o app continua na bandeja. Combine com "Iniciar com o Windows".',
      checked: settings.persistentWatchdog,
      change: (v: boolean) => void updateSettings({ persistentWatchdog: v })
    },
    {
      icon: MonitorPlay,
      label: 'Overlay de jogo',
      description: 'Exibe FPS, carga de CPU/GPU e temperatura em uma janela pequena sempre no topo durante perfis ativos.',
      checked: settings.gameOverlay,
      change: (v: boolean) => void updateSettings({ gameOverlay: v })
    }
  ]

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head"><h2><SettingsIcon size={17} /> Preferências</h2></div>
        {rows.map(({ icon: Icon, label, description, checked, change }) => (
          <div className="setting-row" key={label}>
            <div className="setting-icon"><Icon size={18} /></div>
            <div className="setting-text"><strong>{label}</strong><span>{description}</span></div>
            <button
              className={`switch ${checked ? 'on' : ''}`}
              role="switch"
              aria-checked={checked}
              aria-label={label}
              onClick={() => change(!checked)}
            ><i /></button>
          </div>
        ))}
      </section>

      <section className="panel">
        <div className="setting-row">
          <div className="setting-icon"><ThermometerSun size={18} /></div>
          <div className="setting-text">
            <strong>Alerta de temperatura: {tempAlert}°C</strong>
            <span>Aviso na bandeja quando CPU ou GPU passar do limite (mínimo 10 segundos entre avisos).</span>
          </div>
          <input
            className="temp-slider"
            type="range"
            min={50}
            max={110}
            value={tempAlert}
            onChange={(e) => changeTemperature(Number(e.target.value))}
          />
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><Package size={17} /> Empacotamento e diagnóstico</h2></div>
        <div className="setting-row">
          <div className="setting-icon"><FileDown size={18} /></div>
          <div className="setting-text">
            <strong>Exportar relatório de diagnóstico</strong>
            <span>Inclui hardware, sensores, tweaks, perfis, backups, histórico e logs — arquivo local em TXT ou JSON.</span>
          </div>
          <button
            className="btn secondary"
            onClick={() => void window.api.system.exportDiagnostics().then((r) => {
              notify(r.saved ? 'Relatório exportado.' : 'Exportação cancelada.', r.saved ? 'success' : 'info')
            })}
          >
            <FileDown size={15} /> Exportar
          </button>
        </div>
        <p className="hint">
          Modo portátil: crie um arquivo <code>portable-mode.json</code> vazio ao lado do executável para guardar dados e backups nessa pasta.
        </p>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2><TerminalSquare size={17} /> Logs do aplicativo</h2>
          <div className="bulk-actions">
            <button className="btn ghost small" onClick={() => void window.api.system.openLogs()}>
              <FolderOpen size={14} /> Abrir arquivo
            </button>
            <button className="btn ghost small" onClick={() => setRecentLogs(logs.slice(-200).reverse())}>
              <RefreshCw size={14} /> Atualizar
            </button>
            <button className="btn ghost small" onClick={() => setRecentLogs([])}>
              <Trash2 size={14} /> Limpar vista
            </button>
          </div>
        </div>
        <div className="filter-row compact">
          <div className="search-box">
            <TerminalSquare size={15} />
            <input value={logQuery} onChange={(e) => setLogQuery(e.target.value)} placeholder="Filtrar mensagens, escopo…" />
          </div>
          <select value={logLevel} onChange={(e) => setLogLevel(e.target.value as typeof logLevel)}>
            <option value="all">Todos os níveis</option>
            <option value="info">info</option>
            <option value="success">success</option>
            <option value="warn">warn</option>
            <option value="error">error</option>
          </select>
          <span className="muted">{filteredLogs.length} de {recentLogs.length}</span>
        </div>
        <div className="log-viewer">
          {filteredLogs.length === 0 && <p className="empty">Nenhum evento encontrado.</p>}
          {filteredLogs.map((entry, i) => (
            <div className={`log-line ${entry.level}`} key={`${entry.time}-${i}`}>
              <span className="log-time">{entry.time ? entry.time.slice(11, 19) : '--:--:--'}</span>
              <span className="log-level">{entry.level}</span>
              <span className="log-scope">[{entry.scope}]</span>
              <span className="log-message">{entry.message}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel about-card">
        <div>
          <h2>Nexus Optimizer v0.5.8</h2>
          <p>Reimplementação local de utilitários de otimização para Windows. Sem login, sem backend, sem telemetria e sem assinatura. A única conexão é a consulta de versão no GitHub.</p>
        </div>
        <span className="badge on">Sem telemetria</span>
      </section>
    </div>
  )
}
