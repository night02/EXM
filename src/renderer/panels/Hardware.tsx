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
import { LoadError, LoadingNotice } from '../components/LoadState'
import { errorText } from '../format'

interface Props { notify: Notify }

const empty: HardwareInfo = {
  cpu: '—', cpuCores: 0, gpu: [], ramGb: 0, motherboard: '—',
  bios: '—', os: '—', disks: [], network: []
}

interface Sample { cpu: number; gpu: number; temp: number }

function Sparkline({ values, color, label }: { values: number[]; color: string; label: string }) {
  const max = Math.max(100, ...values)
  const points = values.length > 1
    ? values.map((value, index) => `${(index / (values.length - 1)) * 100},${34 - (Math.max(0, Math.min(value, max)) / max) * 30}`).join(' ')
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
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const loadStatic = useCallback(async () => {
    setInfo(await window.api.system.info())
  }, [])

  const loadSensors = useCallback(async () => {
    const live = await window.api.system.sensors()
    setSensors(live)
    setSamples((prev) => [...prev.slice(-39), {
      cpu: live.cpuLoad ?? 0,
      gpu: live.gpuLoad ?? 0,
      temp: Math.max(live.cpuTemp ?? 0, live.gpuTemp ?? 0)
    }])
  }, [])

  const loadHealth = useCallback(async () => {
    const [health, power] = await Promise.all([
      window.api.system.diskHealth(),
      window.api.system.batteryHealth()
    ])
    setDisks(health)
    setBattery(power)
  }, [])

  const refresh = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    else setRefreshing(true)
    try {
      await Promise.all([loadStatic(), loadSensors(), loadHealth()])
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao carregar dados de hardware: ${errorText(error)}`, 'error')
    } finally {
      if (initial) setInitialLoading(false)
      else setRefreshing(false)
    }
  }, [loadStatic, loadSensors, loadHealth, notify])

  const poll = useCallback(async (loader: () => Promise<void>, label: string) => {
    try {
      await loader()
      setLoadError(null)
    } catch (error) {
      setLoadError(`Falha ao consultar ${label}: ${errorText(error)}`)
      notify(`Falha ao consultar ${label}: ${errorText(error)}`, 'error')
    }
  }, [notify])

  useEffect(() => {
    void refresh(true)
    // Dados estáticos e SMART não mudam a cada 5 s; apenas sensores precisam de alta frequência.
    const sensorTimer = window.setInterval(() => { void poll(loadSensors, 'sensores') }, 5000)
    const healthTimer = window.setInterval(() => { void poll(loadHealth, 'saúde dos discos') }, 60000)
    return () => {
      window.clearInterval(sensorTimer)
      window.clearInterval(healthTimer)
    }
  }, [refresh, poll, loadSensors, loadHealth])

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
        <button className="btn ghost" onClick={() => void refresh()} disabled={initialLoading || refreshing}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Atualizar
        </button>
      </section>

      {initialLoading && <LoadingNotice label="Carregando hardware, sensores e saúde dos discos…" />}
      <LoadError error={loadError} label="os dados de hardware" onRetry={() => void refresh(true)} />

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
          <Sparkline values={samples.map((sample) => sample.cpu)} color="#4ade80" label="CPU %" />
          <Sparkline values={samples.map((sample) => sample.gpu)} color="#60a5fa" label="GPU %" />
          <Sparkline values={samples.map((sample) => sample.temp)} color="#f87171" label="Temperatura" />
        </div>
        <p className="hint">Sensores a cada 5 segundos; discos e bateria a cada 60 segundos. O histórico do gráfico fica apenas em memória.</p>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><HeartPulse size={17} /> Saúde dos discos</h2><span className="muted">SMART / Storage Reliability</span></div>
        {!initialLoading && !loadError && disks.length === 0 && <p className="empty">Nenhum dado SMART disponível neste sistema.</p>}
        {!loadError && disks.map((disk) => (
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
        {!initialLoading && !loadError && !battery?.present && <p className="empty">Nenhuma bateria detectada.</p>}
        {!loadError && battery?.present && (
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
          {!initialLoading && !loadError && info.disks.length === 0 && <p className="empty">Nenhuma unidade encontrada.</p>}
          {!loadError && info.disks.map((disk) => (
            <div className="info-row" key={disk.name}>
              <span className="info-label">{disk.name}</span>
              <span className="info-value">{disk.freeGb} GB livres de {disk.sizeGb} GB</span>
            </div>
          ))}
        </section>
        <section className="panel">
          <div className="panel-head"><h2><Wifi size={17} /> Rede</h2></div>
          {!initialLoading && !loadError && info.network.length === 0 && <p className="empty">Nenhum adaptador ativo.</p>}
          {!loadError && info.network.map((nic, index) => (
            <div className="info-row" key={`${nic.name}-${index}`}>
              <span className="info-label">{nic.name || 'Adaptador'}</span>
              <span className="info-value">{nic.mac} • {nic.speed}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}
