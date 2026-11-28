import { useEffect, useRef, useState } from 'react'
import {
  Settings as SettingsIcon, Moon, Sun, LogIn,
  FolderOpen, TerminalSquare, Trash2, RefreshCw, Gamepad2,
  MonitorPlay, ThermometerSun, FileDown, Package, Radar, Download
} from 'lucide-react'
import type { AppSettings, LogEntry, UpdateInfo, UpdateStatus } from '../../../shared/types'
import type { Notify } from '../App'
import { errorText, formatClock } from '../format'

interface Props {
  settings: AppSettings
  version: string | null
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  logs: LogEntry[]
  logsClearedAt: number | null
  onClearLogs: () => void
  onResumeLogs: () => void
  notify: Notify
}

export default function SettingsPanel({
  settings, version, updateSettings, logs, logsClearedAt, onClearLogs, onResumeLogs, notify
}: Props) {
  const [recentLogs, setRecentLogs] = useState<LogEntry[]>(logs)
  const [logQuery, setLogQuery] = useState('')
  const [logLevel, setLogLevel] = useState<'all' | LogEntry['level']>('all')
  const [tempAlert, setTempAlert] = useState(settings.tempAlertC || 85)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const tempTimer = useRef<number | null>(null)
  const checkingRef = useRef(false)
  const installingRef = useRef(false)

  useEffect(() => { setRecentLogs(logs.slice(-200).reverse()) }, [logs])
  useEffect(() => { setTempAlert(settings.tempAlertC || 85) }, [settings.tempAlertC])
  useEffect(() => () => {
    if (tempTimer.current !== null) window.clearTimeout(tempTimer.current)
  }, [])

  useEffect(() => {
    const off = window.api.onUpdateStatus((next) => {
      setUpdateStatus(next)
      if (next.status === 'checking') setChecking(true)
      if (next.status === 'downloading' || next.status === 'installing') setInstalling(true)
      if (next.status === 'done') {
        // "done" também é enviado ao final de uma simples verificação.
        setChecking(false)
        if (installingRef.current) {
          setInstalling(false)
          notify(next.message || 'Atualização concluída. O app será reiniciado.', 'success')
        }
      } else if (next.status === 'error') {
        setChecking(false)
        if (installingRef.current) {
          setInstalling(false)
          notify(next.message || 'Falha ao atualizar o aplicativo.', 'error')
        } else if (!checkingRef.current) {
          notify(next.message || 'Falha ao atualizar o aplicativo.', 'error')
        }
      }
    })
    return () => off()
  }, [notify])

  const changeTemperature = (value: number) => {
    setTempAlert(value)
    if (tempTimer.current !== null) window.clearTimeout(tempTimer.current)
    tempTimer.current = window.setTimeout(() => {
      tempTimer.current = null
      void updateSettings({ tempAlertC: value })
    }, 300)
  }

  const checkUpdates = async () => {
    checkingRef.current = true
    setChecking(true)
    setUpdateError(null)
    try {
      const info = await window.api.update.check()
      setUpdateInfo(info)
      if (!info) notify('Você já está na versão mais recente.', 'info')
    } catch (error) {
      setUpdateError(errorText(error))
      notify(`Falha ao verificar atualizações: ${errorText(error)}`, 'error')
    } finally {
      checkingRef.current = false
      setChecking(false)
    }
  }

  const installUpdate = async () => {
    installingRef.current = true
    setInstalling(true)
    setUpdateError(null)
    try {
      const started = await window.api.update.install()
      if (started) notify('Instalador iniciado. Siga as instruções na tela.', 'success')
      else {
        setUpdateError('O instalador não pôde ser iniciado.')
        notify('O instalador não pôde ser iniciado. Veja os logs.', 'error')
      }
    } catch (error) {
      setUpdateError(errorText(error))
      notify(`Falha ao iniciar a atualização: ${errorText(error)}`, 'error')
    } finally {
      installingRef.current = false
      setInstalling(false)
    }
  }

  const openLogs = async () => {
    try {
      const result = await window.api.system.openLogs()
      if (!result.ok) notify(result.error || 'Não foi possível abrir o arquivo de log.', 'error')
    } catch (error) {
      notify(`Falha ao abrir logs: ${errorText(error)}`, 'error')
    }
  }

  const exportDiagnostics = async () => {
    try {
      const result = await window.api.system.exportDiagnostics()
      if (result.ok && result.saved) {
        notify(`Relatório exportado: ${result.path || 'arquivo salvo'}.`, 'success')
      } else if (!result.ok) {
        notify(result.error || 'Falha ao exportar o relatório.', 'error')
      } else notify('Exportação cancelada.', 'info')
    } catch (error) {
      notify(`Falha ao exportar relatório: ${errorText(error)}`, 'error')
    }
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
      change: (value: boolean) => void updateSettings({ theme: value ? 'dark' : 'light' })
    },
    {
      icon: LogIn,
      label: 'Iniciar com o Windows',
      description: 'Adiciona o aplicativo aos itens de inicialização do usuário atual.',
      checked: settings.runAtStartup,
      change: (value: boolean) => void updateSettings({ runAtStartup: value })
    },
    {
      icon: FolderOpen,
      label: 'Minimizar para bandeja ao fechar',
      description: 'O botão X esconde a janela; use o ícone na bandeja ou o menu de contexto para sair.',
      checked: settings.minimizeToTray,
      change: (value: boolean) => void updateSettings({ minimizeToTray: value })
    },
    {
      icon: Gamepad2,
      label: 'Detecção automática de jogos',
      description: 'Aplica o perfil quando o executável do jogo inicia e restaura o estado anterior ao fechar.',
      checked: settings.gameAutoDetect,
      change: (value: boolean) => void updateSettings({ gameAutoDetect: value })
    },
    {
      icon: Radar,
      label: 'Monitor persistente (opt-in)',
      description: 'Mantém a detecção automática de jogos ativa mesmo após fechar a janela; o app continua na bandeja. Combine com "Iniciar com o Windows".',
      checked: settings.persistentWatchdog,
      change: (value: boolean) => void updateSettings({ persistentWatchdog: value })
    },
    {
      icon: MonitorPlay,
      label: 'Overlay de jogo',
      description: 'Exibe FPS, carga de CPU/GPU e temperatura em uma janela pequena sempre no topo durante perfis ativos.',
      checked: settings.gameOverlay,
      change: (value: boolean) => void updateSettings({ gameOverlay: value })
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

      <section className="panel update-card">
        <div className="panel-head">
          <h2><Download size={17} /> Atualizações</h2>
          <span className="muted">versão atual: {version ? `v${version}` : 'indisponível'}</span>
        </div>
        <div className="setting-row">
          <div className="setting-icon"><RefreshCw size={18} /></div>
          <div className="setting-text">
            <strong>{updateInfo ? `Nova versão disponível: v${updateInfo.version}` : 'Verificar novas versões'}</strong>
            <span>
              {updateInfo?.notes
                ? updateInfo.notes
                : 'A consulta usa a rede somente para verificar versões e baixar o instalador; nada é enviado sobre este computador.'}
            </span>
          </div>
          <div className="bulk-actions">
            <button className="btn ghost" disabled={checking || installing} onClick={() => void checkUpdates()}>
              <RefreshCw size={14} className={checking ? 'spin' : ''} />
              {checking ? 'Verificando…' : 'Verificar'}
            </button>
            <button
              className="btn primary"
              disabled={!updateInfo || installing}
              onClick={() => void installUpdate()}
            >
              <Download size={14} /> {installing ? 'Atualizando…' : 'Atualizar agora'}
            </button>
          </div>
        </div>
        {updateInfo && (
          <p className="hint">
            Instalador: {updateInfo.assetName || 'não informado'} •{' '}
            <a href={updateInfo.releaseUrl} target="_blank" rel="noreferrer">ver notas da versão</a>
          </p>
        )}
        {updateInfo?.digest && <p className="hint">Resumo do pacote: <code>{updateInfo.digest}</code></p>}
        {updateStatus?.message && <p className="hint">Último evento: {updateStatus.message}</p>}
        {updateError && <p className="hint error-line">{updateError}</p>}
        <p className="hint">A instalação pode solicitar privilégios de administrador e reiniciar o aplicativo ao concluir.</p>
      </section>

      <section className="panel">
        <div className="setting-row">
          <div className="setting-icon"><ThermometerSun size={18} /></div>
          <div className="setting-text">
            <strong>Alerta de temperatura: {tempAlert}°C</strong>
            <span>Aviso na bandeja quando CPU ou GPU passar do limite (mínimo de 5 minutos entre avisos).</span>
          </div>
          <input
            className="temp-slider"
            type="range"
            min={50}
            max={110}
            value={tempAlert}
            onChange={(event) => changeTemperature(Number(event.target.value))}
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
          <button className="btn secondary" onClick={() => void exportDiagnostics()}>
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
            <button className="btn ghost small" onClick={() => void openLogs()}>
              <FolderOpen size={14} /> Abrir arquivo
            </button>
            <button className="btn ghost small" onClick={() => setRecentLogs(logs.slice(-200).reverse())}>
              <RefreshCw size={14} /> Atualizar
            </button>
            <button className="btn ghost small" onClick={onClearLogs}>
              <Trash2 size={14} /> Limpar vista
            </button>
            {logsClearedAt !== null && (
              <button className="btn secondary small" onClick={onResumeLogs}>
                <RefreshCw size={14} /> Retomar ao vivo
              </button>
            )}
          </div>
        </div>
        {logsClearedAt !== null && (
          <p className="hint log-paused">
            Vista limpa às {formatClock(logsClearedAt)} e pausada. Novos eventos não aparecem até retomar.
          </p>
        )}
        <div className="filter-row compact">
          <div className="search-box">
            <TerminalSquare size={15} />
            <input value={logQuery} onChange={(event) => setLogQuery(event.target.value)} placeholder="Filtrar mensagens, escopo…" />
          </div>
          <select value={logLevel} onChange={(event) => setLogLevel(event.target.value as typeof logLevel)}>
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
          {filteredLogs.map((entry, index) => (
            <div className={`log-line ${entry.level}`} key={`${entry.time}-${index}`}>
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
          <h2>Nexus Optimizer {version ? `v${version}` : '(versão indisponível)'}</h2>
          <p>
            Reimplementação local de utilitários de otimização para Windows. Sem login, sem backend, sem
            telemetria e sem assinatura. A rede é usada apenas para verificar versões e baixar o instalador
            de atualizações; nenhum dado do computador é enviado.
          </p>
        </div>
        <span className="badge on">Sem telemetria</span>
      </section>
    </div>
  )
}
