/**
 * Every "Show me" step points at something the app really has: a data-tour
 * mark, or the attribute a selector names (labels are checked with the other
 * quoted labels in tests/renderer/help/faqLabelsExist.test.ts). Extends the
 * tour's own target scan to the help box's guides.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { HELP_TOPICS } from '../../src/shared/help/topics'
import { HELP_SCREENS, SETTINGS_TABS } from '../../src/shared/help/types'

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(name) ? [p] : []
  })
}

const RENDERER = join(__dirname, '../../src/renderer')
// The guide's and the tour's own selectors don't count as targets
const source = sourceFiles(RENDERER)
  .filter(f => !/(tourSteps|screenHints)\.tsx?$/.test(f) && !f.includes('/components/help/'))
  .map(f => readFileSync(f, 'utf8'))
  .join('\n')

const steps = HELP_TOPICS.flatMap(t => t.guide.map(g => ({ id: t.id, g })))

describe('guide targets', () => {
  it('every data-tour target is marked somewhere in the app', () => {
    const marks = new Set([...source.matchAll(/data-tour(?:="|': ')([a-z-]+)/g)].map(m => m[1]!))
    const missing = steps.flatMap(({ id, g }) => 'tour' in g.target && !marks.has(g.target.tour) ? [`${id}: ${g.target.tour}`] : [])
    expect(missing).toEqual([])
  })

  it('every selector names an attribute and value the app sets', () => {
    const missing: string[] = []
    for (const { id, g } of steps) {
      if (!('css' in g.target)) continue
      for (const m of g.target.css.matchAll(/#([a-z][\w-]*)/g)) if (!source.includes(`id="${m[1]}"`)) missing.push(`${id}: #${m[1]}`)
      for (const m of g.target.css.matchAll(/\[([a-z-]+)(?:([*^]?=)"([^"]*)")?\]/g)) {
        const [, attr, op, value] = m
        if (attr === 'role') continue
        if (!source.includes(attr!)) { missing.push(`${id}: ${attr}`); continue }
        // An exact value, unless it comes from a list in code (the settings tabs' ids)
        if (value && op === '*=' && !source.includes(value)) missing.push(`${id}: ${attr} ${value}`)
        if (value && op === '=' && attr !== 'data-settings-tab' && !source.includes(value)) missing.push(`${id}: ${attr}=${value}`)
        if (attr === 'data-settings-tab' && !(SETTINGS_TABS as readonly string[]).includes(value ?? '')) missing.push(`${id}: tab ${value}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('"Search everything at once" points at the box that searches every list, not the list\'s own search', () => {
    const topic = HELP_TOPICS.find(t => t.id === 'key-palette')!
    expect(topic.guide.map(g => g.target)).not.toContainEqual({ tour: 'search' })
    expect(topic.guide[0]!.target).toEqual({ tour: 'search-all' })
    expect(topic.guide[0]!.place?.screen).not.toBe('grid')
    // The mark sits on the button that opens the palette
    const topBar = readFileSync(join(RENDERER, 'components/layout/TopBar.tsx'), 'utf8')
    expect(topBar).toMatch(/data-testid="topbar-global-search"\s+data-tour="search-all"/)
  })

  it('every place is a screen the app has', () => {
    const bad = HELP_TOPICS.flatMap(t => [t.go, ...t.guide.flatMap(g => (g.place ? [g.place] : []))]
      .filter(p => !(HELP_SCREENS as readonly string[]).includes(p.screen) || (p.tab && !(SETTINGS_TABS as readonly string[]).includes(p.tab)))
      .map(p => `${t.id}: ${p.screen}`))
    expect(bad).toEqual([])
  })

  it('the first step of every guide says where it happens, so the guide can take the person there', () => {
    const lost = HELP_TOPICS.filter(t => !t.guide[0]!.place && !t.go).map(t => t.id)
    expect(lost).toEqual([])
  })
})
