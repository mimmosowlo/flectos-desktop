import type { BrowserWindow, Session } from 'electron'
import { shell } from 'electron'
import { APP_ORIGIN } from './protocol'

const ALLOWED_PERMISSIONS = new Set([
  'media',
  'notifications',
  'geolocation',
  'clipboard-sanitized-write',
  'fullscreen',
])

export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:'
  } catch {
    return false
  }
}

export function hardenSession(session: Session): void {
  session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const origin = details.requestingUrl || ''
    if (!origin.startsWith(APP_ORIGIN) && origin !== '') {
      callback(false)
      return
    }
    callback(ALLOWED_PERMISSIONS.has(permission))
  })

  session.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (requestingOrigin && !requestingOrigin.startsWith(APP_ORIGIN)) return false
    return ALLOWED_PERMISSIONS.has(permission)
  })
}

export function hardenWindow(win: BrowserWindow): void {
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`) && url !== APP_ORIGIN) {
      event.preventDefault()
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url)
      }
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}
