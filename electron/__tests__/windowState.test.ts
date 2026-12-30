import { describe, it, expect } from 'vitest'
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  resolveInitialWindowBounds,
} from '../main/windowState'

describe('resolveInitialWindowBounds', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1080 }
  const secondary = { x: 1920, y: 0, width: 1440, height: 900 }

  it('returns default dimensions when no saved bounds exist', () => {
    expect(resolveInitialWindowBounds(undefined, [primary])).toEqual({
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
    })
  })

  it('preserves on-screen coordinates across single and multi-monitor setups', () => {
    expect(
      resolveInitialWindowBounds({ x: 150, y: 100, width: 1280, height: 820 }, [primary]),
    ).toEqual({ x: 150, y: 100, width: 1280, height: 820, isMaximized: false })

    expect(
      resolveInitialWindowBounds(
        { x: 2100, y: 80, width: 1100, height: 720, isMaximized: true },
        [primary, secondary],
      ),
    ).toEqual({ x: 2100, y: 80, width: 1100, height: 720, isMaximized: true })
  })

  it('drops off-screen coordinates while keeping size and maximized state', () => {
    expect(
      resolveInitialWindowBounds(
        { x: 2200, y: 80, width: 1200, height: 760, isMaximized: true },
        [primary],
      ),
    ).toEqual({ width: 1200, height: 760, isMaximized: true })

    expect(
      resolveInitialWindowBounds({ x: 100, y: 1060, width: 1000, height: 700 }, [primary]),
    ).toEqual({ width: 1000, height: 700, isMaximized: false })
  })
})
