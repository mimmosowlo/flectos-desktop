import crypto from 'node:crypto'

export const HANDOFF_PREFIX = 'flectos-handoff-v1:'
export const HANDOFF_HKDF_INFO = 'flectos-desktop-passkey-handoff-v1'
const HANDOFF_TTL_MS = 5 * 60 * 1000
const MAX_HANDOFF_TOKEN_LENGTH = 4096
const HEX32 = /^[0-9a-f]{32}$/i
const HEX64 = /^[0-9a-f]{64}$/i

interface ActiveSession {
  sessionId: string
  privateKey: CryptoKey
  pubRaw: Uint8Array
  expiresAt: number
}

export interface HandoffStartResult {
  sessionId: string
  sasCode: string
  url: string
  expiresAt: number
}

export interface HandoffCompleteResult {
  ok: boolean
  pubkey?: string
  privkeyHex?: string
  loginMethod?: 'generated' | 'nsec'
  error?: 'no_session' | 'expired' | 'invalid_token'
}

export function b64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function b64UrlDecode(s: string): Uint8Array {
  const normalized = s.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

export async function computeSasCode(pubRaw: Uint8Array, sessionId: string): Promise<string> {
  const sidBytes = new TextEncoder().encode(sessionId.toLowerCase())
  const buf = new Uint8Array(pubRaw.length + sidBytes.length)
  buf.set(pubRaw, 0)
  buf.set(sidBytes, pubRaw.length)
  const digest = new Uint8Array(await crypto.webcrypto.subtle.digest('SHA-256', buf))
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength)
  const num = view.getUint32(0, false) % 1_000_000
  const padded = String(num).padStart(6, '0')
  return `${padded.slice(0, 3)} ${padded.slice(3)}`
}

export class PasskeyHandoffManager {
  private session: ActiveSession | null = null
  private readonly nowFn: () => number

  constructor(options?: { nowFn?: () => number }) {
    this.nowFn = options?.nowFn ?? Date.now
  }

  async start(backendOrigin: string): Promise<HandoffStartResult> {
    const subtle = crypto.webcrypto.subtle
    const kp = (await subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    )) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey }
    const pubRaw = new Uint8Array(await subtle.exportKey('raw', kp.publicKey))
    const sessionId = crypto.randomBytes(16).toString('hex')
    const expiresAt = this.nowFn() + HANDOFF_TTL_MS
    const sasCode = await computeSasCode(pubRaw, sessionId)

    this.session = {
      sessionId,
      privateKey: kp.privateKey,
      pubRaw,
      expiresAt,
    }

    const cleanOrigin = backendOrigin.replace(/\/+$/, '')
    const url = `${cleanOrigin}/#/desktop-passkey?s=${sessionId}&k=${b64UrlEncode(pubRaw)}`
    return { sessionId, sasCode, url, expiresAt }
  }

  async complete(rawToken: string): Promise<HandoffCompleteResult> {
    const session = this.session
    if (!session) return { ok: false, error: 'no_session' }
    if (this.nowFn() > session.expiresAt) {
      this.session = null
      return { ok: false, error: 'expired' }
    }

    if (typeof rawToken !== 'string') return { ok: false, error: 'invalid_token' }
    const trimmed = rawToken.trim()
    if (trimmed.length > MAX_HANDOFF_TOKEN_LENGTH) return { ok: false, error: 'invalid_token' }
    if (!trimmed.startsWith(HANDOFF_PREFIX)) return { ok: false, error: 'invalid_token' }

    let parsed: { v?: unknown; s?: unknown; p?: unknown; m?: unknown; e?: unknown; i?: unknown; c?: unknown }
    try {
      const json = Buffer.from(b64UrlDecode(trimmed.slice(HANDOFF_PREFIX.length))).toString('utf8')
      parsed = JSON.parse(json) as typeof parsed
    } catch {
      return { ok: false, error: 'invalid_token' }
    }

    const sid = typeof parsed.s === 'string' ? parsed.s.toLowerCase() : ''
    const pubkey = typeof parsed.p === 'string' ? parsed.p.toLowerCase() : ''
    const loginMethod = parsed.m
    if (
      parsed.v !== 1 ||
      !HEX32.test(sid) ||
      !HEX64.test(pubkey) ||
      (loginMethod !== 'generated' && loginMethod !== 'nsec') ||
      typeof parsed.e !== 'string' ||
      typeof parsed.i !== 'string' ||
      typeof parsed.c !== 'string'
    ) {
      return { ok: false, error: 'invalid_token' }
    }

    const sidBuf = Buffer.from(sid, 'utf8')
    const expectedBuf = Buffer.from(session.sessionId, 'utf8')
    if (sidBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sidBuf, expectedBuf)) {
      return { ok: false, error: 'invalid_token' }
    }

    let ephemRaw: Uint8Array
    let iv: Uint8Array
    let ct: Uint8Array
    try {
      ephemRaw = b64UrlDecode(parsed.e)
      iv = b64UrlDecode(parsed.i)
      ct = b64UrlDecode(parsed.c)
    } catch {
      return { ok: false, error: 'invalid_token' }
    }
    if (ephemRaw.length !== 65 || ephemRaw[0] !== 0x04 || iv.length !== 12 || ct.length < 48) {
      return { ok: false, error: 'invalid_token' }
    }

    try {
      const subtle = crypto.webcrypto.subtle
      const ephemKey = await subtle.importKey(
        'raw',
        new Uint8Array(ephemRaw),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        [],
      )
      const enc = new TextEncoder()
      const sharedBits = await subtle.deriveBits(
        { name: 'ECDH', public: ephemKey },
        session.privateKey,
        256,
      )
      const sharedBytes = new Uint8Array(sharedBits)
      let wrapKey: crypto.webcrypto.CryptoKey
      try {
        const hkdfBase = await subtle.importKey('raw', sharedBytes, 'HKDF', false, ['deriveKey'])
        wrapKey = await subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: enc.encode(session.sessionId),
            info: enc.encode(HANDOFF_HKDF_INFO),
          },
          hkdfBase,
          { name: 'AES-GCM', length: 256 },
          false,
          ['decrypt'],
        )
      } finally {
        sharedBytes.fill(0)
      }
      const additionalData = enc.encode(`${session.sessionId}:${pubkey}`)
      const plain = new Uint8Array(
        await subtle.decrypt(
          { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData },
          wrapKey,
          new Uint8Array(ct),
        ),
      )
      if (plain.length !== 32) {
        plain.fill(0)
        return { ok: false, error: 'invalid_token' }
      }
      const privkeyHex = Buffer.from(plain).toString('hex')
      plain.fill(0)
      // Single-use: consume the session only after cryptographic authentication succeeds
      this.session = null
      return { ok: true, pubkey, privkeyHex, loginMethod }
    } catch {
      return { ok: false, error: 'invalid_token' }
    }
  }

  cancel(): void {
    this.session = null
  }
}
