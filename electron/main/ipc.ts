import { ipcMain, net, shell, type App, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { isTrustedAppOrigin } from './security'
import { performBackendFetch, type BackendFetchRequest } from './backendFetch'
import { saveConfig, validateBackendOrigin, validateTheme, type AppConfig, type AppTheme } from './config'
import type { DesktopKeychain } from './keychain'
import type { NotificationManager, DesktopNotificationPayload } from './notifications'
import type { BadgeManager } from './badge'
import type { TrayManager, TrayLocale } from './tray'
import type { PasskeyHandoffManager } from './passkeyHandoff'
import { setAutoLaunch } from './autoLaunch'
import { checkLatestRelease, isAllowedReleaseUrl } from './updater'

export function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? ''
  if (!isTrustedAppOrigin(url)) return false
  if (event.sender?.mainFrame && event.senderFrame !== event.sender.mainFrame) return false
  return true
}

function handleTrusted<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) {
      throw new Error(`Untrusted IPC sender for channel: ${channel}`)
    }
    return handler(event, ...(args as TArgs))
  })
}

export function registerIpcHandlers(deps: {
  app: App
  getVersion: () => string
  configPath: string
  getConfig: () => AppConfig
  setConfig: (next: AppConfig) => void
  keychain: DesktopKeychain
  passkeyHandoff: PasskeyHandoffManager
  notifications: NotificationManager
  badge: BadgeManager
  tray: TrayManager
  getWindow: () => BrowserWindow | null
  onPinStateChanged: (pinEnabled: boolean) => void
  onThemeChanged: (theme: AppTheme) => void
}): void {
  const { app, getVersion, configPath, getConfig, setConfig, keychain, passkeyHandoff, notifications, badge, tray, getWindow } = deps

  handleTrusted('desktop:backend-fetch', (_event, req: BackendFetchRequest) => {
    return performBackendFetch(
      getConfig().backendOrigin,
      req,
      net.fetch.bind(net) as unknown as typeof fetch,
    )
  })

  handleTrusted('desktop:keychain:get-status', () => keychain.getStatus())
  handleTrusted('desktop:keychain:save-key', (_event, pubkey: string, privkeyHex: string) =>
    keychain.saveKey(pubkey, privkeyHex),
  )
  handleTrusted('desktop:keychain:unlock-key', (_event, pubkey: string) => keychain.unlockKey(pubkey))
  handleTrusted('desktop:keychain:reveal-key', (_event, pubkey: string, pin?: string) =>
    keychain.revealKey(pubkey, pin),
  )
  handleTrusted('desktop:keychain:delete-key', (_event, pubkey: string) => {
    keychain.deleteKey(pubkey)
  })
  handleTrusted('desktop:keychain:list-pubkeys', () => keychain.listStoredPubkeys())
  handleTrusted('desktop:keychain:unlock-pin', (_event, pin: string) => keychain.unlockWithPin(pin))
  handleTrusted('desktop:keychain:lock-now', () => {
    keychain.lockNow()
  })
  handleTrusted('desktop:keychain:set-pin', async (_event, newPin: string, currentPin?: string) => {
    const res = await keychain.setPin(newPin, currentPin)
    if (res.ok) deps.onPinStateChanged(true)
    return res
  })
  handleTrusted('desktop:keychain:remove-pin', async (_event, currentPin: string) => {
    const res = await keychain.removePin(currentPin)
    if (res.ok) deps.onPinStateChanged(false)
    return res
  })
  handleTrusted('desktop:keychain:set-autolock', (_event, minutes: number) => {
    keychain.setAutoLockMinutes(minutes)
  })
  handleTrusted('desktop:keychain:reset-vault', () => {
    keychain.resetVault()
    deps.onPinStateChanged(false)
  })

  handleTrusted('desktop:notifications:show', (_event, payload: DesktopNotificationPayload) => {
    notifications.show(payload)
  })
  handleTrusted('desktop:notifications:close', (_event, tag: string) => {
    if (typeof tag === 'string') notifications.close(tag)
  })

  handleTrusted('desktop:set-badge-count', (_event, count: number) => {
    badge.update(count, {
      app,
      win: getWindow(),
      tray: tray.tray,
      trayIconNormal: tray.iconNormal,
      trayIconUnread: tray.iconUnread,
      locale: tray.getLocale(),
    })
  })

  handleTrusted('desktop:set-locale', (_event, locale: TrayLocale) => {
    tray.setLocale(locale === 'it' ? 'it' : 'en')
  })

  handleTrusted('desktop:set-theme', (_event, theme: unknown) => {
    const validated = validateTheme(theme)
    const current = getConfig()
    if (current.theme !== validated) {
      const next = { ...current, theme: validated }
      setConfig(next)
      saveConfig(configPath, next)
    }
    deps.onThemeChanged(validated)
  })

  handleTrusted('desktop:settings:get', () => {
    const cfg = getConfig()
    return {
      autoLaunch: cfg.autoLaunch,
      minimizeToTray: cfg.minimizeToTray,
      checkUpdates: cfg.checkUpdates,
      backendOrigin: cfg.backendOrigin,
    }
  })

  handleTrusted('desktop:settings:set-autolaunch', (_event, enabled: boolean) => {
    const res = setAutoLaunch(enabled === true, app)
    if (res.ok) {
      const next = { ...getConfig(), autoLaunch: res.enabled }
      setConfig(next)
      saveConfig(configPath, next)
    }
    return res
  })

  handleTrusted('desktop:settings:set-minimize-to-tray', (_event, enabled: boolean) => {
    const next = { ...getConfig(), minimizeToTray: enabled !== false }
    setConfig(next)
    saveConfig(configPath, next)
  })

  handleTrusted('desktop:settings:set-check-updates', (_event, enabled: boolean) => {
    const next = { ...getConfig(), checkUpdates: enabled === true }
    setConfig(next)
    saveConfig(configPath, next)
  })

  handleTrusted('desktop:settings:set-backend-origin', (_event, origin: string) => {
    const validated = validateBackendOrigin(origin)
    if (!validated) {
      return { ok: false, backendOrigin: getConfig().backendOrigin, error: 'invalid_origin' }
    }
    const next = { ...getConfig(), backendOrigin: validated }
    setConfig(next)
    saveConfig(configPath, next)
    return { ok: true, backendOrigin: validated }
  })

  handleTrusted('desktop:updater:check-now', () => checkLatestRelease(getVersion()))
  handleTrusted('desktop:updater:open-download', async (_event, url: string) => {
    if (typeof url !== 'string' || !isAllowedReleaseUrl(url)) return
    await shell.openExternal(url).catch(() => {})
  })

  handleTrusted('desktop:passkey:start', async () => {
    const started = await passkeyHandoff.start(getConfig().backendOrigin)
    try {
      await shell.openExternal(started.url)
    } catch (err) {
      passkeyHandoff.cancel()
      throw err
    }
    return started
  })
  handleTrusted('desktop:passkey:complete', async (_event, token: string) => {
    const res = await passkeyHandoff.complete(token)
    if (res.ok && res.pubkey && res.privkeyHex) {
      await keychain.saveKey(res.pubkey, res.privkeyHex).catch(() => {})
    }
    return res
  })
  handleTrusted('desktop:passkey:cancel', () => {
    passkeyHandoff.cancel()
  })
}
