import { Notification, type BrowserWindow } from 'electron'

export interface DesktopNotificationPayload {
  title: string
  body: string
  tag?: string
  conversationId?: string
  silent?: boolean
  requireInteraction?: boolean
  isCall?: boolean
}

export class NotificationManager {
  private readonly activeByTag = new Map<string, Notification>()
  private readonly activeAll = new Set<Notification>()
  private readonly getWindow: () => BrowserWindow | null
  private readonly showWindow: () => void
  private readonly iconPath: string
  private readonly isLocked?: () => boolean

  constructor(options: {
    getWindow: () => BrowserWindow | null
    showWindow: () => void
    iconPath: string
    isLocked?: () => boolean
  }) {
    this.getWindow = options.getWindow
    this.showWindow = options.showWindow
    this.iconPath = options.iconPath
    this.isLocked = options.isLocked
  }

  show(payload: DesktopNotificationPayload): void {
    if (!Notification.isSupported()) return

    const locked = this.isLocked?.() === true
    if (locked && payload.tag !== 'flectos-tray-hint' && !payload.isCall) {
      return
    }

    const effectivePayload: DesktopNotificationPayload =
      locked && payload.isCall
        ? {
            title: 'Flectos',
            body: '',
            tag: payload.tag,
            silent: payload.silent,
            requireInteraction: payload.requireInteraction,
            isCall: true,
          }
        : payload

    if (effectivePayload.tag) {
      this.close(effectivePayload.tag)
    }

    const n = new Notification({
      title: effectivePayload.title || 'Flectos',
      body: effectivePayload.body || '',
      silent: effectivePayload.silent === true,
      icon: this.iconPath,
      urgency: effectivePayload.isCall ? 'critical' : 'normal',
      timeoutType: effectivePayload.requireInteraction ? 'never' : 'default',
    })

    n.on('click', () => {
      this.showWindow()
      const win = this.getWindow()
      if (win && !win.isDestroyed() && effectivePayload.conversationId && !this.isLocked?.()) {
        win.webContents.send('desktop:open-conversation', effectivePayload.conversationId)
      }
      this.activeAll.delete(n)
      if (effectivePayload.tag && this.activeByTag.get(effectivePayload.tag) === n) {
        this.activeByTag.delete(effectivePayload.tag)
      }
    })

    n.on('close', () => {
      this.activeAll.delete(n)
      if (effectivePayload.tag && this.activeByTag.get(effectivePayload.tag) === n) {
        this.activeByTag.delete(effectivePayload.tag)
      }
    })

    this.activeAll.add(n)
    if (effectivePayload.tag) {
      this.activeByTag.set(effectivePayload.tag, n)
    }

    const win = this.getWindow()
    if (effectivePayload.isCall && win && !win.isDestroyed() && !win.isFocused()) {
      win.flashFrame(true)
    }

    n.show()
  }

  close(tag: string): void {
    const existing = this.activeByTag.get(tag)
    if (existing) {
      this.activeByTag.delete(tag)
      this.activeAll.delete(existing)
      try {
        existing.close()
      } catch {
        // Already closed
      }
    }
    const win = this.getWindow()
    if (tag === 'flectos-call' && win && !win.isDestroyed()) {
      win.flashFrame(false)
    }
  }

  closeAll(): void {
    for (const n of this.activeAll) {
      try {
        n.close()
      } catch {
        // Already closed
      }
    }
    this.activeAll.clear()
    this.activeByTag.clear()
    const win = this.getWindow()
    if (win && !win.isDestroyed()) {
      win.flashFrame(false)
    }
  }
}
