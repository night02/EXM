import type { GameProfile, Impact } from '../../shared/types'

export const IMPACT_LABELS: Record<Impact, string> = {
  low: 'baixo',
  medium: 'médio',
  high: 'alto'
}

export const POWER_LABELS: Record<GameProfile['powerPlan'], string> = {
  balanced: 'Equilibrado',
  high: 'Alto desempenho',
  ultimate: 'Desempenho máximo'
}

export const PRIORITY_LABELS: Record<GameProfile['processPriority'], string> = {
  normal: 'Normal',
  above: 'Acima do normal',
  high: 'Alta'
}

/** Tamanhos de backup em bytes, com unidade adaptativa. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${units[unit]}`
}

export function formatClock(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return '--:--'
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
