import { contextBridge, ipcRenderer } from 'electron'

function readArg(prefix: string): string | undefined {
  const arg = process.argv.find((a) => a.startsWith(prefix))
  return arg ? arg.slice(prefix.length) : undefined
}

function readBackendOriginArg(): string {
  const raw = readArg('--flectos-backend-origin=') ?? 'https://flectos.com'
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:') return parsed.origin
  } catch {
    // Fallback below
  }
  return 'https://flectos.com'
}

const backendOrigin = readBackendOriginArg()
const appVersion = readArg('--flectos-app-version=') || '0.1.0'

const api = {
  isDesktop: true as const,
  platform: process.platform,
  version: appVersion,
  backendOrigin,
  hasCustomTitlebar: process.platform === 'darwin' || process.platform === 'win32',
  backendFetch: (req: {
    path: string
    method?: string
    headers?: Record<string, string>
    body?: string
  }) => ipcRenderer.invoke('desktop:backend-fetch', req),
  keychain: {
    getStatus: () => ipcRenderer.invoke('desktop:keychain:get-status'),
    saveKey: (pubkey: string, privkeyHex: string) =>
      ipcRenderer.invoke('desktop:keychain:save-key', pubkey, privkeyHex),
    unlockKey: (pubkey: string) => ipcRenderer.invoke('desktop:keychain:unlock-key', pubkey),
    revealKey: (pubkey: string, pin?: string) =>
      ipcRenderer.invoke('desktop:keychain:reveal-key', pubkey, pin),
    deleteKey: (pubkey: string) => ipcRenderer.invoke('desktop:keychain:delete-key', pubkey),
    listStoredPubkeys: () => ipcRenderer.invoke('desktop:keychain:list-pubkeys'),
    unlockWithPin: (pin: string) => ipcRenderer.invoke('desktop:keychain:unlock-pin', pin),
    lockNow: () => ipcRenderer.invoke('desktop:keychain:lock-now'),
    setPin: (newPin: string, currentPin?: string) =>
      ipcRenderer.invoke('desktop:keychain:set-pin', newPin, currentPin),
    removePin: (currentPin: string) =>
      ipcRenderer.invoke('desktop:keychain:remove-pin', currentPin),
    setAutoLockMinutes: (minutes: number) =>
      ipcRenderer.invoke('desktop:keychain:set-autolock', minutes),
    resetVault: () => ipcRenderer.invoke('desktop:keychain:reset-vault'),
    onLockStateChanged: (cb: (state: { locked: boolean; pinEnabled: boolean }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: { locked: boolean; pinEnabled: boolean }) => {
        cb(state)
      }
      ipcRenderer.on('desktop:lock-state-changed', listener)
      return () => ipcRenderer.removeListener('desktop:lock-state-changed', listener)
    },
  },
  notifications: {
    show: (payload: {
      title: string
      body: string
      tag?: string
      conversationId?: string
      silent?: boolean
      requireInteraction?: boolean
      isCall?: boolean
    }) => ipcRenderer.invoke('desktop:notifications:show', payload),
    close: (tag: string) => ipcRenderer.invoke('desktop:notifications:close', tag),
    onOpenConversation: (cb: (conversationId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, conversationId: string) => {
        cb(conversationId)
      }
      ipcRenderer.on('desktop:open-conversation', listener)
      return () => ipcRenderer.removeListener('desktop:open-conversation', listener)
    },
  },
  setBadgeCount: (count: number) => ipcRenderer.invoke('desktop:set-badge-count', count),
  setLocale: (locale: 'en' | 'it') => ipcRenderer.invoke('desktop:set-locale', locale),
  setTheme: (theme: 'light' | 'dark' | 'system') => ipcRenderer.invoke('desktop:set-theme', theme),
  settings: {
    get: () => ipcRenderer.invoke('desktop:settings:get'),
    setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke('desktop:settings:set-autolaunch', enabled),
    setMinimizeToTray: (enabled: boolean) => ipcRenderer.invoke('desktop:settings:set-minimize-to-tray', enabled),
    setCheckUpdates: (enabled: boolean) => ipcRenderer.invoke('desktop:settings:set-check-updates', enabled),
    setBackendOrigin: (origin: string) => ipcRenderer.invoke('desktop:settings:set-backend-origin', origin),
  },
  updater: {
    checkNow: () => ipcRenderer.invoke('desktop:updater:check-now'),
    openDownload: (url: string) => ipcRenderer.invoke('desktop:updater:open-download', url),
    onUpdateAvailable: (
      cb: (info: { currentVersion: string; latestVersion: string; releaseUrl: string }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        info: { currentVersion: string; latestVersion: string; releaseUrl: string },
      ) => {
        cb(info)
      }
      ipcRenderer.on('desktop:update-available', listener)
      return () => ipcRenderer.removeListener('desktop:update-available', listener)
    },
  },
  passkey: {
    start: () => ipcRenderer.invoke('desktop:passkey:start'),
    complete: (token: string) => ipcRenderer.invoke('desktop:passkey:complete', token),
    cancel: () => ipcRenderer.invoke('desktop:passkey:cancel'),
  },
}

contextBridge.exposeInMainWorld('flectosDesktop', api)
