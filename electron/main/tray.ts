import { Menu, Tray, nativeImage } from 'electron'
import path from 'node:path'

export type TrayLocale = 'en' | 'it'

const TRAY_STRINGS: Record<TrayLocale, { open: string; lock: string; quit: string; trayHint: string }> = {
  en: {
    open: 'Open Flectos',
    lock: 'Lock now',
    quit: 'Quit Flectos',
    trayHint: 'Flectos is still running in the background to deliver notifications.',
  },
  it: {
    open: 'Apri Flectos',
    lock: 'Blocca ora',
    quit: 'Esci da Flectos',
    trayHint: 'Flectos resta attivo in background per consegnare le notifiche.',
  },
}

function createColorTrayIcons(sourcePath: string): {
  normal: Electron.NativeImage
  unread: Electron.NativeImage
} {
  const src = nativeImage.createFromPath(sourcePath)
  if (src.isEmpty()) {
    const empty = nativeImage.createEmpty()
    return { normal: empty, unread: empty }
  }

  // Crop the centered Flectos orbital emblem from icon-192.png (without tiny wordmark)
  const size = src.getSize()
  const cropRect =
    size.width >= 192 && size.height >= 192
      ? { x: 34, y: 19, width: 124, height: 124 }
      : { x: 0, y: 0, width: size.width, height: size.height }

  const normal = src.crop(cropRect).resize({ width: 32, height: 32, quality: 'best' })
  const buf = Buffer.from(normal.toBitmap())
  const w = 32
  const h = 32
  const bx = 25
  const by = 7
  const br = 5.5

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dist = Math.hypot(x - bx, y - by)
      if (dist > br + 1.2) continue
      const idx = (y * w + x) * 4
      if (dist > br) {
        // Dark crisp halo for visibility against light and dark panels (BGRA)
        buf[idx] = 10
        buf[idx + 1] = 10
        buf[idx + 2] = 10
        buf[idx + 3] = 255
      } else {
        // Bright red unread badge dot (#EF4444 in BGRA)
        buf[idx] = 68
        buf[idx + 1] = 68
        buf[idx + 2] = 239
        buf[idx + 3] = 255
      }
    }
  }

  const unread = nativeImage.createFromBitmap(buf, { width: w, height: h })
  return { normal, unread }
}

function createMacTemplateTrayIcon(badgePath: string): Electron.NativeImage {
  const src = nativeImage.createFromPath(badgePath)
  if (src.isEmpty()) return nativeImage.createEmpty()

  const resized = src.resize({ width: 20, height: 20, quality: 'best' })
  const buf = Buffer.from(resized.toBitmap())
  // Convert to pure black template pixels preserving alpha so macOS tints cleanly
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = 0
    buf[i + 1] = 0
    buf[i + 2] = 0
  }
  const tpl = nativeImage.createFromBitmap(buf, { width: 20, height: 20 })
  tpl.setTemplateImage(true)
  return tpl
}

export class TrayManager {
  tray: Tray | null = null
  iconNormal: Electron.NativeImage | null = null
  iconUnread: Electron.NativeImage | null = null
  private locale: TrayLocale = 'en'
  private pinEnabled = false
  private readonly onOpen: () => void
  private readonly onLock: () => void
  private readonly onQuit: () => void

  constructor(options: {
    buildDir: string
    onOpen: () => void
    onLock: () => void
    onQuit: () => void
  }) {
    this.onOpen = options.onOpen
    this.onLock = options.onLock
    this.onQuit = options.onQuit

    if (process.platform === 'darwin') {
      const tpl = createMacTemplateTrayIcon(path.join(options.buildDir, 'tray-badge.png'))
      this.iconNormal = tpl
      this.iconUnread = tpl
    } else {
      const icons = createColorTrayIcons(path.join(options.buildDir, 'tray-source.png'))
      this.iconNormal = icons.normal
      this.iconUnread = icons.unread
    }
  }

  create(): Tray {
    if (this.tray) return this.tray
    const img = this.iconNormal ?? nativeImage.createEmpty()
    this.tray = new Tray(img)
    this.tray.setToolTip('Flectos')
    this.tray.on('click', () => this.onOpen())
    this.tray.on('double-click', () => this.onOpen())
    this.rebuildMenu()
    return this.tray
  }

  setLocale(locale: TrayLocale): void {
    this.locale = locale === 'it' ? 'it' : 'en'
    this.rebuildMenu()
  }

  getLocale(): TrayLocale {
    return this.locale
  }

  getTrayHint(): string {
    return TRAY_STRINGS[this.locale].trayHint
  }

  setPinEnabled(enabled: boolean): void {
    this.pinEnabled = enabled
    this.rebuildMenu()
  }

  private rebuildMenu(): void {
    if (!this.tray || this.tray.isDestroyed()) return
    const strings = TRAY_STRINGS[this.locale]
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: strings.open, click: () => this.onOpen() },
    ]
    if (this.pinEnabled) {
      items.push({ label: strings.lock, click: () => this.onLock() })
    }
    items.push({ type: 'separator' })
    items.push({ label: strings.quit, click: () => this.onQuit() })
    this.tray.setContextMenu(Menu.buildFromTemplate(items))
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy()
    }
    this.tray = null
  }
}
