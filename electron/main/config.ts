import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_BACKEND_ORIGIN = 'https://flectos.com'

export type AppTheme = 'light' | 'dark' | 'system'

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
  isMaximized?: boolean
}

export interface AppConfig {
  autoLaunch: boolean
  minimizeToTray: boolean
  checkUpdates: boolean
  backendOrigin: string
  trayHintShown: boolean
  theme: AppTheme
  windowBounds?: WindowBounds
}

export const DEFAULT_CONFIG: AppConfig = {
  autoLaunch: false,
  minimizeToTray: true,
  checkUpdates: false,
  backendOrigin: DEFAULT_BACKEND_ORIGIN,
  trayHintShown: false,
  theme: 'system',
}

export function validateTheme(raw: unknown): AppTheme {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  return 'system'
}

export function validateWindowBounds(raw: unknown): WindowBounds | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.width !== 'number' || typeof obj.height !== 'number') return undefined
  if (!Number.isFinite(obj.width) || !Number.isFinite(obj.height)) return undefined
  const width = Math.round(obj.width)
  const height = Math.round(obj.height)
  if (width < 760 || width > 7680 || height < 540 || height > 4320) return undefined

  const bounds: WindowBounds = { width, height }
  if (
    typeof obj.x === 'number' &&
    typeof obj.y === 'number' &&
    Number.isFinite(obj.x) &&
    Number.isFinite(obj.y) &&
    obj.x >= -16384 &&
    obj.x <= 16384 &&
    obj.y >= -16384 &&
    obj.y <= 16384
  ) {
    bounds.x = Math.round(obj.x)
    bounds.y = Math.round(obj.y)
  }
  if (obj.isMaximized === true) {
    bounds.isMaximized = true
  }
  return bounds
}

export function validateBackendOrigin(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (!parsed.hostname) return null
  return parsed.origin
}

export function loadConfig(configPath: string): AppConfig {
  try {
    if (!fs.existsSync(configPath)) return { ...DEFAULT_CONFIG }
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<AppConfig>
    const origin =
      typeof parsed.backendOrigin === 'string'
        ? (validateBackendOrigin(parsed.backendOrigin) ?? DEFAULT_BACKEND_ORIGIN)
        : DEFAULT_BACKEND_ORIGIN
    const windowBounds = validateWindowBounds(parsed.windowBounds)
    return {
      autoLaunch: parsed.autoLaunch === true,
      minimizeToTray: parsed.minimizeToTray !== false,
      checkUpdates: parsed.checkUpdates === true,
      backendOrigin: origin,
      trayHintShown: parsed.trayHintShown === true,
      theme: validateTheme(parsed.theme),
      ...(windowBounds ? { windowBounds } : {}),
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function saveConfig(configPath: string, config: AppConfig): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 })
  const tmp = `${configPath}.${crypto.randomBytes(6).toString('hex')}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 })
  fs.chmodSync(tmp, 0o600)
  fs.renameSync(tmp, configPath)
}
