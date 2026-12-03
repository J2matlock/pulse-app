// @vitest-environment jsdom
/**
 * A form answer that also updates a linked record (linked forms, A1)
 * and a form started from a record's page for a new linked record (A2), on
 * the window side: the phrase under the question, the links filled in ahead
 * of time, the link back when the form has no field for it, and what reloads.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

// Desk log (list 3) link to Books (list 4) through "Book" and to Members (list 5) through "Borrower"
const bookType = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Desk log', to_grid_name: 'Books' }
const borrowerType = { id: 6, from_grid_id: 3, to_grid_id: 5, label_forward: 'Borrower', label_backward: 'Desk log', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Desk log', to_grid_name: 'Members' }
const bookBorrowerType = { id: 7, from_grid_id: 4, to_grid_id: 5, label_forward: 'Borrower', label_backward: 'Books', cardinality: 'many_to_many', created_at: '', from_grid_name: 'Books', to_grid_name: 'Members' }
const entryColumns = [
  { id: 1, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}', position: 0 },
  { id: 2, grid_id: 3, name: 'Covers through', column_type: 'date', config: '{}', position: 1 },
  { id: 8, grid_id: 3, name: 'Book', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}', position: 2 },
  { id: 9, grid_id: 3, name: 'Borrower', column_type: 'link', config: '{"link_type_id":6,"direction":"forward"}', position: 3 },
]
const bookColumns = [{ id: 20, grid_id: 4, name: 'Due back', column_type: 'date', config: '{}', position: 0 }, { id: 21, grid_id: 4, name: 'Balance', column_type: 'currency', config: '{}', position: 1 }]

const change = { rowId: 50, created: true, previous: {}, previousLinks: {}, noteId: null, carried: [{ rowId: 11, columnId: 20, previous: null, next: '2026-12-31' }] }
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'forms:submit') return { ok: true, data: change }
  if (channel === 'forms:redo') return { ok: true, data: true }
  if (channel === 'links:types-get-all') return { ok: true, data: [bookType, borrowerType, bookBorrowerType] }
  if (channel === 'grid:get') return { ok: true, data: { columns: bookColumns, hiddenColumns: [] } }
  if (channel === 'links:add') return { ok: true, data: { added: { typeId: 5, fromRowId: 50, toRowId: 11 }, removed: [], sysLogIds: [], rowIds: [50, 11] } }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { FillFormDialog } from '../../src/renderer/components/forms/FillFormDialog'
import { useUndoStore } from '../../src/renderer/stores/undoStore'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { useLinkStore } from '../../src/renderer/stores/linkStore'
import { pulseEvents } from '../../src/renderer/events'
import { buildFormPreset, type FormFrom } from '../../src/renderer/utils/formPreset'
import { HUMAN_SERVICES_VOCAB } from '../../src/shared/vocab'
import type { Column, GridRow } from '../../src/shared/types'
import type { Form } from '../../src/shared/forms'
import type { LinkType } from '../../src/shared/links'
import { setWords } from './vocabFixture'

const cols = entryColumns as unknown as Column[]
const types = [bookType, borrowerType, bookBorrowerType] as LinkType[]
const form = (fields: Form['fields']): Form => ({ id: 7, grid_id: 3, name: 'Renew and pay', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '', fields })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  setWords(HUMAN_SERVICES_VOCAB, { 4: { record: { one: 'book', many: 'books', article: 'a' } } })
  invoke.mockClear()
  useUndoStore.getState().clear()
  useLinkStore.setState({ types: [], isLoaded: false })
  useGridStore.setState({ activeGridId: null, rows: [], loadGrid: vi.fn(async () => {}), refreshRows: vi.fn(async () => {}), refreshLinkValues: vi.fn(async () => {}) })
})

describe('a question that also updates a linked record', () => {
  const also = form([{ kind: 'column', columnId: 2, also: { linkColumnId: 8, columnId: 20, how: 'later' } }, { kind: 'column', columnId: 1 }])

  it('says what will happen, with the other list\'s column and word, under the question only', async () => {
    render(<FillFormDialog form={also} columns={cols} onClose={vi.fn()} />)
    await settle()
    expect(screen.getByText('Also moves Due back on the book when this date is later')).toBeTruthy()
    expect(screen.getAllByText(/^Also /)).toHaveLength(1)
  })

  it('says in a sentence that an amount will be added on', async () => {
    render(<FillFormDialog form={form([{ kind: 'column', columnId: 1, also: { linkColumnId: 8, columnId: 21, how: 'add' } }])} columns={cols} onClose={vi.fn()} />)
    await settle()
    expect(screen.getByText('Also adds this on to Balance on the book')).toBeTruthy()
  })

  it('reloads the open list when an answer was passed on to a record in it, and says so to the page', async () => {
    const refreshRows = vi.fn(async () => {})
    useGridStore.setState({ activeGridId: 4, rows: [{ row_id: 11 } as unknown as GridRow], refreshRows })
    const saved = vi.fn()
    const off = pulseEvents.on('form:saved', saved)
    render(<FillFormDialog form={also} columns={cols} onClose={vi.fn()} />)
    await settle()
    fireEvent.change(screen.getByLabelText(/Covers through/), { target: { value: '2026-12-31' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(refreshRows).toHaveBeenCalledTimes(1)
    expect(saved).toHaveBeenCalledWith({ rowIds: [50, 11] })
    // Undo reads the page again too
    await act(async () => { await useUndoStore.getState().undo() })
    expect(invoke).toHaveBeenCalledWith('forms:undo', change)
    expect(refreshRows).toHaveBeenCalledTimes(2)
    off()
  })

  it('reloads the form\'s own list when it is the open one', async () => {
    const loadGrid = vi.fn(async () => {})
    useGridStore.setState({ activeGridId: 3, loadGrid })
    render(<FillFormDialog form={also} columns={cols} onClose={vi.fn()} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(loadGrid).toHaveBeenCalledWith(3)
  })
})

describe('a form started from a record\'s page', () => {
  const from = (links: FormFrom['links'] = []): FormFrom => ({ rowId: 11, name: 'Book 12', typeId: 5, direction: 'backward', links })
  const borrower = { rowId: 31, name: 'Ada Lovelace' }
  /** The book's Borrower block (Books → Members), as the Linked section hands it over */
  const members = (records: FormFrom['links'][number]['records']): FormFrom['links'][number] => ({ typeId: 7, direction: 'forward', otherGridId: 5, records })
  const full = form([{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 8 }, { kind: 'column', columnId: 9 }])

  it('fills the link back and the other one the record already has', () => {
    const p = buildFormPreset(full, cols, from([members([borrower])]), types)
    expect(p.links[8]).toEqual([{ rowId: 11, name: 'Book 12' }])
    expect(p.links[9]).toEqual([borrower])
    expect(p.back).toBeNull()
  })

  it('leaves a one-only link empty when the record has two to choose from', () => {
    const p = buildFormPreset(full, cols, from([members([borrower, { rowId: 32, name: 'Bo' }])]), types)
    expect(p.links[8]).toEqual([{ rowId: 11, name: 'Book 12' }])
    expect(p.links[9]).toBeUndefined()
  })

  it('keeps every record when the link takes many', () => {
    const many = [{ ...borrowerType, cardinality: 'many_to_many' }] as LinkType[]
    const p = buildFormPreset(form([{ kind: 'column', columnId: 9 }]), cols, from([members([borrower, { rowId: 32, name: 'Bo' }])]), [bookType, ...many])
    expect(p.links[9]).toHaveLength(2)
  })

  it('asks for the link back after saving when the form has no field for it', () => {
    const p = buildFormPreset(form([{ kind: 'column', columnId: 1 }]), cols, from(), types)
    expect(p.links).toEqual({})
    expect(p.back).toEqual({ typeId: 5, direction: 'backward', rowId: 11, name: 'Book 12' })
  })

  it('shows the filled-in links as ordinary answers, and sends them when saved', async () => {
    const preset = buildFormPreset(full, cols, from([members([borrower])]), types)
    const onClose = vi.fn()
    render(<FillFormDialog form={full} columns={cols} preset={preset} onClose={onClose} />)
    expect(screen.getByText('Book 12')).toBeTruthy()
    expect(screen.getByText('Ada Lovelace')).toBeTruthy()
    // Nothing was typed, so closing does not ask to discard
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalledWith('forms:submit', expect.anything(), expect.anything(), expect.anything(), expect.anything())
  })

  it('submits the preset links, and does not link again when the form had a field for it', async () => {
    const preset = buildFormPreset(full, cols, from([members([borrower])]), types)
    render(<FillFormDialog form={full} columns={cols} preset={preset} onClose={vi.fn()} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 8: [11], 9: [31] }, {}, null)
    expect(invoke).not.toHaveBeenCalledWith('links:add', expect.anything(), expect.anything(), expect.anything())
  })

  it('links the new record to the starting one in the same save when the form has no field for it; undo and redo are the form\'s own', async () => {
    const small = form([{ kind: 'column', columnId: 1, also: { linkColumnId: 8, columnId: 20, how: 'subtract' } }])
    const preset = buildFormPreset(small, cols, from(), types)
    render(<FillFormDialog form={small} columns={cols} preset={preset} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '90' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Add / })) })
    // The link back travels with the answers (without the name), so main makes it before passing answers on
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, null, { 1: '90' }, {}, { typeId: 5, direction: 'backward', rowId: 11 })
    await act(async () => { await useUndoStore.getState().undo() })
    await act(async () => { await useUndoStore.getState().redo() })
    await act(async () => { await useUndoStore.getState().undo() })
    expect(invoke.mock.calls.filter(c => c[0] === 'forms:undo')).toHaveLength(2)
    expect(invoke.mock.calls.filter(c => c[0] === 'forms:redo')).toHaveLength(1)
    // No separate link calls, so no "linked" / "unlinked" notes pile up with each undo and redo
    expect(invoke.mock.calls.filter(c => String(c[0]).startsWith('links:') && c[0] !== 'links:types-get-all')).toEqual([])
  })

  it('an update never sends a link back', async () => {
    const preset = buildFormPreset(form([{ kind: 'column', columnId: 1 }]), cols, from(), types)
    const row = { row_id: 50, col_1: '20' } as unknown as GridRow
    render(<FillFormDialog form={form([{ kind: 'column', columnId: 1 }])} columns={cols} row={row} preset={preset} onClose={vi.fn()} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(invoke).toHaveBeenCalledWith('forms:submit', 7, 50, { 1: '20' }, {}, null)
  })
})

describe('which links a form started from a record fills in', () => {
  // People (list 9) linked to people through "Parent" (type 30: forward = the parent, backward = their children),
  // and to Cities (list 10) through "Lives in" (31) and "Works in" (32)
  const parent = { id: 30, from_grid_id: 9, to_grid_id: 9, label_forward: 'Parent', label_backward: 'Children', cardinality: 'many_to_many', created_at: '', from_grid_name: 'People', to_grid_name: 'People' }
  const livesIn = { id: 31, from_grid_id: 9, to_grid_id: 10, label_forward: 'Lives in', label_backward: 'Residents', cardinality: 'many_to_many', created_at: '', from_grid_name: 'People', to_grid_name: 'Cities' }
  const worksIn = { id: 32, from_grid_id: 9, to_grid_id: 10, label_forward: 'Works in', label_backward: 'Workers', cardinality: 'many_to_one', created_at: '', from_grid_name: 'People', to_grid_name: 'Cities' }
  const peopleTypes = [parent, livesIn, worksIn] as LinkType[]
  const people = [
    { id: 40, grid_id: 9, name: 'Parent', column_type: 'link', config: '{"link_type_id":30,"direction":"forward"}', position: 0 },
    { id: 41, grid_id: 9, name: 'Children', column_type: 'link', config: '{"link_type_id":30,"direction":"backward"}', position: 1 },
    { id: 42, grid_id: 9, name: 'Lives in', column_type: 'link', config: '{"link_type_id":31,"direction":"forward"}', position: 2 },
  ] as unknown as Column[]
  const peopleForm = form([{ kind: 'column', columnId: 40 }, { kind: 'column', columnId: 41 }, { kind: 'column', columnId: 42 }])
  const kid = { rowId: 61, name: 'Kid' }
  const grandma = { rowId: 62, name: 'Grandma' }
  const springfield = { rowId: 70, name: 'Springfield' }
  const shelbyville = { rowId: 71, name: 'Shelbyville' }

  it('a list linked to itself: a new child of Homer gets Homer as parent, not Homer\'s own parent or children', () => {
    // Started from Homer's "Children" block (seen from Homer: backward)
    const homer: FormFrom = { rowId: 60, name: 'Homer', typeId: 30, direction: 'backward', links: [
      { typeId: 30, direction: 'forward', otherGridId: 9, records: [grandma] },
      { typeId: 30, direction: 'backward', otherGridId: 9, records: [kid] },
    ] }
    const p = buildFormPreset(peopleForm, people, homer, peopleTypes)
    expect(p.links[40]).toEqual([{ rowId: 60, name: 'Homer' }])
    expect(p.links[41]).toBeUndefined()
    expect(p.back).toBeNull()
  })

  it('two kinds of link into the same list are not merged, and neither is guessed', () => {
    const homer: FormFrom = { rowId: 60, name: 'Homer', typeId: 30, direction: 'backward', links: [
      { typeId: 31, direction: 'forward', otherGridId: 10, records: [springfield] },
      { typeId: 32, direction: 'forward', otherGridId: 10, records: [shelbyville] },
    ] }
    const p = buildFormPreset(peopleForm, people, homer, peopleTypes)
    expect(p.links[42]).toBeUndefined()
  })

  it('one kind of link into that list is filled in', () => {
    const homer: FormFrom = { rowId: 60, name: 'Homer', typeId: 30, direction: 'backward', links: [
      { typeId: 31, direction: 'forward', otherGridId: 10, records: [springfield] },
    ] }
    expect(buildFormPreset(peopleForm, people, homer, peopleTypes).links[42]).toEqual([springfield])
  })
})
