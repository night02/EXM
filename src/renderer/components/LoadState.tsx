import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react'

export function LoadingNotice({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="empty loading-note" role="status">
      <RefreshCw size={14} className="spin" /> {label}
    </div>
  )
}

interface LoadErrorProps {
  error: string | null
  onRetry: () => void
  label?: string
}

/** Painel de erro exibido no lugar do estado "vazio" quando uma carga falha. */
export function LoadError({ error, onRetry, label = 'os dados' }: LoadErrorProps) {
  if (!error) return null
  return (
    <section className="panel load-error" role="alert">
      <div>
        <strong><AlertTriangle size={15} /> Falha ao carregar {label}.</strong>
        <p className="hint">{error}</p>
        <p className="hint">Os dados abaixo podem estar desatualizados; tente novamente antes de tomar uma ação.</p>
      </div>
      <button className="btn secondary" onClick={onRetry}>
        <RotateCcw size={14} /> Tentar novamente
      </button>
    </section>
  )
}
