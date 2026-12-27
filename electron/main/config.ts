import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_BACKEND_ORIGIN = 'https://flectos.com'

export interface AppConfig {
  autoLaunch: boolean
  minimizeToTray: boolean
  checkUpdates: boolean
  backendOrigin: string
  trayHintShown: boolean
}

export const DEFAULT_CONFIG: AppConfig = {
  autoLaunch: false,
  minimizeToTray: true,
  checkUpdates: false,
  backendOrigin: DEFAULT_BACKEND_ORIGIN,
  trayHintShown: false,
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
    return {
      autoLaunch: parsed.autoLaunch === true,
      minimizeToTray: parsed.minimizeToTray !== false,
      checkUpdates: parsed.checkUpdates === true,
      backendOrigin: origin,
      trayHintShown: parsed.trayHintShown === true,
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
