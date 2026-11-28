import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import type { TweakDefinition } from '../../../shared/types'

export interface ConfirmOptions {
  title: string
  description: string
  details?: string[]
  footer?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => void | Promise<void>
}

interface Props {
  options: ConfirmOptions | null
  onClose: () => void
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Diálogo de confirmação reutilizável: role=dialog, foco preso, Esc para cancelar
 * e botões explícitos de Cancelar/Confirmar. Nunca usa window.confirm.
 */
export default function ConfirmDialog({ options, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const [busy, setBusy] = useState(false)

  useEffect(() => { closeRef.current = onClose }, [onClose])

  useEffect(() => {
    if (!options) return
    setBusy(false)
    const previous = document.activeElement as HTMLElement | null
    const focusables = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    const initial = dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0]
    initial?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      previous?.focus()
    }
  }, [options])

  if (!options) return null

  const accept = async () => {
    if (busy) return
    setBusy(true)
    try {
      await options.onConfirm()
    } finally {
      setBusy(false)
      closeRef.current()
    }
  }

  return (
    <div className="confirm-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) closeRef.current()
    }}>
      <div
        className={`confirm-dialog ${options.danger ? 'danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-description"
        ref={dialogRef}
      >
        <div className="confirm-head">
          <span className="confirm-icon"><AlertTriangle size={18} /></span>
          <h2 id="confirm-title">{options.title}</h2>
          <button className="icon-btn" title="Cancelar" aria-label="Cancelar" onClick={() => closeRef.current()}>
            <X size={15} />
          </button>
        </div>
        <p id="confirm-description" className="confirm-description">{options.description}</p>
        {options.details && options.details.length > 0 && (
          <ul className="confirm-details">
            {options.details.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        )}
        {options.footer}
        <div className="confirm-actions">
          <button className="btn ghost" onClick={() => closeRef.current()} disabled={busy}>
            {options.cancelLabel ?? 'Cancelar'}
          </button>
          <button
            className={`btn ${options.danger ? 'danger' : 'primary'}`}
            onClick={() => void accept()}
            disabled={busy}
            data-autofocus
          >
            {busy ? 'Aguarde…' : (options.confirmLabel ?? 'Confirmar')}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface RiskCounts {
  total: number
  high: number
  admin: number
  reboot: number
}

/** Conta consequências dos tweaks selecionados para os textos de confirmação. */
export function countRisk(ids: string[], definitions: TweakDefinition[]): RiskCounts {
  const selected = new Set(ids)
  const items = definitions.filter((tweak) => selected.has(tweak.id))
  return {
    total: items.length,
    high: items.filter((tweak) => tweak.impact === 'high').length,
    admin: items.filter((tweak) => !!tweak.admin).length,
    reboot: items.filter((tweak) => !!tweak.reboot).length
  }
}

export function riskDetails(counts: RiskCounts): string[] {
  const lines = [`${counts.total} tweak(s) serão alterados.`]
  if (counts.high) lines.push(`${counts.high} com impacto alto.`)
  if (counts.admin) lines.push(`${counts.admin} exige(m) privilégios de administrador.`)
  if (counts.reboot) lines.push(`${counts.reboot} reinicia(m) o Explorer ou exige reinício do Windows.`)
  if (!counts.high && !counts.admin && !counts.reboot) {
    lines.push('Nenhum deles é marcado como alto, administrativo ou com reinício.')
  }
  return lines
}
