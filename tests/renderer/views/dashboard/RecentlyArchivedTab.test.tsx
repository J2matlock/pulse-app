// @vitest-environment jsdom
/** Unarchiving from Recently archived tells the dashboard, so its priority list and cards reload (R2). */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
const toastError = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: toastError, success: vi.fn() }) }))
let unarchiveOk = true
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'row:unarchive') return unarchiveOk ? { ok: true, data: true } : { ok: false, error: 'nope' }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { RecentlyArchivedTab } from '../../../../src/renderer/views/dashboard/RecentlyArchivedTab'
import { pulseEvents } from '../../../../src/renderer/events'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'
import { useUndoStore } from '../../../../src/renderer/stores/undoStore'

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const row = { id: 7, grid_id: 1, archived_at: '2026-10-01 10:00:00', archived_reason: null, grid_name: 'Caseload', client_name: 'Jane Smith' }

function renderTab(onReactivated = vi.fn()) {
  render(<MemoryRouter><RecentlyArchivedTab rows={[row]} isLoading={false} search="" onSearchChange={() => {}} onReactivated={onReactivated} /></MemoryRouter>)
  return onReactivated
}

beforeEach(() => {
  setWords()
  invoke.mockClear()
  toastError.mockClear()
  unarchiveOk = true
  useUndoStore.setState({ undoStack: [], redoStack: [] } as never)
})

describe('RecentlyArchivedTab', () => {
  it('reactivating a record says so to the dashboard', async () => {
    expect(IPC.ROW_UNARCHIVE).toBe('row:unarchive')
    const heard = vi.fn()
    const off = pulseEvents.on('records:archive-changed', heard)
    const onReactivated = renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive this client' }))
    await tick()
    off()
    expect(onReactivated).toHaveBeenCalledWith(7)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when reactivating fails', async () => {
    unarchiveOk = false
    const heard = vi.fn()
    const off = pulseEvents.on('records:archive-changed', heard)
    const onReactivated = renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive this client' }))
    await tick()
    off()
    expect(onReactivated).not.toHaveBeenCalled()
    expect(heard).not.toHaveBeenCalled()
    // Nothing happened, and it says so instead of leaving the button looking dead
    expect(toastError).toHaveBeenCalledWith("We couldn't unarchive the client — try again")
    expect(useUndoStore.getState().undoStack).toHaveLength(0)
  })

  it('can be undone: Undo archives the record again with the reason it had', async () => {
    render(<MemoryRouter><RecentlyArchivedTab rows={[{ ...row, archived_reason: 'Moved away' }]} isLoading={false} search="" onSearchChange={() => {}} onReactivated={() => {}} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive this client' }))
    await tick()
    const stack = useUndoStore.getState().undoStack
    expect(stack.map(s => s.description)).toEqual(['"Jane Smith" unarchived'])
    const heard = vi.fn()
    const off = pulseEvents.on('records:archive-changed', heard)
    await act(async () => { await useUndoStore.getState().undo() })
    off()
    expect(invoke.mock.calls.some(c => c[0] === IPC.ROW_ARCHIVE && c[1] === 7 && c[2] === 'Moved away')).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
