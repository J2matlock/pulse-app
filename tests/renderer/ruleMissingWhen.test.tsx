// @vitest-environment jsdom
/** The rule editor's "Show as missing only when…": saved beside the missing tick, read back, and shown in the preview. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const invoke = vi.fn(async (channel: string) => channel === 'alert-rule:create' ? { ok: true, data: 11 } : { ok: true, data: [] })
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { AlertRuleEditor } from '../../src/renderer/components/alerts/AlertRuleEditor'
import { draftFromRule, draftToConfig } from '../../src/renderer/components/alerts/ruleDraft'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { IPC } from '../../src/shared/ipc-channels'
import type { Column, GridRow } from '../../src/shared/types'
import { setWords } from './vocabFixture'

const col = (id: number, name: string, type: string, extra: Partial<Column> = {}) => ({ id, grid_id: 1, name, column_type: type, width: 150, position: id, is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: 0, default_value: null, description: null, config: '{}', conditional_format: '[]', created_at: '', ...extra }) as Column
const columns = [col(1, 'Name', 'text', { is_name_column: 1 }), col(3, 'Expires', 'date'),
  col(4, 'Kind', 'dropdown', { config: JSON.stringify({ options: ['Permit', 'Insurance'] }) })]
const rows = [
  { row_id: 8, col_1: 'Truck permit', col_3: null, col_4: 'Insurance' },
  { row_id: 9, col_1: 'Yearly report', col_3: null, col_4: 'Permit' },
] as unknown as GridRow[]

beforeEach(() => {
  setWords()
  vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(new Date(2026, 2, 1, 12))
  useGridStore.setState({ activeGridId: 1, columns, rows, grids: [], deadlineContext: null } as never)
})
afterEach(() => vi.useRealTimers())

describe('Show as missing only when…', () => {
  it('is offered under the missing tick and saved as its own test', async () => {
    render(<AlertRuleEditor columnId={3} onClose={vi.fn()} />)
    expect(screen.queryByLabelText('Show as missing only when…')).toBeNull()
    fireEvent.click(screen.getByLabelText('Also count it as missing while the date is empty'))
    fireEvent.click(screen.getByLabelText('Show as missing only when…'))
    fireEvent.change(screen.getByLabelText('Show as missing only when column'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('Show as missing only when value'), { target: { value: 'Permit' } })
    expect(screen.getByTestId('rule-missing-when').textContent).toMatch(/A blank in that column doesn't count/)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rule' })) })
    const call = invoke.mock.calls.find(c => c[0] === IPC.ALERT_RULE_CREATE)!
    expect(JSON.parse((call[1] as { rule_config: string }).rule_config)).toEqual({
      kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: 4, op: 'is', values: ['Permit'] },
    })
  })

  it('reads a stored test back, the second one too, and asks for what is missing', () => {
    const d = draftFromRule({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: 4, op: 'is', values: ['Permit'], and: { columnId: 5, op: 'gt', number: 2 } } }) })
    expect(d).toMatchObject({ emptyWhenOn: true, emptyWhenColumn: 4, emptyWhenValues: 'Permit', emptyWhen2On: true, emptyWhen2Column: 5, emptyWhen2Op: 'gt', emptyWhen2Number: '2' })
    expect(draftToConfig(d)).toEqual({ ok: true, value: { kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: 4, op: 'is', values: ['Permit'], and: { columnId: 5, op: 'gt', number: 2 } } } })
    expect(draftToConfig({ ...d, emptyWhenColumn: null })).toEqual({ ok: false, error: 'Choose the column for "Show as missing only when…".' })
    // Without the missing tick it isn't kept
    expect(draftToConfig({ ...d, emptyMissing: false })).toEqual({ ok: true, value: null })
  })
})
