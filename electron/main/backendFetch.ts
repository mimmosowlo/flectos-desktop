export interface BackendFetchRequest {
  path: string
  method?: string
  headers?: Record<string, string>
  body?: string
}

export interface BackendFetchResponse {
  status: number
  statusText: string
  headers: Record<string, string>
  body: string
}

const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD', 'OPTIONS'])
const ALLOWED_REQUEST_HEADERS = new Set(['accept', 'content-type', 'authorization'])
const ALLOWED_RESPONSE_HEADERS = new Set(['content-type', 'cache-control', 'retry-after'])
const MAX_BODY_BYTES = 1024 * 1024 // 1 MiB

export function buildAllowedBackendUrl(backendOrigin: string, rawPath: string): string | null {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/')) return null
  if (rawPath.startsWith('//') || rawPath.includes('\\') || rawPath.includes('\0')) return null

  let originUrl: URL
  let targetUrl: URL
  try {
    originUrl = new URL(backendOrigin)
    targetUrl = new URL(rawPath, originUrl)
  } catch {
    return null
  }

  if (originUrl.protocol !== 'https:' || targetUrl.protocol !== 'https:') return null
  if (targetUrl.origin !== originUrl.origin) return null

  const pathname = targetUrl.pathname
  if (!pathname.startsWith('/api/') && !pathname.startsWith('/.well-known/')) return null
  if (pathname.includes('/..')) return null

  return targetUrl.toString()
}

export function sanitizeRequestHeaders(raw?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw)) {
    const lower = k.toLowerCase()
    if (!ALLOWED_REQUEST_HEADERS.has(lower)) continue
    if (typeof v === 'string') out[lower] = v
  }
  return out
}

export async function performBackendFetch(
  backendOrigin: string,
  req: BackendFetchRequest,
  fetcher: typeof fetch,
): Promise<BackendFetchResponse> {
  const url = buildAllowedBackendUrl(backendOrigin, req.path)
  if (!url) {
    throw new Error('Disallowed backend path')
  }

  const method = (req.method ?? 'GET').toUpperCase()
  if (!ALLOWED_METHODS.has(method)) {
    throw new Error('Disallowed HTTP method')
  }

  const headers = sanitizeRequestHeaders(req.headers)
  let body: string | undefined
  if (method !== 'GET' && method !== 'HEAD' && req.body !== undefined) {
    if (typeof req.body !== 'string' || Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) {
      throw new Error('Invalid request body')
    }
    body = req.body
  }

  const res = await fetcher(url, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
    redirect: 'error',
  })

  const responseHeaders: Record<string, string> = {}
  res.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (ALLOWED_RESPONSE_HEADERS.has(lower)) responseHeaders[lower] = value
  })

  const text = method === 'HEAD' ? '' : await res.text()
  return {
    status: res.status,
    statusText: res.statusText,
    headers: responseHeaders,
    body: text,
  }
}
