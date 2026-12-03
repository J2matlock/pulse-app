// @vitest-environment jsdom
/** Moves by themselves in the editors (6b-3): the board's "Move by itself" and the rule's "Move on the board by itself". */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const invoke = vi.fn(async () => ({ ok: true, data: [] }))
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { StageSettingsDialog } from '../../src/renderer/components/stages/StageSettingsDialog'
import { AutoMoveRuleFields } from '../../src/renderer/components/stages/AutoMoveRuleFields'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { IPC } from '../../src/shared/ipc-channels'
import type { Column } from '../../src/shared/types'
import { setWords } from './vocabFixture'

const overdue = { when: 'overdue', columnId: 7, to: 'Past due', from: ['Rented'] }
const status = {
  id: 5, grid_id: 1, name: 'Status', column_type: 'dropdown',
  config: JSON.stringify({ options: ['Vacant', 'Rented', 'Past due'], stage: { options: [{ value: 'Vacant' }, { value: 'Rented' }, { value: 'Past due' }], autoMoves: [overdue] } }),
} as Column
const due = { id: 7, grid_id: 1, name: 'Rent due date', column_type: 'date', config: '{}' } as Column
const owed = { id: 8, grid_id: 1, name: 'Rent owed', column_type: 'currency', config: '{}' } as Column

beforeEach(() => {
  setWords(); invoke.mockClear()
  useGridStore.setState({ activeGridId: null, columns: [status, due, owed], hiddenColumns: [] } as never)
})

describe('the board\'s "Move by itself"', () => {
  it('adds a move on a figure, keeps the moves set on rules, and saves them together', async () => {
    render(<StageSettingsDialog column={status} onClose={vi.fn()} />)
    expect(screen.getByText(/When "Rent due date" becomes overdue, move the client to "Past due", only when it is now in "Rented"/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add a move' }))
    fireEvent.change(screen.getByLabelText('move it to'), { target: { value: 'Rented' } })
    // Nothing ticked under "Only from": refused, nothing saved
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(invoke).not.toHaveBeenCalledWith(IPC.STAGE_CONFIG_SAVE, expect.anything(), expect.anything())
    fireEvent.click(screen.getByLabelText('Past due'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(invoke).toHaveBeenCalledWith(IPC.STAGE_CONFIG_SAVE, 5, expect.objectContaining({
      autoMoves: [overdue, { when: 'number', columnId: 8, op: 'lte', number: 0, to: 'Rented', from: ['Past due'] }],
    }))
  })
})

describe('the rule\'s "Move on the board by itself"', () => {
  it('starts from the column\'s moves and gives back the whole set as it changes', () => {
    const onChange = vi.fn()
    render(<AutoMoveRuleFields columns={[status, due, owed]} columnId={7} steps={['First notice', 'Second notice']} onChange={onChange} />)
    expect((screen.getByLabelText(/When this becomes overdue, move the client to/) as HTMLSelectElement).value).toBe('Past due')
    fireEvent.click(screen.getByLabelText('Vacant'))
    expect(onChange).toHaveBeenLastCalledWith([{ when: 'overdue', columnId: 7, to: 'Past due', from: ['Vacant', 'Rented'] }])
    fireEvent.change(screen.getByLabelText(/When “Second notice” comes due/), { target: { value: 'Rented' } })
    expect(onChange).toHaveBeenLastCalledWith([{ when: 'overdue', columnId: 7, to: 'Past due', from: ['Vacant', 'Rented'] }, { when: 'step', columnId: 7, step: 1, to: 'Rented' }])
    fireEvent.change(screen.getByLabelText(/When this becomes overdue/), { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith([{ when: 'step', columnId: 7, step: 1, to: 'Rented' }])
  })

  it('is not there when the list has no board', () => {
    const { container } = render(<AutoMoveRuleFields columns={[due, owed]} columnId={7} steps={null} onChange={vi.fn()} />)
    expect(container.textContent).toBe('')
  })
})
