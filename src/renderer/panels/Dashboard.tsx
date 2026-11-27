import { useCallback, useEffect, useState } from 'react'
import {
  Activity, Cpu, Gauge, HardDrive, MemoryStick, Monitor,
  Thermometer, Wifi, ArrowRight, RefreshCw, Gamepad2, SlidersHorizontal
} from 'lucide-react'
import type { HardwareInfo, SensorInfo } from '../../../shared/types'
import type { Notify, Tab } from '../App'

interface Props {
  onNavigate: (tab: Tab) => void
  notify: Notify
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

export default function Dashboard({ onNavigate, notify }: Props) {
  const [info, setInfo] = useState<HardwareInfo>(emptyInfo)
  const [sensors, setSensors] = useState<SensorInfo>(emptySensors)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const [hardware, live] = await Promise.all([
        window.api.system.info(),
        window.api.system.sensors()
      ])
      setInfo(hardware)
      setSensors(live)
    } catch (error) {
      notify(`Falha ao ler dados do sistema: ${String(error)}`, 'error')
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const ramPercent = sensors.ramUsedGb !== null && info.ramGb > 0
    ? Math.min(100, Math.round((sensors.ramUsedGb / info.ramGb) * 100))
    : null

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{loading ? 'Coletando informações do sistema…' : 'Sistema operacional'}</strong>
          <span>{info.os}</span>
        </div>
        <button className="btn ghost" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} /> Atualizar
        </button>
      </section>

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
          <div className="panel-head"><h2><Thermometer size={17} /> Temperaturas</h2><span className="muted">tempo real</span></div>
          <div className="temp-grid">
            <div className="temp-box">
              <span>CPU</span>
              <strong className={sensors.cpuTemp !== null && sensors.cpuTemp > 80 ? 'hot' : ''}>{num(sensors.cpuTemp, ' °C')}</strong>
            </div>
            <div className="temp-box">
              <span>GPU</span>
              <strong className={sensors.gpuTemp !== null && sensors.gpuTemp > 80 ? 'hot' : ''}>{num(sensors.gpuTemp, ' °C')}</strong>
            </div>
          </div>
          <p className="hint">Temperatura da CPU via WMI e da GPU via nvidia-smi, quando disponíveis.</p>
        </section>

        <section className="panel">
          <div className="panel-head"><h2><HardDrive size={17} /> Discos</h2><span className="muted">{info.disks.length} unidade(s)</span></div>
          {info.disks.length === 0 && <p className="empty">Nenhum disco detectado.</p>}
          {info.disks.map((disk) => {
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
          {info.network.length === 0 && <span className="empty">Nenhum adaptador ativo.</span>}
          {info.network.map((nic, i) => (
            <div className="chip" key={`${nic.name}-${i}`}>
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
