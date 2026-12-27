import { describe, it, expect, vi } from 'vitest'
import type { Session } from 'electron'

vi.mock('electron', () => ({
  shell: {
    openExternal: vi.fn().mockResolvedValue(undefined),
  },
}))

import { hardenSession, isAllowedExternalUrl, isTrustedAppOrigin } from '../main/security'

describe('security origin and permission hardening', () => {
  it('accepts strictly app://flectos origin and rejects spoofing/empty values', () => {
    expect(isTrustedAppOrigin('app://flectos')).toBe(true)
    expect(isTrustedAppOrigin('app://flectos/')).toBe(true)
    expect(isTrustedAppOrigin('app://flectos/#/settings')).toBe(true)

    expect(isTrustedAppOrigin('')).toBe(false)
    expect(isTrustedAppOrigin('app://flectos.evil.com/')).toBe(false)
    expect(isTrustedAppOrigin('app://flectos:8080/')).toBe(false)
    expect(isTrustedAppOrigin('app://user@flectos/')).toBe(false)
    expect(isTrustedAppOrigin('https://flectos.com/')).toBe(false)
    expect(isTrustedAppOrigin('file:///etc/passwd')).toBe(false)
    expect(isTrustedAppOrigin('not-a-url')).toBe(false)
  })

  it('allows only https/http/mailto external URLs', () => {
    expect(isAllowedExternalUrl('https://flectos.com')).toBe(true)
    expect(isAllowedExternalUrl('http://example.com')).toBe(true)
    expect(isAllowedExternalUrl('mailto:test@example.com')).toBe(true)

    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedExternalUrl('file:///tmp/x')).toBe(false)
    expect(isAllowedExternalUrl('data:text/html,hi')).toBe(false)
  })

  it('enforces trusted app origin and permission allowlist in hardenSession', () => {
    let requestHandler: Parameters<Session['setPermissionRequestHandler']>[0] = null
    let checkHandler: Parameters<Session['setPermissionCheckHandler']>[0] = null
    const fakeSession = {
      setPermissionRequestHandler: (fn: typeof requestHandler) => { requestHandler = fn },
      setPermissionCheckHandler: (fn: typeof checkHandler) => { checkHandler = fn },
    } as unknown as Session

    hardenSession(fakeSession)
    expect(requestHandler).toBeTruthy()
    expect(checkHandler).toBeTruthy()

    const results: boolean[] = []
    const cb = (allow: boolean) => results.push(allow)

    requestHandler!({} as never, 'media', cb, { requestingUrl: 'app://flectos/' } as never)
    requestHandler!({} as never, 'media', cb, { requestingUrl: '' } as never)
    requestHandler!({} as never, 'media', cb, { requestingUrl: 'app://flectos.evil.com/' } as never)
    requestHandler!({} as never, 'openExternal', cb, { requestingUrl: 'app://flectos/' } as never)
    expect(results).toEqual([true, false, false, false])

    expect(checkHandler!({} as never, 'notifications', 'app://flectos/', {} as never)).toBe(true)
    expect(checkHandler!({} as never, 'notifications', '', {} as never)).toBe(false)
    expect(checkHandler!({ getURL: () => 'app://flectos/' } as never, 'notifications', '', {} as never)).toBe(true)
    expect(checkHandler!({ getURL: () => 'https://evil.example/' } as never, 'notifications', '', {} as never)).toBe(false)
    expect(checkHandler!({} as never, 'notifications', 'app://flectos.evil.com/', {} as never)).toBe(false)
    expect(checkHandler!({} as never, 'usb', 'app://flectos/', {} as never)).toBe(false)

    const fallbackResults: boolean[] = []
    requestHandler!(
      { getURL: () => 'app://flectos/' } as never,
      'media',
      (allow: boolean) => fallbackResults.push(allow),
      { requestingUrl: '' } as never,
    )
    expect(fallbackResults).toEqual([true])
  })
})
