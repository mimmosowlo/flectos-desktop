import { describe, it, expect, vi } from 'vitest'
import { buildAllowedBackendUrl, performBackendFetch, sanitizeRequestHeaders } from '../main/backendFetch'

describe('backendFetch allowlist', () => {
  it('allows /api/ and /.well-known/ paths on the configured HTTPS origin', () => {
    expect(buildAllowedBackendUrl('https://flectos.com', '/api/nip05/policy')).toBe(
      'https://flectos.com/api/nip05/policy',
    )
    expect(buildAllowedBackendUrl('https://flectos.com', '/.well-known/nostr.json?name=alice')).toBe(
      'https://flectos.com/.well-known/nostr.json?name=alice',
    )
  })

  it('rejects cross-origin, non-https, traversal, and disallowed paths', () => {
    expect(buildAllowedBackendUrl('https://flectos.com', '//evil.example/api/x')).toBeNull()
    expect(buildAllowedBackendUrl('https://flectos.com', 'https://evil.example/api/x')).toBeNull()
    expect(buildAllowedBackendUrl('https://flectos.com', '/api/../secret')).toBeNull()
    expect(buildAllowedBackendUrl('https://flectos.com', '/blossom/upload')).toBeNull()
    expect(buildAllowedBackendUrl('http://flectos.com', '/api/nip05/policy')).toBeNull()
  })

  it('filters headers and performs fetch with redirect: error', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'drop=1' },
      }),
    )

    expect(sanitizeRequestHeaders({ Accept: 'application/json', Cookie: 'no' })).toEqual({
      accept: 'application/json',
    })

    const res = await performBackendFetch(
      'https://flectos.com',
      {
        path: '/api/nip05/policy',
        method: 'GET',
        headers: { Accept: 'application/json', 'X-Bad': '1' },
      },
      fetcher,
    )
    expect(res.status).toBe(200)
    expect(res.headers).toEqual({ 'content-type': 'application/json' })
    expect(fetcher).toHaveBeenCalledWith(
      'https://flectos.com/api/nip05/policy',
      expect.objectContaining({ redirect: 'error', method: 'GET' }),
    )
  })
})
