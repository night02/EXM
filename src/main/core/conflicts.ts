import type { TweakConflict } from '../../../shared/types'

interface Rule {
  a: string
  b: string
  reason: string
}

/** Pares que não faz sentido aplicar juntos ou que dependem um do outro. */
const RULES: Rule[] = [
  { a: 'power-ultimate', b: 'power-high-plan', reason: 'Ambos definem o plano de energia ativo.' },
  { a: 'power-hibernate', b: 'power-fast-startup', reason: 'Fast Startup depende da hibernação habilitada.' },
  { a: 'updates-disable-auto', b: 'updates-notify-only', reason: 'As duas opções configuram AUOptions/NoAutoUpdate de formas diferentes.' },
  { a: 'updates-disable-auto', b: 'updates-no-autoreboot', reason: 'Desativar atualizações torna a opção de reinício irrelevante.' },
  { a: 'perf-visual-fx', b: 'visual-animations', reason: 'O ajuste global de desempenho visual sobrescreve animações individuais.' },
  { a: 'perf-visual-fx', b: 'visual-taskbar-animations', reason: 'O ajuste global de desempenho visual sobrescreve animações individuais.' },
  { a: 'privacy-telemetry', b: 'svc-diagtrack', reason: 'Telemetria e o serviço DiagTrack controlam o mesmo fluxo de dados.' },
  { a: 'privacy-telemetry', b: 'privacy-ceip', reason: 'CEIP também envia dados de uso; revise ambos antes de aplicar.' },
  { a: 'game-toast-notifications', b: 'svc-wpn', reason: 'Ambos desativam notificações por caminhos diferentes.' },
  { a: 'security-defender-realtime', b: 'security-core-isolation', reason: 'Desativar proteção em tempo real reduz a eficácia da integridade de memória.' },
  { a: 'security-vbs', b: 'security-core-isolation', reason: 'Integridade de memória depende do VBS habilitado.' },
  { a: 'security-firewall', b: 'security-rdp', reason: 'Abrir RDP com o firewall desativado expõe o PC à rede.' },
  { a: 'system-restore', b: 'restore-points-enable', reason: 'Um desativa e o outro habilita os pontos de restauração.' }
]

export function detectConflicts(ids: string[]): TweakConflict[] {
  const selected = new Set(ids)
  const found: TweakConflict[] = []
  for (const rule of RULES) {
    if (selected.has(rule.a) && selected.has(rule.b)) {
      found.push({ a: rule.a, b: rule.b, reason: rule.reason })
    }
  }
  return found
}

export function conflictNames(conflicts: TweakConflict[], nameOf: (id: string) => string): string[] {
  return conflicts.map((c) => `${nameOf(c.a)} ↔ ${nameOf(c.b)}: ${c.reason}`)
}
