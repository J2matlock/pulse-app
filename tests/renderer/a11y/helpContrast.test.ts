/**
 * The help box's bubble and window are solid and readable in both themes
 * (owner, 6e): the colours their source uses are checked against WCAG AA,
 * 4.5:1 for text and 3:1 for the edge. jsdom can't paint, so this reads the
 * classes and works the ratios out from the palette.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const HELP = join(__dirname, '../../../src/renderer/components/help')
const bubble = readFileSync(join(HELP, 'GuideOverlay.tsx'), 'utf8')
const windowSrc = readFileSync(join(HELP, 'HelpWindow.tsx'), 'utf8')
const ask = readFileSync(join(HELP, 'HelpAsk.tsx'), 'utf8')
const pip = readFileSync(join(HELP, 'PipMascot.tsx'), 'utf8')

/** Tailwind's slate and blue, as sRGB */
const HEX: Record<string, string> = {
  white: '#ffffff', 'slate-50': '#f8fafc', 'slate-100': '#f1f5f9', 'slate-200': '#e2e8f0', 'slate-300': '#cbd5e1',
  'slate-600': '#475569', 'slate-700': '#334155', 'slate-800': '#1e293b', 'slate-900': '#0f172a',
  'blue-50': '#eff6ff', 'blue-200': '#bfdbfe', 'blue-800': '#1e40af',
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
function ratio(a: string, b: string): number {
  const [x, y] = [luminance(HEX[a]!), luminance(HEX[b]!)].sort((p, q) => q - p)
  return (x! + 0.05) / (y! + 0.05)
}

describe('help box contrast', () => {
  it('keeps the Hide companion label readable on both tinted cards', () => {
    const hideButton = pip.split('Hide companion')[0]!.split('<button').at(-1)!
    expect(hideButton).toContain('text-slate-600 dark:text-slate-300')
    expect(pip).toContain('bg-blue-50/70 dark:bg-slate-800/80')
    // Use the least contrasting solid background beneath each card.
    expect(ratio('slate-600', 'blue-50')).toBeGreaterThanOrEqual(4.5)
    expect(ratio('slate-300', 'slate-800')).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps an outline around the control when Windows removes the spotlight shadows', () => {
    const css = readFileSync(join(HELP, '../../styles/globals.css'), 'utf8')
    expect(bubble).toContain('data-guide-box=')
    expect(css).toMatch(/@media \(forced-colors: active\)\s*\{[^}]*\[data-guide-box\]\s*\{\s*outline: 3px solid Highlight/)
  })

  it('the bubble and the window have a solid background, never see-through', () => {
    for (const src of [bubble, windowSrc]) {
      expect(src).toContain('bg-white dark:bg-slate-900')
      expect(src).not.toMatch(/bg-white\/\d|dark:bg-slate-900\/\d/)
      expect(src).toContain('border-slate-700 dark:border-slate-300')
    }
  })

  it.each([
    ['light', 'slate-900', 'white'], ['light', 'slate-700', 'white'], ['light', 'slate-600', 'white'],
    ['light', 'blue-800', 'blue-50'],
    ['dark', 'slate-50', 'slate-900'], ['dark', 'slate-200', 'slate-900'], ['dark', 'slate-300', 'slate-900'],
    ['dark', 'blue-200', 'slate-800'],
  ])('%s theme: %s text on %s is at least 4.5:1', (_theme, fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5)
  })

  it('the text colours checked above are the ones the help box uses', () => {
    for (const cls of ['text-slate-900 dark:text-slate-50', 'text-slate-700 dark:text-slate-200', 'text-slate-600 dark:text-slate-300']) {
      expect(bubble + windowSrc + ask).toContain(cls)
    }
    expect(ask).toContain('text-blue-800 dark:text-blue-200')
  })

  it('the edge stands off what is behind it in both themes (3:1)', () => {
    expect(ratio('slate-700', 'white')).toBeGreaterThanOrEqual(3)
    expect(ratio('slate-300', 'slate-900')).toBeGreaterThanOrEqual(3)
  })

  it('the bubble never draws text below 15 px or buttons below 44 px: it only grows from its normal size', () => {
    expect(bubble).toMatch(/BUBBLE_SCALE_MIN/)
    const store = readFileSync(join(__dirname, '../../../src/renderer/stores/helpStore.ts'), 'utf8')
    expect(store).toMatch(/export const BUBBLE_SCALE_MIN = 1\b/)
    expect(bubble).not.toMatch(/text-(xs|sm)\b/)
    expect(windowSrc).not.toMatch(/text-(xs|sm)\b/)
  })
})
