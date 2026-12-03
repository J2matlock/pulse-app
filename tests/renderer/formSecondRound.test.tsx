// @vitest-environment jsdom
/**
 * The form builder's second-round settings (move this record, when to move, "only when", update
 * this record, another place for an answer, start from a linked record, fix or limit a dropdown,
 * empty columns on a linked record) and what the fill dialog does with them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const bikeLink = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Bike', label_backward: 'Trips', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Trips', to_grid_name: 'Bikes' }
const riderLink = { id: 9, from_grid_id: 4, to_grid_id: 5, label_forward: 'Rider', label_backward: 'Bikes', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Bikes', to_grid_name: 'Riders' }
const stage = (names: string[]) => JSON.stringify({ options: names.map(label => ({ label })), stage: { options: names.map(value => ({ value })) } })
const columns = [
  { id: 1, grid_id: 3, name: 'Amount', column_type: 'currency', config: '{}', position: 0 },
  { id: 2, grid_id: 3, name: 'Kind', column_type: 'dropdown', config: JSON.stringify({ options: ['Rental', 'Deposit', 'Repair fee'] }), position: 1 },
  { id: 3, grid_id: 3, name: 'Condition', column_type: 'dropdown', config: JSON.stringify({ options: ['Good', 'Damaged'] }), position: 2 },
  { id: 7, grid_id: 3, name: 'Status', column_type: 'status', config: stage(['Open', 'Closed']), position: 3 },
  { id: 8, grid_id: 3, name: 'Bike', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}', position: 4 },
  { id: 9, grid_id: 3, name: 'Paid', column_type: 'currency', config: '{}', position: 5 },
]
const bikeColumns = [
  { id: 20, grid_id: 4, name: 'Status', column_type: 'status', config: stage(['Docked', 'Needs a check']), position: 0 },
  { id: 21, grid_id: 4, name: 'Odometer', column_type: 'number', config: '{}', position: 1 },
  { id: 22, grid_id: 4, name: 'Rate with tax', column_type: 'formula', config: JSON.stringify({ formula: { expr: null, result: 'currency', decimals: 2 } }), position: 2 },
  { id: 23, grid_id: 4, name: 'Rider', column_type: 'link', config: '{"link_type_id":9,"direction":"forward"}', position: 3 },
  { id: 24, grid_id: 4, name: 'Checked out on', column_type: 'date', config: '{}', position: 4 },
  { id: 25, grid_id: 4, name: 'Trips', column_type: 'link', config: '{"link_type_id":5,"direction":"backward"}', position: 5 },
]
let forms: unknown[] = []
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'grid:get') return { ok: true, data: { columns: args[0] === 4 ? bikeColumns : columns, hiddenColumns: [] } }
  if (channel === 'forms:list') return { ok: true, data: forms }
  if (channel === 'forms:save') return { ok: true, data: { id: 10 } }
  if (channel === 'links:types-get-all') return { ok: true, data: [bikeLink, riderLink] }
  if (channel === 'forms:start-values') return { ok: true, data: { 1: '11' } }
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
const base = { id: 11, grid_id: 3, name: 'Return a bike', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '' }
const saved = () => invoke.mock.calls.find(c => c[0] === 'forms:save')![1] as { fields: unknown[]; moves?: unknown[]; clears?: unknown[] }
const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })
const details = (label: RegExp) => screen.getAllByText(label)[0]!.closest('details')! as HTMLElement
const pickIn = (el: HTMLElement, label: RegExp | string, value: string) => fireEvent.change(within(el).getByLabelText(label), { target: { value } })

async function edit(extra: Record<string, unknown>) {
  forms = [{ ...base, ...extra }]
  render(<FormsDialog gridId={3} gridName="Trips" onClose={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
  await settle()
  await settle()
}

beforeEach(() => {
  setWords(HUMAN_SERVICES_VOCAB, { 3: { record: { one: 'trip', many: 'trips', article: 'a' } }, 4: { record: { one: 'bike', many: 'bikes', article: 'a' } } })
  invoke.mockClear()
  useLinkStore.setState({ types: [], isLoaded: false })
})

describe('the form builder, second round', () => {
  it('moves this record, every time, only when an answer is one of some choices', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 3 }] })
    const self = details(/^Also move this trip/)
    pickIn(self, 'Also move this trip to', 'Closed')
    pickIn(self, 'When to do it', 'every')
    pickIn(self, 'Only when', '3')
    fireEvent.click(within(self).getByLabelText('Damaged'))
    expect(within(self).getByTestId('form-move-self-sentence').textContent).toMatch(/^Also moves this trip to Closed, only when Condition is Damaged, as if it were dragged there.*every time the form is saved\.$/)
    await save()
    expect(saved().moves).toEqual([{ stage: 'Closed', on: 'every', when: { columnId: 3, values: ['Damaged'] } }])
  })

  it('a condition with no answer ticked is left off until one is', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 3 }] })
    const self = details(/^Also move this trip/)
    pickIn(self, 'Also move this trip to', 'Closed')
    pickIn(self, 'Only when', '3')
    await save()
    expect(saved().moves).toBeUndefined()
  })

  it('sends one answer to two places, one on this record, one only when another answer says so', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 3 }] })
    const linked = details(/^Also update a linked bike/)
    pickIn(linked, /Link to follow/, '8')
    await settle()
    // Amounts only go into amounts; the bike's calculated rate is worked out by Pulse, so it isn't offered
    expect(within(linked).queryByRole('option', { name: 'Rate with tax' })).toBeNull()
    const self = details(/^Also update this trip/)
    pickIn(self, 'What to do there', 'add')
    pickIn(self, 'Column on this trip to update', '9')
    pickIn(self, 'Only when', '3')
    fireEvent.click(within(self).getByLabelText('Good'))
    expect(within(self).getByTestId('form-also-sentence').textContent).toBe('Also adds this on to Paid on this trip, only when Condition is Good, once, when the amount is first entered.')
    await save()
    expect(saved().fields[0]).toEqual({ kind: 'column', columnId: 1, also: { columnId: 9, how: 'add', when: { columnId: 3, values: ['Good'] } } })
  })

  it('keeps a second place for an answer and adds a third', async () => {
    const two = [{ linkColumnId: 8, columnId: 21, how: 'copy' }, { columnId: 9, how: 'copy' }]
    await edit({ fields: [{ kind: 'column', columnId: 1, also: two }] })
    const linked = details(/^Also update a linked bike/)
    expect(linked.open).toBe(true)
    fireEvent.click(within(linked).getByRole('button', { name: 'Add another place for this answer' }))
    expect(within(linked).getAllByLabelText(/Link to follow/)).toHaveLength(2)
    await save()
    expect(saved().fields[0]).toEqual({ kind: 'column', columnId: 1, also: two })
  })

  it('starts a question from a column on the linked record, a calculated one too', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 1 }] })
    const start = details(/^Start this from a linked bike/)
    pickIn(start, /Link to start/, '8')
    await settle()
    expect([...(within(start).getByLabelText(/Start from this column on Bikes/) as HTMLSelectElement).options].map(o => o.text)).toEqual(['Choose a column…', 'Odometer', 'Rate with tax'])
    pickIn(start, /Start from this column on Bikes/, '22')
    expect(within(start).getByTestId('form-start-sentence').textContent).toMatch(/^Starts from Rate with tax on the linked bike; it can be changed\./)
    await save()
    expect(saved().fields[0]).toEqual({ kind: 'column', columnId: 1, start: { linkColumnId: 8, columnId: 22 } })
  })

  it('fixes a dropdown answer', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 2 }] })
    const choice = details(/^Fix or limit the answer/)
    pickIn(choice, 'What Kind can be', 'fixed')
    pickIn(choice, 'Always save', 'Rental')
    expect(within(choice).getByTestId('form-choice-sentence').textContent).toBe("Always saved as Rental; the question isn't shown.")
    await save()
    expect(saved().fields[0]).toEqual({ kind: 'column', columnId: 2, fixed: 'Rental' })
  })

  it('offers only some of a dropdown\'s choices', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 2 }] })
    const choice = details(/^Fix or limit the answer/)
    pickIn(choice, 'What Kind can be', 'offer')
    fireEvent.click(within(choice).getByLabelText('Deposit'))
    expect(within(choice).getByTestId('form-choice-sentence').textContent).toBe('Offers only Rental or Repair fee.')
    await save()
    expect(saved().fields[0]).toEqual({ kind: 'column', columnId: 2, offer: ['Rental', 'Repair fee'] })
  })

  it('empties columns on the linked record, a link among them but not the link back', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 1 }] })
    const clear = details(/^Also empty columns on a linked bike/)
    pickIn(clear, 'Empty columns through the link', '8')
    await settle()
    const offered = within(clear).getAllByRole('checkbox').map(b => (b.closest('label') as HTMLElement).textContent)
    expect(offered).toEqual(['Odometer', 'Rider', 'Checked out on'])
    fireEvent.click(within(clear).getByLabelText('Rider'))
    fireEvent.click(within(clear).getByLabelText('Checked out on'))
    expect(within(clear).getByTestId('form-clear-sentence').textContent).toMatch(/^Also empties Rider and Checked out on on the linked bike, as if each were cleared by hand/)
    await save()
    expect(saved().clears).toEqual([{ linkColumnId: 8, columnIds: [23, 24], on: 'first' }])
  })

  it('empties columns on this record only when an answer says so, offering only columns the form doesn\'t ask', async () => {
    await edit({ fields: [{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 3 }] })
    const self = details(/^Also empty columns on this trip/)
    const offered = within(self).getAllByRole('checkbox').map(b => (b.closest('label') as HTMLElement).textContent)
    expect(offered).toEqual(['Kind', 'Bike', 'Paid'])
    fireEvent.click(within(self).getByLabelText('Paid'))
    pickIn(self, 'Only when', '3')
    fireEvent.click(within(self).getByLabelText('Damaged'))
    expect(within(self).getByTestId('form-clear-self-sentence').textContent).toMatch(/^Also empties Paid on this trip, only when Condition is Damaged, as if each were cleared by hand/)
    await save()
    expect(saved().clears).toEqual([{ columnIds: [9], on: 'first', when: { columnId: 3, values: ['Damaged'] } }])
  })
})

describe('the fill dialog, second round', () => {
  const form = {
    ...base,
    fields: [
      { kind: 'column', columnId: 2, fixed: 'Rental' },
      { kind: 'column', columnId: 3, offer: ['Good'] },
      { kind: 'column', columnId: 1, start: { linkColumnId: 8, columnId: 22 } },
      { kind: 'column', columnId: 8 },
    ],
    moves: [{ stage: 'Closed', on: 'every', when: { columnId: 3, values: ['Good'] } }, { linkColumnId: 8, stage: 'Needs a check' }],
    clears: [{ linkColumnId: 8, columnIds: [23], on: 'first' }],
  } as Form
  const preset = { links: { 8: [{ rowId: 40, name: 'Blue 1' }] } }

  it('hides a fixed answer, offers only some, starts from the linked record and says what saving does', async () => {
    render(<FillFormDialog form={form} columns={columns as unknown as Column[]} preset={preset} onClose={vi.fn()} />)
    await settle(); await settle()
    expect(screen.queryByLabelText('Kind')).toBeNull()
    expect([...(screen.getByLabelText('Condition') as HTMLSelectElement).options].map(o => o.text)).toEqual(['—', 'Good'])
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('11')
    expect(invoke.mock.calls.find(c => c[0] === 'forms:start-values')!.slice(1)).toEqual([11, null, { 8: [40] }, null])
    expect([...screen.getByTestId('form-move-text').querySelectorAll('p')].map(p => p.textContent)).toEqual([
      'Also moves this trip to Closed, only when Condition is Good.',
      'Also moves the linked bike to Needs a check.',
      'Also empties Rider on the linked bike.',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Add trip' }))
    await settle()
    const sent = invoke.mock.calls.find(c => c[0] === 'forms:submit')!
    expect(sent[3]).toEqual({ 1: '11', 8: [40] })
  })

  it('on a saved record, leaves out what happens only when adding and says what happens only the first time', async () => {
    render(<FillFormDialog form={form} columns={columns as unknown as Column[]} row={{ row_id: 1, col_1: '5' } as unknown as GridRow} onClose={vi.fn()} />)
    await settle(); await settle()
    // The amount already has a value: the starting value doesn't replace it
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('5')
    expect([...screen.getByTestId('form-move-text').querySelectorAll('p')].map(p => p.textContent)).toEqual([
      'Also moves this trip to Closed, only when Condition is Good.',
      'Also empties Rider on the linked bike (only the first time this form is saved on it).',
    ])
  })
})
