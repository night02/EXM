import { useCallback, useEffect, useState } from 'react'
import {
  Activity, Cpu, Gauge, HardDrive, MemoryStick, Monitor,
  Thermometer, Wifi, ArrowRight, RefreshCw, Gamepad2, SlidersHorizontal
} from 'lucide-react'
import type { AppSettings, HardwareInfo, SensorInfo } from '../../../shared/types'
import type { Notify, Tab } from '../App'
import { LoadError, LoadingNotice } from '../components/LoadState'
import { errorText, formatClock } from '../format'

interface Props {
  onNavigate: (tab: Tab) => void
  notify: Notify
  settings: AppSettings
}

const emptyInfo: HardwareInfo = {
  cpu: '—', cpuCores: 0, gpu: [], ramGb: 0, motherboard: '—',
  bios: '—', os: '—', disks: [], network: []
}
const emptySensors: SensorInfo = {
  source: '—', cpuTemp: null, gpuTemp: null, cpuLoad: null, ramUsedGb: null,
  cpuFan: null, gpuFan: null, gpuLoad: null
}

function num(value: number | null | undefined, suffix = ''): string {
  return value === null || value === undefined ? '—' : `${value}${suffix}`
}

export default function Dashboard({ onNavigate, notify, settings }: Props) {
  const [info, setInfo] = useState<HardwareInfo>(emptyInfo)
  const [sensors, setSensors] = useState<SensorInfo>(emptySensors)
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)

  const refresh = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    else setRefreshing(true)
    try {
      const [hardware, live] = await Promise.all([
        window.api.system.info(),
        window.api.system.sensors()
      ])
      setInfo(hardware)
      setSensors(live)
      setLoadError(null)
      setLastUpdated(new Date())
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao ler dados do sistema: ${errorText(error)}`, 'error')
    } finally {
      if (initial) setInitialLoading(false)
      else setRefreshing(false)
    }
  }, [notify])

  useEffect(() => {
    void refresh(true)
    const timer = window.setInterval(() => { void refresh() }, 15000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const ramPercent = sensors.ramUsedGb !== null && info.ramGb > 0
    ? Math.min(100, Math.round((sensors.ramUsedGb / info.ramGb) * 100))
    : null
  const tempLimit = settings.tempAlertC
  const isHot = (value: number | null) => value !== null && value > tempLimit

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>
            {initialLoading ? 'Coletando informações do sistema…'
              : loadError ? 'Dados desatualizados' : 'Sistema operacional'}
          </strong>
          <span>
            {info.os}
            {lastUpdated && ` • atualizado às ${formatClock(lastUpdated)}`}
            {refreshing && ' • atualizando…'}
          </span>
        </div>
        <button className="btn ghost" onClick={() => void refresh()} disabled={initialLoading || refreshing}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Atualizar
        </button>
      </section>

      {initialLoading && <LoadingNotice label="Carregando hardware e sensores…" />}
      <LoadError
        error={loadError}
        label="os dados do painel"
        onRetry={() => void refresh(true)}
      />

      <div className="stat-grid">
        <div className="stat-card accent">
          <div className="stat-icon"><Cpu size={20} /></div>
          <span className="stat-label">Processador</span>
          <strong className="stat-value">{info.cpu}</strong>
          <small>{info.cpuCores} núcleos físicos</small>
        </div>
        <div className="stat-card">
          <div className="stat-icon"><MemoryStick size={20} /></div>
          <span className="stat-label">Memória RAM</span>
          <strong className="stat-value">{num(info.ramGb, ' GB')}</strong>
          <small>Em uso: {num(sensors.ramUsedGb, ' GB')}{ramPercent !== null ? ` (${ramPercent}%)` : ''}</small>
          {ramPercent !== null && <div className="meter"><i style={{ width: `${ramPercent}%` }} /></div>}
        </div>
        <div className="stat-card">
          <div className="stat-icon"><Monitor size={20} /></div>
          <span className="stat-label">Placa de vídeo</span>
          <strong className="stat-value small-text">{info.gpu[0] || 'Não detectada'}</strong>
          <small>{info.gpu.length > 1 ? `+ ${info.gpu.length - 1} adaptador(es)` : 'GPU primária'}</small>
        </div>
        <div className="stat-card">
          <div className="stat-icon"><Activity size={20} /></div>
          <span className="stat-label">Carga da CPU</span>
          <strong className="stat-value">{num(sensors.cpuLoad, '%')}</strong>
          <small>Fonte: {sensors.source}</small>
        </div>
      </div>

      <div className="two-col">
        <section className="panel">
          <div className="panel-head">
            <h2><Thermometer size={17} /> Temperaturas</h2>
            <span className="muted">limite: {tempLimit} °C</span>
          </div>
          <div className="temp-grid">
            <div className="temp-box">
              <span>CPU</span>
              <strong className={isHot(sensors.cpuTemp) ? 'hot' : ''}>{num(sensors.cpuTemp, ' °C')}</strong>
            </div>
            <div className="temp-box">
              <span>GPU</span>
              <strong className={isHot(sensors.gpuTemp) ? 'hot' : ''}>{num(sensors.gpuTemp, ' °C')}</strong>
            </div>
          </div>
          <p className="hint">Temperatura da CPU via WMI e da GPU via nvidia-smi, quando disponíveis. O alerta na bandeja respeita o limite configurado e tem intervalo mínimo de 5 minutos entre avisos.</p>
        </section>

        <section className="panel">
          <div className="panel-head"><h2><HardDrive size={17} /> Discos</h2><span className="muted">{info.disks.length} unidade(s)</span></div>
          {!initialLoading && !loadError && info.disks.length === 0 && <p className="empty">Nenhum disco detectado.</p>}
          {!loadError && info.disks.map((disk) => {
            const used = disk.sizeGb > 0 ? Math.round(((disk.sizeGb - disk.freeGb) / disk.sizeGb) * 100) : 0
            return (
              <div className="disk-row" key={disk.name}>
                <div className="disk-head"><strong>{disk.name}</strong><span>{disk.freeGb} GB livres / {disk.sizeGb} GB</span></div>
                <div className="meter"><i style={{ width: `${used}%` }} className={used > 85 ? 'danger' : ''} /></div>
              </div>
            )
          })}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head"><h2><Wifi size={17} /> Rede ativa</h2><span className="muted">{info.network.length} adaptador(es)</span></div>
        <div className="chip-row">
          {!initialLoading && !loadError && info.network.length === 0 && <span className="empty">Nenhum adaptador ativo.</span>}
          {!loadError && info.network.map((nic, index) => (
            <div className="chip" key={`${nic.name}-${index}`}>
              <strong>{nic.name || 'Adaptador'}</strong>
              <span>{nic.speed} • {nic.mac}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="quick-grid">
        <button className="quick-card" onClick={() => onNavigate('tweaks')}>
          <SlidersHorizontal size={22} />
          <div><strong>Ajustar tweaks</strong><span>Registry, serviços, energia e rede</span></div>
          <ArrowRight size={17} />
        </button>
        <button className="quick-card" onClick={() => onNavigate('game')}>
          <Gamepad2 size={22} />
          <div><strong>Perfil de jogo</strong><span>Prioridade, plano de energia e foco</span></div>
          <ArrowRight size={17} />
        </button>
        <button className="quick-card" onClick={() => onNavigate('backups')}>
          <Gauge size={22} />
          <div><strong>Criar backup</strong><span>Salve o estado antes de aplicar tweaks</span></div>
          <ArrowRight size={17} />
        </button>
      </div>
    </div>
  )
}
