// @vitest-environment jsdom
/** The choices editor (audit 1.15 / G-02, G-36): renames can carry records along, removals say who still uses them. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('../../../../src/renderer/hooks/useFocusTrap', () => ({ useFocusTrap: vi.fn() }))
const invoke = vi.fn(async (channel: string) => channel === 'column:option-usage'
  ? { ok: true, data: { counts: { Scheduled: 12, Pending: 3 }, trashed: { Pending: 1 } } }
  : { ok: true, data: { updated: 12 } })
Object.defineProperty(window, 'api', { value: { invoke }, writable: true, configurable: true })

import { EditOptionsDialog } from '../../../../src/renderer/components/grid/EditOptionsDialog'
import { useUndoStore } from '../../../../src/renderer/stores/undoStore'
import { useGridStore } from '../../../../src/renderer/stores/gridStore'
import type { Column } from '../../../../src/shared/types'
import { setWords } from '../../vocabFixture'

const column = {
  id: 4, grid_id: 1, name: 'Status', column_type: 'status', position: 0, width: 150, is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: 0,
  default_value: null, description: null, conditional_format: '[]', created_at: '',
  config: JSON.stringify({ options: [{ label: 'Scheduled', color: '#000' }, { label: 'Pending', color: '#111' }] }),
} as Column

beforeEach(() => { setWords(); invoke.mockClear(); useUndoStore.getState().clear() })

describe('EditOptionsDialog', () => {
  it('renames a choice and offers to change the records that use it', async () => {
    const onSaved = vi.fn()
    render(<EditOptionsDialog column={column} onClose={vi.fn()} onSaved={onSaved} />)
    await waitFor(() => expect(screen.getByText('12')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Choice 1'), { target: { value: 'Booked' } })
    expect(screen.getByText(/Also change 12 clients: Scheduled → Booked/)).toBeTruthy()
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(12))
    expect(invoke).toHaveBeenCalledWith('column:set-options', 4, { options: ['Booked', 'Pending'], renames: { Scheduled: 'Booked' }, updateRecords: true })
    expect(useUndoStore.getState().undoStack).toHaveLength(1)
  })

  it('says how many records still use a removed choice', async () => {
    render(<EditOptionsDialog column={column} onClose={vi.fn()} onSaved={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('3')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('Remove Pending'))
    expect(screen.getByRole('status').textContent).toMatch(/3 clients \(1 in the Trash\) still use “Pending”/)
  })

  it('the filter on screen follows a renamed choice, and back on undo', async () => {
    useGridStore.setState({ activeFilters: [{ columnId: 4, operator: 'equals', value: 'Scheduled' }, { columnId: 5, operator: 'equals', value: 'Scheduled' }] })
    render(<EditOptionsDialog column={column} onClose={vi.fn()} onSaved={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('12')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Choice 1'), { target: { value: 'Booked' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(useGridStore.getState().activeFilters.map(f => f.value)).toEqual(['Booked', 'Scheduled']))
    await useUndoStore.getState().undo()
    expect(useGridStore.getState().activeFilters.map(f => f.value)).toEqual(['Scheduled', 'Scheduled'])
  })

  it('unticked, says rules and filters keep the old choice, and the filter on screen keeps it too', async () => {
    useGridStore.setState({ activeFilters: [{ columnId: 4, operator: 'equals', value: 'Scheduled' }] })
    render(<EditOptionsDialog column={column} onClose={vi.fn()} onSaved={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('12')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Choice 1'), { target: { value: 'Booked' } })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByText(/Rules, filters and color rules that use “Scheduled” keep using it, so they still match the clients that keep it/)).toBeTruthy()
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('column:set-options', 4, { options: ['Booked', 'Pending'], renames: { Scheduled: 'Booked' }, updateRecords: false }))
    expect(useGridStore.getState().activeFilters.map(f => f.value)).toEqual(['Scheduled'])
  })
})
