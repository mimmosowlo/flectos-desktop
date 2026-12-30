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

describe('Desktop theme and windowBounds persistence', () => {
  it('defaults theme to system and leaves windowBounds undefined', () => {
    const cfgPath = makeConfigPath()
    const loaded = loadConfig(cfgPath)
    expect(DEFAULT_CONFIG.theme).toBe('system')
    expect(loaded.theme).toBe('system')
    expect(loaded.windowBounds).toBeUndefined()
  })

  it('preserves valid theme values and falls back to system for invalid ones', () => {
    const cfgPath = makeConfigPath()
    for (const theme of ['light', 'dark', 'system'] as const) {
      saveConfig(cfgPath, { ...DEFAULT_CONFIG, theme })
      expect(loadConfig(cfgPath).theme).toBe(theme)
    }

    fs.writeFileSync(cfgPath, JSON.stringify({ theme: 'purple-neon' }), 'utf8')
    expect(loadConfig(cfgPath).theme).toBe('system')
  })

  it('validates windowBounds dimensions, coordinates, and isMaximized', () => {
    const cfgPath = makeConfigPath()
    saveConfig(cfgPath, {
      ...DEFAULT_CONFIG,
      windowBounds: { x: 120.4, y: 80.6, width: 1280.2, height: 840.9, isMaximized: true },
    })
    expect(loadConfig(cfgPath).windowBounds).toEqual({
      x: 120,
      y: 81,
      width: 1280,
      height: 841,
      isMaximized: true,
    })

    // Undersized or NaN dimensions are rejected
    fs.writeFileSync(cfgPath, JSON.stringify({ windowBounds: { width: 400, height: 300 } }), 'utf8')
    expect(loadConfig(cfgPath).windowBounds).toBeUndefined()

    // Partial or invalid coordinates are dropped while keeping valid size
    fs.writeFileSync(cfgPath, JSON.stringify({ windowBounds: { x: 100, width: 1024, height: 700 } }), 'utf8')
    expect(loadConfig(cfgPath).windowBounds).toEqual({ width: 1024, height: 700 })
  })
})
