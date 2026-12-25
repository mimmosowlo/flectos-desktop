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
  private readonly getWindow: () => BrowserWindow | null
  private readonly showWindow: () => void
  private readonly iconPath: string

  constructor(options: {
    getWindow: () => BrowserWindow | null
    showWindow: () => void
    iconPath: string
  }) {
    this.getWindow = options.getWindow
    this.showWindow = options.showWindow
    this.iconPath = options.iconPath
  }

  show(payload: DesktopNotificationPayload): void {
    if (!Notification.isSupported()) return

    if (payload.tag) {
      this.close(payload.tag)
    }

    const n = new Notification({
      title: payload.title || 'Flectos',
      body: payload.body || '',
      silent: payload.silent === true,
      icon: this.iconPath,
      urgency: payload.isCall ? 'critical' : 'normal',
      timeoutType: payload.requireInteraction ? 'never' : 'default',
    })

    n.on('click', () => {
      this.showWindow()
      const win = this.getWindow()
      if (win && !win.isDestroyed() && payload.conversationId) {
        win.webContents.send('desktop:open-conversation', payload.conversationId)
      }
      if (payload.tag && this.activeByTag.get(payload.tag) === n) {
        this.activeByTag.delete(payload.tag)
      }
    })

    n.on('close', () => {
      if (payload.tag && this.activeByTag.get(payload.tag) === n) {
        this.activeByTag.delete(payload.tag)
      }
    })

    if (payload.tag) {
      this.activeByTag.set(payload.tag, n)
    }

    const win = this.getWindow()
    if (payload.isCall && win && !win.isDestroyed() && !win.isFocused()) {
      win.flashFrame(true)
    }

    n.show()
  }

  close(tag: string): void {
    const existing = this.activeByTag.get(tag)
    if (existing) {
      this.activeByTag.delete(tag)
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
}
