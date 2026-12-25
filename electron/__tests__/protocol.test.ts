import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { resolveSafeAppPath, mimeTypeForPath } from '../main/protocol'

describe('protocol path safety', () => {
  const base = path.resolve('/tmp/fake-web-dist')

  it('resolves root and normal assets safely', () => {
    expect(resolveSafeAppPath(base, 'app://flectos/')).toBe(path.join(base, 'index.html'))
    expect(resolveSafeAppPath(base, 'app://flectos/assets/app.js')).toBe(path.join(base, 'assets', 'app.js'))
  })

  it('blocks traversal, wrong scheme, wrong host, and null bytes', () => {
    expect(resolveSafeAppPath(base, 'app://flectos/../../etc/passwd')).toBe(path.join(base, 'etc', 'passwd'))
    expect(resolveSafeAppPath(base, 'app://other/index.html')).toBeNull()
    expect(resolveSafeAppPath(base, 'https://flectos/index.html')).toBeNull()
    expect(resolveSafeAppPath(base, 'app://flectos/index%00.html')).toBeNull()
  })

  it('returns accurate MIME types', () => {
    expect(mimeTypeForPath('index.html')).toContain('text/html')
    expect(mimeTypeForPath('bundle.js')).toContain('text/javascript')
    expect(mimeTypeForPath('font.woff2')).toBe('font/woff2')
  })
})
