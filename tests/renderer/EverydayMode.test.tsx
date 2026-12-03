// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const invoke = vi.fn(async (channel: string) => {
  if (channel === 'settings:update') return { ok: true, data: true }
  if (channel === 'settings:get') return { ok: true, data: 'false' }
  if (channel === 'workspace:get') return { ok: true, data: { vocab: {}, features: { stages: true, forms: true }, gridVocab: {}, measures: [], calendar: { holidays: [], weekend: [0, 6] } } }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { WorkspaceSection } from '../../src/renderer/components/settings/WorkspaceSection'
import { GridToolbar } from '../../src/renderer/components/grid/GridToolbar'
import { useEverydayModeStore } from '../../src/renderer/stores/everydayModeStore'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { setWords, EXISTING_FEATURES } from './vocabFixture'

beforeEach(() => {
  invoke.mockClear()
  localStorage.clear()
  setWords(undefined, {}, { ...EXISTING_FEATURES, stages: true, forms: true })
  useEverydayModeStore.setState({ everydayMode: false, isLoaded: true })
  useGridStore.setState({
    activeGridId: 1,
    grids: [{ id: 1, name: 'Jobs' }],
    columns: [
      { id: 1, grid_id: 1, name: 'Job', column_type: 'text', config: '{}', position: 0, is_name_column: 1, is_visible: 1 },
      { id: 2, grid_id: 1, name: 'Stage', column_type: 'status', config: JSON.stringify({ stage: { options: [{ value: 'New' }, { value: 'Done', done: true }] } }), position: 1, is_name_column: 0, is_visible: 1 },
    ],
    hiddenColumns: [],
    rows: [],
    viewMode: 'table',
    selectedRowIds: new Set(),
    activeFilters: [],
    sortConfig: [],
    savedFilters: [],
    savedViews: [],
    acuityEnabled: false,
    acuityLevels: [],
    showArchived: false,
    showTagsColumn: false,
  } as never)
})

describe('Everyday mode (lock setup)', () => {
  it('toggles Everyday mode in WorkspaceSection and persists to settings', async () => {
    render(<MemoryRouter><WorkspaceSection /></MemoryRouter>)
    const toggle = screen.getByTestId('everyday-mode-toggle')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => { fireEvent.click(toggle) })
    expect(useEverydayModeStore.getState().everydayMode).toBe(true)
    expect(invoke).toHaveBeenCalledWith('settings:update', 'everyday_mode', 'true')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('hides Add column and List settings in GridToolbar while keeping Add and Table | Board visible', () => {
    useEverydayModeStore.setState({ everydayMode: false, isLoaded: true })
    const { rerender } = render(<MemoryRouter><GridToolbar /></MemoryRouter>)
    expect(screen.getByRole('button', { name: /Add column/ })).toBeTruthy()
    expect(screen.getByTestId('toolbar-view-switch')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Table' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Board' })).toBeTruthy()

    act(() => { useEverydayModeStore.setState({ everydayMode: true }) })
    rerender(<MemoryRouter><GridToolbar /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: /Add column/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Add / })).toBeTruthy()
    expect(screen.getByTestId('toolbar-view-switch')).toBeTruthy()
  })
})
