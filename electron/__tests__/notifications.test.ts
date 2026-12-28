import { describe, it, expect, vi, beforeEach } from 'vitest'

const created: Array<{
  opts: Record<string, unknown>
  show: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  handlers: Record<string, () => void>
}> = []

vi.mock('electron', () => {
  class FakeNotification {
    static isSupported = () => true
    opts: Record<string, unknown>
    handlers: Record<string, () => void> = {}
    show = vi.fn()
    close = vi.fn()
    constructor(opts: Record<string, unknown>) {
      this.opts = opts
      created.push(this)
    }
    on(event: string, cb: () => void) {
      this.handlers[event] = cb
    }
  }
  return { Notification: FakeNotification }
})

import { NotificationManager } from '../main/notifications'

beforeEach(() => {
  created.length = 0
})

describe('NotificationManager lock protection', () => {
  it('suppresses message notifications while locked and redacts incoming call notifications', () => {
    const send = vi.fn()
    const flashFrame = vi.fn()
    let locked = true
    const win = {
      isDestroyed: () => false,
      isFocused: () => false,
      flashFrame,
      webContents: { send },
    }
    const mgr = new NotificationManager({
      getWindow: () => win as never,
      showWindow: vi.fn(),
      iconPath: '/icon.png',
      isLocked: () => locked,
    })

    mgr.show({ title: 'Alice', body: 'Secret message', tag: 'dm-1', conversationId: 'conv-1' })
    expect(created).toHaveLength(0)

    mgr.show({ title: 'Alice', body: 'Calling', tag: 'flectos-call', conversationId: 'conv-1', isCall: true })
    expect(created).toHaveLength(1)
    expect(created[0].opts.title).toBe('Flectos')
    expect(created[0].opts.body).toBe('')
    created[0].handlers.click?.()
    expect(send).not.toHaveBeenCalled()

    locked = false
    mgr.show({ title: 'Alice', body: 'Hello', tag: 'dm-2', conversationId: 'conv-2' })
    expect(created).toHaveLength(2)
    expect(created[1].opts.title).toBe('Alice')
    expect(created[1].opts.body).toBe('Hello')
    created[1].handlers.click?.()
    expect(send).toHaveBeenCalledWith('desktop:open-conversation', 'conv-2')

    mgr.show({ title: 'Bob', body: 'Active', tag: 'dm-3', conversationId: 'conv-3' })
    mgr.show({ title: 'Carol', body: 'Untagged' })
    expect(created).toHaveLength(4)
    mgr.closeAll()
    expect(created[2].close).toHaveBeenCalled()
    expect(created[3].close).toHaveBeenCalled()
    expect(flashFrame).toHaveBeenLastCalledWith(false)
  })
})
