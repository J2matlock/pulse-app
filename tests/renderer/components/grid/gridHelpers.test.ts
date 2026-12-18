/** Pasting into one cell (audit G-14, G-15, G-29): dates converted, choices checked, blocks refused. */
import { describe, it, expect, vi } from 'vitest'
import { checkPaste, validateForColumnType, formatCellForClipboard } from '../../../../src/renderer/components/grid/gridHelpers'
import { useAlertStore } from '../../../../src/renderer/stores/alertStore'
import { useSettingsStore } from '../../../../src/renderer/stores/settingsStore'
import type { Column, GridRow, ParsedAlertRule } from '../../../../src/shared/types'
import { setWords } from '../../vocabFixture'
import { GENERIC_VOCAB, HUMAN_SERVICES_VOCAB } from '../../../../src/shared/vocab'

const col = (column_type: string, config = '{}', name = 'Col') => ({ id: 1, grid_id: 1, name, column_type, config, is_visible: 1 } as unknown as Column)

describe('checkPaste', () => {
  it.each(['currency', 'number'])('checks %s grouping before removing the separators', type => {
    expect(checkPaste('$1,200.50', col(type))).toEqual({ value: '1200.50' })
    expect(checkPaste('1 200.50', col(type))).toEqual({ value: '1200.50' })
    expect(checkPaste('1.25e2', col(type))).toEqual({ value: '1.25e2' })
    for (const bad of ['12,50', '1,,23', '1e999', '0x11', '$', '1$5', '1 2']) {
      expect(checkPaste(bad, col(type))).toEqual({ error: expect.stringMatching(/12.50/) })
    }
  })

  it('stores pasted dates as YYYY-MM-DD, and refuses dates without a year', () => {
    expect(checkPaste('10/6/2026', col('date'))).toEqual({ value: '2026-10-06' })
    expect(checkPaste('Feb 19, 2026\n', col('date'))).toEqual({ value: '2026-02-19' })
    expect(checkPaste('March 3', col('date'))).toEqual({ error: expect.stringMatching(/isn't a full date/) })
  })

  it('names the list\'s own records when refusing a spreadsheet block (AUDIT-068)', () => {
    setWords(HUMAN_SERVICES_VOCAB, { 1: { record: { one: 'truck', many: 'trucks', article: 'a' } } })
    try {
      expect(checkPaste('a\tb', col('text'))).toEqual({ error: 'That looks like several cells from a spreadsheet. To bring in many trucks, use Import.' })
    } finally {
      setWords(GENERIC_VOCAB)
    }
  })

  it('refuses a pasted 5-digit number (a zip code) instead of reading it as an Excel serial (Q-033)', () => {
    expect(checkPaste('90210', col('date'))).toEqual({ error: expect.any(String) })
  })

  it('refuses a pasted date with a year outside 1900–2999, as saving would (AUDIT-112)', () => {
    expect(checkPaste('1/1/1850', col('date'))).toEqual({ error: expect.stringMatching(/isn't a full date/) })
    expect(checkPaste('0026-10-11', col('date'))).toEqual({ error: expect.stringMatching(/isn't a full date/) })
    expect(checkPaste('1/1/1900', col('date'))).toEqual({ value: '1900-01-01' })
  })

  it('reads a pasted 06/10/2026 as 6 October with the DD/MM/YYYY date format (AUDIT-117)', () => {
    useSettingsStore.getState().hydrateFromSettings({ date_format: 'eu' })
    try {
      expect(checkPaste('06/10/2026', col('date'))).toEqual({ value: '2026-10-06' })
      expect(checkPaste('2026-06-10', col('date'))).toEqual({ value: '2026-06-10' })
    } finally {
      useSettingsStore.getState().hydrateFromSettings({ date_format: 'us' })
    }
    expect(checkPaste('06/10/2026', col('date'))).toEqual({ value: '2026-06-10' })
  })

  it('a two-digit year pasted into a birth-date column is never in the future', () => {
    const nextYear = String((new Date().getFullYear() + 1) % 100).padStart(2, '0')
    const pasted = checkPaste(`3/15/${nextYear}`, col('date', '{}', 'Date of birth'))
    expect('value' in pasted && Number(pasted.value.slice(0, 4))).toBeLessThanOrEqual(new Date().getFullYear())
    const review = checkPaste(`3/15/${nextYear}`, col('date', '{}', 'Review date'))
    expect('value' in review && Number(review.value.slice(0, 4))).toBe(new Date().getFullYear() + 1)
  })

  it('only takes a status choice that exists, matched by label', () => {
    const status = col('status', JSON.stringify({ options: [{ label: 'Booked', color: '#000' }] }), 'Stage')
    expect(checkPaste('booked', status)).toEqual({ value: 'Booked' })
    expect(checkPaste('Maybe', status)).toEqual({ error: '"Maybe" isn\'t one of the choices in "Stage".' })
  })

  it('refuses deadline and worked-out columns', () => {
    expect(checkPaste('2026-01-01', col('deadline', '{}', 'Review'))).toEqual({ error: expect.stringMatching(/filled in by Pulse/) })
    expect(validateForColumnType('', col('deadline'))).toBeNull()
  })

  it('refuses a block from a spreadsheet, but lets notes keep their lines', () => {
    expect(checkPaste('a\tb\nc\td', col('text'))).toEqual({ error: expect.stringMatching(/use Import/) })
    expect(checkPaste('Ann\nBob', col('text'))).toEqual({ error: expect.stringMatching(/use Import/) })
    expect(checkPaste('Line one\nLine two', col('notes'))).toEqual({ value: 'Line one\nLine two' })
  })

  it('takes one spreadsheet cell with a line break, which arrives quoted (bug sweep S3)', () => {
    expect(checkPaste('"Line one\nLine two"\n', col('notes'))).toEqual({ value: 'Line one\nLine two' })
    expect(checkPaste('"She said ""hi""\nthen left"', col('address'))).toEqual({ value: 'She said "hi"\nthen left' })
    expect(checkPaste('"12 Main St\nApt 4"', col('text'))).toEqual({ value: '12 Main St Apt 4' })
    // Two quoted cells side by side are still a block
    expect(checkPaste('"a\nb"\t"c"', col('notes'))).toEqual({ error: expect.stringMatching(/use Import/) })
    // A plain quoted word keeps its quotes
    expect(checkPaste('"VIP"', col('text'))).toEqual({ value: '"VIP"' })
  })
})

describe('formatCellForClipboard', () => {
  it('copies a Deadline cell as when it is due, not the "last done" date it holds', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 10, 12))
    try {
      const rule = { id: 5, name: 'Yearly', description: null, thresholds: [], interval_days: 365, interval_months: null, end_of_month: 0, kind: 'interval', rule_config: null, rule_condition: null, business_days: 0, is_system: 0, created_at: '' } as unknown as ParsedAlertRule
      useAlertStore.setState({ rules: [rule] })
      const deadline = { ...col('deadline'), id: 3, config: JSON.stringify({ alert_rule_id: 5 }) } as Column
      const row = { row_id: 1, col_3: '2026-03-04' } as unknown as GridRow
      const text = formatCellForClipboard(deadline, '2026-03-04', row)
      expect(text).not.toContain('2026-03-04')
      expect(text).toMatch(/Mar 4, 2027 · in 145 days/)
    } finally { vi.useRealTimers(); useAlertStore.setState({ rules: [] }) }
  })
})
