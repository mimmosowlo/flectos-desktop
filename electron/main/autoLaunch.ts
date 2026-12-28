import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function escapeDesktopExecPath(execPath: string): string {
  if (/[\r\n\0]/.test(execPath)) {
    throw new Error('Invalid characters in executable path')
  }
  const escaped = execPath.replace(/%/g, '%%').replace(/(["\\$`])/g, '\\$1')
  return `"${escaped}"`
}

export function buildLinuxDesktopEntry(execPath: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Flectos',
    'Comment=Encrypted messaging, calls, and Drive on Nostr',
    `Exec=${escapeDesktopExecPath(execPath)} --hidden`,
    'Terminal=false',
    'Hidden=false',
    'X-GNOME-Autostart-enabled=true',
    'StartupWMClass=Flectos',
    '',
  ].join('\n')
}

export function getLinuxAutostartPath(env: NodeJS.ProcessEnv = process.env): string {
  const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(configHome, 'autostart', 'flectos.desktop')
}

export function setLinuxAutoLaunch(
  enabled: boolean,
  options?: { execPath?: string; env?: NodeJS.ProcessEnv },
): { ok: boolean; enabled: boolean } {
  const env = options?.env ?? process.env
  const entryPath = getLinuxAutostartPath(env)
  try {
    if (enabled) {
      const target = options?.execPath || env.APPIMAGE || process.execPath
      fs.mkdirSync(path.dirname(entryPath), { recursive: true })
      fs.writeFileSync(entryPath, buildLinuxDesktopEntry(target), { mode: 0o644 })
      return { ok: true, enabled: true }
    }
    if (fs.existsSync(entryPath)) {
      fs.unlinkSync(entryPath)
    }
    return { ok: true, enabled: false }
  } catch {
    return { ok: false, enabled: fs.existsSync(entryPath) }
  }
}

export function setAutoLaunch(
  enabled: boolean,
  electronApp: { setLoginItemSettings: (s: { openAtLogin: boolean; args?: string[]; path?: string }) => void; getLoginItemSettings: () => { openAtLogin: boolean } },
): { ok: boolean; enabled: boolean } {
  if (process.platform === 'linux') {
    return setLinuxAutoLaunch(enabled)
  }
  try {
    electronApp.setLoginItemSettings({
      openAtLogin: enabled,
      args: ['--hidden'],
    })
    return { ok: true, enabled: electronApp.getLoginItemSettings().openAtLogin }
  } catch {
    return { ok: false, enabled: false }
  }
}
