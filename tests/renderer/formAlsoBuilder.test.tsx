// @vitest-environment jsdom
/** The form builder's "Also update a linked record" setting (linked forms, A1). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const link = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Desk log', to_grid_name: 'Books' }
const columns = [
  { id: 1, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}', position: 0 },
  { id: 2, grid_id: 3, name: 'Covers through', column_type: 'date', config: '{}', position: 1 },
  { id: 8, grid_id: 3, name: 'Book', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}', position: 2 },
]
const bookColumns = [
  { id: 20, grid_id: 4, name: 'Due back', column_type: 'date', config: '{}', position: 0 },
  { id: 21, grid_id: 4, name: 'Fines owed', column_type: 'currency', config: '{}', position: 1 },
  { id: 22, grid_id: 4, name: 'Notes', column_type: 'notes', config: '{}', position: 2 },
  { id: 23, grid_id: 4, name: 'Days late', column_type: 'calculated_days', config: '{}', position: 3 },
  { id: 24, grid_id: 4, name: 'Shelf code', column_type: 'phone', config: '{}', position: 4 },
]
let forms: unknown[] = []
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'grid:get') return { ok: true, data: { columns: args[0] === 4 ? bookColumns : columns, hiddenColumns: [] } }
  if (channel === 'forms:list') return { ok: true, data: forms }
  if (channel === 'forms:save') return { ok: true, data: { id: 10 } }
  if (channel === 'links:types-get-all') return { ok: true, data: [link] }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { FormsDialog } from '../../src/renderer/components/forms/FormsDialog'
import { useLinkStore } from '../../src/renderer/stores/linkStore'
import { HUMAN_SERVICES_VOCAB } from '../../src/shared/vocab'
import { setWords } from './vocabFixture'

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const base = { id: 11, grid_id: 3, name: 'Renew and pay', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '' }
const savedFields = () => (invoke.mock.calls.find(c => c[0] === 'forms:save')![1] as { fields: unknown[] }).fields

async function edit(fields: unknown[]) {
  forms = [{ ...base, fields }]
  render(<FormsDialog gridId={3} gridName="Desk log" onClose={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
  await settle()
}
const pick = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

beforeEach(() => {
  setWords(HUMAN_SERVICES_VOCAB, { 4: { record: { one: 'book', many: 'books', article: 'a' } } })
  invoke.mockClear()
  useLinkStore.setState({ types: [], isLoaded: false })
})

describe('"Also update a linked record" in the form builder', () => {
  it('is offered on a question when the list has a link, named with the other list\'s word, and not on a link question', async () => {
    await edit([{ kind: 'column', columnId: 2 }, { kind: 'column', columnId: 8 }])
    expect(screen.getAllByText('Also update a linked book')).toHaveLength(1)
    expect(screen.getByText('Also update a linked book').closest('details')!.open).toBe(false)
  })

  it('is not offered when the list has no link column', async () => {
    forms = [{ ...base, fields: [{ kind: 'column', columnId: 2 }] }]
    const noLinks = columns.filter(c => c.column_type !== 'link')
    const was = invoke.getMockImplementation()!
    invoke.mockImplementation(async (ch: string, ...a: unknown[]) => ch === 'grid:get' ? { ok: true, data: { columns: noLinks, hiddenColumns: [] } } : was(ch, ...a))
    render(<FormsDialog gridId={3} gridName="Desk log" onClose={vi.fn()} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    await settle()
    expect(screen.queryByText(/Also update a linked/)).toBeNull()
    invoke.mockImplementation(was)
  })

  it('sets it from a link, a column that fits and a way, and saves it on the question', async () => {
    await edit([{ kind: 'column', columnId: 2 }])
    pick(/Link to follow/, '8')
    await settle()
    // A date can go into dates, or be copied into dates and plain text: not into amounts, calculated or phone columns
    const names = () => [...(screen.getByLabelText(/Column to update on Books/) as HTMLSelectElement).options].map(o => o.text)
    expect(names()).toEqual(['Choose a column…', 'Due back', 'Notes'])
    pick(/What to do with this answer/, 'later')
    pick(/Column to update on Books/, '20')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })
    expect(savedFields()).toEqual([{ kind: 'column', columnId: 2, also: { linkColumnId: 8, columnId: 20, how: 'later' } }])
  })

  it('offers only the ways that fit, in plain words', async () => {
    await edit([{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 2 }])
    const [amountLink, dateLink] = screen.getAllByLabelText(/Link to follow/)
    fireEvent.change(amountLink!, { target: { value: '8' } })
    fireEvent.change(dateLink!, { target: { value: '8' } })
    await settle()
    const ways = (i: number) => [...(screen.getAllByLabelText(/What to do with this answer/)[i] as HTMLSelectElement).options].map(o => o.text)
    expect(ways(0)).toEqual(['Choose…', 'Copy this answer there', 'Take this amount off', 'Add this amount on'])
    expect(ways(1)).toEqual(['Choose…', 'Copy this answer there', 'Keep the later date'])
    // Taking an amount off leaves only amount columns
    fireEvent.change(screen.getAllByLabelText(/What to do with this answer/)[0]!, { target: { value: 'subtract' } })
    expect([...(screen.getAllByLabelText(/Column to update on Books/)[0] as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose a column…', 'Fines owed'])
  })

  it('opens by itself on a question that has it, and changes it', async () => {
    await edit([{ kind: 'column', columnId: 2, also: { linkColumnId: 8, columnId: 20, how: 'later' } }])
    expect(screen.getByText('Also update a linked book').closest('details')!.open).toBe(true)
    await settle()
    expect((screen.getByLabelText(/Column to update on Books/) as HTMLSelectElement).value).toBe('20')
    pick(/What to do with this answer/, 'copy')
    pick(/Column to update on Books/, '22')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })
    expect(savedFields()).toEqual([{ kind: 'column', columnId: 2, also: { linkColumnId: 8, columnId: 22, how: 'copy' } }])
  })

  it('clears it with "Remove this setting"', async () => {
    await edit([{ kind: 'column', columnId: 2, also: { linkColumnId: 8, columnId: 20, how: 'later' } }])
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Remove this setting' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })
    expect(savedFields()).toEqual([{ kind: 'column', columnId: 2 }])
    expect('also' in (savedFields()[0] as object)).toBe(false)
  })

  it('"Add this amount on" offers only amount columns, says what it will do, and saves', async () => {
    await edit([{ kind: 'column', columnId: 1 }])
    pick(/Link to follow/, '8')
    await settle()
    pick(/What to do with this answer/, 'add')
    expect([...(screen.getByLabelText(/Column to update on Books/) as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose a column…', 'Fines owed'])
    expect(screen.queryByTestId('form-also-sentence')).toBeNull()
    pick(/Column to update on Books/, '21')
    expect(screen.getByTestId('form-also-sentence').textContent).toBe('Also adds this on to Fines owed on the book, once, when the amount is first entered.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })
    expect(savedFields()).toEqual([{ kind: 'column', columnId: 1, also: { linkColumnId: 8, columnId: 21, how: 'add' } }])
  })

  it('says in a sentence what a finished setting does', async () => {
    await edit([{ kind: 'column', columnId: 2, also: { linkColumnId: 8, columnId: 20, how: 'later' } }])
    await settle()
    expect(screen.getByTestId('form-also-sentence').textContent).toBe('Also moves Due back on the book when this date is later.')
  })

  it('leaves a half-chosen setting off the saved form', async () => {
    await edit([{ kind: 'column', columnId: 2 }])
    pick(/Link to follow/, '8')
    await settle()
    pick(/Column to update on Books/, '20')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })
    expect(savedFields()).toEqual([{ kind: 'column', columnId: 2 }])
  })
})
