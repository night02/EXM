import { useEffect, useState } from 'react'
import type { SensorInfo } from '../../shared/types'

export default function Overlay() {
  const [visible, setVisible] = useState(false)
  const [fps, setFps] = useState(0)
  const [sensors, setSensors] = useState<SensorInfo | null>(null)

  useEffect(() => window.api.onOverlay((data) => setVisible(data.visible)), [])

  // Enquanto o overlay esta invisivel nao ha RAF nem consulta de sensores.
  useEffect(() => {
    if (!visible) return
    let frames = 0
    let last = performance.now()
    let raf = 0
    const loop = (now: number) => {
      frames++
      if (now - last >= 1000) {
        setFps(Math.round((frames * 1000) / (now - last)))
        frames = 0
        last = now
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    const poll = () => void window.api.system.sensors().then(setSensors).catch(() => {})
    poll()
    const timer = window.setInterval(poll, 2000)
    return () => {
      cancelAnimationFrame(raf)
      window.clearInterval(timer)
    }
  }, [visible])

  const temp = Math.max(sensors?.cpuTemp ?? 0, sensors?.gpuTemp ?? 0)

  return (
    <div className={`game-overlay ${visible ? 'visible' : ''}`}>
      <div className="overlay-fps"><strong>{fps}</strong><span>FPS</span></div>
      <div className="overlay-stats">
        <span>CPU {sensors?.cpuLoad != null ? `${Math.round(sensors.cpuLoad)}%` : '—'}</span>
        <span>GPU {sensors?.gpuLoad != null ? `${Math.round(sensors.gpuLoad)}%` : '—'}</span>
        <span>{temp > 0 ? `${Math.round(temp)}°C` : '—'}</span>
      </div>
    </div>
  )
}
