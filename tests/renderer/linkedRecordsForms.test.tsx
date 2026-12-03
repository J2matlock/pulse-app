// @vitest-environment jsdom
/** "New" on a record's Linked section also offers the other list's forms (linked forms, A2). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

// Books (4) hold Desk log (3, many-to-one) and Members (5, many-to-many)
const deskType = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Desk log', to_grid_name: 'Books' }
const bookBorrower = { id: 7, from_grid_id: 4, to_grid_id: 5, label_forward: 'Borrower', label_backward: 'Books', cardinality: 'many_to_many', created_at: '', from_grid_name: 'Books', to_grid_name: 'Members' }
let members = [{ row_id: 31, grid_id: 5, display_name: 'Ada Lovelace', is_active: 1 }]
let forms: unknown[] = [{ id: 70, grid_id: 3, name: 'Renew and pay', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '', fields: [{ kind: 'column', columnId: 8 }, { kind: 'column', columnId: 9 }] }]
const blocks = () => [
  { type: deskType, direction: 'backward', label: 'Desk log', other_grid_id: 3, other_grid_name: 'Desk log', single: false, records: [] },
  { type: bookBorrower, direction: 'forward', label: 'Borrower', other_grid_id: 5, other_grid_name: 'Members', single: false, records: members },
]
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'links:get') return { ok: true, data: blocks() }
  if (channel === 'forms:list') return { ok: true, data: args[0] === 3 ? forms : [] }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { LinkedRecords } from '../../src/renderer/components/profile/LinkedRecords'
import { useFormStore } from '../../src/renderer/stores/formStore'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { pulseEvents } from '../../src/renderer/events'
import { setWords, setFeatures, EXISTING_FEATURES } from './vocabFixture'

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
async function show() {
  render(<MemoryRouter><LinkedRecords rowId={11} name="Book 12" /></MemoryRouter>)
  await settle()
}
const openNew = (block: string) => fireEvent.click(within(screen.getByRole('region', { name: block })).getByRole('button', { name: /New/ }))

beforeEach(() => {
  setWords(undefined, {}, { ...EXISTING_FEATURES, forms: true })
  invoke.mockClear()
  forms = [{ id: 70, grid_id: 3, name: 'Renew and pay', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '', fields: [{ kind: 'column', columnId: 8 }] }]
  members = [{ row_id: 31, grid_id: 5, display_name: 'Ada Lovelace', is_active: 1 }]
  useFormStore.setState({ byGrid: {} })
  // The open list's rows aren't loaded when a page is reached from the dashboard or a link: the name comes from the page
  useGridStore.setState({ rows: [] })
})

describe('New on a record\'s Linked section, with forms', () => {
  it('offers the other list\'s forms next to the name box, one button each', async () => {
    await show()
    openNew('Desk log')
    const group = screen.getByRole('group', { name: 'Use a form for a new one in Desk log' })
    expect(within(group).getByText('Or use a form:')).toBeTruthy()
    expect(within(group).getByRole('button', { name: 'Renew and pay' })).toBeTruthy()
    // A list with no forms shows no such row
    fireEvent.click(within(screen.getByRole('region', { name: 'Desk log' })).getByRole('button', { name: /New/ }))
    openNew('Borrower')
    expect(screen.queryByText('Or use a form:')).toBeNull()
  })

  it('opens the form for a new record on the other list, handing over this record and what it is linked to', async () => {
    const seen = vi.fn()
    const off = pulseEvents.on('form:fill', seen)
    await show()
    openNew('Desk log')
    fireEvent.click(screen.getByRole('button', { name: 'Renew and pay' }))
    expect(seen).toHaveBeenCalledTimes(1)
    const detail = seen.mock.calls[0]![0] as { formId: number; gridId: number; rowId?: number; from: { rowId: number; name: string; typeId: number; direction: string; links: Array<{ typeId: number; direction: string; otherGridId: number; records: unknown[] }> } }
    expect(detail).toMatchObject({ formId: 70, gridId: 3, from: { rowId: 11, name: 'Book 12', typeId: 5, direction: 'backward' } })
    expect(detail.rowId).toBeUndefined()
    expect(detail.from.links).toEqual([
      { typeId: 5, direction: 'backward', otherGridId: 3, records: [] },
      { typeId: 7, direction: 'forward', otherGridId: 5, records: [{ rowId: 31, name: 'Ada Lovelace' }] },
    ])
    off()
  })

  it('does not offer forms when the Forms feature is off', async () => {
    setFeatures({ ...EXISTING_FEATURES, forms: false })
    await show()
    openNew('Desk log')
    expect(screen.queryByText('Or use a form:')).toBeNull()
  })

  it('puts the New row away once a form started from it is saved', async () => {
    await show()
    openNew('Desk log')
    expect(screen.getByText('Or use a form:')).toBeTruthy()
    await act(async () => { pulseEvents.emit('form:saved', { rowIds: [50] }); await new Promise(r => setTimeout(r, 0)) })
    expect(screen.queryByText('Or use a form:')).toBeNull()
  })

  it('reads the blocks again after a form is saved', async () => {
    await show()
    invoke.mockClear()
    await act(async () => { pulseEvents.emit('form:saved', { rowIds: [50] }); await new Promise(r => setTimeout(r, 0)) })
    expect(invoke).toHaveBeenCalledWith('links:get', 11)
  })
})
