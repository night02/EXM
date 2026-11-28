export type Category =
  | 'system'
  | 'visual'
  | 'performance'
  | 'power'
  | 'network'
  | 'privacy'
  | 'services'
  | 'explorer'
  | 'gaming'
  | 'security'
  | 'updates'

export type Impact = 'low' | 'medium' | 'high'

export interface TweakDefinition {
  id: string
  name: string
  description: string
  category: Category
  impact: Impact
  admin?: boolean
  reboot?: boolean
  /** Comandos PowerShell aplicados quando o tweak e ativado. */
  apply: string[]
  /** Comandos PowerShell para voltar ao estado padrao do Windows. */
  revert: string[]
  /** Comando que imprime 1 quando o tweak esta ativo, 0 caso contrario. */
  check: string
}

export interface TweakState {
  [id: string]: boolean
}

export interface TweakPreview {
  id: string
  name: string
  impact: Impact
  admin: boolean
  reboot: boolean
  commands: string[]
}

export interface TweakRunOptions {
  /** Lista os comandos sem executar nada. */
  dryRun?: boolean
  /** Confere o estado real depois de aplicar/reverter. */
  verify?: boolean
}

export interface TweakVerification {
  id: string
  name: string
  expected: boolean
  actual: boolean
  ok: boolean
}

export interface TweakChange {
  id: string
  name: string
  path: string
  valueName: string
  before: string | null
  after: string | null
}

export interface TweakConflict {
  a: string
  b: string
  reason: string
}

export interface TweakRunResult {
  results: ExecResult[]
  verifications: TweakVerification[]
  previews: TweakPreview[]
  changes: TweakChange[]
  conflicts: TweakConflict[]
  dryRun: boolean
  rolledBack: boolean
  backupCreated: boolean
  changedIds: string[]
}

export interface ExecResult {
  success: boolean
  stdout: string
  stderr: string
  code?: number
}

export interface LogEntry {
  time: string
  level: 'info' | 'warn' | 'error' | 'success'
  scope: string
  message: string
}

export interface ServiceSnapshot {
  name: string
  startType: string
  status: string
}

export interface SystemSnapshot {
  services: ServiceSnapshot[]
  powerScheme: string | null
  hibernateEnabled: boolean | null
  usbSelectiveSuspendAc: number | null
  tcpAutotuning: string | null
}

export interface BackupRecord {
  id: string
  name: string
  createdAt: string
  files: string[]
  tweakState: TweakState
  /** Tamanho total dos arquivos exportados, em bytes. */
  size: number
  /** Backups criados automaticamente antes de tweaks com impacto alto. */
  kind?: 'manual' | 'auto'
  /** Estado completo de servicos, energia e rede no momento do backup. */
  system?: SystemSnapshot
  /** Resultado da ultima verificacao de integridade dos arquivos. */
  integrity?: 'ok' | 'issues'
}

export interface HardwareInfo {
  cpu: string
  cpuCores: number
  gpu: string[]
  ramGb: number
  motherboard: string
  bios: string
  os: string
  disks: Array<{ name: string; sizeGb: number; freeGb: number }>
  network: Array<{ name: string; mac: string; speed: string }>
}

export interface SensorInfo {
  source: string
  cpuTemp: number | null
  gpuTemp: number | null
  cpuLoad: number | null
  ramUsedGb: number | null
  cpuFan: number | null
  gpuFan: number | null
  gpuLoad: number | null
}

export interface UwpPackage {
  name: string
  displayName: string
  publisher: string
  sizeMb: number
  scope: 'user' | 'allUsers'
}

/** Entrada do manifesto que permite tentar re-registrar um pacote removido. */
export interface RemovedPackage {
  name: string
  packageFullName: string
  publisher: string
  installLocation: string
  removedAt: string
  scope?: 'user' | 'allUsers'
}

export interface RunningGame {
  pid: number
  name: string
  path: string
  title: string
}

export interface Preset {
  id: string
  name: string
  description: string
  tweakIds: string[]
  builtin?: boolean
  favorite?: boolean
  createdAt?: string
}

export interface PresetBundle {
  format: 'nexus-presets'
  version: 1
  presets: Preset[]
}

export interface PresetImportResult {
  imported: number
  presets: Preset[]
  status: 'canceled' | 'invalid' | 'ok'
}

export interface TweakHistoryEntry {
  id: string
  at: string
  action: 'apply' | 'revert' | 'undo'
  label: string
  ids: string[]
  before: TweakState
  after: TweakState
  undone?: boolean
}

export interface DiskHealth {
  name: string
  mediaType: string | null
  health: string | null
  wear: number | null
  powerOnHours: number | null
  temperature: number | null
  totalWrittenGb: number | null
}

export interface BatteryHealth {
  present: boolean
  designCapacityMwh: number | null
  fullChargeCapacityMwh: number | null
  healthPercent: number | null
  cycleCount: number | null
  reportPath: string | null
}

export interface DiagnosticsReport {
  generatedAt: string
  appVersion: string
  admin: boolean
  portable: boolean
  settings: AppSettings
  hardware: HardwareInfo
  sensors: SensorInfo
  tweaks: TweakState
  profiles: GameProfile[]
  backups: BackupRecord[]
  history: TweakHistoryEntry[]
  logs: LogEntry[]
}

export interface AppSettings {
  theme: 'dark' | 'light'
  runAtStartup: boolean
  minimizeToTray: boolean
  /** Liga o monitor que aplica/reverte perfis automaticamente com o jogo. */
  gameAutoDetect: boolean
  /** Mantem o watchdog ativo mesmo quando a janela e fechada (fica na bandeja). */
  persistentWatchdog: boolean
  /** Mostra o overlay com FPS/temperatura enquanto um perfil esta ativo. */
  gameOverlay: boolean
  /** Temperatura (C) que dispara o aviso na bandeja. */
  tempAlertC: number
}

export interface UpdateInfo {
  version: string
  assetName: string
  downloadUrl: string
  releaseUrl: string
  notes?: string
  digest?: string
}

export type UpdateStatusValue = 'checking' | 'downloading' | 'installing' | 'done' | 'error'

export interface UpdateStatus {
  status: UpdateStatusValue
  version?: string
  message?: string
}

export interface LogsOpenResult {
  ok: boolean
  path?: string
  error?: string
}

export interface DiagnosticsExportResult {
  ok: boolean
  saved: boolean
  path?: string
  error?: string
}

/** Payload do evento `backup:created`: o record sempre traz o tipo de backup. */
export type BackupCreatedRecord = BackupRecord & { kind: 'auto' | 'manual' }

export interface GameProfile {
  id: string
  name: string
  exePath: string
  powerPlan: 'balanced' | 'high' | 'ultimate'
  processPriority: 'normal' | 'above' | 'high'
  disableGameBar: boolean
  disableNotifications: boolean
  customCommands: string
  /** Permite que o watchdog aplique este perfil quando o jogo iniciar. */
  autoApply?: boolean
  /** Texto no titulo da janela que tambem identifica o jogo (ex.: "Counter-Strike"). */
  titleMatch?: string
}

export interface Api {
  tweaks: {
    list(): Promise<TweakDefinition[]>
    states(): Promise<TweakState>
    preview(ids: string[], revert?: boolean): Promise<TweakPreview[]>
    detectConflicts(ids: string[]): Promise<TweakConflict[]>
    apply(ids: string[], options?: TweakRunOptions): Promise<TweakRunResult>
    revert(ids: string[], options?: TweakRunOptions): Promise<TweakRunResult>
    refreshStates(): Promise<TweakState>
  }
  presets: {
    list(): Promise<Preset[]>
    save(preset: Preset): Promise<Preset[]>
    remove(id: string): Promise<Preset[]>
    toggleFavorite(id: string): Promise<Preset[]>
    export(): Promise<{ saved: boolean; count: number }>
    import(): Promise<PresetImportResult>
    history(): Promise<TweakHistoryEntry[]>
    undo(id: string): Promise<{ ok: boolean; history: TweakHistoryEntry[] }>
    clearHistory(): Promise<TweakHistoryEntry[]>
  }
  system: {
    version(): Promise<string>
    info(): Promise<HardwareInfo>
    sensors(): Promise<SensorInfo>
    diskHealth(): Promise<DiskHealth[]>
    batteryHealth(): Promise<BatteryHealth>
    isAdmin(): Promise<boolean>
    isPortable(): Promise<boolean>
    openLogs(): Promise<LogsOpenResult>
    readLog(): Promise<LogEntry[]>
    exportDiagnostics(): Promise<DiagnosticsExportResult>
  }
  debloat: {
    listPackages(allUsers?: boolean): Promise<UwpPackage[]>
    removePackages(names: string[], allUsers?: boolean): Promise<ExecResult>
    listRemoved(): Promise<RemovedPackage[]>
    restorePackages(names?: string[]): Promise<ExecResult>
    forgetRemoved(name: string): Promise<RemovedPackage[]>
    getProtected(): Promise<string[]>
    setProtected(names: string[]): Promise<string[]>
    cleanTemp(): Promise<ExecResult>
  }
  game: {
    listRunning(): Promise<RunningGame[]>
    listProfiles(): Promise<GameProfile[]>
    saveProfile(profile: GameProfile): Promise<GameProfile[]>
    deleteProfile(id: string): Promise<GameProfile[]>
    activate(profileId: string): Promise<ExecResult[]>
    activeSessions(): Promise<string[]>
    exportProfiles(): Promise<{ saved: boolean; count: number }>
    importProfiles(): Promise<{ imported: number; profiles: GameProfile[] }>
  }
  backup: {
    create(name: string): Promise<BackupRecord>
    list(): Promise<BackupRecord[]>
    restore(id: string): Promise<ExecResult[]>
    verify(id: string): Promise<{ ok: boolean; issues: string[] }>
    remove(id: string): Promise<BackupRecord[]>
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  window: {
    minimize(): Promise<void>
    maximize(): Promise<void>
    close(): Promise<void>
  }
  update: {
    check(): Promise<UpdateInfo | null>
    install(): Promise<boolean>
  }
  onLog(callback: (entry: LogEntry) => void): () => void
  onSettings(callback: (settings: AppSettings) => void): () => void
  onBackupCreated(callback: (record: BackupCreatedRecord) => void): () => void
  onTweaksStatesChanged(callback: (states: TweakState) => void): () => void
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  onGameState(callback: (event: { profileId: string; active: boolean }) => void): () => void
  onOverlay(callback: (data: { visible: boolean; profileId?: string; fps?: number }) => void): () => void
}
