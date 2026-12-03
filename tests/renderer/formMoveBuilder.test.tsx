// @vitest-environment jsdom
/** The form builder's "Also move a linked record" setting, and what the fill dialog says about it (app features 2026-11, feature 2). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const unitLink = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Unit', label_backward: 'Payments', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Payments', to_grid_name: 'Units' }
const plainLink = { id: 6, from_grid_id: 3, to_grid_id: 5, label_forward: 'Renter', label_backward: 'Payments', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Payments', to_grid_name: 'Renters' }
const columns = [
  { id: 1, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}', position: 0 },
  { id: 8, grid_id: 3, name: 'Unit', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}', position: 1 },
  { id: 9, grid_id: 3, name: 'Renter', column_type: 'link', config: '{"link_type_id":6,"direction":"forward"}', position: 2 },
]
const stageConfig = { options: [{ label: 'Free' }, { label: 'Held' }, { label: 'Rented' }], stage: { options: [{ value: 'Free' }, { value: 'Held' }, { value: 'Rented' }] } }
const unitColumns = [{ id: 20, grid_id: 4, name: 'Status', column_type: 'status', config: JSON.stringify(stageConfig), position: 0 }]
const renterColumns = [{ id: 30, grid_id: 5, name: 'Name', column_type: 'text', config: '{}', position: 0 }]
let forms: unknown[] = []
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'grid:get') return { ok: true, data: { columns: args[0] === 4 ? unitColumns : args[0] === 5 ? renterColumns : columns, hiddenColumns: [] } }
  if (channel === 'forms:list') return { ok: true, data: forms }
  if (channel === 'forms:save') return { ok: true, data: { id: 10 } }
  if (channel === 'links:types-get-all') return { ok: true, data: [unitLink, plainLink] }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { FormsDialog } from '../../src/renderer/components/forms/FormsDialog'
import { FillFormDialog } from '../../src/renderer/components/forms/FillFormDialog'
import { useLinkStore } from '../../src/renderer/stores/linkStore'
import { HUMAN_SERVICES_VOCAB } from '../../src/shared/vocab'
import type { Column, GridRow } from '../../src/shared/types'
import type { Form } from '../../src/shared/forms'
import { setWords } from './vocabFixture'

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const base = { id: 11, grid_id: 3, name: 'Take a payment', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '' }
const saved = () => invoke.mock.calls.find(c => c[0] === 'forms:save')![1] as { moves?: unknown[] }

async function edit(extra: Record<string, unknown> = {}) {
  forms = [{ ...base, fields: [{ kind: 'column', columnId: 1 }], ...extra }]
  render(<FormsDialog gridId={3} gridName="Payments" onClose={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
  await settle()
  await settle()
}
const pick = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })

beforeEach(() => {
  setWords(HUMAN_SERVICES_VOCAB, { 3: { record: { one: 'payment', many: 'payments', article: 'a' } }, 4: { record: { one: 'unit', many: 'units', article: 'a' } } })
  invoke.mockClear()
  useLinkStore.setState({ types: [], isLoaded: false })
})

describe('"Also move a linked record" in the form builder', () => {
  it('offers only links whose other list has stages, then the stages, and saves the move', async () => {
    await edit()
    const details = screen.getByText(/^Also move a linked/).closest('details')!
    expect(details.open).toBe(false)
    expect([...(screen.getByLabelText('Link to follow for the move') as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose a link…', 'Unit'])
    pick('Link to follow for the move', '8')
    expect([...(screen.getByLabelText('Also move the linked unit to') as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose a stage…', 'Free', 'Held', 'Rented'])
    pick('Also move the linked unit to', 'Rented')
    fireEvent.click(screen.getByLabelText('Held'))
    // A new move also happens the first time the form is saved on a payment already there
    expect(screen.getByTestId('form-move-sentence').textContent).toMatch(/^Also moves the linked unit to Rented when it is now in Held, as if it were dragged there on the board.*when the form adds a payment, or the first time it is saved on one\.$/)
    pick('When to do it', 'add')
    expect(screen.getByTestId('form-move-sentence').textContent).toMatch(/only when the form adds a payment, never when it changes one already saved\.$/)
    await save()
    expect(saved().moves).toEqual([{ linkColumnId: 8, stage: 'Rented', onlyFrom: ['Held'] }])
  })

  it('opens by itself on a form that has it, and "Remove this setting" clears it', async () => {
    await edit({ moves: [{ linkColumnId: 8, stage: 'Held' }] })
    expect(screen.getByText(/^Also move a linked/).closest('details')!.open).toBe(true)
    expect((screen.getByLabelText('Also move the linked unit to') as HTMLSelectElement).value).toBe('Held')
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove this setting' }).at(-1)!)
    await save()
    expect(saved().moves).toBeUndefined()
  })

  it('a form with no move saves none, and a half-chosen one is left off', async () => {
    await edit()
    pick('Link to follow for the move', '8')
    await save()
    expect(saved().moves).toBeUndefined()
  })
})

describe('the fill dialog', () => {
  const form = { ...base, fields: [{ kind: 'column', columnId: 1 }], moves: [{ linkColumnId: 8, stage: 'Rented', onlyFrom: ['Free'] }] } as Form
  it('says what adding will do to the linked record', async () => {
    render(<FillFormDialog form={form} columns={columns as unknown as Column[]} onClose={vi.fn()} />)
    await settle()
    expect(screen.getByTestId('form-move-text').textContent).toBe('Also moves the linked unit to Rented when it is now in Free.')
  })
  it('says nothing about it when changing a saved record', async () => {
    render(<FillFormDialog form={form} columns={columns as unknown as Column[]} row={{ row_id: 1 } as GridRow} onClose={vi.fn()} />)
    await settle()
    expect(screen.queryByTestId('form-move-text')).toBeNull()
  })
})
