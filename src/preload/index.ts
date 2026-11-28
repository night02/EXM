import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '../../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const api: Api = {
  tweaks: {
    list: () => invoke('tweaks:list'),
    states: () => invoke('tweaks:states'),
    preview: (ids, revert) => invoke('tweaks:preview', ids, revert),
    detectConflicts: (ids) => invoke('tweaks:conflicts', ids),
    apply: (ids, options) => invoke('tweaks:apply', ids, options),
    revert: (ids, options) => invoke('tweaks:revert', ids, options),
    refreshStates: () => invoke('tweaks:refresh')
  },
  presets: {
    list: () => invoke('presets:list'),
    save: (preset) => invoke('presets:save', preset),
    remove: (id) => invoke('presets:remove', id),
    toggleFavorite: (id) => invoke('presets:favorite', id),
    export: () => invoke('presets:export'),
    import: () => invoke('presets:import'),
    history: () => invoke('presets:history'),
    undo: (id) => invoke('presets:undo', id),
    clearHistory: () => invoke('presets:clearHistory')
  },
  system: {
    version: () => invoke('system:version'),
    info: () => invoke('system:info'),
    sensors: () => invoke('system:sensors'),
    diskHealth: () => invoke('system:diskHealth'),
    batteryHealth: () => invoke('system:batteryHealth'),
    isAdmin: () => invoke('system:isAdmin'),
    isPortable: () => invoke('system:isPortable'),
    openLogs: () => invoke('system:openLogs'),
    readLog: () => invoke('system:readLog', 300),
    exportDiagnostics: () => invoke('system:exportDiagnostics')
  },
  debloat: {
    listPackages: (allUsers?: boolean) => invoke('debloat:list', allUsers),
    removePackages: (names, allUsers) => invoke('debloat:remove', names, allUsers),
    listRemoved: () => invoke('debloat:listRemoved'),
    restorePackages: (names) => invoke('debloat:restore', names),
    forgetRemoved: (name) => invoke('debloat:forget', name),
    getProtected: () => invoke('debloat:protected'),
    setProtected: (names) => invoke('debloat:setProtected', names),
    cleanTemp: () => invoke('debloat:cleanTemp')
  },
  game: {
    listRunning: () => invoke('game:listRunning'),
    listProfiles: () => invoke('game:listProfiles'),
    saveProfile: (profile) => invoke('game:saveProfile', profile),
    deleteProfile: (id) => invoke('game:deleteProfile', id),
    activate: (profileId) => invoke('game:activate', profileId),
    activeSessions: () => invoke('game:activeSessions'),
    exportProfiles: () => invoke('game:exportProfiles'),
    importProfiles: () =>invoke('game:importProfiles')
  },
  backup: {
    create: (name) => invoke('backup:create', name),
    list: () => invoke('backup:list'),
    restore: (id) => invoke('backup:restore', id),
    verify: (id) => invoke('backup:verify', id),
    remove: (id) => invoke('backup:remove', id)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch)
  },
  window: {
    minimize: () => invoke('window:minimize'),
    maximize: () => invoke('window:maximize'),
    close: () => invoke('window:close')
  },
  update: {
    check: () => invoke('update:check'),
    install: () => invoke('update:install')
  },
  onLog: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, entry: Parameters<typeof callback>[0]) => callback(entry)
    ipcRenderer.on('log:line', listener)
    return () => ipcRenderer.removeListener('log:line', listener)
  },
  onSettings: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: Parameters<typeof callback>[0]) => callback(settings)
    ipcRenderer.on('settings:changed', listener)
    return () => ipcRenderer.removeListener('settings:changed', listener)
  },
  onBackupCreated: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, record: Parameters<typeof callback>[0]) => callback(record)
    ipcRenderer.on('backup:created', listener)
    return () => ipcRenderer.removeListener('backup:created', listener)
  },
  onTweaksStatesChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, states: Parameters<typeof callback>[0]) => callback(states)
    ipcRenderer.on('tweaks:statesChanged', listener)
    return () => ipcRenderer.removeListener('tweaks:statesChanged', listener)
  },
  onUpdateStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status)
    ipcRenderer.on('update:status', listener)
    return () => ipcRenderer.removeListener('update:status', listener)
  },
  onGameState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on('game:state', listener)
    return () => ipcRenderer.removeListener('game:state', listener)
  },
  onOverlay: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, data: Parameters<typeof callback>[0]) => callback(data)
    ipcRenderer.on('overlay:data', listener)
    return () => ipcRenderer.removeListener('overlay:data', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
