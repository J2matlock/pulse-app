import { useEffect, useLayoutEffect } from 'react'
import type { Theme } from '../../shared/types'

type GridDensity = 'compact' | 'comfortable' | 'spacious'
type SidebarWidth = 'narrow' | 'normal' | 'wide'
type GridLines = 'full' | 'horizontal' | 'none'

/**
 * Applies theme class (dark/light/system/xp) and display settings
 * (density, sidebar width, grid lines, striping, motion, contrast)
 * to the document root element.
 */
export function useThemeEffect(
  theme: Theme,
  uiScale: number,
  gridDensity: GridDensity,
  sidebarWidth: SidebarWidth,
  gridLines: GridLines,
  rowStriping: boolean,
  reducedMotion: boolean,
  highContrast: boolean,
): void {
  // Theme class on document root — useLayoutEffect so .theme-switching (transition: none)
  // and the new theme class flush together before the browser paints the commit.
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.add('theme-switching')
    const finishSwitch = () => {
      void root.offsetHeight
      root.classList.remove('theme-switching')
    }
    root.classList.remove('xp')
    root.classList.toggle('bliss', theme === 'bliss')
    if (theme === 'bliss') {
      root.classList.remove('dark')
      root.style.colorScheme = 'light'
      finishSwitch()
      return
    }
    root.style.removeProperty('color-scheme')
    if (theme === 'dark') {
      root.classList.add('dark')
      finishSwitch()
    } else if (theme === 'light') {
      root.classList.remove('dark')
      finishSwitch()
    } else {
      // system: use prefers-color-scheme
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      if (mq.matches) root.classList.add('dark')
      else root.classList.remove('dark')
      finishSwitch()

      const handler = (e: MediaQueryListEvent) => {
        root.classList.add('theme-switching')
        if (e.matches) root.classList.add('dark')
        else root.classList.remove('dark')
        finishSwitch()
      }
      mq.addEventListener('change', handler)
      return () => mq.removeEventListener('change', handler)
    }
  }, [theme])

  // Display settings (density, sidebar, grid lines, striping, motion, contrast, zoom)
  useEffect(() => {
    const root = document.documentElement

    // Use Electron's webFrame zoom (scales entire page properly, no layout gaps)
    window.api.setZoomFactor(uiScale / 100)

    const rowHeights: Record<GridDensity, string> = { compact: '44px', comfortable: '44px', spacious: '52px' }
    const cellPaddings: Record<GridDensity, string> = { compact: '6px', comfortable: '12px', spacious: '16px' }
    root.style.setProperty('--row-height', rowHeights[gridDensity])
    root.style.setProperty('--cell-padding', cellPaddings[gridDensity])

    const sidebarWidths: Record<SidebarWidth, string> = { narrow: '180px', normal: '220px', wide: '280px' }
    root.style.setProperty('--width-sidebar-expanded', sidebarWidths[sidebarWidth])

    root.classList.toggle('grid-lines-horizontal', gridLines === 'horizontal')
    root.classList.toggle('grid-lines-none', gridLines === 'none')

    root.classList.toggle('striped-rows', rowStriping)

    root.classList.toggle('reduce-motion', reducedMotion)

    root.classList.toggle('high-contrast', highContrast)
  }, [uiScale, gridDensity, sidebarWidth, gridLines, rowStriping, reducedMotion, highContrast])
}
