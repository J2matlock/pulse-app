// @vitest-environment jsdom
/** The form builder's "Date to fill in when it moves": a move's stage date from one of the form's date answers. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const boatLink = { id: 5, from_grid_id: 3, to_grid_id: 4, label_forward: 'Boat', label_backward: 'Jobs', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Jobs', to_grid_name: 'Boats' }
const columns = [
  { id: 1, grid_id: 3, name: 'Work', column_type: 'text', config: '{}', position: 0 },
  { id: 2, grid_id: 3, name: 'Done on', column_type: 'date', config: '{}', position: 1 },
  { id: 8, grid_id: 3, name: 'Boat', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}', position: 2 },
]
const stageConfig = { options: [{ label: 'In the water' }, { label: 'Hauled out' }], stage: { options: [{ value: 'In the water' }, { value: 'Hauled out', onEnter: { stampColumnId: 21, restamp: true } }] } }
const boatColumns = [
  { id: 20, grid_id: 4, name: 'Stage', column_type: 'status', config: JSON.stringify(stageConfig), position: 0 },
  { id: 21, grid_id: 4, name: 'Hauled on', column_type: 'date', config: '{}', position: 1 },
]
let forms: unknown[] = []
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'grid:get') return { ok: true, data: { columns: args[0] === 4 ? boatColumns : columns, hiddenColumns: [] } }
  if (channel === 'forms:list') return { ok: true, data: forms }
  if (channel === 'forms:save') return { ok: true, data: { id: 10 } }
  if (channel === 'links:types-get-all') return { ok: true, data: [boatLink] }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { FormsDialog } from '../../src/renderer/components/forms/FormsDialog'
import { useLinkStore } from '../../src/renderer/stores/linkStore'
import { setWords } from './vocabFixture'

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const base = { id: 11, grid_id: 3, name: 'Haul-out done', intro: null, log_activity_type: null, position: 0, created_at: '', updated_at: '' }
const saved = () => invoke.mock.calls.find(c => c[0] === 'forms:save')![1] as { moves?: unknown[] }

async function edit(extra: Record<string, unknown> = {}) {
  forms = [{ ...base, fields: [{ kind: 'column', columnId: 1 }, { kind: 'column', columnId: 2 }], ...extra }]
  render(<FormsDialog gridId={3} gridName="Jobs" onClose={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
  await settle()
  await settle()
}
const pick = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save form' })) })

beforeEach(() => {
  setWords()
  invoke.mockClear()
  useLinkStore.setState({ types: [], isLoaded: false })
})

describe('"Date to fill in when it moves"', () => {
  it('offers today or a date question, says what the stage fills in, and saves the choice', async () => {
    await edit()
    pick('Link to follow for the move', '8')
    pick(/^Also move the linked .* to$/, 'Hauled out')
    const date = screen.getByLabelText('Date to fill in when it moves') as HTMLSelectElement
    expect([...date.options].map(o => o.text)).toEqual(["Today's date", 'The answer to "Done on"'])
    expect(screen.getByTestId('form-move-link-date').textContent).toMatch(/"Hauled on" is filled in with today's date/)
    pick('Date to fill in when it moves', '2')
    expect(screen.getByTestId('form-move-link-date').textContent).toMatch(/"Hauled on" is filled in with the date answered to "Done on"/)
    await save()
    expect(saved().moves).toEqual([{ linkColumnId: 8, stage: 'Hauled out', on: 'first', dateFromColumnId: 2 }])
  })

  it('reads a saved choice back, and drops it when its question leaves the form', async () => {
    await edit({ moves: [{ linkColumnId: 8, stage: 'Hauled out', dateFromColumnId: 2 }] })
    expect((screen.getByLabelText('Date to fill in when it moves') as HTMLSelectElement).value).toBe('2')
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove/ }).find(b => /Done on/.test(b.getAttribute('aria-label') ?? ''))!)
    await save()
    expect(saved().moves).toEqual([{ linkColumnId: 8, stage: 'Hauled out' }])
  })
})
