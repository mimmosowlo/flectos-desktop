import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface SafeStorageAdapter {
  isAsyncEncryptionAvailable(): Promise<boolean>
  getSelectedStorageBackend(): string
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt?: boolean }>
}

interface ScryptParams {
  N: number
  r: number
  p: number
  keyLen: number
  maxmem: number
}

interface PinConfig {
  salt: string // base64
  verifyIv: string // base64
  verifyTag: string // base64
  verifyCt: string // base64
  kdf?: { N: number; r: number; p: number }
}

interface VaultEntry {
  mode: 'safeStorage' | 'pin' | 'safeStorage+pin'
  data: string // base64 (safeStorage blob) OR AES-GCM packed blob (pin / safeStorage+pin)
}

interface VaultFile {
  v: 1 | 2
  pin?: PinConfig
  autoLockMinutes: number
  keys: Record<string, VaultEntry>
}

interface LockoutState {
  failedAttempts: number
  blockedUntilMs: number
}

export interface KeychainStatus {
  available: boolean
  backend: string
  pinEnabled: boolean
  locked: boolean
  autoLockMinutes: number
  retryAfterSec: number
}

const HEX64 = /^[0-9a-f]{64}$/i
const VERIFY_PLAINTEXT = 'flectos-vault-pin-v1'
const SCRYPT_V1: ScryptParams = { N: 16384, r: 8, p: 1, keyLen: 32, maxmem: 64 * 1024 * 1024 }
const SCRYPT_V2: ScryptParams = { N: 65536, r: 8, p: 1, keyLen: 32, maxmem: 128 * 1024 * 1024 }
const MAX_FREE_ATTEMPTS = 5
const MAX_LOCKOUT_MS = 30 * 2 ** 5 * 1000 // 960s ceiling

function resolveScryptParams(kdf?: PinConfig['kdf']): ScryptParams {
  if (!kdf) return SCRYPT_V1
  const validN = Number.isInteger(kdf.N) && kdf.N >= 16384 && kdf.N <= 131072 && (kdf.N & (kdf.N - 1)) === 0
  const validR = Number.isInteger(kdf.r) && kdf.r >= 1 && kdf.r <= 16
  const validP = Number.isInteger(kdf.p) && kdf.p >= 1 && kdf.p <= 4
  if (!validN || !validR || !validP) return SCRYPT_V1
  return {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    keyLen: 32,
    maxmem: Math.max(128 * 1024 * 1024, 256 * kdf.N * kdf.r),
  }
}

function derivePinKey(pin: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      pin,
      salt,
      params.keyLen,
      { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem },
      (err, derived) => {
        if (err) reject(err)
        else resolve(derived)
      },
    )
  })
}

function aesEncrypt(plain: Buffer, key: Buffer): { iv: Buffer; tag: Buffer; ct: Buffer } {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  return { iv, tag, ct }
}

function aesDecrypt(iv: Buffer, tag: Buffer, ct: Buffer, key: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()])
}

function packAes(payload: { iv: Buffer; tag: Buffer; ct: Buffer }): string {
  return Buffer.concat([payload.iv, payload.tag, payload.ct]).toString('base64')
}

function unpackAes(b64: string): { iv: Buffer; tag: Buffer; ct: Buffer } {
  const raw = Buffer.from(b64, 'base64')
  if (raw.length < 28) throw new Error('Corrupted vault entry')
  return {
    iv: raw.subarray(0, 12),
    tag: raw.subarray(12, 28),
    ct: raw.subarray(28),
  }
}

export class DesktopKeychain {
  private readonly vaultPath: string
  private readonly lockoutPath: string
  private readonly storage: SafeStorageAdapter
  private readonly platform: NodeJS.Platform
  private readonly nowFn: () => number
  private readonly onLockChanged?: (state: { locked: boolean; pinEnabled: boolean }) => void

  private vault: VaultFile
  private pinKey: Buffer | null = null
  private failedAttempts = 0
  private blockedUntilMs = 0

  constructor(options: {
    vaultPath: string
    storage: SafeStorageAdapter
    platform?: NodeJS.Platform
    nowFn?: () => number
    onLockChanged?: (state: { locked: boolean; pinEnabled: boolean }) => void
  }) {
    this.vaultPath = options.vaultPath
    this.lockoutPath = `${options.vaultPath}.lockout`
    this.storage = options.storage
    this.platform = options.platform ?? process.platform
    this.nowFn = options.nowFn ?? Date.now
    this.onLockChanged = options.onLockChanged
    this.vault = this.loadVault()
    const lockout = this.loadLockout()
    this.failedAttempts = lockout.failedAttempts
    this.blockedUntilMs = lockout.blockedUntilMs
  }

  private async isSafeStorageUsable(): Promise<{ available: boolean; backend: string }> {
    try {
      const available = await this.storage.isAsyncEncryptionAvailable()
      const backend = this.storage.getSelectedStorageBackend()
      if (this.platform === 'linux' && backend === 'basic_text') {
        return { available: false, backend: 'basic_text' }
      }
      return { available, backend }
    } catch {
      return { available: false, backend: 'unavailable' }
    }
  }

  private loadVault(): VaultFile {
    try {
      if (!fs.existsSync(this.vaultPath)) {
        return { v: 1, autoLockMinutes: 0, keys: {} }
      }
      const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8')) as Partial<VaultFile>
      return {
        v: parsed.v === 2 ? 2 : 1,
        pin: parsed.pin,
        autoLockMinutes: typeof parsed.autoLockMinutes === 'number' && parsed.autoLockMinutes >= 0
          ? Math.floor(parsed.autoLockMinutes)
          : 0,
        keys: parsed.keys && typeof parsed.keys === 'object' ? parsed.keys : {},
      }
    } catch {
      return { v: 1, autoLockMinutes: 0, keys: {} }
    }
  }

  private loadLockout(): LockoutState {
    try {
      if (!fs.existsSync(this.lockoutPath)) return { failedAttempts: 0, blockedUntilMs: 0 }
      const parsed = JSON.parse(fs.readFileSync(this.lockoutPath, 'utf8')) as Partial<LockoutState>
      const rawAttempts = typeof parsed.failedAttempts === 'number' && Number.isFinite(parsed.failedAttempts)
        ? Math.floor(parsed.failedAttempts)
        : 0
      const failedAttempts = Math.min(Math.max(rawAttempts, 0), 1000)
      const now = this.nowFn()
      const rawBlocked = typeof parsed.blockedUntilMs === 'number' && Number.isFinite(parsed.blockedUntilMs)
        ? Math.floor(parsed.blockedUntilMs)
        : 0
      const blockedUntilMs = rawBlocked > 0 ? Math.min(rawBlocked, now + MAX_LOCKOUT_MS) : 0
      return { failedAttempts, blockedUntilMs }
    } catch {
      return { failedAttempts: 0, blockedUntilMs: 0 }
    }
  }

  private persistLockout(): void {
    try {
      fs.mkdirSync(path.dirname(this.lockoutPath), { recursive: true, mode: 0o700 })
      const tmp = `${this.lockoutPath}.${crypto.randomBytes(6).toString('hex')}.tmp`
      const payload: LockoutState = {
        failedAttempts: this.failedAttempts,
        blockedUntilMs: this.blockedUntilMs,
      }
      fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 })
      fs.chmodSync(tmp, 0o600)
      fs.renameSync(tmp, this.lockoutPath)
    } catch {
      // Non-fatal: in-memory backoff remains active.
    }
  }

  private clearLockout(): void {
    this.failedAttempts = 0
    this.blockedUntilMs = 0
    try {
      if (fs.existsSync(this.lockoutPath)) fs.unlinkSync(this.lockoutPath)
    } catch {
      this.persistLockout()
    }
  }

  private persistVault(): void {
    fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true, mode: 0o700 })
    const tmp = `${this.vaultPath}.${crypto.randomBytes(6).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.vault, null, 2), { mode: 0o600 })
    fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, this.vaultPath)
  }

  private emitLockState(): void {
    this.onLockChanged?.({
      locked: this.isLocked(),
      pinEnabled: Boolean(this.vault.pin),
    })
  }

  private clearPinKey(): void {
    if (this.pinKey) {
      this.pinKey.fill(0)
      this.pinKey = null
    }
  }

  isLocked(): boolean {
    return Boolean(this.vault.pin) && this.pinKey === null
  }

  getRetryAfterSec(): number {
    const diff = this.blockedUntilMs - this.nowFn()
    return diff > 0 ? Math.ceil(diff / 1000) : 0
  }

  async getStatus(): Promise<KeychainStatus> {
    const ss = await this.isSafeStorageUsable()
    return {
      available: ss.available,
      backend: ss.backend,
      pinEnabled: Boolean(this.vault.pin),
      locked: this.isLocked(),
      autoLockMinutes: this.vault.autoLockMinutes,
      retryAfterSec: this.getRetryAfterSec(),
    }
  }

  private async verifyPinInternal(pin: string): Promise<Buffer | null> {
    if (!this.vault.pin || typeof pin !== 'string') return null
    const cfg = this.vault.pin
    const derived = await derivePinKey(
      pin,
      Buffer.from(cfg.salt, 'base64'),
      resolveScryptParams(cfg.kdf),
    )
    let plain: Buffer | null = null
    try {
      plain = aesDecrypt(
        Buffer.from(cfg.verifyIv, 'base64'),
        Buffer.from(cfg.verifyTag, 'base64'),
        Buffer.from(cfg.verifyCt, 'base64'),
        derived,
      )
      if (plain.toString('utf8') !== VERIFY_PLAINTEXT) {
        derived.fill(0)
        return null
      }
      return derived
    } catch {
      derived.fill(0)
      return null
    } finally {
      plain?.fill(0)
    }
  }

  private async verifyPinWithRateLimit(
    pin: string,
  ): Promise<{ ok: true; key: Buffer } | { ok: false; retryAfterSec?: number }> {
    const wait = this.getRetryAfterSec()
    if (wait > 0) return { ok: false, retryAfterSec: wait }

    const derived = await this.verifyPinInternal(pin)
    if (!derived) {
      this.failedAttempts++
      if (this.failedAttempts >= MAX_FREE_ATTEMPTS) {
        const exp = Math.min(this.failedAttempts - MAX_FREE_ATTEMPTS, 5)
        const penaltySec = 30 * 2 ** exp
        this.blockedUntilMs = this.nowFn() + penaltySec * 1000
        this.persistLockout()
        return { ok: false, retryAfterSec: penaltySec }
      }
      this.persistLockout()
      return { ok: false }
    }

    this.clearLockout()
    return { ok: true, key: derived }
  }

  private async encryptEntry(privkeyHex: string, pinKey: Buffer | null): Promise<VaultEntry | null> {
    const ss = await this.isSafeStorageUsable()
    const normalized = privkeyHex.toLowerCase()

    if (ss.available && pinKey) {
      const osBlob = await this.storage.encryptStringAsync(normalized)
      try {
        const wrapped = aesEncrypt(osBlob, pinKey)
        return { mode: 'safeStorage+pin', data: packAes(wrapped) }
      } finally {
        osBlob.fill(0)
      }
    }
    if (ss.available) {
      const osBlob = await this.storage.encryptStringAsync(normalized)
      try {
        return { mode: 'safeStorage', data: osBlob.toString('base64') }
      } finally {
        osBlob.fill(0)
      }
    }
    if (pinKey) {
      const plainBuf = Buffer.from(normalized, 'utf8')
      try {
        const wrapped = aesEncrypt(plainBuf, pinKey)
        return { mode: 'pin', data: packAes(wrapped) }
      } finally {
        plainBuf.fill(0)
      }
    }
    return null
  }

  private async decryptEntry(entry: VaultEntry, pinKey: Buffer | null): Promise<string | null> {
    try {
      let result: string
      if (entry.mode === 'safeStorage') {
        const decrypted = await this.storage.decryptStringAsync(Buffer.from(entry.data, 'base64'))
        result = decrypted.result
      } else if (entry.mode === 'pin') {
        if (!pinKey) return null
        const unpacked = unpackAes(entry.data)
        const plainBuf = aesDecrypt(unpacked.iv, unpacked.tag, unpacked.ct, pinKey)
        try {
          result = plainBuf.toString('utf8')
        } finally {
          plainBuf.fill(0)
        }
      } else if (entry.mode === 'safeStorage+pin') {
        if (!pinKey) return null
        const unpacked = unpackAes(entry.data)
        const osBlob = aesDecrypt(unpacked.iv, unpacked.tag, unpacked.ct, pinKey)
        try {
          const decrypted = await this.storage.decryptStringAsync(osBlob)
          result = decrypted.result
        } finally {
          osBlob.fill(0)
        }
      } else {
        return null
      }
      return HEX64.test(result) ? result.toLowerCase() : null
    } catch {
      return null
    }
  }

  async saveKey(pubkey: string, privkeyHex: string): Promise<{ saved: boolean; reason?: string }> {
    if (!HEX64.test(pubkey) || !HEX64.test(privkeyHex)) {
      return { saved: false, reason: 'invalid_key' }
    }
    if (this.isLocked()) {
      return { saved: false, reason: 'locked' }
    }
    const entry = await this.encryptEntry(privkeyHex, this.pinKey)
    if (!entry) {
      return { saved: false, reason: 'no_secure_storage' }
    }
    this.vault.keys[pubkey.toLowerCase()] = entry
    this.persistVault()
    return { saved: true }
  }

  async unlockKey(pubkey: string): Promise<string | null> {
    if (!HEX64.test(pubkey) || this.isLocked()) return null
    const entry = this.vault.keys[pubkey.toLowerCase()]
    if (!entry) return null
    return this.decryptEntry(entry, this.pinKey)
  }

  async revealKey(pubkey: string, pin?: string): Promise<string | null> {
    if (!HEX64.test(pubkey)) return null
    const entry = this.vault.keys[pubkey.toLowerCase()]
    if (!entry) return null
    if (this.vault.pin) {
      if (typeof pin !== 'string' || pin.length === 0) return null
      const checked = await this.verifyPinWithRateLimit(pin)
      if (!checked.ok) return null
      try {
        return await this.decryptEntry(entry, checked.key)
      } finally {
        checked.key.fill(0)
      }
    }
    return this.decryptEntry(entry, null)
  }

  deleteKey(pubkey: string): void {
    if (typeof pubkey !== 'string' || !HEX64.test(pubkey) || this.isLocked()) return
    const key = pubkey.toLowerCase()
    if (key in this.vault.keys) {
      delete this.vault.keys[key]
      this.persistVault()
    }
  }

  listStoredPubkeys(): string[] {
    return Object.keys(this.vault.keys)
  }

  async unlockWithPin(pin: string): Promise<{ ok: boolean; retryAfterSec?: number }> {
    if (!this.vault.pin) return { ok: true }
    const checked = await this.verifyPinWithRateLimit(pin)
    if (!checked.ok) {
      return checked.retryAfterSec !== undefined
        ? { ok: false, retryAfterSec: checked.retryAfterSec }
        : { ok: false }
    }

    this.clearPinKey()
    this.pinKey = checked.key
    this.emitLockState()
    return { ok: true }
  }

  lockNow(): void {
    if (!this.vault.pin) return
    this.clearPinKey()
    this.emitLockState()
  }

  /**
   * Synchronous lock guard for OS suspend / lock-screen events [SEC-03].
   * Locks whenever a PIN is configured, regardless of the idle auto-lock timer.
   */
  lockIfPinEnabled(): boolean {
    if (!this.vault.pin || this.isLocked()) return false
    this.lockNow()
    return true
  }

  /**
   * Synchronous lock guard for idle auto-lock timer [SEC-03].
   * Avoids async safeStorage IPC that can race with suspend or post-resume unlock.
   */
  lockIfAutoLockEnabled(): boolean {
    if (!this.vault.pin || this.isLocked() || this.vault.autoLockMinutes <= 0) return false
    this.lockNow()
    return true
  }

  async setPin(
    newPin: string,
    currentPin?: string,
  ): Promise<{ ok: boolean; error?: string; retryAfterSec?: number }> {
    if (typeof newPin !== 'string' || newPin.length < 4) {
      return { ok: false, error: 'pin_too_short' }
    }

    let existingKey: Buffer | null = this.pinKey
    let ownsExisting = false
    if (this.vault.pin) {
      const checked = await this.verifyPinWithRateLimit(typeof currentPin === 'string' ? currentPin : '')
      if (!checked.ok) {
        return checked.retryAfterSec !== undefined && checked.retryAfterSec > 0
          ? { ok: false, error: 'rate_limited', retryAfterSec: checked.retryAfterSec }
          : { ok: false, error: 'wrong_pin' }
      }
      existingKey = checked.key
      ownsExisting = true
    }

    const salt = crypto.randomBytes(32)
    const nextPinKey = await derivePinKey(newPin, salt, SCRYPT_V2)
    let committed = false
    try {
      const verify = aesEncrypt(Buffer.from(VERIFY_PLAINTEXT, 'utf8'), nextPinKey)

      const nextKeys: Record<string, VaultEntry> = {}
      for (const [pubkey, entry] of Object.entries(this.vault.keys)) {
        const plain = await this.decryptEntry(entry, existingKey)
        if (!plain) {
          return { ok: false, error: 'reencrypt_failed' }
        }
        const reencrypted = await this.encryptEntry(plain, nextPinKey)
        if (!reencrypted) {
          return { ok: false, error: 'no_secure_storage' }
        }
        nextKeys[pubkey] = reencrypted
      }

      this.vault.v = 2
      this.vault.pin = {
        salt: salt.toString('base64'),
        verifyIv: verify.iv.toString('base64'),
        verifyTag: verify.tag.toString('base64'),
        verifyCt: verify.ct.toString('base64'),
        kdf: { N: SCRYPT_V2.N, r: SCRYPT_V2.r, p: SCRYPT_V2.p },
      }
      this.vault.keys = nextKeys
      this.clearPinKey()
      this.pinKey = nextPinKey
      committed = true
      this.clearLockout()
      this.persistVault()
      this.emitLockState()
      return { ok: true }
    } finally {
      if (!committed) nextPinKey.fill(0)
      if (ownsExisting && existingKey) existingKey.fill(0)
    }
  }

  async removePin(
    currentPin: string,
  ): Promise<{ ok: boolean; error?: string; retryAfterSec?: number }> {
    if (!this.vault.pin) return { ok: true }
    const checked = await this.verifyPinWithRateLimit(typeof currentPin === 'string' ? currentPin : '')
    if (!checked.ok) {
      return checked.retryAfterSec !== undefined && checked.retryAfterSec > 0
        ? { ok: false, error: 'rate_limited', retryAfterSec: checked.retryAfterSec }
        : { ok: false, error: 'wrong_pin' }
    }
    const verified = checked.key

    try {
      const ss = await this.isSafeStorageUsable()
      const nextKeys: Record<string, VaultEntry> = {}
      if (ss.available) {
        for (const [pubkey, entry] of Object.entries(this.vault.keys)) {
          const plain = await this.decryptEntry(entry, verified)
          if (!plain) {
            return { ok: false, error: 'reencrypt_failed' }
          }
          const reencrypted = await this.encryptEntry(plain, null)
          if (reencrypted) nextKeys[pubkey] = reencrypted
        }
      }
      // If OS safeStorage is unavailable, we cannot leave keys plaintext on disk — drop stored keys.
      this.vault.pin = undefined
      this.vault.autoLockMinutes = 0
      this.vault.keys = nextKeys
      this.clearPinKey()
      this.clearLockout()
      this.persistVault()
      this.emitLockState()
      return { ok: true }
    } finally {
      verified.fill(0)
    }
  }

  setAutoLockMinutes(minutes: number): void {
    if (this.isLocked()) return
    const clamped = Number.isFinite(minutes) && minutes >= 0 ? Math.floor(minutes) : 0
    this.vault.autoLockMinutes = clamped
    this.persistVault()
  }

  resetVault(): void {
    this.clearPinKey()
    this.clearLockout()
    this.vault = { v: 2, autoLockMinutes: 0, keys: {} }
    this.persistVault()
    this.emitLockState()
  }
}
