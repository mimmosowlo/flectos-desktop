import type { WindowBounds } from './config'

export const DEFAULT_WINDOW_WIDTH = 1180
export const DEFAULT_WINDOW_HEIGHT = 780
export const MIN_WINDOW_WIDTH = 760
export const MIN_WINDOW_HEIGHT = 540

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export function resolveInitialWindowBounds(
  saved: WindowBounds | undefined,
  workAreas: readonly Rect[],
): WindowBounds {
  if (!saved) {
    return {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
    }
  }

  const width = Math.min(7680, Math.max(MIN_WINDOW_WIDTH, Math.round(saved.width)))
  const height = Math.min(4320, Math.max(MIN_WINDOW_HEIGHT, Math.round(saved.height)))
  const isMaximized = saved.isMaximized === true

  if (saved.x == null || saved.y == null || workAreas.length === 0) {
    return { width, height, isMaximized }
  }

  const x = Math.round(saved.x)
  const y = Math.round(saved.y)
  const isVisibleOnAnyDisplay = workAreas.some((wa) => {
    const horizontalOverlap = Math.min(x + width, wa.x + wa.width) - Math.max(x, wa.x)
    const titlebarVisible = y >= wa.y - 20 && y <= wa.y + wa.height - 80
    return horizontalOverlap >= 120 && titlebarVisible
  })

  if (!isVisibleOnAnyDisplay) {
    return { width, height, isMaximized }
  }

  return { x, y, width, height, isMaximized }
}
