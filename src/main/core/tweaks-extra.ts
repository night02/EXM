import type { TweakDefinition } from '../../../shared/types'

// Helpers locais: este arquivo e independente de tweaks.ts para evitar import circular.
type Pair = { apply: string[]; revert: string[]; check: string }

const add = (path: string, name: string, type: 'REG_DWORD' | 'REG_SZ' | 'REG_QWORD', value: string | number) =>
  `reg add "${path}" /v "${name}" /t ${type} /d ${value} /f | Out-Null`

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

const powershellCheck = (expression: string) =>
  `try { if (${expression}) { '1' } else { '0' } } catch { '0' }`

const serviceCheck = (name: string, startType: string) =>
  `try { if ((Get-Service -Name ${name} -ErrorAction Stop).StartType -eq '${startType}') { '1' } else { '0' } } catch { '0' }`

/** Alterna um DWORD entre dois valores. */
const dword = (path: string, name: string, on: number, off: number): Pair => ({
  apply: [add(path, name, 'REG_DWORD', on)],
  revert: [add(path, name, 'REG_DWORD', off)],
  check: check(path, name, `0x${on.toString(16)}`)
})

/** Alterna um valor string entre dois textos. */
const str = (path: string, name: string, on: string, off: string): Pair => ({
  apply: [add(path, name, 'REG_SZ', on)],
  revert: [add(path, name, 'REG_SZ', off)],
  check: check(path, name, on)
})

/** Desativa um servico e impede a inicializacao automatica. */
const disableService = (name: string, enabledType = 'Automatic'): Pair => ({
  apply: [
    `try { Stop-Service -Name ${name} -Force -ErrorAction SilentlyContinue } catch {}`,
    `Set-Service -Name ${name} -StartupType Disabled -ErrorAction Stop`
  ],
  revert: [
    `Set-Service -Name ${name} -StartupType ${enabledType} -ErrorAction Stop`,
    `try { Start-Service -Name ${name} -ErrorAction SilentlyContinue } catch {}`
  ],
  check: serviceCheck(name, 'Disabled')
})

const ADVANCED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'
const DESKTOP = 'HKCU\\Control Panel\\Desktop'
const DWM = 'HKCU\\Software\\Microsoft\\Windows\\DWM'
const SEARCH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Search'
const GAME_DVR = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR'
const MOUSE = 'HKCU\\Control Panel\\Mouse'
const PUSH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications'
const CLIPBOARD = 'HKCU\\Software\\Clipboard'
const DELIVERY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\DeliveryOptimization\\Settings'
const CAPABILITIES = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore'
const EDGE_POLICY = 'HKCU\\Software\\Policies\\Microsoft\\Edge'
const UPDATE_AU = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU'
const DRIVER_SEARCH = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DriverSearching'
const WINDOWS_SYSTEM_POLICY = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\System'
const DEFENDER_RTP = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows Defender\\Real-Time Protection'
const DEVICE_GUARD = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard'
const HVCI = `${DEVICE_GUARD}\\Scenarios\\HypervisorEnforcedCodeIntegrity`
const FIREWALL = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy\\StandardProfile'
const RDP = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server'
const EXPLORER_POLICY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer'
const MEMORY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management'
const BOOT_POWER = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power'
const GRAPHICS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers'
const SQM = 'HKLM\\SOFTWARE\\Microsoft\\SQMClient\\Windows'
const WER_POLICY = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Error Reporting'
const SYSTEM_RESTORE = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\SystemRestore'
const TCPIP6 = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters'
const DNSCACHE = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Dnscache\\Parameters'

export const EXTRA_TWEAKS: TweakDefinition[] = [
  // ---------------- Explorador e taskbar ----------------
  {
    id: 'explorer-hidden-files',
    name: 'Mostrar arquivos ocultos',
    description: 'Exibe arquivos e pastas com o atributo oculto no Explorador.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'Hidden', 1, 2)
  },
  {
    id: 'explorer-protected-os-files',
    name: 'Mostrar arquivos protegidos do sistema',
    description: 'Exibe arquivos de sistema protegidos. Use com cuidado: alterá-los pode quebrar o Windows.',
    category: 'explorer', impact: 'medium',
    ...dword(ADVANCED, 'ShowSuperHidden', 1, 0)
  },
  {
    id: 'explorer-thumbnails',
    name: 'Miniaturas de arquivos',
    description: 'Mostra miniaturas em vez de apenas ícones no Explorador.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'IconsOnly', 0, 1)
  },
  {
    id: 'explorer-separate-process',
    name: 'Processo separado do Explorador',
    description: 'Abre cada janela do Explorador em um processo isolado.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'SeparateProcess', 1, 0)
  },
  {
    id: 'explorer-full-path',
    name: 'Caminho completo na barra de título',
    description: 'Mostra o caminho completo da pasta na barra de título.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'FullPath', 1, 0)
  },
  {
    id: 'explorer-sync-notifications',
    name: 'Notificações de sincronização',
    description: 'Oculta avisos de provedores de sincronização (OneDrive, Drive) no Explorador.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'ShowSyncProviderNotifications', 0, 1)
  },
  {
    id: 'taskbar-search',
    name: 'Ocultar busca da barra de tarefas',
    description: 'Remove a caixa de busca da barra de tarefas.',
    category: 'explorer', impact: 'low',
    ...dword(SEARCH, 'SearchboxTaskbarMode', 0, 2)
  },
  {
    id: 'taskbar-view-button',
    name: 'Ocultar botão Task View',
    description: 'Remove o botão de alternância de desktops virtuais da barra.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'ShowTaskViewButton', 0, 1)
  },
  {
    id: 'taskbar-widgets',
    name: 'Ocultar Widgets',
    description: 'Remove o botão de Widgets da barra de tarefas (Windows 11).',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'TaskbarDa', 0, 1)
  },
  {
    id: 'taskbar-chat',
    name: 'Ocultar ícone de Chat',
    description: 'Remove o atalho do Teams/Chat da barra de tarefas (Windows 11).',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'TaskbarMn', 0, 1)
  },
  {
    id: 'taskbar-copilot',
    name: 'Ocultar botão do Copilot',
    description: 'Remove o atalho do Copilot da barra de tarefas, quando presente.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'ShowCopilotButton', 0, 1)
  },
  {
    id: 'taskbar-clock-seconds',
    name: 'Segundos no relógio',
    description: 'Exibe segundos no relógio da barra de tarefas.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'ShowSecondsInSystemClock', 1, 0)
  },
  {
    id: 'taskbar-align-left',
    name: 'Alinhar ícones à esquerda',
    description: 'Alinha os ícones da barra de tarefas à esquerda (Windows 11).',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'TaskbarAl', 0, 1)
  },
  {
    id: 'taskbar-grouping',
    name: 'Não agrupar janelas na barra',
    description: 'Cada janela ganha um botão próprio na barra de tarefas (Windows 10).',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'TaskbarGlomLevel', 2, 0)
  },
  {
    id: 'explorer-snap-assist',
    name: 'Desativar Snap Assist',
    description: 'Impede o Windows de sugerir janelas ao redimensionar para metade da tela.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'SnapAssist', 0, 1)
  },
  {
    id: 'explorer-desktop-icons',
    name: 'Ocultar ícones da área de trabalho',
    description: 'Esconde todos os ícones da área de trabalho sem removê-los.',
    category: 'explorer', impact: 'low',
    ...dword(ADVANCED, 'HideIcons', 1, 0)
  },

  // ---------------- Efeitos visuais individuais ----------------
  {
    id: 'visual-taskbar-animations',
    name: 'Animações da barra de tarefas',
    description: 'Desativa animações de ícones e transições da barra de tarefas.',
    category: 'visual', impact: 'low',
    ...dword(ADVANCED, 'TaskbarAnimations', 0, 1)
  },
  {
    id: 'visual-listview-alpha',
    name: 'Seleção translúcida',
    description: 'Desativa o retângulo de seleção translúcido no Explorador.',
    category: 'visual', impact: 'low',
    ...dword(ADVANCED, 'ListviewAlphaSelect', 0, 1)
  },
  {
    id: 'visual-listview-shadow',
    name: 'Sombras nos ícones',
    description: 'Remove sombras dos rótulos de ícones da área de trabalho.',
    category: 'visual', impact: 'low',
    ...dword(ADVANCED, 'ListviewShadow', 0, 1)
  },
  {
    id: 'visual-font-smoothing',
    name: 'Suavização de fontes',
    description: 'Suaviza as bordas das fontes na tela.',
    category: 'visual', impact: 'low',
    ...str(DESKTOP, 'FontSmoothing', '2', '0')
  },
  {
    id: 'visual-drag-full-windows',
    name: 'Arrastar janela inteira',
    description: 'Mostra o conteúdo da janela enquanto ela é arrastada.',
    category: 'visual', impact: 'low',
    ...str(DESKTOP, 'DragFullWindows', '1', '0')
  },
  {
    id: 'visual-menu-delay',
    name: 'Abertura imediata de menus',
    description: 'Remove o atraso antes de abrir menus de contexto.',
    category: 'visual', impact: 'low',
    ...str(DESKTOP, 'MenuShowDelay', '0', '400')
  },
  {
    id: 'visual-cursor-shadow',
    name: 'Sombra do cursor',
    description: 'Adiciona sombra ao ponteiro do mouse.',
    category: 'visual', impact: 'low',
    ...str(DESKTOP, 'CursorShadow', '1', '0')
  },
  {
    id: 'visual-aero-peek',
    name: 'Desativar Aero Peek',
    description: 'Desativa a prévia da área de trabalho ao passar o mouse sobre o botão Show Desktop.',
    category: 'visual', impact: 'low',
    ...dword(DWM, 'EnableAeroPeek', 0, 1)
  },

  // ---------------- Desempenho, energia e disco ----------------
  {
    id: 'power-fast-startup',
    name: 'Início rápido (Fast Startup)',
    description: 'Desativa o início rápido do Windows, que usa hibernação parcial.',
    category: 'power', impact: 'medium', admin: true,
    ...dword(BOOT_POWER, 'HiberbootEnabled', 0, 1)
  },
  {
    id: 'disk-trim',
    name: 'TRIM para SSD',
    description: 'Garante que o comando TRIM esteja habilitado para unidades SSD.',
    category: 'performance', impact: 'medium', admin: true,
    apply: ['fsutil behavior set DisableDeleteNotify 0 | Out-Null'],
    revert: ['fsutil behavior set DisableDeleteNotify 1 | Out-Null'],
    check: powershellCheck("(fsutil behavior query DisableDeleteNotify | Out-String) -match 'DisableDeleteNotify = 0'")
  },
  {
    id: 'disk-ntfs-last-access',
    name: 'Registro de último acesso NTFS',
    description: 'Desativa a atualização do carimbo de último acesso em arquivos NTFS.',
    category: 'performance', impact: 'medium', admin: true,
    apply: ['fsutil behavior set DisableLastAccess 1 | Out-Null'],
    revert: ['fsutil behavior set DisableLastAccess 0 | Out-Null'],
    check: powershellCheck("(fsutil behavior query DisableLastAccess | Out-String) -match 'DisableLastAccess = 1'")
  },
  {
    id: 'disk-8dot3-names',
    name: 'Nomes curtos 8.3',
    description: 'Desativa a geração de nomes curtos no estilo DOS em volumes NTFS.',
    category: 'performance', impact: 'medium', admin: true,
    apply: ['fsutil behavior set Disable8dot3 1 | Out-Null'],
    revert: ['fsutil behavior set Disable8dot3 0 | Out-Null'],
    check: powershellCheck("(fsutil behavior query Disable8dot3 | Out-String) -match 'Disable8dot3 = 1'")
  },
  {
    id: 'system-restore',
    name: 'Pontos de restauração',
    description: 'Desativa a criação de pontos de restauração do sistema. Cuidado: remove uma camada de recuperação.',
    category: 'system', impact: 'high', admin: true,
    ...dword(SYSTEM_RESTORE, 'DisableSR', 1, 0)
  },
  {
    id: 'power-high-plan',
    name: 'Plano de alto desempenho',
    description: 'Define o plano de energia ativo como Alto desempenho.',
    category: 'power', impact: 'medium', admin: true,
    apply: ['powercfg -setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c | Out-Null'],
    revert: ['powercfg -setactive 381b4222-f694-41f0-9685-ff5bb260df2e | Out-Null'],
    check: powershellCheck("(powercfg /getactivescheme | Out-String) -match '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'")
  },
  {
    id: 'power-display-timeout',
    name: 'Não desligar a tela (AC)',
    description: 'Impede que a tela desligue quando o PC está ligado à tomada.',
    category: 'power', impact: 'low', admin: true,
    apply: ['powercfg /change monitor-timeout-ac 0 | Out-Null'],
    revert: ['powercfg /change monitor-timeout-ac 10 | Out-Null'],
    check: powershellCheck("(powercfg /q SCHEME_CURRENT SUB_VIDEO VIDEOIDLE | Out-String) -match 'Current AC Power Setting Index: 0x00000000'")
  },
  {
    id: 'perf-large-system-cache',
    name: 'Cache grande do sistema',
    description: 'Favorece cache de disco em arquivos em vez de aplicativos. Pode prejudicar jogos em PCs com pouca RAM.',
    category: 'performance', impact: 'medium', admin: true, reboot: true,
    ...dword(MEMORY, 'LargeSystemCache', 1, 0)
  },

  // ---------------- Serviços adicionais ----------------
  {
    id: 'svc-diagtrack',
    name: 'Serviço de diagnóstico e telemetria',
    description: 'Desativa o serviço DiagTrack (Connected User Experiences and Telemetry).',
    category: 'services', impact: 'high', admin: true,
    ...disableService('DiagTrack')
  },
  {
    id: 'svc-wpn',
    name: 'Serviço de notificações push',
    description: 'Desativa notificações push do Windows (WpnService). Avisos de apps param de chegar.',
    category: 'services', impact: 'medium', admin: true,
    ...disableService('WpnService')
  },
  {
    id: 'svc-bits',
    name: 'Serviço de transferência em segundo plano',
    description: 'Desativa o BITS. Pode afetar Windows Update, Store e downloads de drivers.',
    category: 'services', impact: 'high', admin: true,
    ...disableService('BITS')
  },
  {
    id: 'svc-geolocation',
    name: 'Serviço de geolocalização',
    description: 'Desativa o serviço de localização (lfsvc). Apps que usam localização deixam de funcionar.',
    category: 'services', impact: 'medium', admin: true,
    ...disableService('lfsvc')
  },
  {
    id: 'svc-camera-frame',
    name: 'Servidor de quadros da câmera',
    description: 'Desativa o FrameServer, usado por apps para acessar a webcam.',
    category: 'services', impact: 'medium', admin: true,
    ...disableService('FrameServer')
  },
  {
    id: 'svc-xbox-monitor',
    name: 'Monitoramento de jogos da Xbox',
    description: 'Desativa o serviço Xbox Game Monitoring (xgmservice).',
    category: 'gaming', impact: 'medium', admin: true,
    ...disableService('xgmservice')
  },
  {
    id: 'svc-gaming-services',
    name: 'Gaming Services',
    description: 'Desativa o serviço GamingServices usado pela Xbox app e Game Pass.',
    category: 'gaming', impact: 'medium', admin: true,
    ...disableService('GamingServices')
  },
  {
    id: 'svc-remote-registry',
    name: 'Registro remoto',
    description: 'Desativa o Remote Registry, que permite acesso ao registro pela rede.',
    category: 'security', impact: 'high', admin: true,
    ...disableService('RemoteRegistry')
  },
  {
    id: 'svc-telnet',
    name: 'Serviço Telnet',
    description: 'Desativa o servidor Telnet, se instalado.',
    category: 'security', impact: 'medium', admin: true,
    ...disableService('TlntSvr')
  },
  {
    id: 'svc-snmp',
    name: 'Serviço SNMP',
    description: 'Desativa o agente SNMP, se instalado.',
    category: 'security', impact: 'medium', admin: true,
    ...disableService('SNMP')
  },
  {
    id: 'svc-pca',
    name: 'Assistente de compatibilidade',
    description: 'Desativa o Program Compatibility Assistant (PcaSvc).',
    category: 'services', impact: 'low', admin: true,
    ...disableService('PcaSvc')
  },
  {
    id: 'svc-wer',
    name: 'Relatório de erros do Windows',
    description: 'Desativa o serviço WER, que coleta e envia relatórios de falhas.',
    category: 'privacy', impact: 'medium', admin: true,
    ...disableService('WerSvc')
  },

  // ---------------- Privacidade ----------------
  {
    id: 'privacy-location',
    name: 'Acesso à localização',
    description: 'Nega o acesso à localização para aplicativos do usuário atual.',
    category: 'privacy', impact: 'medium',
    ...str(`${CAPABILITIES}\\location`, 'Value', 'Deny', 'Allow')
  },
  {
    id: 'privacy-camera',
    name: 'Acesso à câmera',
    description: 'Nega o acesso à webcam para aplicativos do usuário atual.',
    category: 'privacy', impact: 'medium',
    ...str(`${CAPABILITIES}\\webcam`, 'Value', 'Deny', 'Allow')
  },
  {
    id: 'privacy-microphone',
    name: 'Acesso ao microfone',
    description: 'Nega o acesso ao microfone para aplicativos do usuário atual.',
    category: 'privacy', impact: 'medium',
    ...str(`${CAPABILITIES}\\microphone`, 'Value', 'Deny', 'Allow')
  },
  {
    id: 'privacy-clipboard-cloud',
    name: 'Sincronização da área de transferência',
    description: 'Desativa o envio do conteúdo copiado para a nuvem.',
    category: 'privacy', impact: 'low',
    ...dword(CLIPBOARD, 'EnableCloudClipboard', 0, 1)
  },
  {
    id: 'privacy-app-launch-tracking',
    name: 'Rastreamento de aplicativos',
    description: 'Impede o Windows de registrar quais aplicativos você mais usa no Início.',
    category: 'privacy', impact: 'low',
    ...dword(ADVANCED, 'Start_TrackProgs', 0, 1)
  },
  {
    id: 'privacy-cortana',
    name: 'Cortana / assistente de busca',
    description: 'Desativa o consentimento do assistente de busca na barra de tarefas.',
    category: 'privacy', impact: 'medium',
    ...dword(SEARCH, 'CortanaConsent', 0, 1)
  },
  {
    id: 'privacy-ceip',
    name: 'Programa de experiência do cliente',
    description: 'Desativa o CEIP, que envia dados de uso e diagnóstico para a Microsoft.',
    category: 'privacy', impact: 'high', admin: true,
    ...dword(SQM, 'CEIPEnable', 0, 1)
  },
  {
    id: 'privacy-edge-telemetry',
    name: 'Telemetria do Edge',
    description: 'Desativa a coleta de dados de uso do Microsoft Edge via política.',
    category: 'privacy', impact: 'medium',
    ...dword(EDGE_POLICY, 'TelemetryEnabled', 0, 1)
  },

  // ---------------- Windows Update ----------------
  {
    id: 'updates-disable-auto',
    name: 'Desativar atualizações automáticas',
    description: 'Desativa completamente as atualizações automáticas do Windows. Atenção: deixa o sistema sem correções de segurança.',
    category: 'updates', impact: 'high', admin: true,
    ...dword(UPDATE_AU, 'NoAutoUpdate', 1, 0)
  },
  {
    id: 'updates-notify-only',
    name: 'Apenas notificar atualizações',
    description: 'Baixa e avisa, mas não instala atualizações automaticamente.',
    category: 'updates', impact: 'medium', admin: true,
    ...dword(UPDATE_AU, 'AUOptions', 2, 4)
  },
  {
    id: 'updates-driver-search',
    name: 'Não atualizar drivers pelo Windows Update',
    description: 'Impede que drivers sejam oferecidos pelo Windows Update.',
    category: 'updates', impact: 'medium', admin: true,
    ...dword(DRIVER_SEARCH, 'SearchOrderConfig', 0, 1)
  },
  {
    id: 'updates-delivery-optimization',
    name: 'Otimização de entrega (P2P)',
    description: 'Impede que o PC compartilhe atualizações com outros computadores.',
    category: 'updates', impact: 'low',
    ...dword(DELIVERY, 'DownloadMode', 0, 3)
  },
  {
    id: 'updates-no-autoreboot',
    name: 'Sem reinício automático com usuário logado',
    description: 'Evita que o Windows reinicie sozinho enquanto você estiver usando o PC.',
    category: 'updates', impact: 'medium', admin: true,
    ...dword(UPDATE_AU, 'NoAutoRebootWithLoggedOnUsers', 1, 0)
  },

  // ---------------- Segurança (com aviso) ----------------
  {
    id: 'security-defender-realtime',
    name: 'Desativar proteção em tempo real',
    description: 'AVISO: desativa a proteção em tempo real do Microsoft Defender. O PC fica vulnerável.',
    category: 'security', impact: 'high', admin: true,
    ...dword(DEFENDER_RTP, 'DisableRealtimeMonitoring', 1, 0)
  },
  {
    id: 'security-smartscreen',
    name: 'Desativar SmartScreen',
    description: 'AVISO: desativa o filtro SmartScreen para downloads e apps. Aumenta o risco de malware.',
    category: 'security', impact: 'high', admin: true,
    ...dword(WINDOWS_SYSTEM_POLICY, 'EnableSmartScreen', 0, 1)
  },
  {
    id: 'security-core-isolation',
    name: 'Desativar integridade de memória',
    description: 'AVISO: desativa a Integridade de Memória (Core Isolation/HVCI). Reduz a proteção contra exploits.',
    category: 'security', impact: 'high', admin: true, reboot: true,
    ...dword(HVCI, 'Enabled', 0, 1)
  },
  {
    id: 'security-vbs',
    name: 'Desativar segurança baseada em virtualização',
    description: 'AVISO: desativa o VBS, usado por Credential Guard e integridade de memória.',
    category: 'security', impact: 'high', admin: true, reboot: true,
    ...dword(DEVICE_GUARD, 'EnableVirtualizationBasedSecurity', 0, 1)
  },
  {
    id: 'security-firewall',
    name: 'Desativar firewall do perfil doméstico',
    description: 'AVISO: desativa o firewall do Windows para redes privadas. Use somente em rede confiável.',
    category: 'security', impact: 'high', admin: true,
    ...dword(FIREWALL, 'EnableFirewall', 0, 1)
  },
  {
    id: 'security-smb1',
    name: 'Desativar SMBv1',
    description: 'Remove o protocolo SMBv1, antigo e inseguro. Pode quebrar acesso a NAS e impressoras antigas.',
    category: 'security', impact: 'high', admin: true, reboot: true,
    apply: ['Disable-WindowsOptionalFeature -Online -FeatureName SMB1Protocol -NoRestart -ErrorAction Stop | Out-Null'],
    revert: ['Enable-WindowsOptionalFeature -Online -FeatureName SMB1Protocol -NoRestart -ErrorAction Stop | Out-Null'],
    check: powershellCheck("(Get-WindowsOptionalFeature -Online -FeatureName SMB1Protocol -ErrorAction SilentlyContinue).State -eq 'Disabled'")
  },
  {
    id: 'security-guest-account',
    name: 'Desativar conta Guest',
    description: 'Desativa a conta de convidado do Windows.',
    category: 'security', impact: 'medium', admin: true,
    apply: ['net user guest /active:no | Out-Null'],
    revert: ['net user guest /active:yes | Out-Null'],
    check: powershellCheck("(Get-LocalUser -Name Guest -ErrorAction SilentlyContinue).Enabled -eq $false")
  },
  {
    id: 'security-rdp',
    name: 'Desativar área de trabalho remota',
    description: 'Bloqueia conexões de RDP ao computador.',
    category: 'security', impact: 'high', admin: true,
    ...dword(RDP, 'fDenyTSConnections', 1, 0)
  },
  {
    id: 'security-autorun',
    name: 'Desativar AutoRun em todas as unidades',
    description: 'Impede a execução automática de mídias e dispositivos removíveis.',
    category: 'security', impact: 'medium', admin: true,
    ...dword(EXPLORER_POLICY, 'NoDriveTypeAutoRun', 255, 145)
  },

  // ---------------- Rede ----------------
  {
    id: 'net-disable-ipv6',
    name: 'Desativar IPv6',
    description: 'Desativa o protocolo IPv6. Pode afetar conexões que dependem dele.',
    category: 'network', impact: 'high', admin: true, reboot: true,
    ...dword(TCPIP6, 'DisabledComponents', 255, 0)
  },
  {
    id: 'net-disable-llmnr',
    name: 'Desativar LLMNR',
    description: 'Desativa a resolução de nomes multicast LLMNR, usada em redes locais.',
    category: 'network', impact: 'medium', admin: true,
    ...dword(DNSCACHE, 'EnableLLMNR', 0, 1)
  },
  {
    id: 'net-tcp-chimney',
    name: 'Desativar TCP Chimney Offload',
    description: 'Desativa o descarregamento de TCP para a placa de rede.',
    category: 'network', impact: 'medium', admin: true,
    apply: ['netsh int tcp set global chimney=disabled | Out-Null'],
    revert: ['netsh int tcp set global chimney=enabled | Out-Null'],
    check: powershellCheck("(netsh int tcp show global | Out-String) -match 'Chimney Offload State\\s*:\\s*disabled'")
  },
  {
    id: 'net-tcp-rss',
    name: 'Ativar RSS (Receive Side Scaling)',
    description: 'Habilita a distribuição de recebimento de rede entre núcleos da CPU.',
    category: 'network', impact: 'low', admin: true,
    apply: ['netsh int tcp set global rss=enabled | Out-Null'],
    revert: ['netsh int tcp set global rss=disabled | Out-Null'],
    check: powershellCheck("(netsh int tcp show global | Out-String) -match 'Receive Side Scaling\\s*:\\s*enabled'")
  },
  {
    id: 'net-tcp-ecn',
    name: 'Ativar ECN',
    description: 'Habilita Explicit Congestion Notification no TCP.',
    category: 'network', impact: 'low', admin: true,
    apply: ['netsh int tcp set global ecncapability=enabled | Out-Null'],
    revert: ['netsh int tcp set global ecncapability=disabled | Out-Null'],
    check: powershellCheck("(netsh int tcp show global | Out-String) -match 'ECN Capability\\s*:\\s*enabled'")
  },

  // ---------------- Jogos ----------------
  {
    id: 'game-mode-global',
    name: 'Desativar Game Mode global',
    description: 'Desativa o modo de jogo do Windows para todos os aplicativos.',
    category: 'gaming', impact: 'medium',
    ...dword(GAME_DVR, 'GameMode', 0, 1)
  },
  {
    id: 'game-mouse-acceleration',
    name: 'Desativar aceleração do mouse',
    description: 'Desativa "Aprimorar precisão do ponteiro", deixando o movimento do mouse linear.',
    category: 'gaming', impact: 'low',
    apply: [
      add(MOUSE, 'MouseSpeed', 'REG_SZ', 0),
      add(MOUSE, 'MouseThreshold1', 'REG_SZ', 0),
      add(MOUSE, 'MouseThreshold2', 'REG_SZ', 0)
    ],
    revert: [
      add(MOUSE, 'MouseSpeed', 'REG_SZ', 1),
      add(MOUSE, 'MouseThreshold1', 'REG_SZ', 6),
      add(MOUSE, 'MouseThreshold2', 'REG_SZ', 10)
    ],
    check: check(MOUSE, 'MouseSpeed', '0')
  },
  {
    id: 'game-hags',
    name: 'Agendamento de GPU por hardware',
    description: 'Ativa HAGS (Hardware-Accelerated GPU Scheduling). Pode melhorar ou piorar o jogo conforme o driver.',
    category: 'gaming', impact: 'medium', admin: true, reboot: true,
    ...dword(GRAPHICS, 'HwSchMode', 2, 1)
  },
  {
    id: 'game-foreground-lock',
    name: 'Foco imediato de janelas',
    description: 'Remove o atraso antes que outra janela possa tomar o foco.',
    category: 'gaming', impact: 'low',
    ...dword(DESKTOP, 'ForegroundLockTimeout', 0, 200000)
  },
  {
    id: 'game-toast-notifications',
    name: 'Desativar notificações do sistema',
    description: 'Bloqueia notificações toast em todo o sistema. Útil para jogar sem interrupções.',
    category: 'gaming', impact: 'medium',
    ...dword(PUSH, 'ToastEnabled', 0, 1)
  }
]
