import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { DesktopKeychain, type SafeStorageAdapter } from '../main/keychain'

const PUBKEY = '1'.repeat(64)
const PRIVKEY = 'a'.repeat(64)

const tempDirs: string[] = []

function makeVaultPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flectos-kc-'))
  tempDirs.push(dir)
  return path.join(dir, 'vault.json')
}

function makeFakeStorage(backend = 'gnome_libsecret', available = true): SafeStorageAdapter {
  const key = crypto.createHash('sha256').update('test-os-key').digest()
  return {
    isAsyncEncryptionAvailable: async () => available,
    getSelectedStorageBackend: () => backend,
    encryptStringAsync: async (plain) => {
      const iv = crypto.randomBytes(12)
      const c = crypto.createCipheriv('aes-256-gcm', key, iv)
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), ct])
    },
    decryptStringAsync: async (enc) => {
      const iv = enc.subarray(0, 12)
      const tag = enc.subarray(12, 28)
      const ct = enc.subarray(28)
      const d = crypto.createDecipheriv('aes-256-gcm', key, iv)
      d.setAuthTag(tag)
      return {
        result: Buffer.concat([d.update(ct), d.final()]).toString('utf8'),
        shouldReEncrypt: false,
      }
    },
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('DesktopKeychain (async safeStorage)', () => {
  it('saves, lists, unlocks, reveals, and deletes keys with async safeStorage', async () => {
    const vaultPath = makeVaultPath()
    const kc = new DesktopKeychain({ vaultPath, storage: makeFakeStorage() })

    expect(await kc.saveKey(PUBKEY, PRIVKEY)).toEqual({ saved: true })
    expect(kc.listStoredPubkeys()).toEqual([PUBKEY])
    expect(await kc.unlockKey(PUBKEY)).toBe(PRIVKEY)
    expect(await kc.revealKey(PUBKEY)).toBe(PRIVKEY)

    const raw = fs.readFileSync(vaultPath, 'utf8')
    expect(raw).not.toContain(PRIVKEY)

    kc.deleteKey(PUBKEY)
    expect(kc.listStoredPubkeys()).toEqual([])
    expect(await kc.unlockKey(PUBKEY)).toBeNull()
  })

  it('rejects Linux basic_text backend when no PIN is configured', async () => {
    const vaultPath = makeVaultPath()
    const kc = new DesktopKeychain({
      vaultPath,
      storage: makeFakeStorage('basic_text', true),
      platform: 'linux',
    })
    expect((await kc.getStatus()).available).toBe(false)
    expect(await kc.saveKey(PUBKEY, PRIVKEY)).toEqual({ saved: false, reason: 'no_secure_storage' })

    expect((await kc.setPin('1234')).ok).toBe(true)
    expect(await kc.saveKey(PUBKEY, PRIVKEY)).toEqual({ saved: true })
    expect(await kc.unlockKey(PUBKEY)).toBe(PRIVKEY)
    kc.lockNow()
    expect((await kc.getStatus()).locked).toBe(true)
    expect(await kc.unlockKey(PUBKEY)).toBeNull()
    expect(kc.unlockWithPin('1234')).toEqual({ ok: true })
    expect(await kc.unlockKey(PUBKEY)).toBe(PRIVKEY)
  })

  it('supports PIN set, change, lock, remove, and re-encryption across reloads', async () => {
    const vaultPath = makeVaultPath()
    const storage = makeFakeStorage()
    const kc1 = new DesktopKeychain({ vaultPath, storage })
    expect((await kc1.saveKey(PUBKEY, PRIVKEY)).saved).toBe(true)
    expect((await kc1.setPin('alpha')).ok).toBe(true)
    expect(await kc1.setPin('beta', 'wrong')).toEqual({ ok: false, error: 'wrong_pin' })
    expect((await kc1.setPin('beta', 'alpha')).ok).toBe(true)

    const kc2 = new DesktopKeychain({ vaultPath, storage })
    expect((await kc2.getStatus()).locked).toBe(true)
    expect(await kc2.unlockKey(PUBKEY)).toBeNull()
    expect(kc2.unlockWithPin('alpha').ok).toBe(false)
    expect(kc2.unlockWithPin('beta').ok).toBe(true)
    expect(await kc2.unlockKey(PUBKEY)).toBe(PRIVKEY)

    expect((await kc2.removePin('beta')).ok).toBe(true)
    expect((await kc2.getStatus()).pinEnabled).toBe(false)
    expect(await kc2.unlockKey(PUBKEY)).toBe(PRIVKEY)
  })

  it('rate-limits repeated wrong PIN attempts and clears on resetVault', async () => {
    let now = 1_000_000
    const vaultPath = makeVaultPath()
    const kc = new DesktopKeychain({
      vaultPath,
      storage: makeFakeStorage(),
      nowFn: () => now,
    })
    expect((await kc.setPin('9999')).ok).toBe(true)
    kc.lockNow()

    for (let i = 0; i < 4; i++) {
      expect(kc.unlockWithPin('0000')).toEqual({ ok: false })
    }
    const fifth = kc.unlockWithPin('0000')
    expect(fifth.ok).toBe(false)
    expect(fifth.retryAfterSec).toBeGreaterThanOrEqual(30)

    expect(kc.unlockWithPin('9999').ok).toBe(false)

    now += 31_000
    expect(kc.unlockWithPin('9999')).toEqual({ ok: true })

    kc.resetVault()
    expect((await kc.getStatus()).pinEnabled).toBe(false)
    expect(kc.listStoredPubkeys()).toEqual([])
  })

  it('shares PIN rate-limit across setPin/removePin and guards mutations while locked', async () => {
    let now = 2_000_000
    const vaultPath = makeVaultPath()
    const kc = new DesktopKeychain({
      vaultPath,
      storage: makeFakeStorage(),
      nowFn: () => now,
    })
    expect((await kc.saveKey(PUBKEY, PRIVKEY)).saved).toBe(true)
    expect((await kc.setPin('1234')).ok).toBe(true)
    kc.setAutoLockMinutes(5)
    kc.lockNow()

    // Locked mutations must be ignored
    kc.deleteKey(PUBKEY)
    expect(kc.listStoredPubkeys()).toEqual([PUBKEY])
    kc.setAutoLockMinutes(0)
    expect((await kc.getStatus()).autoLockMinutes).toBe(5)

    // Rate-limit applies to setPin and removePin just like unlockWithPin
    for (let i = 0; i < 4; i++) {
      expect(await kc.setPin('5678', '0000')).toEqual({ ok: false, error: 'wrong_pin' })
    }
    const fifth = await kc.removePin('0000')
    expect(fifth.ok).toBe(false)
    expect(fifth.error).toBe('rate_limited')
    expect(fifth.retryAfterSec).toBeGreaterThanOrEqual(30)

    // Even the correct PIN is blocked during backoff
    expect(await kc.setPin('5678', '1234')).toMatchObject({ ok: false, error: 'rate_limited' })
    expect(await kc.removePin('1234')).toMatchObject({ ok: false, error: 'rate_limited' })
    expect(kc.unlockWithPin('1234').ok).toBe(false)

    now += 31_000
    expect((await kc.removePin('1234')).ok).toBe(true)
    expect((await kc.getStatus()).pinEnabled).toBe(false)
  })
})
