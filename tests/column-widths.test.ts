/** How wide a column from a starter or setup template opens (V1: names and headers cut to "Bis…", "Sp…") */
import { describe, it, expect } from 'vitest'
import { startingWidth, HEADER_CONTROLS_WIDTH, HEADER_CHAR_WIDTH, HEADER_RULE_BADGE_WIDTH } from '../src/shared/columnTypes'
import { headerFitWidth, HEADER_PADDING } from '../src/renderer/components/grid/gridConstants'

describe('startingWidth', () => {
  it('keeps the width a column was written with when everything fits', () => {
    expect(startingWidth('text', '{}', 180, { name: 'Breed' })).toBe(180)
    expect(startingWidth('text', undefined, undefined)).toBe(160)
  })

  it('gives the name column room for the name, the sample mark and "Open"', () => {
    expect(startingWidth('text', '{}', 140, { name: 'Name', isName: true })).toBe(200)
    expect(startingWidth('text', '{}', 260, { name: 'Name', isName: true })).toBe(260)
  })

  it('makes a column wide enough to read its header next to the header controls', () => {
    // "Intake date" at 150px showed as "Intake d…"
    const w = startingWidth('date', '{}', 150, { name: 'Intake date' })
    expect(w).toBeGreaterThan(150)
    expect(w).toBe(HEADER_CONTROLS_WIDTH + 11 * HEADER_CHAR_WIDTH)
    // A rule adds a clock to the header
    expect(startingWidth('deadline', '{}', 100, { name: 'A very long deadline column name' })).toBe(300)
    // Long names are capped; the header truncates the rest with a tooltip
    expect(startingWidth('text', '{}', 120, { name: 'x'.repeat(80) })).toBe(300)
  })

  it('still gives dates with a rule room for the deadline words', () => {
    expect(startingWidth('date', '{"alert_rule_name":"Yearly"}', 150, { name: 'Due' })).toBe(250)
    expect(startingWidth('deadline', '{}', 150)).toBe(250)
    expect(startingWidth('date', 'not json', 150)).toBe(150)
  })
})

describe('the header estimate (it ran about 10 px short)', () => {
  it('leaves room for everything a header holds besides its name', () => {
    // padding 8 + drag handle 18 + the name's padding 8 + sort arrows 16 + "…" 24 + gaps 6 + border 4
    expect(HEADER_CONTROLS_WIDTH).toBe(84)
    expect(HEADER_RULE_BADGE_WIDTH).toBe(34)
    // A template column with no stored width opens wide enough for a 13-letter name and its controls
    expect(startingWidth('text', undefined, undefined, { name: 'Pickup window' })).toBe(84 + 13 * 9)
    expect(startingWidth('date', JSON.stringify({ alert_rule_name: 'Yearly' }), undefined, { name: 'Next inspection' })).toBe(84 + 34 + 15 * 9)
  })

  it('a column added in the list uses the same estimate', () => {
    expect(HEADER_PADDING).toBe(HEADER_CONTROLS_WIDTH)
    expect(headerFitWidth('Pickup window')).toBe(startingWidth('text', undefined, undefined, { name: 'Pickup window' }))
  })
})
