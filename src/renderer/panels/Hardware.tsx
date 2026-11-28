import { useCallback, useEffect, useState } from 'react'
import {
  Cpu, Monitor, MemoryStick, HardDrive, Wifi, Activity,
  Thermometer, RefreshCw, CircuitBoard, Database, Fan, Gauge,
  BatteryCharging, HeartPulse
} from 'lucide-react'
import type {
  HardwareInfo, SensorInfo, DiskHealth, BatteryHealth
} from '../../../shared/types'
import type { Notify } from '../App'

interface Props { notify: Notify }

const empty: HardwareInfo = {
  cpu: '—', cpuCores: 0, gpu: [], ramGb: 0, motherboard: '—',
  bios: '—', os: '—', disks: [], network: []
}

interface Sample { cpu: number; gpu: number; temp: number }

function Sparkline({ values, color, label }: { values: number[]; color: string; label: string }) {
  const max = Math.max(100, ...values)
  const points = values.length > 1
    ? values.map((v, i) => `${(i / (values.length - 1)) * 100},${34 - (Math.max(0, Math.min(v, max)) / max) * 30}`).join(' ')
    : ''
  return (
    <div className="spark-card">
      <span>{label}</span>
      <svg viewBox="0 0 100 36" preserveAspectRatio="none" aria-label={label}>
        {points && <polyline points={points} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  )
}

export default function Hardware({ notify }: Props) {
  const [info, setInfo] = useState<HardwareInfo>(empty)
  const [sensors, setSensors] = useState<SensorInfo>({
    source: '—', cpuTemp: null, gpuTemp: null, cpuLoad: null, ramUsedGb: null,
    cpuFan: null, gpuFan: null, gpuLoad: null
  })
  const [disks, setDisks] = useState<DiskHealth[]>([])
  const [battery, setBattery] = useState<BatteryHealth | null>(null)
  const [samples, setSamples] = useState<Sample[]>([])
  const [loading, setLoading] = useState(false)

  const loadStatic = useCallback(async () => {
    try { setInfo(await window.api.system.info()) } catch (error) {
      notify(`Falha ao consultar hardware: ${String(error)}`, 'error')
    }
  }, [notify])

  const loadSensors = useCallback(async () => {
    try {
      const live = await window.api.system.sensors()
      setSensors(live)
      setSamples((prev) => [...prev.slice(-39), {
        cpu: live.cpuLoad ?? 0,
        gpu: live.gpuLoad ?? 0,
        temp: Math.max(live.cpuTemp ?? 0, live.gpuTemp ?? 0)
      }])
    } catch (error) {
      notify(`Falha ao consultar sensores: ${String(error)}`, 'error')
    }
  }, [notify])

  const loadHealth = useCallback(async () => {
    try {
      const [health, power] = await Promise.all([
        window.api.system.diskHealth(),
        window.api.system.batteryHealth()
      ])
      setDisks(health)
      setBattery(power)
    } catch (error) {
      notify(`Falha ao consultar saúde do sistema: ${String(error)}`, 'error')
    }
  }, [notify])

  const refresh = useCallback(async () => {
    setLoading(true)
    await Promise.all([loadStatic(), loadSensors(), loadHealth()])
    setLoading(false)
  }, [loadStatic, loadSensors, loadHealth])

  useEffect(() => {
    void refresh()
    // Dados estaticos e SMART nao mudam a cada 5s; apenas sensores precisam de alta frequencia.
    const sensorTimer = window.setInterval(() => { void loadSensors() }, 5000)
    const healthTimer = window.setInterval(() => { void loadHealth() }, 60000)
    return () => {
      window.clearInterval(sensorTimer)
      window.clearInterval(healthTimer)
    }
  }, [refresh, loadSensors, loadHealth])

  const rows = [
    { icon: Cpu, label: 'Processador', value: `${info.cpu} (${info.cpuCores} núcleos)` },
    { icon: Monitor, label: 'Placa de vídeo', value: info.gpu.join(' • ') || '—' },
    { icon: MemoryStick, label: 'Memória RAM', value: `${info.ramGb} GB` },
    { icon: CircuitBoard, label: 'Placa-mãe', value: info.motherboard },
    { icon: Database, label: 'BIOS', value: info.bios },
    { icon: HardDrive, label: 'Sistema operacional', value: info.os }
  ]

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>Diagnóstico de hardware</strong>
          <span>Dados lidos via WMI/CIM e, quando disponível, Libre/OpenHardwareMonitor — nada é enviado para fora.</span>
        </div>
        <button className="btn ghost" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} /> Atualizar
        </button>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><Cpu size={17} /> Configuração</h2></div>
        <div className="info-table">
          {rows.map(({ icon: Icon, label, value }) => (
            <div className="info-row" key={label}>
              <span className="info-label"><Icon size={15} /> {label}</span>
              <span className="info-value">{value}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><Activity size={17} /> Sensores em tempo real</h2><span className="muted">{sensors.source}</span></div>
        <div className="stat-grid compact-grid">
          <div className="stat-card"><div className="stat-icon"><Thermometer size={19} /></div><span className="stat-label">CPU</span><strong className="stat-value">{sensors.cpuTemp ?? '—'}{sensors.cpuTemp !== null ? ' °C' : ''}</strong></div>
          <div className="stat-card"><div className="stat-icon"><Thermometer size={19} /></div><span className="stat-label">GPU</span><strong className="stat-value">{sensors.gpuTemp ?? '—'}{sensors.gpuTemp !== null ? ' °C' : ''}</strong></div>
          <div className="stat-card"><div className="stat-icon"><Activity size={19} /></div><span className="stat-label">Carga da CPU</span><strong className="stat-value">{sensors.cpuLoad ?? '—'}{sensors.cpuLoad !== null ? '%' : ''}</strong></div>
          <div className="stat-card"><div className="stat-icon"><MemoryStick size={19} /></div><span className="stat-label">RAM em uso</span><strong className="stat-value">{sensors.ramUsedGb ?? '—'}{sensors.ramUsedGb !== null ? ' GB' : ''}</strong></div>
          <div className="stat-card"><div className="stat-icon"><Gauge size={19} /></div><span className="stat-label">Carga da GPU</span><strong className="stat-value">{sensors.gpuLoad ?? '—'}{sensors.gpuLoad !== null ? '%' : ''}</strong></div>
          <div className="stat-card"><div className="stat-icon"><Fan size={19} /></div><span className="stat-label">Ventoinha CPU</span><strong className="stat-value">{sensors.cpuFan ?? '—'}{sensors.cpuFan !== null ? ' RPM' : ''}</strong></div>
          <div className="stat-card"><div className="stat-icon"><Fan size={19} /></div><span className="stat-label">Ventoinha GPU</span><strong className="stat-value">{sensors.gpuFan ?? '—'}{sensors.gpuFan !== null ? ' RPM' : ''}</strong></div>
        </div>
        <div className="spark-row">
          <Sparkline values={samples.map((s) => s.cpu)} color="#4ade80" label="CPU %" />
          <Sparkline values={samples.map((s) => s.gpu)} color="#60a5fa" label="GPU %" />
          <Sparkline values={samples.map((s) => s.temp)} color="#f87171" label="Temperatura" />
        </div>
        <p className="hint">Sensores a cada 5 segundos; discos e bateria a cada 60 segundos. O histórico do gráfico fica apenas em memória.</p>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><HeartPulse size={17} /> Saúde dos discos</h2><span className="muted">SMART / Storage Reliability</span></div>
        {disks.length === 0 && <p className="empty">Nenhum dado SMART disponível neste sistema.</p>}
        {disks.map((disk) => (
          <div className="health-row" key={disk.name}>
            <div className="setting-icon"><HardDrive size={17} /></div>
            <div className="setting-text">
              <strong>{disk.name}</strong>
              <span>
                {disk.mediaType || 'tipo desconhecido'} • saúde: {disk.health || '—'}
                {disk.wear !== null ? ` • desgaste: ${Math.round(disk.wear)}%` : ''}
                {disk.powerOnHours !== null ? ` • ${disk.powerOnHours} h ligado` : ''}
                {disk.temperature !== null ? ` • ${disk.temperature}°C` : ''}
                {disk.totalWrittenGb !== null ? ` • ${Math.round(disk.totalWrittenGb)} GB escritos` : ''}
              </span>
            </div>
          </div>
        ))}
      </section>

      <section className="panel">
        <div className="panel-head"><h2><BatteryCharging size={17} /> Bateria</h2><span className="muted">powercfg /batteryreport</span></div>
        {!battery?.present && <p className="empty">Nenhuma bateria detectada.</p>}
        {battery?.present && (
          <div className="info-table">
            <div className="info-row"><span className="info-label">Capacidade de projeto</span><span className="info-value">{battery.designCapacityMwh ?? '—'} mWh</span></div>
            <div className="info-row"><span className="info-label">Capacidade atual</span><span className="info-value">{battery.fullChargeCapacityMwh ?? '—'} mWh</span></div>
            <div className="info-row"><span className="info-label">Saúde estimada</span><span className="info-value">{battery.healthPercent ?? '—'}{battery.healthPercent !== null ? '%' : ''}</span></div>
            <div className="info-row"><span className="info-label">Ciclos de carga</span><span className="info-value">{battery.cycleCount ?? '—'}</span></div>
          </div>
        )}
        {battery?.reportPath && <p className="hint">Relatório XML: {battery.reportPath}</p>}
      </section>

      <div className="two-col">
        <section className="panel">
          <div className="panel-head"><h2><HardDrive size={17} /> Unidades</h2></div>
          {info.disks.length === 0 && <p className="empty">Nenhuma unidade encontrada.</p>}
          {info.disks.map((d) => (
            <div className="info-row" key={d.name}>
              <span className="info-label">{d.name}</span>
              <span className="info-value">{d.freeGb} GB livres de {d.sizeGb} GB</span>
            </div>
          ))}
        </section>
        <section className="panel">
          <div className="panel-head"><h2><Wifi size={17} /> Rede</h2></div>
          {info.network.length === 0 && <p className="empty">Nenhum adaptador ativo.</p>}
          {info.network.map((n, i) => (
            <div className="info-row" key={`${n.name}-${i}`}>
              <span className="info-label">{n.name || 'Adaptador'}</span>
              <span className="info-value">{n.mac} • {n.speed}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}
