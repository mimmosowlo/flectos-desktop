import { describe, it, expect, vi } from 'vitest'
import { checkLatestRelease, isAllowedReleaseUrl, isNewerVersion } from '../main/updater'

describe('updater', () => {
  it('compares semver versions accurately', () => {
    expect(isNewerVersion('0.1.0', 'v0.1.1')).toBe(true)
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(true)
    expect(isNewerVersion('0.2.0', '0.1.9')).toBe(false)
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false)
  })

  it('compares Flectos letter-suffixed versions accurately', () => {
    expect(isNewerVersion('0.1.0', '0.1.0.a')).toBe(true)
    expect(isNewerVersion('v0.1.0.a', 'v0.1.0.b')).toBe(true)
    expect(isNewerVersion('v0.1.0.z', 'v0.1.1.a')).toBe(true)
    expect(isNewerVersion('0.1.0.a', 'v0.1.0.a')).toBe(false)
    expect(isNewerVersion('0.1.0.b', '0.1.0.a')).toBe(false)
    expect(isNewerVersion('0.1.0.a', '0.1.0')).toBe(false)
  })

  it('allows only mimmosowlo/flectos-desktop GitHub release URLs', () => {
    expect(isAllowedReleaseUrl('https://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.2.0')).toBe(true)
    expect(isAllowedReleaseUrl('https://github.com/evil/flectos-desktop/releases/tag/v0.2.0')).toBe(false)
    expect(isAllowedReleaseUrl('http://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.2.0')).toBe(false)
  })

  it('detects newer non-prerelease releases', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          html_url: 'https://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.2.0',
          draft: false,
          prerelease: false,
        }),
        { status: 200 },
      ),
    )
    const res = await checkLatestRelease('0.1.0', fetcher)
    expect(res).toEqual({
      available: true,
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      releaseUrl: 'https://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.2.0',
    })
  })

  it('detects newer letter-suffixed releases', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.1.0.b',
          html_url: 'https://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.1.0.b',
          draft: false,
          prerelease: false,
        }),
        { status: 200 },
      ),
    )
    const res = await checkLatestRelease('0.1.0.a', fetcher)
    expect(res).toEqual({
      available: true,
      currentVersion: '0.1.0.a',
      latestVersion: '0.1.0.b',
      releaseUrl: 'https://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.1.0.b',
    })
  })

  it('does not flag the same letter-suffixed release as newer', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.1.0.a',
          html_url: 'https://github.com/mimmosowlo/flectos-desktop/releases/tag/v0.1.0.a',
          draft: false,
          prerelease: false,
        }),
        { status: 200 },
      ),
    )
    const res = await checkLatestRelease('0.1.0.a', fetcher)
    expect(res).toEqual({
      available: false,
      currentVersion: '0.1.0.a',
      latestVersion: '0.1.0.a',
    })
  })
})
