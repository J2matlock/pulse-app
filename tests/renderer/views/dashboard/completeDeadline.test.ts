// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke }, writable: true })
const pushWithToast = vi.fn()
vi.mock('../../../../src/renderer/stores/undoStore', () => ({ useUndoStore: { getState: () => ({ pushWithToast }) } }))
const setState = vi.fn()
const refreshWorkedOut = vi.fn(() => Promise.resolve())
vi.mock('../../../../src/renderer/stores/gridStore', () => ({ useGridStore: { getState: () => ({ updateCell: vi.fn(), refreshWorkedOut }), setState: (...a: unknown[]) => setState(...a) } }))

import { completeDeadlines } from '../../../../src/renderer/views/dashboard/completeDeadline'
import { localDateString } from '../../../../src/shared/dates'

const yearly = { days: 0, months: 12, endOfMonth: false }
const item = (rowId: number) => ({ rowId, columnId: 9, columnName: 'Annual Review', clientName: `Client ${rowId}`, dateValue: '2025-09-01', interval: yearly })
const snap = (over: object = {}) => ({ ok: true, data: { previous: '2025-09-01', newValue: localDateString(), finishedFor: null, sysLogId: 50, checklistItemIds: [], ...over } })

describe('completeDeadlines', () => {
  beforeEach(() => { mockInvoke.mockReset(); pushWithToast.mockReset(); setState.mockClear(); refreshWorkedOut.mockClear() })

  it('completes several deadlines in main, each in one step, with one undo step (L-25)', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:mark-done' ? snap() : { ok: true, data: true }))
    const done = await completeDeadlines([item(1), item(2), item(3)])
    expect(done).toHaveLength(3)
    expect(mockInvoke.mock.calls.filter(c => c[0] === 'deadlines:mark-done').map(c => c[3])).toEqual([{ kind: 'repeat' }, { kind: 'repeat' }, { kind: 'repeat' }])
    expect(pushWithToast).toHaveBeenCalledTimes(1)
    expect(pushWithToast.mock.calls[0]![0].description).toBe('Marked 3 deadlines done')
    await pushWithToast.mock.calls[0]![0].undo()
    expect(mockInvoke.mock.calls.filter(c => c[0] === 'deadlines:mark-done-undo')).toHaveLength(3)
    expect(mockInvoke.mock.calls.filter(c => c[0] === 'case-log:void')).toHaveLength(3)
  })

  it('has the open list work out its calculations again after Done, Undo and Redo, since one can read the date', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:mark-done' ? snap() : { ok: true, data: true }))
    await completeDeadlines([item(1)])
    expect(refreshWorkedOut).toHaveBeenCalledTimes(1)
    await pushWithToast.mock.calls[0]![0].undo()
    expect(refreshWorkedOut).toHaveBeenCalledTimes(2)
    await pushWithToast.mock.calls[0]![0].redo()
    expect(refreshWorkedOut).toHaveBeenCalledTimes(3)
  })

  it('skips items that fail and pushes no undo when nothing changed', async () => {
    mockInvoke.mockResolvedValue({ ok: false, error: 'nope' })
    expect(await completeDeadlines([item(1)])).toEqual([])
    expect(pushWithToast).not.toHaveBeenCalled()
  })

  it('sends the column checklist with the repeat, and says when it is next due', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:mark-done' ? snap({ checklistItemIds: [7, 8] }) : { ok: true, data: true }))
    await completeDeadlines([{ ...item(4), checklistTemplateId: 3 }])
    expect(mockInvoke).toHaveBeenCalledWith('deadlines:mark-done', 4, 9, { kind: 'repeat' }, 3, null)
    expect(pushWithToast.mock.calls[0]![0].description).toMatch(/next due/)
    await pushWithToast.mock.calls[0]![0].undo()
    expect(mockInvoke).toHaveBeenCalledWith('deadlines:mark-done-undo', 4, 9, expect.objectContaining({ checklistItemIds: [7, 8] }))
  })

  it('says "next due" with the date main worked out (days off applied), not a bare interval (F-025)', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:mark-done' ? snap({ newValue: '2026-10-31', nextDue: '2027-10-29' }) : { ok: true, data: true }))
    await completeDeadlines([{ ...item(6), doneOn: '2026-10-31' }])
    expect(pushWithToast.mock.calls[0]![0].description).toContain('next due Oct 29, 2027')
  })

  it('needs Renewed or Finished for a date that does not repeat (Decision E1)', async () => {
    mockInvoke.mockImplementation(() => Promise.resolve(snap({ newValue: '2025-09-01', finishedFor: '2025-09-01' })))
    const plain = { ...item(5), interval: { days: 0, months: 0, endOfMonth: false } }
    expect(await completeDeadlines([plain])).toEqual([])
    expect(mockInvoke).not.toHaveBeenCalled()
    await completeDeadlines([{ ...plain, oneOff: { kind: 'finished' } }])
    expect(mockInvoke).toHaveBeenCalledWith('deadlines:mark-done', 5, 9, { kind: 'finished' }, null, null)
    await completeDeadlines([{ ...plain, oneOff: { kind: 'renewed', newDate: '2027-01-01' } }])
    expect(mockInvoke).toHaveBeenCalledWith('deadlines:mark-done', 5, 9, { kind: 'renewed', newDate: '2027-01-01' }, null, null)
  })

  it.each(['sequence', 'meter'] as const)('voids only the latest %s completion on each undo', async ruleKind => {
    let id = 50
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel.endsWith('-done')
      ? { ok: true, data: { previous: { 9: '2026-09-01' }, sysLogId: ++id } } : { ok: true, data: true }))
    await completeDeadlines([{ ...item(7), ruleKind, reading: 45210, step: 0 }])
    const replay = pushWithToast.mock.calls[0]![0]
    expect(replay.sideEffects).toBeUndefined()
    await replay.undo()
    await replay.redo()
    await replay.undo()
    expect(mockInvoke.mock.calls.filter(c => c[0] === 'case-log:void').map(c => c[1])).toEqual([51, 52])
  })

  it('Undo of a meter Done puts the date and readings back without new change notes', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'deadlines:meter-done'
      ? { ok: true, data: { previous: { 9: '2026-09-01', 10: '40000' }, sysLogId: 61 } } : { ok: true, data: { sysLogId: null, previous: null } }))
    await completeDeadlines([{ ...item(7), ruleKind: 'meter', reading: 45210 }])
    mockInvoke.mockClear()
    await pushWithToast.mock.calls[0]![0].undo()
    const updates = mockInvoke.mock.calls.filter(c => c[0] === 'cell:update')
    expect(updates.map(c => c.slice(1))).toEqual([[7, 9, '2026-09-01', { silent: true }], [7, 10, '40000', { silent: true }]])
  })
})
