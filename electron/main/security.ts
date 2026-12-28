import type { BrowserWindow, Session } from 'electron'
import { shell } from 'electron'
import { APP_HOST, APP_SCHEME } from './protocol'

const ALLOWED_PERMISSIONS = new Set([
  'media',
  'notifications',
  'geolocation',
  'clipboard-sanitized-write',
  'fullscreen',
])

export function isTrustedAppOrigin(raw: string): boolean {
  if (typeof raw !== 'string' || !raw) return false
  try {
    const parsed = new URL(raw)
    return (
      parsed.protocol === `${APP_SCHEME}:` &&
      parsed.hostname === APP_HOST &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === ''
    )
  } catch {
    return false
  }
}

export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:'
  } catch {
    return false
  }
}

export function hardenSession(session: Session): void {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details.requestingUrl || webContents?.getURL?.() || ''
    if (!isTrustedAppOrigin(origin)) {
      callback(false)
      return
    }
    callback(ALLOWED_PERMISSIONS.has(permission))
  })

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const origin = requestingOrigin || details?.requestingUrl || webContents?.getURL?.() || ''
    if (!isTrustedAppOrigin(origin)) return false
    return ALLOWED_PERMISSIONS.has(permission)
  })
}

export function hardenWindow(win: BrowserWindow): void {
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedAppOrigin(url)) {
      event.preventDefault()
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url).catch(() => {})
      }
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}
