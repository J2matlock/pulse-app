// @vitest-environment jsdom
/** Filling in a form (W08 §4): right inputs, required answers checked, submit, undo. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const change = { rowId: 50, created: true, previous: {}, previousLinks: {}, noteId: 8 }
const defaultInvoke = async (channel: string, ..._args: unknown[]) => {
  if (channel === 'forms:submit') return { ok: true, data: change }
  return { ok: true, data: null }
}
const invoke = vi.fn(defaultInvoke)
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { FillFormDialog } from '../../src/renderer/components/forms/FillFormDialog'
import { useUndoStore } from '../../src/renderer/stores/undoStore'
import { useLinkStore } from '../../src/renderer/stores/linkStore'
import type { Column, GridRow } from '../../src/shared/types'
import type { Form } from '../../src/shared/forms'
import { setWords } from './vocabFixture'

const columns = [
  { id: 1, grid_id: 3, name: 'Name', column_type: 'text', config: '{}' },
  { id: 2, grid_id: 3, name: 'Birth date', column_type: 'date', config: '{}' },
  { id: 3, grid_id: 3, name: 'Status', column_type: 'status', config: JSON.stringify({ options: [{ label: 'New' }, { label: 'Active' }] }) },
  // A checkbox can't be "must be filled in" as a column; a form can still ask for it to be ticked
  { id: 4, grid_id: 3, name: 'Agrees', column_type: 'checkbox', config: '{"required":true}' },
] as Column[]
const form: Form = {
  id: 7, grid_id: 3, name: 'Intake', intro: 'Thanks for coming in.', log_activity_type: 'note', position: 0, created_at: '', updated_at: '',
  fields: [
    { kind: 'section', title: 'About you' },
    { kind: 'column', columnId: 1, required: true },
    { kind: 'column', columnId: 2, width: 'half' },
    { kind: 'column', columnId: 3, width: 'half' },
    { kind: 'column', columnId: 4, required: true },
    { kind: 'note', label: 'What brings you in?' },
  ],
}

beforeEach(() => { setWords(); invoke.mockClear(); invoke.mockImplementation(defaultInvoke); useUndoStore.getState().clear() })

describe('filling in a form', () => {
  it('focuses required and save errors without animated scrolling when motion is reduced', async () => {
    const scroll = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scroll
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    document.documentElement.classList.add('reduce-motion')
    try {
      render(<FillFormDialog form={form} columns={columns} onClose={vi.fn()} />)
      const submit = screen.getByRole('button', { name: /^Add / })
      fireEvent.click(submit)
      expect(document.activeElement).toBe(screen.getByRole('alert'))
      expect(scroll).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' })
      fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } })
      fireEvent.click(screen.getByLabelText(/Agrees/))
      scroll.mockClear()
      submit.focus()
      invoke.mockImplementationOnce(async () => ({ ok: false, data: null, error: 'Could not save.' }))
      await act(async () => { fireEvent.click(submit) })
      expect(document.activeElement).toBe(screen.getByRole('alert'))
      expect(scroll).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' })
      expect(screen.getByDisplayValue('Ada')).toBeTruthy()
    } finally {
      document.documentElement.classList.remove('reduce-motion')
      Element.prototype.scrollIntoView = original
      vi.unstubAllGlobals()
    }
  })

  it('replays an update that cleared a carried value using its original reset', async () => {
    const saved = { ...change, created: false, rowId: 12, carryResetToken: 'reset' }
    invoke.mockImplementation(async channel => channel === 'forms:submit' || channel === 'forms:redo'
      ? { ok: true, data: saved } : { ok: true, data: null })
    const row = { row_id: 12, col_1: 'Sam', col_4: '1' }
    render(<FillFormDialog form={form} columns={columns} row={row as never} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Alex' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    await act(async () => { await useUndoStore.getState().undo() })
    await act(async () => { await useUndoStore.getState().redo() })
    expect(invoke).toHaveBeenCalledWith('forms:redo', saved)
    expect(invoke.mock.calls.filter(c => c[0] === 'forms:submit')).toHaveLength(1)
  })

  it('accepts a required checkbox stored as 1 when updating an existing record', async () => {
    const row = { row_id: 12, col_1: 'Sam', col_4: '1' }
    render(<FillFormDialog form={form} columns={columns} row={row as never} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Agrees/) as HTMLInputElement).checked).toBe(true)
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Alex' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, 12, expect.objectContaining({ 4: '1' }), {}, null)
  })

  it('checks required answers, submits only what was given, and undo removes the record', async () => {
    const onClose = vi.fn()
    render(<FillFormDialog form={form} columns={columns} onClose={onClose} />)
    expect(screen.getByText('Thanks for coming in.')).toBeTruthy()
    expect((screen.getByLabelText(/Birth date/) as HTMLInputElement).type).toBe('date')
    expect([...(screen.getByLabelText(/Status/) as HTMLSelectElement).options].map(o => o.text)).toEqual(['—', 'New', 'Active'])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(screen.getByRole('alert').textContent).toBe('Please fill in: Name, Agrees.')
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(document.activeElement).toBe(screen.getByRole('alert'))
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } })
    fireEvent.click(screen.getByLabelText(/Agrees/))
    fireEvent.change(screen.getByLabelText('What brings you in?'), { target: { value: 'Housing' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 1: 'Ada', 4: 'true' }, { 5: 'Housing' }, null)
    expect(onClose).toHaveBeenCalled()
    await act(async () => { await useUndoStore.getState().undo() })
    expect(invoke).toHaveBeenCalledWith('forms:undo', change)
  })

  it('asks for a Deadline column\'s date with a date box, and sends it like any date', async () => {
    const billed = { id: 9, grid_id: 3, name: 'Billed on', column_type: 'deadline', config: '{"alert_rule_id":4}' } as Column
    const billForm: Form = { ...form, id: 8, name: 'Send the bill', log_activity_type: null, fields: [{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 9 }] }
    render(<FillFormDialog form={billForm} columns={[...columns, billed]} onClose={vi.fn()} />)
    const box = screen.getByLabelText(/Billed on/) as HTMLInputElement
    expect(box.type).toBe('date')
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } })
    fireEvent.change(box, { target: { value: '2026-11-30' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 8, null, { 1: 'Ada', 9: '2026-11-30' }, {}, null)
  })

  it('starts a new record with a column\'s own default, and sends it when the person leaves it', async () => {
    const withDefault = columns.map(c => c.id === 3 ? { ...c, default_value: 'Active' } : c.id === 2 ? { ...c, default_value: '2020-01-01' } : c) as Column[]
    render(<FillFormDialog form={form} columns={withDefault} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Status/) as HTMLSelectElement).value).toBe('Active')
    // A date starts with its own ("Start new … with"), like any other column
    expect((screen.getByLabelText(/Birth date/) as HTMLInputElement).value).toBe('2020-01-01')
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } })
    fireEvent.click(screen.getByLabelText(/Agrees/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 1: 'Ada', 2: '2020-01-01', 3: 'Active', 4: 'true' }, {}, null)
  })

  it('starts blank, and sends nothing, when a default is no longer a good answer for the column', async () => {
    const amount = { id: 6, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}' }
    const count = { id: 7, grid_id: 3, name: 'Visits', column_type: 'number', config: '{}' }
    const kind = { id: 8, grid_id: 3, name: 'Kind', column_type: 'dropdown', config: JSON.stringify({ options: ['Dues', 'Fee'] }) }
    const stale = [
      ...columns.map(c => c.id === 3 ? { ...c, default_value: 'Closed' } : c),   // a status taken off the list since
      { ...amount, default_value: 'about 90' },
      { ...count, default_value: '3 or 4' },
      { ...kind, default_value: 'Deposit' },
    ] as Column[]
    const fields: Form['fields'] = [...form.fields, { kind: 'column', columnId: 6 }, { kind: 'column', columnId: 7 }, { kind: 'column', columnId: 8 }]
    render(<FillFormDialog form={{ ...form, fields }} columns={stale} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Status/) as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText(/Amount/) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(/Visits/) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(/Kind/) as HTMLSelectElement).value).toBe('')
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } })
    fireEvent.click(screen.getByLabelText(/Agrees/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 1: 'Ada', 4: 'true' }, {}, null)
  })

  it('keeps a default that is still good: an option on the list, a number written with $ and commas', async () => {
    const good = [
      ...columns,
      { id: 6, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}', default_value: '$1,200.50' },
      { id: 8, grid_id: 3, name: 'Kind', column_type: 'dropdown', config: JSON.stringify({ options: ['Dues', 'Fee'] }), default_value: 'Fee' },
    ] as Column[]
    const fields: Form['fields'] = [{ kind: 'column', columnId: 6 }, { kind: 'column', columnId: 8 }]
    render(<FillFormDialog form={{ ...form, fields }} columns={good} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Amount/) as HTMLInputElement).value).toBe('$1,200.50')
    expect((screen.getByLabelText(/Kind/) as HTMLSelectElement).value).toBe('Fee')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 6: '$1,200.50', 8: 'Fee' }, {}, null)
  })

  it('does not put a default over a record\'s own value when updating', () => {
    const withDefault = columns.map(c => c.id === 3 ? { ...c, default_value: 'Active' } : c) as Column[]
    const row = { row_id: 9, col_1: 'Ada', col_3: 'New' } as unknown as GridRow
    render(<FillFormDialog form={form} columns={withDefault} row={row} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Status/) as HTMLSelectElement).value).toBe('New')
  })

  it('shows a Tags answer as "a, b", not the stored JSON', () => {
    const tagCols = [...columns, { id: 5, grid_id: 3, name: 'Tags', column_type: 'tag', config: '{}' }] as Column[]
    const tagForm: Form = { ...form, fields: [{ kind: 'column', columnId: 5 }] }
    const row = { row_id: 9, col_5: '["urgent","spanish"]' } as unknown as GridRow
    render(<FillFormDialog form={tagForm} columns={tagCols} row={row} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Tags/) as HTMLInputElement).value).toBe('urgent, spanish')
  })

  it('prefills from the record when updating', () => {
    const row = { row_id: 9, col_1: 'Bo', col_2: '1990-01-02', col_3: 'Active', col_4: 'true' } as unknown as GridRow
    render(<FillFormDialog form={form} columns={columns} row={row} onClose={vi.fn()} />)
    expect((screen.getByLabelText(/Name/) as HTMLInputElement).value).toBe('Bo')
    expect((screen.getByLabelText(/Status/) as HTMLSelectElement).value).toBe('Active')
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })
})

describe('a new linked record typed into a link field', () => {
  const unitType = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Unit', label_backward: 'Payments', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Payments', to_grid_name: 'Units' }
  const linkCols = [{ id: 8, grid_id: 3, name: 'Unit', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}' }] as Column[]
  const linkForm: Form = { ...form, fields: [{ kind: 'column', columnId: 8 }] }
  const linkChange = { linkedToken: 'session', rowId: 60, created: true, previous: {}, previousLinks: {}, noteId: null }
  const unitGrid = { columns: [{ id: 30, grid_id: 4, name: 'Unit', column_type: 'text', is_name_column: 1, config: '{}' }], hiddenColumns: [] }
  const withSubmit = (submit: unknown) => async (channel: string) => {
    if (channel === 'links:search') return { ok: true, data: [] }
    if (channel === 'row:create') return { ok: true, data: 77 }
    if (channel === 'grid:get') return { ok: true, data: unitGrid }
    if (channel === 'forms:submit' || channel === 'forms:redo') return submit
    return { ok: true, data: null }
  }

  beforeEach(() => {
    useLinkStore.setState({ types: [unitType] as never, isLoaded: true })
    invoke.mockImplementation(withSubmit({ ok: true, data: linkChange }))
  })

  async function typeNew(name: string) {
    const box = screen.getByLabelText(/Unit/)
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: name } })
    expect(screen.queryByRole('button', { name: /^New / })).toBeNull()
    await act(async () => { await new Promise(r => setTimeout(r, 200)) })
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`New .*${name}`) }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: `Remove ${name}` }))
  }
  const calls = (channel: string) => invoke.mock.calls.filter(c => c[0] === channel)

  it('keeps the search text after a lookup failure without offering to create a duplicate', async () => {
    invoke.mockImplementation(async () => ({ ok: false, data: null, error: 'Search failed.' }))
    render(<FillFormDialog form={linkForm} columns={linkCols} onClose={vi.fn()} />)
    const search = screen.getByRole('searchbox', { name: 'Unit' })
    act(() => search.focus())
    fireEvent.change(search, { target: { value: 'Unit 12B' } })
    expect(await screen.findByText(/Try typing the name again/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^New / })).toBeNull()
    expect(screen.getByDisplayValue('Unit 12B')).toBe(document.activeElement)
  })

  it('is not made when the form is cancelled', async () => {
    const onClose = vi.fn()
    render(<FillFormDialog form={linkForm} columns={linkCols} onClose={onClose} />)
    await typeNew('Unit 12B')
    expect(screen.getByText('Unit 12B')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalled()
    expect(calls('row:create')).toEqual([])
    expect(calls('cell:update')).toEqual([])
  })

  it('is made on save, linked by its real id, and Undo takes it away with the form', async () => {
    render(<FillFormDialog form={linkForm} columns={linkCols} onClose={vi.fn()} />)
    await typeNew('Unit 12B')
    expect(calls('row:create')).toEqual([])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(calls('row:create')).toEqual([])
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 8: [-1] }, {}, null, [{ tempId: -1, gridId: 4, name: 'Unit 12B' }])
    await act(async () => { await useUndoStore.getState().undo() })
    expect(invoke).toHaveBeenCalledWith('forms:undo', linkChange)
    expect(calls('row:delete')).toEqual([])
    await act(async () => { await useUndoStore.getState().redo() })
    expect(invoke).toHaveBeenCalledWith('forms:redo', linkChange)
    expect(calls('row:restore-deleted')).toEqual([])
  })

  it('keeps the answer on a rejected save without needing cleanup', async () => {
    invoke.mockImplementation(withSubmit({ ok: false, error: 'disk full' }))
    render(<FillFormDialog form={linkForm} columns={linkCols} onClose={vi.fn()} />)
    await typeNew('Unit 12B')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(calls('row:create')).toEqual([])
    expect(calls('row:delete')).toEqual([])
    expect(screen.getByText('Unit 12B')).toBeTruthy()
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})
