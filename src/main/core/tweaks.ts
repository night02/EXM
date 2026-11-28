import type { TweakDefinition } from '../../../shared/types'
import { EXTRA_TWEAKS } from './tweaks-extra'
import { EQUIVALENT_TWEAKS } from './tweaks-equivalents'

const add = (path: string, name: string, type: 'REG_DWORD' | 'REG_SZ' | 'REG_QWORD', value: string | number) =>
  `reg add "${path}" /v "${name}" /t ${type} /d ${value} /f | Out-Null`

const del = (path: string, name: string) =>
  `reg delete "${path}" /v "${name}" /f 2>$null | Out-Null`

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

const serviceCheck = (name: string, startType: string) =>
  `try { if ((Get-Service -Name ${name} -ErrorAction Stop).StartType -eq '${startType}') { '1' } else { '0' } } catch { '0' }`

const powershellCheck = (expression: string) =>
  `try { if (${expression}) { '1' } else { '0' } } catch { '0' }`

const ADVANCED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'
const PERSONALIZE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
const DESKTOP = 'HKCU\\Control Panel\\Desktop'
const DESKTOP_METRICS = 'HKCU\\Control Panel\\Desktop\\WindowMetrics'
const GAME_STORE = 'HKCU\\System\\GameConfigStore'
const GAME_BAR = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR'
const ADVERTISING = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo'
const EXPLORER = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer'

const BASE_TWEAKS: TweakDefinition[] = [
  // ---------------- Visual ----------------
  {
    id: 'visual-animations',
    name: 'Animações do Windows',
    description: 'Ativa animações de janelas e menus. Desativar pode melhorar a fluidez em PCs fracos.',
    category: 'visual', impact: 'low',
    apply: [add(DESKTOP_METRICS, 'MinAnimate', 'REG_SZ', '1')],
    revert: [add(DESKTOP_METRICS, 'MinAnimate', 'REG_SZ', '0')],
    check: check(DESKTOP_METRICS, 'MinAnimate', '1')
  },
  {
    id: 'visual-transparency',
    name: 'Transparência da interface',
    description: 'Efeitos de transparência em menus, barra de tarefas e painéis.',
    category: 'visual', impact: 'low',
    apply: [add(PERSONALIZE, 'EnableTransparency', 'REG_DWORD', 1)],
    revert: [add(PERSONALIZE, 'EnableTransparency', 'REG_DWORD', 0)],
    check: check(PERSONALIZE, 'EnableTransparency', '0x1')
  },
  {
    id: 'visual-dark-mode',
    name: 'Modo escuro',
    description: 'Aplica tema escuro a aplicativos e ao sistema.',
    category: 'visual', impact: 'low',
    apply: [
      add(PERSONALIZE, 'AppsUseLightTheme', 'REG_DWORD', 0),
      add(PERSONALIZE, 'SystemUsesLightTheme', 'REG_DWORD', 0)
    ],
    revert: [
      add(PERSONALIZE, 'AppsUseLightTheme', 'REG_DWORD', 1),
      add(PERSONALIZE, 'SystemUsesLightTheme', 'REG_DWORD', 1)
    ],
    check: check(PERSONALIZE, 'AppsUseLightTheme', '0x0')
  },
  {
    id: 'visual-file-extensions',
    name: 'Mostrar extensões de arquivo',
    description: 'Exibe extensões como .exe e .txt no Explorador de Arquivos.',
    category: 'visual', impact: 'low',
    apply: [add(ADVANCED, 'HideFileExt', 'REG_DWORD', 0)],
    revert: [add(ADVANCED, 'HideFileExt', 'REG_DWORD', 1)],
    check: check(ADVANCED, 'HideFileExt', '0x0')
  },
  {
    id: 'visual-small-taskbar',
    name: 'Barra de tarefas compacta',
    description: 'Reduz o tamanho dos ícones da barra de tarefas (Windows 11).',
    category: 'visual', impact: 'low', reboot: true,
    apply: [add(ADVANCED, 'TaskbarSi', 'REG_DWORD', 0)],
    revert: [del(ADVANCED, 'TaskbarSi')],
    check: check(ADVANCED, 'TaskbarSi', '0x0')
  },
  {
    id: 'visual-tooltips',
    name: 'Dicas de ferramentas do Explorador',
    description: 'Mostra balões informativos ao passar o mouse sobre arquivos.',
    category: 'visual', impact: 'low',
    apply: [add(ADVANCED, 'ShowInfoTip', 'REG_DWORD', 1)],
    revert: [add(ADVANCED, 'ShowInfoTip', 'REG_DWORD', 0)],
    check: check(ADVANCED, 'ShowInfoTip', '0x1')
  },

  // ---------------- Performance ----------------
  {
    id: 'perf-visual-fx',
    name: 'Melhor desempenho visual',
    description: 'Configura o Windows para ajustar melhor o desempenho em vez da aparência.',
    category: 'performance', impact: 'medium',
    apply: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', 'VisualFXSetting', 'REG_DWORD', 2)],
    revert: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', 'VisualFXSetting', 'REG_DWORD', 0)],
    check: check('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', 'VisualFXSetting', '0x2')
  },
  {
    id: 'perf-game-dvr',
    name: 'Desativar Game DVR',
    description: 'Desliga gravação em segundo plano do Xbox Game Bar.',
    category: 'performance', impact: 'medium',
    apply: [
      add(GAME_STORE, 'GameDVR_Enabled', 'REG_DWORD', 0),
      add(GAME_BAR, 'AppCaptureEnabled', 'REG_DWORD', 0)
    ],
    revert: [
      add(GAME_STORE, 'GameDVR_Enabled', 'REG_DWORD', 1),
      add(GAME_BAR, 'AppCaptureEnabled', 'REG_DWORD', 1)
    ],
    check: check(GAME_STORE, 'GameDVR_Enabled', '0x0')
  },
  {
    id: 'perf-game-bar',
    name: 'Desativar Xbox Game Bar',
    description: 'Impede a abertura da sobreposição do Game Bar (Win+G).',
    category: 'performance', impact: 'low',
    apply: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'WindowsGameRecordingEnabled', 'REG_DWORD', 0)],
    revert: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'WindowsGameRecordingEnabled', 'REG_DWORD', 1)],
    check: check('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'WindowsGameRecordingEnabled', '0x0')
  },
  {
    id: 'perf-background-apps',
    name: 'Limitar aplicativos em segundo plano',
    description: 'Reduz o número de apps UWP autorizados a rodar em segundo plano.',
    category: 'performance', impact: 'medium',
    apply: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', 'GlobalUserDisabled', 'REG_DWORD', 1)],
    revert: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', 'GlobalUserDisabled', 'REG_DWORD', 0)],
    check: check('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', 'GlobalUserDisabled', '0x1')
  },
  {
    id: 'perf-prefetch',
    name: 'Prefetch do Windows',
    description: 'Mantém o Prefetch ativo para acelerar a abertura de programas.',
    category: 'performance', impact: 'medium', admin: true,
    apply: [add('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters', 'EnablePrefetcher', 'REG_DWORD', 3)],
    revert: [add('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters', 'EnablePrefetcher', 'REG_DWORD', 0)],
    check: check('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters', 'EnablePrefetcher', '0x3')
  },
  {
    id: 'perf-sysmain',
    name: 'Serviço SysMain (Superfetch)',
    description: 'Desativa o pré-carregamento de memória. Útil em PCs com SSD lento ou pouca RAM.',
    category: 'performance', impact: 'high', admin: true, reboot: true,
    apply: ['Set-Service -Name SysMain -StartupType Disabled -ErrorAction SilentlyContinue; Stop-Service -Name SysMain -Force -ErrorAction SilentlyContinue'],
    revert: ['Set-Service -Name SysMain -StartupType Automatic -ErrorAction SilentlyContinue; Start-Service -Name SysMain -ErrorAction SilentlyContinue'],
    check: serviceCheck('SysMain', 'Disabled')
  },

  // ---------------- Power ----------------
  {
    id: 'power-hibernate',
    name: 'Hibernação',
    description: 'Habilita o arquivo hiberfil.sys e a opção de hibernar.',
    category: 'power', impact: 'medium', admin: true,
    apply: ['powercfg -h on | Out-Null'],
    revert: ['powercfg -h off | Out-Null'],
    check: powershellCheck("(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power' -Name HibernateEnabled -ErrorAction SilentlyContinue).HibernateEnabled -eq 1")
  },
  {
    id: 'power-ultimate',
    name: 'Plano de desempenho máximo',
    description: 'Ativa o plano oculto Ultimate Performance (consome mais energia).',
    category: 'power', impact: 'high', admin: true,
    apply: ['powercfg -setactive e9a42b02-d5df-448d-aa00-03f14749eb61 | Out-Null'],
    revert: ['powercfg -setactive 381b4222-f694-41f0-9685-ff5bb260df2e | Out-Null'],
    check: powershellCheck("(powercfg /getactivescheme | Out-String) -match 'e9a42b02'")
  },
  {
    id: 'power-usb-selective-suspend',
    name: 'Suspensão seletiva de USB',
    description: 'Desativa o desligamento automático de portas USB para evitar quedas de periféricos.',
    category: 'power', impact: 'medium', admin: true,
    apply: ["powercfg /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a9d4-53bb8f07e226 0 | Out-Null; powercfg /S SCHEME_CURRENT | Out-Null"],
    revert: ["powercfg /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a9d4-53bb8f07e226 1 | Out-Null; powercfg /S SCHEME_CURRENT | Out-Null"],
    check: powershellCheck("((powercfg /q SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a9d4-53bb8f07e226 | Out-String) -match '0x00000000')")
  },

  // ---------------- Network ----------------
  {
    id: 'net-tcp-autotuning',
    name: 'Ajuste automático da janela TCP',
    description: 'Habilita o auto-tuning do TCP para melhorar transferências em redes de alta latência.',
    category: 'network', impact: 'medium', admin: true,
    apply: ['netsh int tcp set global autotuninglevel=normal | Out-Null'],
    revert: ['netsh int tcp set global autotuninglevel=disabled | Out-Null'],
    check: powershellCheck("((netsh int tcp show global | Out-String) -match 'normal')")
  },
  {
    id: 'net-dns-cache',
    name: 'Cache DNS',
    description: 'Habilita o serviço de cache DNS (Dnscache).',
    category: 'network', impact: 'low', admin: true,
    apply: ['Set-Service -Name Dnscache -StartupType Automatic | Out-Null; Start-Service -Name Dnscache -ErrorAction SilentlyContinue'],
    revert: ['Set-Service -Name Dnscache -StartupType Manual | Out-Null; Stop-Service -Name Dnscache -Force -ErrorAction SilentlyContinue'],
    check: serviceCheck('Dnscache', 'Automatic')
  },
  {
    id: 'net-lso',
    name: 'Desativar Large Send Offload',
    description: 'Desativa o LSO de IPv4 e IPv6, que pode causar travamentos em alguns jogos online.',
    category: 'network', impact: 'low', admin: true,
    apply: ["Get-NetAdapter | Disable-NetAdapterLso -IPv4 -ErrorAction SilentlyContinue; Get-NetAdapter | Disable-NetAdapterLso -IPv6 -ErrorAction SilentlyContinue"],
    revert: ["Get-NetAdapter | Enable-NetAdapterLso -IPv4 -ErrorAction SilentlyContinue; Get-NetAdapter | Enable-NetAdapterLso -IPv6 -ErrorAction SilentlyContinue"],
    // Usa o cmdlet em si, nao o texto localizado de DisplayValue, e exige todas as placas ativas.
    check: powershellCheck("$nics=@(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up'); $found=0; $ok=$true; foreach($nic in $nics){ $lso=Get-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue; if(-not $lso){continue}; $found++; if($lso.IPv4Enabled -or $lso.IPv6Enabled){$ok=$false;break} }; ($found -gt 0 -and $ok)")
  },

  // ---------------- Privacy ----------------
  {
    id: 'privacy-telemetry',
    name: 'Telemetria do Windows',
    description: 'Desativa o serviço Connected User Experiences and Telemetry (DiagTrack).',
    category: 'privacy', impact: 'high', admin: true,
    apply: ['Set-Service -Name DiagTrack -StartupType Disabled -ErrorAction SilentlyContinue; Stop-Service -Name DiagTrack -Force -ErrorAction SilentlyContinue'],
    revert: ['Set-Service -Name DiagTrack -StartupType Automatic -ErrorAction SilentlyContinue; Start-Service -Name DiagTrack -ErrorAction SilentlyContinue'],
    check: serviceCheck('DiagTrack', 'Disabled')
  },
  {
    id: 'privacy-ad-id',
    name: 'ID de publicidade',
    description: 'Desativa o identificador de publicidade usado para anúncios personalizados.',
    category: 'privacy', impact: 'low',
    apply: [add(ADVERTISING, 'Enabled', 'REG_DWORD', 0)],
    revert: [add(ADVERTISING, 'Enabled', 'REG_DWORD', 1)],
    check: check(ADVERTISING, 'Enabled', '0x0')
  },
  {
    id: 'privacy-feedback',
    name: 'Solicitações de feedback',
    description: 'Reduz pop-ups do Windows pedindo avaliação do sistema.',
    category: 'privacy', impact: 'low',
    apply: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', 'FeedbackHubDismissed', 'REG_DWORD', 1)],
    revert: [del('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', 'FeedbackHubDismissed')],
    check: check('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', 'FeedbackHubDismissed', '0x1')
  },
  {
    id: 'privacy-start-tracking',
    name: 'Rastreamento de aplicativos no Início',
    description: 'Desativa o rastreamento de uso de aplicativos no menu Iniciar.',
    category: 'privacy', impact: 'low',
    apply: [add(EXPLORER, 'Start_TrackProgs', 'REG_DWORD', 0)],
    revert: [add(EXPLORER, 'Start_TrackProgs', 'REG_DWORD', 1)],
    check: check(EXPLORER, 'Start_TrackProgs', '0x0')
  },

  // ---------------- Services ----------------
  {
    id: 'service-xbox-gamebar',
    name: 'Serviço Xbox Live Auth Manager',
    description: 'Desativa o serviço de autenticação do Xbox Live (pode afetar a Microsoft Store).',
    category: 'services', impact: 'medium', admin: true,
    apply: ['Set-Service -Name XboxGipSvc -StartupType Disabled -ErrorAction SilentlyContinue; Stop-Service -Name XboxGipSvc -Force -ErrorAction SilentlyContinue'],
    revert: ['Set-Service -Name XboxGipSvc -StartupType Manual -ErrorAction SilentlyContinue'],
    check: serviceCheck('XboxGipSvc', 'Disabled')
  },
  {
    id: 'service-search-indexing',
    name: 'Indexação de pesquisa (Windows Search)',
    description: 'Desativa o serviço WSearch, que consome CPU e disco ao indexar arquivos.',
    category: 'services', impact: 'medium', admin: true, reboot: true,
    apply: ['Set-Service -Name WSearch -StartupType Disabled -ErrorAction SilentlyContinue; Stop-Service -Name WSearch -Force -ErrorAction SilentlyContinue'],
    revert: ['Set-Service -Name WSearch -StartupType Automatic -ErrorAction SilentlyContinue; Start-Service -Name WSearch -ErrorAction SilentlyContinue'],
    check: serviceCheck('WSearch', 'Disabled')
  },
  {
    id: 'service-print-spooler',
    name: 'Spooler de impressão',
    description: 'Desativa o serviço de fila de impressão se você não usa impressoras.',
    category: 'services', impact: 'low', admin: true,
    apply: ['Set-Service -Name Spooler -StartupType Disabled -ErrorAction SilentlyContinue; Stop-Service -Name Spooler -Force -ErrorAction SilentlyContinue'],
    revert: ['Set-Service -Name Spooler -StartupType Automatic -ErrorAction SilentlyContinue; Start-Service -Name Spooler -ErrorAction SilentlyContinue'],
    check: serviceCheck('Spooler', 'Disabled')
  },

  // ---------------- System ----------------
  {
    id: 'system-uac',
    name: 'Elevação silenciosa para administradores (não recomendado)',
    description: 'AVISO: eleva processos de administradores sem pedir confirmação (ConsentPromptBehaviorAdmin=0). Malware executado por um admin ganha privilégios elevados sem aviso.',
    category: 'system', impact: 'high', admin: true, reboot: true,
    apply: [add('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'ConsentPromptBehaviorAdmin', 'REG_DWORD', 0)],
    revert: [add('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'ConsentPromptBehaviorAdmin', 'REG_DWORD', 5)],
    check: check('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'ConsentPromptBehaviorAdmin', '0x0')
  },
  {
    id: 'system-recent-files',
    name: 'Arquivos recentes no Explorador',
    description: 'Remove a lista de arquivos recentes do menu Iniciar e do Explorador.',
    category: 'system', impact: 'low',
    apply: [add(EXPLORER, 'Start_TrackDocs', 'REG_DWORD', 0), add(ADVANCED, 'ShowRecentList', 'REG_DWORD', 0)],
    revert: [add(EXPLORER, 'Start_TrackDocs', 'REG_DWORD', 1), add(ADVANCED, 'ShowRecentList', 'REG_DWORD', 1)],
    check: check(EXPLORER, 'Start_TrackDocs', '0x0')
  },
  {
    id: 'system-autoplay',
    name: 'Reprodução automática',
    description: 'Desativa a reprodução automática de mídia e dispositivos removíveis.',
    category: 'system', impact: 'low',
    apply: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\AutoplayHandlers', 'DisableAutoplay', 'REG_DWORD', 1)],
    revert: [add('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\AutoplayHandlers', 'DisableAutoplay', 'REG_DWORD', 0)],
    check: check('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\AutoplayHandlers', 'DisableAutoplay', '0x1')
  },
  {
    id: 'system-ntp',
    name: 'Sincronização de data e hora',
    description: 'Mantém a sincronização automática com servidores NTP ativa.',
    category: 'system', impact: 'low', admin: true,
    apply: ['w32tm /config /syncfromflags:manual /manualpeerlist:"time.windows.com" /update | Out-Null; Start-Service w32time -ErrorAction SilentlyContinue'],
    revert: ['w32tm /config /syncfromflags:domhier /update | Out-Null'],
    check: powershellCheck("(Get-Service w32time -ErrorAction SilentlyContinue).Status -eq 'Running'")
  }
]

export const TWEAKS: TweakDefinition[] = [...BASE_TWEAKS, ...EXTRA_TWEAKS, ...EQUIVALENT_TWEAKS]
