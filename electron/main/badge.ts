import { nativeImage, type BrowserWindow, type Tray } from 'electron'

function createDotOverlayImage(count: number): Electron.NativeImage {
  const size = 32
  const buf = Buffer.alloc(size * size * 4, 0)
  const cx = (size - 1) / 2
  const cy = (size - 1) / 2
  const r = 14

  // Purple circle (#7E22CE) with subtle white border
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cy)
      if (dist > r + 1) continue
      const idx = (y * size + x) * 4
      if (dist > r - 1.5) {
        buf[idx] = 255
        buf[idx + 1] = 255
        buf[idx + 2] = 255
        buf[idx + 3] = 255
      } else {
        // BGRA on little-endian for nativeImage.createFromBitmap on Windows/Linux
        buf[idx] = 206 // B
        buf[idx + 1] = 34 // G
        buf[idx + 2] = 126 // R
        buf[idx + 3] = 255
      }
    }
  }

  // White inner dot to signal unread count cleanly without bitmap font dependencies
  const dotR = count > 9 ? 6 : 4.5
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - cx, y - cy) <= dotR) {
        const idx = (y * size + x) * 4
        buf[idx] = 255
        buf[idx + 1] = 255
        buf[idx + 2] = 255
        buf[idx + 3] = 255
      }
    }
  }

  return nativeImage.createFromBitmap(buf, { width: size, height: size })
}

export class BadgeManager {
  private lastCount = 0

  update(
    count: number,
    options: {
      app: Electron.App
      win: BrowserWindow | null
      tray: Tray | null
      trayIconNormal: Electron.NativeImage | null
      trayIconUnread: Electron.NativeImage | null
      locale?: 'en' | 'it'
    },
  ): void {
    const safe = Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), 9999) : 0
    this.lastCount = safe

    if (process.platform === 'darwin') {
      options.app.dock?.setBadge(safe > 0 ? (safe > 99 ? '99+' : String(safe)) : '')
    } else if (process.platform === 'linux') {
      try {
        options.app.setBadgeCount(safe)
      } catch {
        // Some Linux DEs ignore badge counts
      }
    } else if (process.platform === 'win32' && options.win && !options.win.isDestroyed()) {
      if (safe > 0) {
        const desc = options.locale === 'it' ? `${safe} non letti` : `${safe} unread`
        options.win.setOverlayIcon(createDotOverlayImage(safe), desc)
      } else {
        options.win.setOverlayIcon(null, '')
      }
    }

    if (options.tray && !options.tray.isDestroyed()) {
      if (process.platform !== 'darwin' && options.trayIconNormal && options.trayIconUnread) {
        options.tray.setImage(safe > 0 ? options.trayIconUnread : options.trayIconNormal)
      }
      options.tray.setToolTip(safe > 0 ? `Flectos (${safe})` : 'Flectos')
    }
  }

  getCount(): number {
    return this.lastCount
  }
}
