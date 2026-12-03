// @vitest-environment jsdom
/** The rule editor: "how often" from a number column on each record (app features 2026-11, feature 3). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const invoke = vi.fn(async (channel: string) => channel === 'alert-rule:create' ? { ok: true, data: 11 } : { ok: true, data: [] })
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { AlertRuleEditor } from '../../src/renderer/components/alerts/AlertRuleEditor'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { useAlertStore } from '../../src/renderer/stores/alertStore'
import { IPC } from '../../src/shared/ipc-channels'
import { draftFromRule, draftToConfig } from '../../src/renderer/components/alerts/ruleDraft'
import { rowInterval } from '../../src/renderer/utils/deadlineCalc'
import type { Column, GridRow, ParsedAlertRule } from '../../src/shared/types'
import { setWords } from './vocabFixture'

const col = (id: number, name: string, type: string, extra: Partial<Column> = {}) => ({ id, grid_id: 1, name, column_type: type, width: 150, position: id, is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: 0, default_value: null, description: null, config: '{}', conditional_format: '[]', created_at: '', ...extra }) as Column
const columns = [col(1, 'Name', 'text', { is_name_column: 1 }), col(2, 'Pumped', 'date'), col(3, 'Pump every', 'number')]
const rows = [
  { row_id: 8, col_1: 'Hill farm', col_2: '2026-01-10', col_3: '5' },
  { row_id: 9, col_1: 'Low road', col_2: '2026-01-10', col_3: null },
] as unknown as GridRow[]

beforeEach(() => {
  setWords()
  invoke.mockClear()
  vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(new Date(2026, 2, 1, 12))
  useGridStore.setState({ activeGridId: 1, columns, rows, grids: [], deadlineContext: null } as never)
})
afterEach(() => vi.useRealTimers())

const preview = () => screen.getByTestId('rule-preview').textContent

describe('"Each record can say how often"', () => {
  it('reads the number from the chosen column, in the chosen unit, previews a real record, and saves', async () => {
    render(<AlertRuleEditor columnId={2} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '1 year after' }))
    fireEvent.click(screen.getByLabelText(/can say how often, in a number column/))
    expect(preview()).toBe('Choose the number column that says how often.')
    expect([...(screen.getByLabelText('How often comes from') as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose the number…', 'Pump every'])
    fireEvent.change(screen.getByLabelText('How often comes from'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('How often is counted in'), { target: { value: 'years' } })
    // The first record with data: 5 years after its date
    expect(preview()).toBe('For Hill farm: Due Jan 10, 2031 (every 5 years, from Jan 10, 2026)')
    expect(screen.getByTestId('rule-every-column').textContent).toMatch(/Where Pump every is blank, zero or not a number, the choice above is used \(every year\)\./)
    // The other record has none: the rule's own year
    fireEvent.change(screen.getByLabelText(/^Preview /), { target: { value: '9' } })
    expect(preview()).toBe('For Low road: Due Jan 10, 2027 (every year, from Jan 10, 2026)')
    // Named after what it does
    expect((screen.getByLabelText('Rule name') as HTMLInputElement).placeholder).toBe('Every Pump every years (1 when blank)')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rule' })) })
    const call = invoke.mock.calls.find(c => c[0] === IPC.ALERT_RULE_CREATE)!
    expect(call[1]).toMatchObject({ kind: 'interval', interval_months: 12, rule_config: JSON.stringify({ kind: 'interval', everyColumnId: 3, unit: 'years' }) })
  })

  it('needs the rule\'s own interval for records where the column is blank', async () => {
    render(<AlertRuleEditor columnId={2} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Date is the deadline' }))
    fireEvent.click(screen.getByLabelText(/can say how often, in a number column/))
    fireEvent.change(screen.getByLabelText('How often comes from'), { target: { value: '3' } })
    expect(preview()).toBe('Choose how often it is due when that column is blank.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rule' })) })
    expect(invoke.mock.calls.some(c => c[0] === IPC.ALERT_RULE_CREATE)).toBe(false)
  })

  it('a saved rule opens with it set, and the draft round-trips', () => {
    const stored = { kind: 'interval' as const, rule_config: JSON.stringify({ kind: 'interval', everyColumnId: 3, unit: 'weeks' }) }
    const d = draftFromRule(stored)
    expect(d).toMatchObject({ kind: 'interval', ivFromColumn: true, ivColumn: 3, ivUnit: 'weeks' })
    expect(draftToConfig(d)).toEqual({ ok: true, value: { kind: 'interval', everyColumnId: 3, unit: 'weeks' } })
    expect(draftToConfig({ ...d, ivFromColumn: false })).toEqual({ ok: true, value: null })
    const rule = { id: 4, name: 'Shoeing', description: null, is_system: 0, thresholds: [], created_at: '', interval_days: 42, interval_months: null, end_of_month: 0, ...stored, rule_condition: null, business_days: 0 } as ParsedAlertRule
    useAlertStore.setState({ rules: [rule] } as never)
    render(<AlertRuleEditor rule={rule} columnId={2} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/can say how often, in a number column/) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('How often is counted in') as HTMLSelectElement).value).toBe('weeks')
    // The profile's next-due words use the record's own interval
    expect(rowInterval(rule, { col_3: '8' })).toEqual({ days: 56, months: 0, endOfMonth: false })
    expect(rowInterval(rule, { col_3: '' })).toEqual({ days: 42, months: 0, endOfMonth: false })
  })

  it('a calculation, or a summary that counts or adds up, can say how often; a summary date can\'t', () => {
    const summary = (show: string) => JSON.stringify({ summary: { link_type_id: 1, direction: 'backward', show, ...(show === 'count' ? {} : { column_id: 99 }) } })
    useGridStore.setState({ columns: [...columns,
      col(4, 'Visits left', 'formula', { config: JSON.stringify({ formula: { expr: '[#3] - 1', result: 'number', decimals: 0 } }) }),
      col(5, 'Open jobs', 'summary', { config: summary('count') }),
      col(6, 'Earliest expiry', 'summary', { config: summary('earliest') }),
    ] } as never)
    render(<AlertRuleEditor columnId={2} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '1 year after' }))
    fireEvent.click(screen.getByLabelText(/can say how often, in a number column/))
    expect([...(screen.getByLabelText('How often comes from') as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose the number…', 'Pump every', 'Visits left', 'Open jobs'])
    // The preview reads the worked-out value the list has for the record
    useGridStore.setState({ rows: [{ row_id: 8, col_1: 'Hill farm', col_2: '2026-01-10', col_3: '5', col_4: '4' }] as unknown as GridRow[] } as never)
    fireEvent.change(screen.getByLabelText('How often comes from'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('How often is counted in'), { target: { value: 'years' } })
    expect(preview()).toBe('For Hill farm: Due Jan 10, 2030 (every 4 years, from Jan 10, 2026)')
  })
})
