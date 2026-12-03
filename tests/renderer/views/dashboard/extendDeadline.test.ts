// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke }, writable: true })
const pushWithToast = vi.fn()
vi.mock('../../../../src/renderer/stores/undoStore', () => ({ useUndoStore: { getState: () => ({ pushWithToast }) } }))

import { extendDeadline } from '../../../../src/renderer/views/dashboard/extendDeadline'

describe('extendDeadline', () => {
  beforeEach(() => { mockInvoke.mockReset(); pushWithToast.mockReset() })

  it('Undo of a second extension puts the first back; Redo takes it away again', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:extend'
      ? { ok: true, data: { id: 12, sysLogId: 40, replacedIds: [11] } } : { ok: true, data: true }))
    expect(await extendDeadline(1, 9, 'IEP review', '2026-12-20', 'Wrong record')).toBe(true)
    const step = pushWithToast.mock.calls[0]![0]
    mockInvoke.mockClear()
    await step.undo()
    expect(mockInvoke.mock.calls.map(c => c.slice(0, 3))).toEqual([
      ['deadlines:extension-restore', 12, false], ['deadlines:extension-restore', 11, true],
    ])
    mockInvoke.mockClear()
    await step.redo()
    expect(mockInvoke.mock.calls.map(c => c.slice(0, 3))).toEqual([
      ['deadlines:extension-restore', 11, false], ['deadlines:extension-restore', 12, true],
    ])
  })

  it('a first extension only turns itself off on Undo', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:extend'
      ? { ok: true, data: { id: 11, sysLogId: 39, replacedIds: [] } } : { ok: true, data: true }))
    await extendDeadline(1, 9, 'IEP review', '2026-12-10', 'Doctor')
    mockInvoke.mockClear()
    await pushWithToast.mock.calls[0]![0].undo()
    expect(mockInvoke.mock.calls.map(c => c.slice(0, 3))).toEqual([['deadlines:extension-restore', 11, false]])
  })
})
