import crypto from 'node:crypto'
import { describe, it, expect } from 'vitest'
import {
  HANDOFF_HKDF_INFO,
  HANDOFF_PREFIX,
  PasskeyHandoffManager,
  b64UrlDecode,
  b64UrlEncode,
  computeSasCode,
} from '../main/passkeyHandoff'

async function simulateBrowserEncrypt(options: {
  url: string
  sessionId: string
  pubkey: string
  privkeyHex: string
  loginMethod: 'generated' | 'nsec'
  tamperAad?: boolean
}): Promise<string> {
  const parsed = new URL(options.url.replace('/#/', '/'))
  const desktopPubRaw = b64UrlDecode(parsed.searchParams.get('k')!)
  const subtle = crypto.webcrypto.subtle

  const ephem = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as unknown as {
    publicKey: CryptoKey
    privateKey: CryptoKey
  }
  const desktopKey = await subtle.importKey('raw', new Uint8Array(desktopPubRaw), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const sharedBits = await subtle.deriveBits({ name: 'ECDH', public: desktopKey }, ephem.privateKey, 256)
  const hkdfBase = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey'])
  const enc = new TextEncoder()
  const wrapKey = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(options.sessionId), info: enc.encode(HANDOFF_HKDF_INFO) },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )
  const iv = crypto.randomBytes(12)
  const aad = enc.encode(`${options.sessionId}:${options.tamperAad ? 'f'.repeat(64) : options.pubkey}`)
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: aad },
      wrapKey,
      Buffer.from(options.privkeyHex, 'hex'),
    ),
  )
  const ephemPub = new Uint8Array(await subtle.exportKey('raw', ephem.publicKey))
  const json = JSON.stringify({
    v: 1,
    s: options.sessionId,
    p: options.pubkey,
    m: options.loginMethod,
    e: b64UrlEncode(ephemPub),
    i: b64UrlEncode(iv),
    c: b64UrlEncode(ct),
  })
  return HANDOFF_PREFIX + b64UrlEncode(Buffer.from(json, 'utf8'))
}

describe('PasskeyHandoffManager', () => {
  const pubkey = 'a'.repeat(64)
  const privkeyHex = '0123456789abcdef'.repeat(4)

  it('completes an encrypted browser handoff and rejects replay', async () => {
    const mgr = new PasskeyHandoffManager()
    const started = await mgr.start('https://flectos.com')
    expect(started.url).toContain('https://flectos.com/#/desktop-passkey?s=')
    expect(started.sasCode).toMatch(/^\d{3} \d{3}$/)

    const parsed = new URL(started.url.replace('/#/', '/'))
    const pubRaw = b64UrlDecode(parsed.searchParams.get('k')!)
    expect(await computeSasCode(pubRaw, started.sessionId)).toBe(started.sasCode)

    const token = await simulateBrowserEncrypt({
      url: started.url,
      sessionId: started.sessionId,
      pubkey,
      privkeyHex,
      loginMethod: 'nsec',
    })

    const res = await mgr.complete(token)
    expect(res).toEqual({
      ok: true,
      pubkey,
      privkeyHex,
      loginMethod: 'nsec',
    })

    // Single-use: replay must fail
    const replay = await mgr.complete(token)
    expect(replay).toEqual({ ok: false, error: 'no_session' })
  })

  it('rejects tampered AAD, mismatched session, and expired sessions', async () => {
    let now = 1_000_000
    const mgr = new PasskeyHandoffManager({ nowFn: () => now })
    const started = await mgr.start('https://flectos.com')

    const tampered = await simulateBrowserEncrypt({
      url: started.url,
      sessionId: started.sessionId,
      pubkey,
      privkeyHex,
      loginMethod: 'generated',
      tamperAad: true,
    })
    expect(await mgr.complete(tampered)).toEqual({ ok: false, error: 'invalid_token' })

    const wrongSession = await simulateBrowserEncrypt({
      url: started.url,
      sessionId: 'f'.repeat(32),
      pubkey,
      privkeyHex,
      loginMethod: 'generated',
    })
    expect(await mgr.complete(wrongSession)).toEqual({ ok: false, error: 'invalid_token' })

    now += 6 * 60 * 1000
    expect(await mgr.complete(tampered)).toEqual({ ok: false, error: 'expired' })
  })

  it('rejects oversized handoff tokens', async () => {
    const mgr = new PasskeyHandoffManager()
    await mgr.start('https://flectos.com')
    const oversized = HANDOFF_PREFIX + 'A'.repeat(4100)
    expect(await mgr.complete(oversized)).toEqual({ ok: false, error: 'invalid_token' })
  })
})
