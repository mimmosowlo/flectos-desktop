import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface SafeStorageAdapter {
  isAsyncEncryptionAvailable(): Promise<boolean>
  getSelectedStorageBackend(): string
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt?: boolean }>
}

interface PinConfig {
  salt: string // base64
  verifyIv: string // base64
  verifyTag: string // base64
  verifyCt: string // base64
}

interface VaultEntry {
  mode: 'safeStorage' | 'pin' | 'safeStorage+pin'
  data: string // base64 (safeStorage blob) OR AES-GCM packed blob (pin / safeStorage+pin)
}

interface VaultFile {
  v: 1
  pin?: PinConfig
  autoLockMinutes: number
  keys: Record<string, VaultEntry>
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
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keyLen: 32 }
const MAX_FREE_ATTEMPTS = 5

function derivePinKey(pin: string, salt: Buffer): Buffer {
  return crypto.scryptSync(pin, salt, SCRYPT_PARAMS.keyLen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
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
    this.storage = options.storage
    this.platform = options.platform ?? process.platform
    this.nowFn = options.nowFn ?? Date.now
    this.onLockChanged = options.onLockChanged
    this.vault = this.loadVault()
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
        v: 1,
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

  private persistVault(): void {
    fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true })
    const tmp = `${this.vaultPath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.vault, null, 2), { mode: 0o600 })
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

  private verifyPinInternal(pin: string): Buffer | null {
    if (!this.vault.pin || typeof pin !== 'string') return null
    const cfg = this.vault.pin
    const derived = derivePinKey(pin, Buffer.from(cfg.salt, 'base64'))
    try {
      const plain = aesDecrypt(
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
    }
  }

  private async encryptEntry(privkeyHex: string, pinKey: Buffer | null): Promise<VaultEntry | null> {
    const ss = await this.isSafeStorageUsable()
    const normalized = privkeyHex.toLowerCase()

    if (ss.available && pinKey) {
      const osBlob = await this.storage.encryptStringAsync(normalized)
      const wrapped = aesEncrypt(osBlob, pinKey)
      return { mode: 'safeStorage+pin', data: packAes(wrapped) }
    }
    if (ss.available) {
      const osBlob = await this.storage.encryptStringAsync(normalized)
      return { mode: 'safeStorage', data: osBlob.toString('base64') }
    }
    if (pinKey) {
      const wrapped = aesEncrypt(Buffer.from(normalized, 'utf8'), pinKey)
      return { mode: 'pin', data: packAes(wrapped) }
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
        result = aesDecrypt(unpacked.iv, unpacked.tag, unpacked.ct, pinKey).toString('utf8')
      } else if (entry.mode === 'safeStorage+pin') {
        if (!pinKey) return null
        const unpacked = unpackAes(entry.data)
        const osBlob = aesDecrypt(unpacked.iv, unpacked.tag, unpacked.ct, pinKey)
        const decrypted = await this.storage.decryptStringAsync(osBlob)
        result = decrypted.result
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
      if (this.isLocked()) {
        if (!pin) return null
        const res = this.unlockWithPin(pin)
        if (!res.ok) return null
      }
      return this.decryptEntry(entry, this.pinKey)
    }
    return this.decryptEntry(entry, null)
  }

  deleteKey(pubkey: string): void {
    const key = pubkey.toLowerCase()
    if (key in this.vault.keys) {
      delete this.vault.keys[key]
      this.persistVault()
    }
  }

  listStoredPubkeys(): string[] {
    return Object.keys(this.vault.keys)
  }

  unlockWithPin(pin: string): { ok: boolean; retryAfterSec?: number } {
    if (!this.vault.pin) return { ok: true }
    const wait = this.getRetryAfterSec()
    if (wait > 0) return { ok: false, retryAfterSec: wait }

    const derived = this.verifyPinInternal(pin)
    if (!derived) {
      this.failedAttempts++
      if (this.failedAttempts >= MAX_FREE_ATTEMPTS) {
        const exp = Math.min(this.failedAttempts - MAX_FREE_ATTEMPTS, 5)
        const penaltySec = 30 * 2 ** exp
        this.blockedUntilMs = this.nowFn() + penaltySec * 1000
        return { ok: false, retryAfterSec: penaltySec }
      }
      return { ok: false }
    }

    this.failedAttempts = 0
    this.blockedUntilMs = 0
    this.clearPinKey()
    this.pinKey = derived
    this.emitLockState()
    return { ok: true }
  }

  lockNow(): void {
    if (!this.vault.pin) return
    this.clearPinKey()
    this.emitLockState()
  }

  async setPin(newPin: string, currentPin?: string): Promise<{ ok: boolean; error?: string }> {
    if (typeof newPin !== 'string' || newPin.length < 4) {
      return { ok: false, error: 'pin_too_short' }
    }

    let existingKey: Buffer | null = this.pinKey
    let ownsExisting = false
    if (this.vault.pin) {
      if (!currentPin) return { ok: false, error: 'wrong_pin' }
      const verified = this.verifyPinInternal(currentPin)
      if (!verified) return { ok: false, error: 'wrong_pin' }
      existingKey = verified
      ownsExisting = true
    }

    const salt = crypto.randomBytes(32)
    const nextPinKey = derivePinKey(newPin, salt)
    const verify = aesEncrypt(Buffer.from(VERIFY_PLAINTEXT, 'utf8'), nextPinKey)

    const nextKeys: Record<string, VaultEntry> = {}
    for (const [pubkey, entry] of Object.entries(this.vault.keys)) {
      const plain = await this.decryptEntry(entry, existingKey)
      if (!plain) {
        nextPinKey.fill(0)
        if (ownsExisting && existingKey) existingKey.fill(0)
        return { ok: false, error: 'reencrypt_failed' }
      }
      const reencrypted = await this.encryptEntry(plain, nextPinKey)
      if (!reencrypted) {
        nextPinKey.fill(0)
        if (ownsExisting && existingKey) existingKey.fill(0)
        return { ok: false, error: 'no_secure_storage' }
      }
      nextKeys[pubkey] = reencrypted
    }

    if (ownsExisting && existingKey) existingKey.fill(0)
    this.vault.pin = {
      salt: salt.toString('base64'),
      verifyIv: verify.iv.toString('base64'),
      verifyTag: verify.tag.toString('base64'),
      verifyCt: verify.ct.toString('base64'),
    }
    this.vault.keys = nextKeys
    this.clearPinKey()
    this.pinKey = nextPinKey
    this.failedAttempts = 0
    this.blockedUntilMs = 0
    this.persistVault()
    this.emitLockState()
    return { ok: true }
  }

  async removePin(currentPin: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.vault.pin) return { ok: true }
    const verified = this.verifyPinInternal(currentPin)
    if (!verified) return { ok: false, error: 'wrong_pin' }

    const ss = await this.isSafeStorageUsable()
    const nextKeys: Record<string, VaultEntry> = {}
    if (ss.available) {
      for (const [pubkey, entry] of Object.entries(this.vault.keys)) {
        const plain = await this.decryptEntry(entry, verified)
        if (!plain) {
          verified.fill(0)
          return { ok: false, error: 'reencrypt_failed' }
        }
        const reencrypted = await this.encryptEntry(plain, null)
        if (reencrypted) nextKeys[pubkey] = reencrypted
      }
    }
    // If OS safeStorage is unavailable, we cannot leave keys plaintext on disk — drop stored keys.
    verified.fill(0)
    this.vault.pin = undefined
    this.vault.autoLockMinutes = 0
    this.vault.keys = nextKeys
    this.clearPinKey()
    this.failedAttempts = 0
    this.blockedUntilMs = 0
    this.persistVault()
    this.emitLockState()
    return { ok: true }
  }

  setAutoLockMinutes(minutes: number): void {
    const clamped = Number.isFinite(minutes) && minutes >= 0 ? Math.floor(minutes) : 0
    this.vault.autoLockMinutes = clamped
    this.persistVault()
  }

  resetVault(): void {
    this.clearPinKey()
    this.failedAttempts = 0
    this.blockedUntilMs = 0
    this.vault = { v: 1, autoLockMinutes: 0, keys: {} }
    this.persistVault()
    this.emitLockState()
  }
}
