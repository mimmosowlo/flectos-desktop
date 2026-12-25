import { describe, it, expect, vi } from 'vitest'
import { checkLatestRelease, isAllowedReleaseUrl, isNewerVersion } from '../main/updater'

describe('updater', () => {
  it('compares semver versions accurately', () => {
    expect(isNewerVersion('0.1.0', 'v0.1.1')).toBe(true)
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(true)
    expect(isNewerVersion('0.2.0', '0.1.9')).toBe(false)
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false)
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
})
