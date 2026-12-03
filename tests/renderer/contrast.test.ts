/**
 * Readable text in both themes (audit N-18): words are no lighter than
 * slate-500 in light mode or slate-400 in dark mode. Lighter greys are only for
 * decorative dashes, dots and icons.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const RENDERER = join(__dirname, '../../src/renderer')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return name.endsWith('.tsx') ? [full] : []
  })
}

// className="…" and className={`…`} strings that set a text size, i.e. words
const CLASS = /className=(?:"([^"]*)"|\{`([^`]*)`\})/g
const SIZED = /(^|\s)text-(sm|base|lg)\b/
const FAINT_LIGHT = /(^|\s)text-(slate|gray)-(300|400)(\/\d+)?\b/
const FAINT_DARK = /(^|\s)dark:text-(slate|gray)-(500|600)(\/\d+)?\b/
// Checked by hand: an empty-value dash
const ALLOWED = ['/components/profile/GridDataSummary.tsx: text-slate-400 dark:text-slate-500 italic text-base']

describe('text contrast', () => {
  it('no sized text uses a grey too faint to read', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(RENDERER)) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(CLASS)) {
        const cls = (m[1] ?? m[2] ?? '').replace(/\s+/g, ' ')
        // Disabled controls are exempt from contrast rules
        if (!SIZED.test(cls) || /cursor-not-allowed|disabled:/.test(cls)) continue
        if (FAINT_LIGHT.test(cls) || FAINT_DARK.test(cls)) {
          const where = `${file.replace(RENDERER, '')}: ${cls.trim().slice(0, 100)}`
          if (!ALLOWED.some(a => where.startsWith(a))) offenders.push(where)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

// ── Bliss theme: the dark chrome keeps the app's visibility rules ──────────
const BLISS = readFileSync(join(RENDERER, 'styles/bliss-theme.css'), 'utf8')

function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', ''), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** A selector list split at its top-level commas (not those inside :is() or :has()) */
function splitSelectors(list: string): string[] {
  const out: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) { out.push(list.slice(start, i)); start = i + 1 }
  }
  out.push(list.slice(start))
  return out.map(x => x.trim().replace(/\s+/g, ' '))
}
/** The declarations of the first rule whose selector list has `selector` in it */
function ruleBody(selector: string): string {
  for (const m of BLISS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = splitSelectors(m[1]!.replace(/\/\*[\s\S]*?\*\//g, ''))
    if (list.includes(selector)) return m[2]!
  }
  return ''
}
function hexes(body: string): string[] {
  return [...body.matchAll(/#[0-9A-Fa-f]{6}/g)].map(m => m[0])
}
const HEADER_STOPS = hexes(/background:\s*linear-gradient\(([^;]*)\)/.exec(ruleBody('html.bliss header'))?.[1] ?? '')
const TITLE_STOPS = hexes(/background:\s*linear-gradient\(([^;]*)\)/.exec(ruleBody('html.bliss [role="dialog"] > div:first-child:has(h1, h2)'))?.[1] ?? '')

describe('Bliss theme contrast', () => {
  it('gridlines are at least as visible as gray-300 on white', () => {
    const grid = /--border-grid:\s*(#[0-9A-Fa-f]{6})/.exec(ruleBody('html.bliss'))?.[1]
    expect(grid).toBeDefined()
    expect(ratio(grid!, '#FFFFFF')).toBeGreaterThanOrEqual(ratio('#D1D5DB', '#FFFFFF'))
  })

  it('the shared Dialog\'s X (a sibling of the title row) is drawn white over the title gradient', () => {
    expect(ruleBody('html.bliss [role="dialog"]:has(> div:first-child h2) > div > button.absolute[aria-label="Close"]')).toMatch(/(^|[\s;])color:\s*#FFFFFF/i)
    expect(TITLE_STOPS.length).toBeGreaterThanOrEqual(3)
    for (const stop of TITLE_STOPS) expect(ratio('#FFFFFF', stop)).toBeGreaterThanOrEqual(4.5)
  })

  it('focus rings on the top bar and the dialog X are at least 3:1 against every stop behind them', () => {
    const body = ruleBody('html.bliss header :focus-visible:not([role="menuitem"]):not([role="option"]):not(:is([role="menu"], [role="listbox"], [role="dialog"]) *)')
    expect(body).toBe(ruleBody('html.bliss [role="dialog"]:has(> div:first-child h2) > div > button.absolute[aria-label="Close"]:focus-visible'))
    const ring = /--tw-ring-color:\s*(#[0-9A-Fa-f]{6})/.exec(body)?.[1]
    expect(ring).toBeDefined()
    expect(/outline-color:\s*(#[0-9A-Fa-f]{6})/.exec(body)?.[1]).toBe(ring)
    expect(HEADER_STOPS.length).toBeGreaterThanOrEqual(4)
    for (const stop of [...HEADER_STOPS, ...TITLE_STOPS]) expect(ratio(ring!, stop)).toBeGreaterThanOrEqual(3)
  })
})
