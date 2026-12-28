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
    expect(await kc.unlockWithPin('1234')).toEqual({ ok: true })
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
    expect((await kc2.unlockWithPin('alpha')).ok).toBe(false)
    expect((await kc2.unlockWithPin('beta')).ok).toBe(true)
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
      expect(await kc.unlockWithPin('0000')).toEqual({ ok: false })
    }
    const fifth = await kc.unlockWithPin('0000')
    expect(fifth.ok).toBe(false)
    expect(fifth.retryAfterSec).toBeGreaterThanOrEqual(30)

    expect((await kc.unlockWithPin('9999')).ok).toBe(false)

    now += 31_000
    expect(await kc.unlockWithPin('9999')).toEqual({ ok: true })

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
    expect((await kc.unlockWithPin('1234')).ok).toBe(false)

    now += 31_000
    expect((await kc.removePin('1234')).ok).toBe(true)
    expect((await kc.getStatus()).pinEnabled).toBe(false)
  })

  it('reads legacy v1 vault (N=16384 without kdf) and upgrades to v2 (N=65536) on setPin [SEC-19]', async () => {
    const vaultPath = makeVaultPath()
    const storage = makeFakeStorage()
    const salt = crypto.randomBytes(32)
    const v1Key = crypto.scryptSync('oldpin', salt, 32, { N: 16384, r: 8, p: 1 })
    const verifyIv = crypto.randomBytes(12)
    const verifyCipher = crypto.createCipheriv('aes-256-gcm', v1Key, verifyIv)
    const verifyCt = Buffer.concat([verifyCipher.update('flectos-vault-pin-v1', 'utf8'), verifyCipher.final()])
    const verifyTag = verifyCipher.getAuthTag()

    const keyIv = crypto.randomBytes(12)
    const keyCipher = crypto.createCipheriv('aes-256-gcm', v1Key, keyIv)
    const keyCt = Buffer.concat([keyCipher.update(PRIVKEY, 'utf8'), keyCipher.final()])
    const keyTag = keyCipher.getAuthTag()

    fs.writeFileSync(
      vaultPath,
      JSON.stringify({
        v: 1,
        autoLockMinutes: 0,
        pin: {
          salt: salt.toString('base64'),
          verifyIv: verifyIv.toString('base64'),
          verifyTag: verifyTag.toString('base64'),
          verifyCt: verifyCt.toString('base64'),
        },
        keys: {
          [PUBKEY]: {
            mode: 'pin',
            data: Buffer.concat([keyIv, keyTag, keyCt]).toString('base64'),
          },
        },
      }),
      'utf8',
    )

    const kc = new DesktopKeychain({ vaultPath, storage })
    expect((await kc.unlockWithPin('oldpin')).ok).toBe(true)
    expect(await kc.unlockKey(PUBKEY)).toBe(PRIVKEY)

    expect((await kc.setPin('newpin', 'oldpin')).ok).toBe(true)
    const upgraded = JSON.parse(fs.readFileSync(vaultPath, 'utf8')) as {
      v: number
      pin: { kdf?: { N: number; r: number; p: number } }
    }
    expect(upgraded.v).toBe(2)
    expect(upgraded.pin.kdf).toEqual({ N: 65536, r: 8, p: 1 })
  })

  it('persists PIN backoff across restarts and tolerates corrupted lockout files [SEC-19]', async () => {
    let now = 5_000_000
    const vaultPath = makeVaultPath()
    const storage = makeFakeStorage()
    const kc1 = new DesktopKeychain({ vaultPath, storage, nowFn: () => now })
    expect((await kc1.setPin('1234')).ok).toBe(true)
    kc1.lockNow()

    for (let i = 0; i < 5; i++) {
      await kc1.unlockWithPin('0000')
    }
    expect((await kc1.getStatus()).retryAfterSec).toBeGreaterThanOrEqual(30)

    // Reload simulates app restart: backoff must remain enforced
    const kc2 = new DesktopKeychain({ vaultPath, storage, nowFn: () => now })
    expect((await kc2.getStatus()).retryAfterSec).toBeGreaterThanOrEqual(30)
    expect((await kc2.unlockWithPin('1234')).ok).toBe(false)

    // Corrupted lockout file fails open cleanly
    fs.writeFileSync(`${vaultPath}.lockout`, '{broken', 'utf8')
    const kc3 = new DesktopKeychain({ vaultPath, storage, nowFn: () => now })
    expect((await kc3.getStatus()).retryAfterSec).toBe(0)
    expect((await kc3.unlockWithPin('1234')).ok).toBe(true)

    // Extreme future timestamp is clamped to MAX_LOCKOUT_MS (960s)
    fs.writeFileSync(
      `${vaultPath}.lockout`,
      JSON.stringify({ failedAttempts: 99999, blockedUntilMs: now + 999_999_999 }),
      'utf8',
    )
    const kc4 = new DesktopKeychain({ vaultPath, storage, nowFn: () => now })
    expect((await kc4.getStatus()).retryAfterSec).toBeLessThanOrEqual(960)
  })

  it('requires PIN re-verification on revealKey even when vault is unlocked [SEC-19]', async () => {
    let now = 9_000_000
    const vaultPath = makeVaultPath()
    const kc = new DesktopKeychain({ vaultPath, storage: makeFakeStorage(), nowFn: () => now })
    expect((await kc.saveKey(PUBKEY, PRIVKEY)).saved).toBe(true)
    // No PIN configured: reveal works directly
    expect(await kc.revealKey(PUBKEY)).toBe(PRIVKEY)

    expect((await kc.setPin('4321')).ok).toBe(true)
    // Vault is UNLOCKED right after setPin, yet revealKey MUST reject missing or wrong PIN
    expect(await kc.revealKey(PUBKEY)).toBeNull()
    expect(await kc.revealKey(PUBKEY, '0000')).toBeNull()
    expect(await kc.revealKey(PUBKEY, '4321')).toBe(PRIVKEY)

    // When locked, valid PIN reveals the key without leaving vault unlocked
    kc.lockNow()
    expect(await kc.revealKey(PUBKEY, '4321')).toBe(PRIVKEY)
    expect((await kc.getStatus()).locked).toBe(true)

    // Synchronous idle and OS suspend/lock-screen helpers [SEC-03]
    expect(kc.lockIfAutoLockEnabled()).toBe(false)
    expect(kc.lockIfPinEnabled()).toBe(false) // already locked
    expect((await kc.unlockWithPin('4321')).ok).toBe(true)
    expect(kc.lockIfAutoLockEnabled()).toBe(false) // autoLockMinutes === 0
    expect(kc.lockIfPinEnabled()).toBe(true) // locks even with autoLockMinutes === 0
    expect((await kc.getStatus()).locked).toBe(true)
    expect((await kc.unlockWithPin('4321')).ok).toBe(true)
    kc.setAutoLockMinutes(5)
    expect(kc.lockIfAutoLockEnabled()).toBe(true)
    expect((await kc.getStatus()).locked).toBe(true)
  })
})
