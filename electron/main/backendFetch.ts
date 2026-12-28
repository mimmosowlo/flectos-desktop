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
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024 // 5 MiB
const MAX_HEADER_VALUE_LENGTH = 8192
const FETCH_TIMEOUT_MS = 20_000

async function readResponseTextBounded(res: Response, maxBytes: number): Promise<string> {
  const lenHeader = res.headers.get('content-length')
  if (lenHeader) {
    const parsedLen = Number(lenHeader)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await res.body?.cancel().catch(() => {})
      throw new Error('Response too large')
    }
  }
  if (!res.body) {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Response too large')
    }
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('Response too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8')
}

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
    if (
      typeof v === 'string' &&
      v.length <= MAX_HEADER_VALUE_LENGTH &&
      !v.includes('\r') &&
      !v.includes('\n') &&
      !v.includes('\0')
    ) {
      out[lower] = v
    }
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
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })

  const responseHeaders: Record<string, string> = {}
  res.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (ALLOWED_RESPONSE_HEADERS.has(lower)) responseHeaders[lower] = value
  })

  const text = method === 'HEAD' ? '' : await readResponseTextBounded(res, MAX_RESPONSE_BYTES)
  return {
    status: res.status,
    statusText: res.statusText,
    headers: responseHeaders,
    body: text,
  }
}
