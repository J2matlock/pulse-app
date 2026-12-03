// @vitest-environment jsdom
/** A form started from a record's page opens for a NEW record, with that record's links as the preset (A2). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, act } from '@testing-library/react'

const type = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Desk log', to_grid_name: 'Books' }
const columns = [
  { id: 1, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}', position: 0 },
  { id: 8, grid_id: 3, name: 'Book', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}', position: 1 },
]
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'forms:list') return { ok: true, data: [{ id: 70, grid_id: 3, name: 'Take a payment', fields: [{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 8 }] }] }
  if (channel === 'grid:get') return { ok: true, data: { columns, hiddenColumns: [], rows: [] } }
  if (channel === 'links:types-get-all') return { ok: true, data: [type] }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('../../src/renderer/components/forms/FillFormDialog', () => ({
  FillFormDialog: ({ row, preset }: { row?: { row_id: number }; preset?: { links: Record<number, unknown>; back: unknown } }) =>
    <div data-testid="dialog">{row ? `updating ${row.row_id}` : 'new'} {JSON.stringify(preset)}</div>,
}))

import { FormFillHost } from '../../src/renderer/components/forms/FormFillHost'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { useLinkStore } from '../../src/renderer/stores/linkStore'
import { pulseEvents } from '../../src/renderer/events'

beforeEach(() => {
  invoke.mockClear()
  useLinkStore.setState({ types: [], isLoaded: false })
  useGridStore.setState({ activeGridId: 4, columns: [], hiddenColumns: [], rows: [] })
})

describe('FormFillHost with a starting record', () => {
  it('opens a new record with the link back to the starting record filled in', async () => {
    render(<FormFillHost />)
    await act(async () => {
      pulseEvents.emit('form:fill', { formId: 70, gridId: 3, from: { rowId: 11, name: 'Book 12', typeId: 5, direction: 'backward', links: [] } })
      await new Promise(r => setTimeout(r, 0))
    })
    const text = screen.getByTestId('dialog').textContent!
    expect(text.startsWith('new ')).toBe(true)
    expect(JSON.parse(text.slice(4))).toEqual({ links: { 8: [{ rowId: 11, name: 'Book 12' }] }, back: null })
  })
})
