import type { TweakDefinition } from '../../../shared/types'

// Equivalentes locais de otimizações encontradas em outros otimizadores.
// Nenhum script, nome ou asset é copiado: apenas o efeito no Windows é reproduzido.
type Pair = { apply: string[]; revert: string[]; check: string }

const addDword = (path: string, name: string, value: number) =>
  `reg add "${path}" /v "${name}" /t REG_DWORD /d ${value} /f | Out-Null`

const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`

/** Compara o valor lido do registro por igualdade exata (DWORD por inteiro, demais tipos por texto). */
const check = (path: string, name: string, expected: string) =>
  `try {
    \$out = (reg query ${psQuote(path)} /v ${psQuote(name)} 2>\$null | Out-String)
    \$rx = '^\\s*' + [regex]::Escape(${psQuote(name)}) + '\\s+(REG_[A-Z0-9_]+)\\s+(.+?)\\s*\$'
    \$type = ''
    \$raw = ''
    foreach (\$ln in (\$out -split '\\r?\\n')) {
      if (\$ln -match \$rx) { \$type = \$matches[1]; \$raw = \$matches[2].Trim() }
    }
    \$exp = ${psQuote(expected)}
    \$ok = \$false
    if (\$type -eq 'REG_DWORD' -or \$type -eq 'REG_QWORD') {
      \$want = \$exp
      if (\$want -match '^0[xX][0-9a-fA-F]+\$') { \$want = [Convert]::ToInt64(\$want.Substring(2), 16) }
      elseif (\$want -match '^[0-9]+\$') { \$want = [Convert]::ToInt64(\$want, 10) }
      \$have = \$raw
      if (\$have -match '^0[xX][0-9a-fA-F]+\$') { \$have = [Convert]::ToInt64(\$have.Substring(2), 16) }
      elseif (\$have -match '^[0-9]+\$') { \$have = [Convert]::ToInt64(\$have, 10) }
      if ((\$want -is [long]) -and (\$have -is [long]) -and \$have -eq \$want) { \$ok = \$true }
    } elseif (\$raw -ceq \$exp) { \$ok = \$true }
    if (\$ok) { '1' } else { '0' }
  } catch { '0' }`

const checkDword = (path: string, name: string, value: number) =>
  check(path, name, `0x${value.toString(16)}`)

const dwordToggle = (path: string, name: string, on: number, off: number): Pair => ({
  apply: [addDword(path, name, on)],
  revert: [addDword(path, name, off)],
  check: checkDword(path, name, on)
})

const NIC_CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4D36E972-E325-11CE-BFC1-08002bE10318}'

/** Aplica um valor DWORD em todas as placas de rede enumeradas. */
const nicApply = (name: string, value: number) =>
  `Get-ChildItem '${NIC_CLASS}' -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d{4}$' } | ForEach-Object { New-ItemProperty -Path $_.PSPath -Name '${name}' -Value ${value} -PropertyType DWord -Force | Out-Null }`

/** Só considera ativo quando todas as placas enumeradas já têm o valor desejado. */
const nicCheck = (name: string, value: number) =>
  `try { $a = @(Get-ChildItem '${NIC_CLASS}' -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d{4}$' }); if ($a.Count -eq 0) { '0' } else { $prop = '${name}'; $bad = @($a | Where-Object { $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; if ($null -eq $p) { $true } else { $p.$prop -ne ${value} } }); if ($bad.Count -eq 0) { '1' } else { '0' } } } catch { '0' }`

const nicToggle = (name: string, description: string): TweakDefinition => ({
  id: `nic-${name.toLowerCase()}-off`,
  name: `Desativar ${name} em todas as placas`,
  description,
  category: 'network', impact: 'medium', admin: true, reboot: true,
  apply: [nicApply(name, 0)],
  revert: [nicApply(name, 1)],
  check: nicCheck(name, 0)
})

export const EQUIVALENT_TWEAKS: TweakDefinition[] = [
  {
    id: 'restore-points-enable',
    name: 'Habilitar pontos de restauração',
    description: 'Habilita a proteção do sistema na unidade C: e permite criar pontos quantas vezes quiser.',
    category: 'system', impact: 'medium', admin: true,
    apply: [
      `Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue`,
      addDword('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore', 'SystemRestorePointCreationFrequency', 0)
    ],
    revert: [
      addDword('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore', 'SystemRestorePointCreationFrequency', 1440),
      `Disable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue`
    ],
    check: checkDword('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore', 'SystemRestorePointCreationFrequency', 0)
  },
  {
    id: 'timer-resolution-requests',
    name: 'Resolução de timer global',
    description: 'Permite que processos solicitem timers de alta resolução. Não baixa nem instala executáveis externos.',
    category: 'performance', impact: 'high', admin: true, reboot: true,
    ...dwordToggle('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Kernel', 'GlobalTimerResolutionRequests', 1, 0)
  },
  nicToggle('EEE', 'Desativa o Energy Efficient Ethernet para reduzir latência de rede.'),
  nicToggle('GreenEthernet', 'Desativa o Green Ethernet para evitar economia de energia nas placas de rede.'),
  nicToggle('InterruptModeration', 'Desativa a moderação de interrupções para reduzir latência, com custo de CPU.'),
  nicToggle('WakeOnMagicPacket', 'Desativa o Wake-on-LAN para impedir que a placa acorde o computador.')
]
