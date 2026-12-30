import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, nativeTheme, powerMonitor, protocol, safeStorage, screen, session } from 'electron'
import { loadConfig, saveConfig, type AppConfig, type AppTheme } from './config'
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, resolveInitialWindowBounds } from './windowState'
import { APP_ORIGIN, APP_SCHEME, SECURITY_HEADERS, mimeTypeForPath, resolveSafeAppPath } from './protocol'
import { hardenSession, hardenWindow } from './security'
import { DesktopKeychain } from './keychain'
import { PasskeyHandoffManager } from './passkeyHandoff'
import { TrayManager } from './tray'
import { NotificationManager } from './notifications'
import { BadgeManager } from './badge'
import { registerIpcHandlers } from './ipc'
import { checkLatestRelease } from './updater'

// Privileged app:// protocol must be registered BEFORE app.whenReady().
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

const APP_ROOT = path.resolve(__dirname, '../..')
const WEB_DIST_DIR = path.join(APP_ROOT, 'web-dist')
const BUILD_DIR = path.join(APP_ROOT, 'build')
const ICON_PATH = path.join(BUILD_DIR, 'icon.png')
const PRELOAD_PATH = path.resolve(__dirname, '../preload/index.cjs')

const isHiddenLaunch = process.argv.includes('--hidden')

function getDisplayVersion(electronApp: typeof app): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as {
      flectosVersion?: unknown
    }
    if (typeof pkg.flectosVersion === 'string' && pkg.flectosVersion.trim()) {
      return pkg.flectosVersion.trim()
    }
  } catch {
    // Fallback to Electron's package version
  }
  return electronApp.getVersion()
}

let mainWindow: BrowserWindow | null = null
let isQuitting = false
let config: AppConfig
let configPath: string
let keychain: DesktopKeychain
const passkeyHandoff = new PasskeyHandoffManager()
let tray: TrayManager
let notifications: NotificationManager
const badge = new BadgeManager()

function isThemeDark(theme: AppTheme): boolean {
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return nativeTheme.shouldUseDarkColors
}

function windowBgColor(dark: boolean): string {
  return dark ? '#000000' : '#F9FAFB'
}

function winTitleBarOverlay(dark: boolean): { color: string; symbolColor: string; height: number } {
  return {
    color: dark ? '#000000' : '#FFFFFF',
    symbolColor: dark ? '#E5E7EB' : '#111827',
    height: 36,
  }
}

function applyWindowTheme(win: BrowserWindow | null, theme: AppTheme): void {
  nativeTheme.themeSource = theme
  const dark = isThemeDark(theme)
  if (!win || win.isDestroyed()) return
  win.setBackgroundColor(windowBgColor(dark))
  if (process.platform === 'win32' && typeof win.setTitleBarOverlay === 'function') {
    try {
      win.setTitleBarOverlay(winTitleBarOverlay(dark))
    } catch {
      // Ignore on unsupported window states
    }
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(false)
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (!mainWindow.isVisible() && config?.windowBounds?.isMaximized && !mainWindow.isMaximized()) {
    mainWindow.maximize()
  }
  mainWindow.show()
  mainWindow.focus()
}

function registerAppProtocol(): void {
  const realWebDistDir = fs.existsSync(WEB_DIST_DIR) ? fs.realpathSync(WEB_DIST_DIR) : path.resolve(WEB_DIST_DIR)
  protocol.handle(APP_SCHEME, async (request) => {
    const method = (request.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: SECURITY_HEADERS })
    }

    const resolved = resolveSafeAppPath(WEB_DIST_DIR, request.url)
    if (!resolved) {
      return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS })
    }

    let filePath = resolved
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback only for non-asset navigation requests
      const hasExt = path.extname(filePath) !== ''
      if (hasExt) {
        return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS })
      }
      filePath = path.join(WEB_DIST_DIR, 'index.html')
    }

    try {
      const realFilePath = fs.realpathSync(filePath)
      if (!realFilePath.startsWith(realWebDistDir + path.sep)) {
        return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS })
      }
      const headers = new Headers(SECURITY_HEADERS)
      headers.set('Content-Type', mimeTypeForPath(realFilePath))
      if (method === 'HEAD') {
        return new Response(null, { status: 200, headers })
      }
      const content = fs.readFileSync(realFilePath)
      return new Response(content, { status: 200, headers })
    } catch {
      return new Response('Internal Server Error', { status: 500, headers: SECURITY_HEADERS })
    }
  })
}

function createMainWindow(startHidden: boolean): BrowserWindow {
  const dark = isThemeDark(config.theme)
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const bounds = resolveInitialWindowBounds(config.windowBounds, workAreas)
  const titlebarOpts: Electron.BrowserWindowConstructorOptions =
    process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 10 } }
      : process.platform === 'win32'
        ? { titleBarStyle: 'hidden', titleBarOverlay: winTitleBarOverlay(dark) }
        : {}

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x != null && bounds.y != null ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    title: 'Flectos',
    icon: ICON_PATH,
    backgroundColor: windowBgColor(dark),
    autoHideMenuBar: true,
    ...titlebarOpts,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      // Essential so Nostr WebSockets and incoming calls stay alive while hidden in tray
      backgroundThrottling: false,
      additionalArguments: [
        `--flectos-backend-origin=${config.backendOrigin}`,
        `--flectos-app-version=${getDisplayVersion(app)}`,
      ],
    },
  })

  hardenWindow(win)

  let shownOnce = false
  let hasBeenShown = false
  win.once('show', () => {
    hasBeenShown = true
  })
  const revealIfNeeded = () => {
    if (shownOnce || win.isDestroyed()) return
    shownOnce = true
    if (bounds.isMaximized) win.maximize()
    win.show()
  }
  let showFallbackTimer: ReturnType<typeof setTimeout> | null = null
  if (!startHidden) {
    win.once('ready-to-show', () => {
      if (showFallbackTimer) {
        clearTimeout(showFallbackTimer)
        showFallbackTimer = null
      }
      revealIfNeeded()
    })
    showFallbackTimer = setTimeout(() => {
      showFallbackTimer = null
      revealIfNeeded()
    }, 4_000)
    showFallbackTimer.unref()
  }

  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const persistWindowBounds = () => {
    if (!hasBeenShown || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    const normal = win.getNormalBounds()
    config = {
      ...config,
      windowBounds: {
        x: Math.round(normal.x),
        y: Math.round(normal.y),
        width: Math.round(normal.width),
        height: Math.round(normal.height),
        ...(win.isMaximized() ? { isMaximized: true } : {}),
      },
    }
    saveConfig(configPath, config)
  }
  const schedulePersistBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      persistWindowBounds()
    }, 400)
    boundsTimer.unref()
  }
  win.on('resize', schedulePersistBounds)
  win.on('move', schedulePersistBounds)
  win.on('maximize', schedulePersistBounds)
  win.on('unmaximize', schedulePersistBounds)

  win.on('focus', () => {
    win.flashFrame(false)
  })

  win.on('close', (event) => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
    persistWindowBounds()
    if (isQuitting || !config.minimizeToTray) return
    event.preventDefault()
    win.hide()
    if (!config.trayHintShown) {
      config = { ...config, trayHintShown: true }
      saveConfig(configPath, config)
      notifications.show({
        title: 'Flectos',
        body: tray.getTrayHint(),
        tag: 'flectos-tray-hint',
        silent: true,
      })
    }
  })

  win.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer)
      showFallbackTimer = null
    }
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
    if (mainWindow === win) mainWindow = null
  })

  void win.loadURL(`${APP_ORIGIN}/`)
  mainWindow = win
  return win
}

function startIdleAutoLockMonitor(): void {
  const lockOnOsEvent = () => {
    keychain.lockIfPinEnabled()
  }

  powerMonitor.on('lock-screen', lockOnOsEvent)
  powerMonitor.on('suspend', lockOnOsEvent)

  setInterval(() => {
    if (keychain.isLocked()) return
    void (async () => {
      const status = await keychain.getStatus()
      if (!status.pinEnabled || status.locked || status.autoLockMinutes <= 0) return
      const idleSec = powerMonitor.getSystemIdleTime()
      if (idleSec >= status.autoLockMinutes * 60) {
        keychain.lockIfAutoLockEnabled()
      }
    })()
  }, 15_000).unref()
}

function scheduleUpdateCheck(): void {
  const run = async () => {
    if (!config.checkUpdates) return
    const res = await checkLatestRelease(getDisplayVersion(app))
    if (res.available && res.latestVersion && res.releaseUrl && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:update-available', {
        currentVersion: res.currentVersion,
        latestVersion: res.latestVersion,
        releaseUrl: res.releaseUrl,
      })
    }
  }
  if (config.checkUpdates) {
    setTimeout(() => void run(), 8_000).unref()
  }
  setInterval(() => {
    if (config.checkUpdates) void run()
  }, 12 * 60 * 60 * 1000).unref()
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.on('before-quit', () => {
    isQuitting = true
  })

  app.on('activate', () => {
    showMainWindow()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !config?.minimizeToTray) {
      app.quit()
    }
  })

  void app.whenReady().then(async () => {
    app.setAppUserModelId('com.flectos.desktop')

    const userData = app.getPath('userData')
    configPath = path.join(userData, 'config.json')
    config = loadConfig(configPath)
    nativeTheme.themeSource = config.theme
    nativeTheme.on('updated', () => {
      if (config.theme === 'system') applyWindowTheme(mainWindow, 'system')
    })

    keychain = new DesktopKeychain({
      vaultPath: path.join(userData, 'vault.json'),
      storage: safeStorage,
      onLockChanged: (state) => {
        tray?.setPinEnabled(state.pinEnabled)
        if (state.locked) {
          notifications?.closeAll()
          badge.update(0, {
            app,
            win: mainWindow,
            tray: tray?.tray ?? null,
            trayIconNormal: tray?.iconNormal ?? null,
            trayIconUnread: tray?.iconUnread ?? null,
          })
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:lock-state-changed', state)
        }
      },
    })

    notifications = new NotificationManager({
      getWindow: () => mainWindow,
      showWindow: showMainWindow,
      iconPath: ICON_PATH,
      isLocked: () => keychain.isLocked(),
    })

    tray = new TrayManager({
      buildDir: BUILD_DIR,
      onOpen: showMainWindow,
      onLock: () => keychain.lockNow(),
      onQuit: () => {
        isQuitting = true
        tray.destroy()
        app.quit()
      },
    })

    registerAppProtocol()
    hardenSession(session.defaultSession)

    registerIpcHandlers({
      app,
      getVersion: () => getDisplayVersion(app),
      configPath,
      getConfig: () => config,
      setConfig: (next) => { config = next },
      keychain,
      passkeyHandoff,
      notifications,
      badge,
      tray,
      getWindow: () => mainWindow,
      onPinStateChanged: (enabled) => tray.setPinEnabled(enabled),
      onThemeChanged: (theme) => applyWindowTheme(mainWindow, theme),
    })

    tray.create()
    tray.setPinEnabled((await keychain.getStatus()).pinEnabled)

    createMainWindow(isHiddenLaunch)
    startIdleAutoLockMonitor()
    scheduleUpdateCheck()
  })
}
