import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { buildLinuxDesktopEntry, getLinuxAutostartPath, setLinuxAutoLaunch } from '../main/autoLaunch'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('autoLaunch (Linux XDG)', () => {
  it('builds a properly escaped .desktop entry using --hidden', () => {
    const entry = buildLinuxDesktopEntry('/home/user/My Apps/Flectos-0.1.0.AppImage')
    expect(entry).toContain('Exec="/home/user/My Apps/Flectos-0.1.0.AppImage" --hidden')
    expect(entry).toContain('X-GNOME-Autostart-enabled=true')
  })

  it('writes and removes autostart file preferring APPIMAGE env var', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flectos-xdg-'))
    tempDirs.push(dir)
    const env = { XDG_CONFIG_HOME: dir, APPIMAGE: '/opt/Flectos.AppImage' }

    const enableRes = setLinuxAutoLaunch(true, { env })
    expect(enableRes).toEqual({ ok: true, enabled: true })

    const desktopFile = getLinuxAutostartPath(env)
    expect(fs.existsSync(desktopFile)).toBe(true)
    expect(fs.readFileSync(desktopFile, 'utf8')).toContain('Exec="/opt/Flectos.AppImage" --hidden')

    const disableRes = setLinuxAutoLaunch(false, { env })
    expect(disableRes).toEqual({ ok: true, enabled: false })
    expect(fs.existsSync(desktopFile)).toBe(false)
  })

  it('escapes % field codes and rejects newline/NUL injection in execPath', () => {
    expect(buildLinuxDesktopEntry('/opt/100%/Flectos.AppImage')).toContain('Exec="/opt/100%%/Flectos.AppImage" --hidden')
    expect(() => buildLinuxDesktopEntry('/opt/Flectos\nExec=evil')).toThrow()
    expect(() => buildLinuxDesktopEntry('/opt/Flectos\0evil')).toThrow()

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flectos-xdg-bad-'))
    tempDirs.push(dir)
    const badRes = setLinuxAutoLaunch(true, { env: { XDG_CONFIG_HOME: dir }, execPath: '/opt/bad\nline' })
    expect(badRes).toEqual({ ok: false, enabled: false })
  })
})
