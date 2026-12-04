/**
 * @vitest-environment jsdom
 *
 * "List settings…" (plans/generalization/W02-list-kinds.md §5): loads the list,
 * previews the display name, saves only what changed, and undoes in one step.
 */
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('../../src/renderer/utils/rendererLogger', () => ({ rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { IPC } from '../../src/shared/ipc-channels'
import type { Column } from '../../src/shared/types'

const col = (id: number, name: string, extra: Partial<Column> = {}): Column => ({
  id, grid_id: 3, name, column_type: 'text', width: 150, position: id, is_visible: 1, is_required: 0,
  is_identifier: 0, is_name_column: 0, default_value: null, description: null, config: '{}',
  conditional_format: '[]', created_at: '', ...extra,
})
const grid = { id: 3, name: 'Fleet', record_kind: 'person', display_format: null, acuity_enabled: 0 }
const full = {
  grid,
  columns: [col(1, 'Nickname', { is_name_column: 1 }), col(2, 'Make'), col(3, 'Plate')],
  hiddenColumns: [],
  rows: [{ row_id: 9, col_1: 'Old blue', col_2: 'Honda', col_3: 'ABC123' }],
}

const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === IPC.GRID_GET_FULL) return { ok: true, data: full }
  if (channel === IPC.GRID_SETTINGS_UPDATE) return { ok: true, data: { vocab: {}, features: {}, gridVocab: {} } }
  if (channel === IPC.GRID_GET_ALL) return { ok: true, data: [grid] }
  if (channel === IPC.WORKSPACE_GET) return { ok: true, data: { vocab: {}, features: {}, gridVocab: {} } }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { ListSettingsDialog } from '../../src/renderer/components/grid/ListSettingsDialog'
import { useUndoStore } from '../../src/renderer/stores/undoStore'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { setWords } from './vocabFixture'
import { GENERIC_VOCAB } from '../../src/shared/vocab'

const settingsCalls = () => invoke.mock.calls.filter(c => c[0] === IPC.GRID_SETTINGS_UPDATE).map(c => c[2])

async function open(props: Partial<React.ComponentProps<typeof ListSettingsDialog>> = {}) {
  render(<ListSettingsDialog gridId={3} onClose={() => {}} {...props} />)
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

beforeEach(() => {
  invoke.mockClear()
  setWords(GENERIC_VOCAB)
  useGridStore.setState({ activeGridId: null, grids: [grid as never] })
  useUndoStore.setState({ undoStack: [], redoStack: [] } as never)
})

describe('List settings', () => {
  it('fits a short screen: the body scrolls and Save stays in view (UX-B-16)', async () => {
    await open()
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('max-h-[calc(100vh-2rem)]')
    const body = screen.getByTestId('list-settings-body').closest('.overflow-y-auto')!
    expect(body).toBeTruthy()
    expect(body.contains(screen.getByRole('button', { name: 'Save' }))).toBe(false)
  })

  it("suggests a name format from the list's own columns and says what the chips do (UX-B-37)", async () => {
    await open()
    expect((screen.getByLabelText("How to show each one's name") as HTMLInputElement).placeholder).toBe('e.g. {Nickname} – {Make}')
    expect(screen.getByText(/is enough\. To show more, click the columns to add them\./)).toBeTruthy()
  })

  it('shows the list as it is', async () => {
    await open()
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Fleet')
    expect((screen.getByRole('radio', { name: /People/ }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Old blue')).toBeTruthy() // preview: the name column, no format yet
  })

  it('builds a display format from column chips and previews it', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Make' }))
    fireEvent.click(screen.getByRole('button', { name: 'Plate' }))
    expect((screen.getByLabelText("How to show each one's name") as HTMLInputElement).value).toBe('{Make} {Plate}')
    expect(screen.getByText('Honda ABC123')).toBeTruthy()
    fireEvent.change(screen.getByLabelText("How to show each one's name"), { target: { value: '{Make} – {Plate}' } })
    expect(screen.getByText('Honda – ABC123')).toBeTruthy()
  })

  it('offers no chip for a link or worked-out column, and its part of the example stays empty', async () => {
    const before = full.columns
    full.columns = [...before, col(4, 'Owner', { column_type: 'link' }), col(5, 'Total', { column_type: 'formula' })]
    full.rows = [{ ...full.rows[0]!, col_4: '12\u241eDana', col_5: '40' } as never]
    onTestFinished(() => { full.columns = before })
    await open()
    expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Owner' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Total' })).toBeNull()
    fireEvent.change(screen.getByLabelText("How to show each one's name"), { target: { value: '{Make} – {Owner} {Total}' } })
    expect(screen.getByText('Honda')).toBeTruthy()
  })

  it('says what changes when a list of people becomes things', async () => {
    await open()
    fireEvent.click(screen.getByRole('radio', { name: /Things/ }))
    expect(screen.getByRole('status').textContent).toMatch(/stop showing age/)
  })

  it('saves only what changed, and undo puts it back', async () => {
    const onClose = vi.fn()
    await open({ onClose })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Trucks' } })
    fireEvent.click(screen.getByRole('radio', { name: /Things/ }))
    fireEvent.change(screen.getByLabelText("How to show each one's name"), { target: { value: '{Make}' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(settingsCalls()).toEqual([{ name: 'Trucks', record_kind: 'thing', display_format: '{Make}' }])
    expect(onClose).toHaveBeenCalled()

    await act(async () => { await useUndoStore.getState().undo() })
    expect(settingsCalls()[1]).toEqual({ name: 'Fleet', record_kind: 'person', display_format: null })
  })

  it('gives the list its own words, or goes back to the workspace words', async () => {
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: /Use the workspace words/ }))
    fireEvent.change(screen.getByLabelText('One'), { target: { value: 'truck' } })
    fireEvent.change(screen.getByLabelText('More than one'), { target: { value: 'trucks' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(settingsCalls()).toEqual([{ vocab: { record: { one: 'truck', many: 'trucks', article: 'a' } } }])
  })

  it("names the other words a template gave the list, and can hand them back to the workspace's", async () => {
    const record = { one: 'unit', many: 'units', article: 'a' as const }
    setWords(GENERIC_VOCAB, { 3: { record, activity: { one: 'service log', many: 'service logs', article: 'a' } } })
    await open()
    expect(screen.getByText(/also has its own words: service logs \(instead of notes\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use the workspace words for these too' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(settingsCalls()).toEqual([{ vocab: { record } }])
  })

  it('a save main refuses with developer text shows a plain sentence (Q-054)', async () => {
    for (const error of ['Invalid ID', 'READ_ONLY']) {
      invoke.mockImplementationOnce(async (channel: string) => channel === IPC.GRID_SETTINGS_UPDATE ? { ok: false, error } : { ok: true, data: full })
      const { unmount } = render(<ListSettingsDialog gridId={3} onClose={() => {}} />)
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      invoke.mockImplementationOnce(async () => ({ ok: false, error }))
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Trucks' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
      expect(screen.queryByText(error)).toBeNull()
      expect(screen.getByText(/couldn't save these settings|Changes can't be saved right now/)).toBeTruthy()
      unmount()
    }
  })

  it('closes without saving when nothing changed', async () => {
    const onClose = vi.fn()
    await open({ onClose })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(settingsCalls()).toEqual([])
    expect(onClose).toHaveBeenCalled()
  })

  describe('"More settings" (Q1c)', () => {
    const more = () => screen.getByTestId('list-settings-more') as HTMLDetailsElement

    it('keeps the name, priorities and deleted columns in view; kind, words and name format are under a closed "More settings"', async () => {
      await open()
      expect(screen.getByLabelText('Name').closest('details')).toBeNull()
      expect(more().open).toBe(false)
      expect(screen.getByText(/What does this list hold/).closest('details')).toBe(more())
      expect(screen.getByText(/What do you call one of them/).closest('details')).toBe(more())
      expect(screen.getByLabelText("How to show each one's name").closest('details')).toBe(more())
    })

    it('opens by itself when this list has a name format, its own words or a different kind', async () => {
      const was = { ...grid }
      try {
        Object.assign(grid, { display_format: '{Nickname} – {Plate}' })
        await open()
        expect(more().open).toBe(true)
      } finally { Object.assign(grid, was) }
    })

    it('opens by itself when the list holds something other than the other lists', async () => {
      useGridStore.setState({ grids: [grid, { ...grid, id: 4, record_kind: 'thing' }, { ...grid, id: 5, record_kind: 'thing' }] as never })
      await open()
      expect(more().open).toBe(true)
    })
  })
})

