export const RELEASES_REPO = 'mimmosowlo/flectos-desktop'
export const RELEASES_API_URL = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`
export const RELEASES_PAGE_PREFIX = `https://github.com/${RELEASES_REPO}/releases/`

export interface UpdateCheckResult {
  available: boolean
  currentVersion: string
  latestVersion?: string
  releaseUrl?: string
  error?: string
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

export function parseSemver(raw: string): [number, number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.([a-z]))?$/i.exec(normalizeVersion(raw))
  if (!m) return null
  const letter = m[4] ? m[4].toLowerCase().charCodeAt(0) - 96 : 0
  return [Number(m[1]), Number(m[2]), Number(m[3]), letter]
}

export function isNewerVersion(current: string, candidate: string): boolean {
  const a = parseSemver(current)
  const b = parseSemver(candidate)
  if (!a || !b) return false
  for (let i = 0; i < 4; i++) {
    if (b[i] > a[i]) return true
    if (b[i] < a[i]) return false
  }
  return false
}

export function isAllowedReleaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.toString().startsWith(RELEASES_PAGE_PREFIX)
    )
  } catch {
    return false
  }
}

export async function checkLatestRelease(
  currentVersion: string,
  fetcher: typeof fetch = fetch,
): Promise<UpdateCheckResult> {
  try {
    const res = await fetcher(RELEASES_API_URL, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `FlectosDesktop/${normalizeVersion(currentVersion)}`,
      },
    })
    if (!res.ok) {
      return { available: false, currentVersion, error: `HTTP ${res.status}` }
    }
    const data = (await res.json()) as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown }
    if (data.draft === true || data.prerelease === true) {
      return { available: false, currentVersion }
    }
    const tag = typeof data.tag_name === 'string' ? normalizeVersion(data.tag_name) : ''
    const url = typeof data.html_url === 'string' ? data.html_url : ''
    if (!tag || !isAllowedReleaseUrl(url)) {
      return { available: false, currentVersion }
    }
    if (isNewerVersion(currentVersion, tag)) {
      return { available: true, currentVersion, latestVersion: tag, releaseUrl: url }
    }
    return { available: false, currentVersion, latestVersion: tag }
  } catch (err) {
    return {
      available: false,
      currentVersion,
      error: err instanceof Error ? err.message : 'network_error',
    }
  }
}
