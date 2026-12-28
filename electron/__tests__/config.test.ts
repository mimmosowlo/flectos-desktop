import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { DEFAULT_CONFIG, loadConfig, saveConfig } from '../main/config'

const tempDirs: string[] = []

function makeConfigPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flectos-cfg-'))
  tempDirs.push(dir)
  return path.join(dir, 'config.json')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Desktop config update check opt-in [PRIV-12]', () => {
  it('defaults checkUpdates to false when config file is missing', () => {
    const cfgPath = makeConfigPath()
    expect(DEFAULT_CONFIG.checkUpdates).toBe(false)
    expect(loadConfig(cfgPath).checkUpdates).toBe(false)
  })

  it('defaults checkUpdates to false for legacy configs without the field', () => {
    const cfgPath = makeConfigPath()
    fs.writeFileSync(cfgPath, JSON.stringify({ autoLaunch: true, minimizeToTray: true }), 'utf8')
    const loaded = loadConfig(cfgPath)
    expect(loaded.autoLaunch).toBe(true)
    expect(loaded.checkUpdates).toBe(false)
  })

  it('preserves explicit saved true and false preferences', () => {
    const cfgPath = makeConfigPath()
    saveConfig(cfgPath, { ...DEFAULT_CONFIG, checkUpdates: true })
    expect(loadConfig(cfgPath).checkUpdates).toBe(true)

    saveConfig(cfgPath, { ...DEFAULT_CONFIG, checkUpdates: false })
    expect(loadConfig(cfgPath).checkUpdates).toBe(false)
  })

  it('falls back to default false on malformed JSON', () => {
    const cfgPath = makeConfigPath()
    fs.writeFileSync(cfgPath, '{invalid json', 'utf8')
    expect(loadConfig(cfgPath).checkUpdates).toBe(false)
  })
})
