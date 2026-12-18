/**
 * undoStore.test.ts — Zustand undo/redo store unit tests.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

// Mock window.api before importing the store
const mockInvoke = vi.fn()
;(globalThis as Record<string, unknown>).window = { api: { invoke: mockInvoke } }

// Mock crypto.randomUUID
let uuidCounter = 0
vi.stubGlobal('crypto', { randomUUID: () => `uuid-${++uuidCounter}` })

import { batchUndoItem, useUndoStore, UNDO_TOAST_MS } from '../../../src/renderer/stores/undoStore'
import type { UndoItem } from '../../../src/renderer/stores/undoStore'

function makeItem(overrides: Partial<UndoItem> = {}): UndoItem {
  return {
    id: `uuid-${++uuidCounter}`,
    description: 'Test action',
    timestamp: Date.now(),
    category: 'silent',
    icon: 'pencil',
    undo: vi.fn().mockResolvedValue(undefined),
    redo: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

describe('undoStore', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
    uuidCounter = 0
    useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
  })

  it('never replays an already successful step or its note on a batch retry', async () => {
    const a = makeItem({ undo: vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined) })
    const b = makeItem({ sideEffects: [{ type: 'void_case_log', caseLogId: 19 }] })
    mockInvoke.mockResolvedValue({ ok: true })
    const store = useUndoStore.getState()
    store.push(batchUndoItem('Mixed', [a, b]))
    await store.undo()
    expect(mockInvoke.mock.calls.filter(c => c[0].startsWith('case-log:'))).toHaveLength(1)
    await store.undo()
    expect(b.undo).toHaveBeenCalledTimes(1)
    expect(a.undo).toHaveBeenCalledTimes(2)
    expect(mockInvoke.mock.calls.filter(c => c[0].startsWith('case-log:'))).toHaveLength(1)
    await store.redo()
    expect(b.redo).toHaveBeenCalledTimes(1)
    expect(mockInvoke.mock.calls.filter(c => c[0].startsWith('case-log:'))).toHaveLength(2)
  })

  it.each([true, false])('clearing history during a batch cancels the rest, including notes (failure %s)', async fail => {
    const store = useUndoStore.getState()
    const a = makeItem()
    const b = makeItem({ sideEffects: [{ type: 'void_case_log', caseLogId: 19 }], undo: async () => {
      store.clear()
      if (fail) throw new Error('stale')
    } })
    store.push(batchUndoItem('Mixed', [a, b]))
    await store.undo()
    expect(mockInvoke.mock.calls.filter(c => c[0].startsWith('case-log:'))).toEqual([])
    expect(a.undo).not.toHaveBeenCalled()
    expect(useUndoStore.getState()).toMatchObject({ undoStack: [], redoStack: [], toast: null })
  })

  it('after clear a late reply cannot hold or release a new Undo', async () => {
    const old = Promise.withResolvers<void>()
    const fresh = Promise.withResolvers<void>()
    const store = useUndoStore.getState()
    store.push(makeItem({ undo: () => old.promise }))
    const before = store.undo()
    store.clear()
    store.push(makeItem({ undo: () => fresh.promise }))
    const after = store.undo()
    old.reject(new Error('stale'))
    await before
    expect(useUndoStore.getState()).toMatchObject({ isUndoing: true, toast: null, undoStack: [] })
    fresh.resolve()
    await after
    expect(useUndoStore.getState().isUndoing).toBe(false)
    expect(useUndoStore.getState().redoStack).toHaveLength(1)
  })

  describe('push', () => {
    it('adds item to undoStack', () => {
      useUndoStore.getState().push(makeItem())
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
    })

    it('clears redoStack on push', () => {
      useUndoStore.setState({ redoStack: [makeItem()] })
      useUndoStore.getState().push(makeItem())
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })

    it('does not push when isUndoing is true', () => {
      useUndoStore.setState({ isUndoing: true })
      useUndoStore.getState().push(makeItem())
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
    })
  })

  describe('max stack size', () => {
    it('caps at 100 items, dropping oldest', () => {
      const items: UndoItem[] = []
      for (let i = 0; i < 105; i++) {
        const item = makeItem({ id: `item-${i}`, description: `Action ${i}` })
        items.push(item)
        useUndoStore.getState().push(item)
      }
      const stack = useUndoStore.getState().undoStack
      expect(stack).toHaveLength(100)
      // Oldest items should have been dropped (items 0-4)
      expect(stack[0]!.id).toBe('item-5')
      expect(stack[99]!.id).toBe('item-104')
    })
  })

  describe('undo / redo cycle', () => {
    it('undo moves item from undoStack to redoStack and calls undo()', async () => {
      const undoFn = vi.fn().mockResolvedValue(undefined)
      const item = makeItem({ undo: undoFn })
      useUndoStore.getState().push(item)

      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
      expect(useUndoStore.getState().redoStack).toHaveLength(1)
      expect(undoFn).toHaveBeenCalledOnce()
    })

    it('redo moves item from redoStack to undoStack and calls redo()', async () => {
      const redoFn = vi.fn().mockResolvedValue(undefined)
      const item = makeItem({ redo: redoFn })
      useUndoStore.getState().push(item)
      await useUndoStore.getState().undo()

      await useUndoStore.getState().redo()
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
      expect(redoFn).toHaveBeenCalledOnce()
    })

    it('undo with empty stack is a no-op', async () => {
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })

    it('redo with empty stack is a no-op', async () => {
      await useUndoStore.getState().redo()
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })
  })

  describe('redoTo', () => {
    it('redoes from the next step up to the one picked, oldest change first', async () => {
      const order: string[] = []
      const items = ['a', 'b', 'c'].map(id => makeItem({ id, redo: vi.fn(async () => { order.push(id) }) }))
      for (const item of items) useUndoStore.getState().push(item)
      await useUndoStore.getState().undoTo('a')
      expect(useUndoStore.getState().redoStack.map(i => i.id)).toEqual(['c', 'b', 'a'])
      await useUndoStore.getState().redoTo('b')
      expect(order).toEqual(['a', 'b'])
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['a', 'b'])
      expect(useUndoStore.getState().redoStack.map(i => i.id)).toEqual(['c'])
    })

    it('a failed step stays to be redone, and the ones before it stay redone', async () => {
      const b = makeItem({ id: 'b', redo: vi.fn(async () => { throw new Error('SQLITE_BUSY') }) })
      const c = makeItem({ id: 'c' })
      for (const item of [makeItem({ id: 'a' }), b, c]) useUndoStore.getState().push(item)
      await useUndoStore.getState().undoTo('a')
      await useUndoStore.getState().redoTo('c')
      expect(c.redo).not.toHaveBeenCalled()
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['a'])
      expect(useUndoStore.getState().redoStack.map(i => i.id)).toEqual(['c', 'b'])
    })
  })

  describe('undoTo', () => {
    it('undoes all items from top down to target (inclusive)', async () => {
      const undoFns = [vi.fn().mockResolvedValue(undefined), vi.fn().mockResolvedValue(undefined), vi.fn().mockResolvedValue(undefined)]
      const items = [
        makeItem({ id: 'a', undo: undoFns[0] }),
        makeItem({ id: 'b', undo: undoFns[1] }),
        makeItem({ id: 'c', undo: undoFns[2] }),
      ]
      for (const item of items) useUndoStore.getState().push(item)
      expect(useUndoStore.getState().undoStack).toHaveLength(3)

      // undoTo 'b' should undo 'c' and 'b' (2 items from top)
      await useUndoStore.getState().undoTo('b')
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
      expect(useUndoStore.getState().undoStack[0]!.id).toBe('a')
      expect(undoFns[2]).toHaveBeenCalledOnce()
      expect(undoFns[1]).toHaveBeenCalledOnce()
      expect(undoFns[0]).not.toHaveBeenCalled()
    })

    it('a step added while it runs survives, and the target is still undone (Q-085)', async () => {
      const late = makeItem({ id: 'late' })
      const b = makeItem({ id: 'b', undo: vi.fn(async () => { useUndoStore.getState().push(late, { evenWhileUndoing: true }) }) })
      const c = makeItem({ id: 'c' })
      for (const item of [makeItem({ id: 'a' }), b, c]) useUndoStore.getState().push(item)
      await useUndoStore.getState().undoTo('b')
      expect(c.undo).toHaveBeenCalledOnce()
      expect(b.undo).toHaveBeenCalledOnce()
      expect(late.undo).not.toHaveBeenCalled()
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['a', 'late'])
    })

    it('stops instead of undoing a step that landed on top mid-way (Q-085)', async () => {
      const late = makeItem({ id: 'late' })
      const b = makeItem({ id: 'b' })
      const c = makeItem({ id: 'c', undo: vi.fn(async () => { useUndoStore.getState().push(late, { evenWhileUndoing: true }) }) })
      for (const item of [makeItem({ id: 'a' }), b, c]) useUndoStore.getState().push(item)
      await useUndoStore.getState().undoTo('b')
      expect(c.undo).toHaveBeenCalledOnce()
      expect(late.undo).not.toHaveBeenCalled()
      expect(b.undo).not.toHaveBeenCalled()
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['a', 'b', 'late'])
    })

    it('a failed step goes back under a step added while it ran (Q-085)', async () => {
      const late = makeItem({ id: 'late' })
      const b = makeItem({ id: 'b', undo: vi.fn(async () => {
        useUndoStore.getState().push(late, { evenWhileUndoing: true })
        throw new Error('SQLITE_BUSY')
      }) })
      for (const item of [makeItem({ id: 'a' }), b]) useUndoStore.getState().push(item)
      await useUndoStore.getState().undoTo('b')
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['a', 'b', 'late'])
    })

    it('undoTo with nonexistent id is a no-op', async () => {
      useUndoStore.getState().push(makeItem({ id: 'x' }))
      await useUndoStore.getState().undoTo('nonexistent')
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
    })
  })

  describe('failure text (bug sweep S3)', () => {
    it('keeps developer wording out of the toast', async () => {
      useUndoStore.getState().push(makeItem({ undo: vi.fn().mockRejectedValue(new Error('Hard delete only allowed for recently-created rows')) }))
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().toast?.description).not.toMatch(/Hard delete/)
      expect(useUndoStore.getState().toast?.description).toMatch(/^Undo failed/)
    })

    it('passes a plain sentence through', async () => {
      useUndoStore.getState().push(makeItem({ undo: vi.fn().mockRejectedValue(new Error("That can't be undone any more.")) }))
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().toast?.description).toBe("Undo didn't work: That can't be undone any more.")
    })
  })

  describe('a step that can never be undone (Q-045)', () => {
    it('stays after one failure, and is taken off after a second plain failure so older steps work', async () => {
      const older = makeItem({ description: 'Older' })
      const gone = makeItem({ description: 'Gone', undo: vi.fn().mockRejectedValue(new Error('That column is no longer in the Trash.')) })
      useUndoStore.getState().push(older)
      useUndoStore.getState().push(gone)
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack.map(i => i.description)).toEqual(['Older', 'Gone'])
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack.map(i => i.description)).toEqual(['Older'])
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
      expect(useUndoStore.getState().toast?.description).toBe("Undo didn't work: That column is no longer in the Trash. That step was taken off the undo list.")
      await useUndoStore.getState().undo()
      expect(older.undo).toHaveBeenCalledTimes(1)
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
    })

    it('keeps a step that fails for a technical reason or because Pulse is read-only', async () => {
      const { ReadOnlyError } = await import('../../../src/renderer/utils/safeInvoke')
      const technical = makeItem({ undo: vi.fn().mockRejectedValue(new Error('SQLITE_BUSY: database is locked')) })
      useUndoStore.getState().push(technical)
      await useUndoStore.getState().undo()
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
      useUndoStore.setState({ undoStack: [] })
      const readOnly = makeItem({ undo: vi.fn().mockRejectedValue(new ReadOnlyError()) })
      useUndoStore.getState().push(readOnly)
      await useUndoStore.getState().undo()
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
    })

    it('keeps a step that fails twice for a passing reason main or the renderer words plainly (R3-01)', async () => {
      const passing = [
        'Pulse is busy for a moment. Please try again.',
        "Pulse can't reach its data folder. If it's on a USB drive or network folder, reconnect it and restart Pulse.",
        "Pulse can't save changes because its data file can't be written to. Close Pulse and open it again. If your data is on a USB drive, check that it's connected and not locked.",
        'The disk is full. Free up some space, then try again.',
        'Your computer ran out of memory. Close some other programs and try again.',
        "Pulse couldn't make that change. Your other work is saved. Try again, and if it keeps happening, restart Pulse.",
        "Pulse can't save changes right now.",
      ]
      for (const message of passing) {
        useUndoStore.setState({ undoStack: [], redoStack: [] })
        const step = makeItem({ undo: vi.fn().mockRejectedValue(new Error(message)) })
        useUndoStore.getState().push(step)
        await useUndoStore.getState().undo()
        await useUndoStore.getState().undo()
        await useUndoStore.getState().undo()
        expect(useUndoStore.getState().undoStack, message).toEqual([step])
        expect(useUndoStore.getState().toast?.description, message).toBe(`Undo didn't work: ${message}`)
      }
    })

    it('a failed undo keeps a step added while it ran (Q-085)', async () => {
      const late = makeItem({ id: 'late' })
      const failing = makeItem({ id: 'f', undo: vi.fn(async () => {
        useUndoStore.getState().push(late, { evenWhileUndoing: true })
        throw new Error('SQLITE_BUSY')
      }) })
      useUndoStore.getState().push(makeItem({ id: 'a' }))
      useUndoStore.getState().push(failing)
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['a', 'f', 'late'])
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })

    it('a failed redo keeps a step added while it ran, and redo ends with it (Q-085)', async () => {
      const late = makeItem({ id: 'late' })
      let pushLate = false
      const r = makeItem({ id: 'r', redo: vi.fn(async () => {
        if (pushLate) useUndoStore.getState().push(late, { evenWhileUndoing: true })
        throw new Error('SQLITE_BUSY')
      }) })
      useUndoStore.getState().push(r)
      await useUndoStore.getState().undo()
      await useUndoStore.getState().redo()
      expect(useUndoStore.getState().redoStack.map(i => i.id)).toEqual(['r'])
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
      pushLate = true
      await useUndoStore.getState().redo()
      expect(useUndoStore.getState().undoStack.map(i => i.id)).toEqual(['late'])
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })

    it('a success in between starts the count again', async () => {
      let fail = true
      const flaky = makeItem({ undo: vi.fn(async () => { if (fail) throw new Error('That record was deleted.') }) })
      useUndoStore.getState().push(flaky)
      await useUndoStore.getState().undo()
      fail = false
      await useUndoStore.getState().undo()
      expect(useUndoStore.getState().redoStack).toHaveLength(1)
    })
  })

  describe('clear', () => {
    it('empties both stacks', () => {
      useUndoStore.getState().push(makeItem())
      useUndoStore.getState().push(makeItem())
      useUndoStore.getState().clear()
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })
  })

  describe('pushWithToast', () => {
    it('sets toast with description and the step it belongs to', () => {
      const item = makeItem({ description: 'Deleted client' })
      useUndoStore.getState().pushWithToast(item)
      expect(useUndoStore.getState().toast).toEqual({ description: 'Deleted client', itemId: item.id })
    })

    it('carries a second action when one is given (Q4)', () => {
      const run = vi.fn()
      useUndoStore.getState().pushWithToast(makeItem({ description: 'Archived Jane' }), { action: { label: 'Add a reason…', run } })
      expect(useUndoStore.getState().toast?.action?.label).toBe('Add a reason…')
    })
  })

  describe('a toast only ever undoes the step it names (Q4)', () => {
    it('goes when a plain push lands on top of its step', () => {
      useUndoStore.getState().pushWithToast(makeItem({ description: 'Moved Jane to the Trash' }))
      useUndoStore.getState().push(makeItem({ description: 'Changed a cell' }))
      expect(useUndoStore.getState().toast).toBeNull()
      expect(useUndoStore.getState().undoStack).toHaveLength(2)
    })

    it('goes when coalesce puts a different step on top', () => {
      useUndoStore.getState().pushWithToast(makeItem({ description: 'Moved Jane to the Trash' }))
      useUndoStore.getState().coalesce(() => false, makeItem({ description: 'Changed a cell' }))
      expect(useUndoStore.getState().toast).toBeNull()
    })

    it('stays when coalesce replaces a step under it', () => {
      const older = makeItem({ id: 'older' })
      useUndoStore.getState().push(older)
      const named = makeItem({ description: 'Moved Jane to the Trash' })
      useUndoStore.getState().pushWithToast(named)
      useUndoStore.getState().coalesce(i => i.id === 'older', makeItem({ id: 'older' }))
      expect(useUndoStore.getState().toast?.itemId).toBe(named.id)
    })

    it('a new toast replaces the old one and names its own step', () => {
      useUndoStore.getState().pushWithToast(makeItem({ description: 'First' }))
      const second = makeItem({ description: 'Second' })
      useUndoStore.getState().pushWithToast(second)
      expect(useUndoStore.getState().toast).toEqual({ description: 'Second', itemId: second.id })
    })

    it('undoFromToast undoes the named step', async () => {
      const named = makeItem({ description: 'Moved Jane to the Trash' })
      useUndoStore.getState().pushWithToast(named)
      await useUndoStore.getState().undoFromToast()
      expect(named.undo).toHaveBeenCalledTimes(1)
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
    })

    it('undoFromToast does nothing to another step on top, and the toast goes', async () => {
      const named = makeItem({ description: 'Moved Jane to the Trash' })
      useUndoStore.getState().pushWithToast(named)
      const other = makeItem({ description: 'Changed a cell' })
      // As if the toast had been left behind (a stale state from before the fix)
      useUndoStore.setState(s => ({ undoStack: [...s.undoStack, other] }))
      await useUndoStore.getState().undoFromToast()
      expect(other.undo).not.toHaveBeenCalled()
      expect(named.undo).not.toHaveBeenCalled()
      expect(useUndoStore.getState().toast).toBeNull()
    })

    it('a failed undo keeps the step on top and lets the toast try it again', async () => {
      const named = makeItem({ description: 'Moved Jane to the Trash', undo: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined) })
      useUndoStore.getState().pushWithToast(named)
      await useUndoStore.getState().undoFromToast()
      expect(useUndoStore.getState().toast?.itemId).toBe(named.id)
      await useUndoStore.getState().undoFromToast()
      expect(named.undo).toHaveBeenCalledTimes(2)
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
    })

    it('a failed redo shows a toast with no Undo step', async () => {
      const item = makeItem({ redo: vi.fn().mockRejectedValue(new Error('boom')) })
      useUndoStore.setState({ redoStack: [item] })
      await useUndoStore.getState().redo()
      expect(useUndoStore.getState().toast?.itemId).toBeUndefined()
    })

    it('does not push or show toast when isUndoing', () => {
      useUndoStore.setState({ isUndoing: true })
      useUndoStore.getState().pushWithToast(makeItem({ description: 'Should not appear' }))
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
      expect(useUndoStore.getState().toast).toBeNull()
    })
  })

  describe('coalesce', () => {
    it('replaces existing item matched by predicate', () => {
      const original = makeItem({ id: 'orig', description: 'Changed cell [5]', contextId: 1 })
      useUndoStore.getState().push(original)

      const updated = makeItem({ id: 'orig', description: 'Changed cell [5]', contextId: 1 })
      useUndoStore.getState().coalesce(
        (item) => item.id === 'orig',
        updated,
      )
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
      expect(useUndoStore.getState().undoStack[0]).toBe(updated)
    })

    it('pushes as new item when no match', () => {
      useUndoStore.getState().push(makeItem({ id: 'existing' }))
      const newItem = makeItem({ id: 'new-one' })
      useUndoStore.getState().coalesce(
        (item) => item.id === 'nonexistent',
        newItem,
      )
      expect(useUndoStore.getState().undoStack).toHaveLength(2)
    })
  })

  describe('toast timing (UX D-28)', () => {
    it('stays 8 seconds', () => {
      expect(UNDO_TOAST_MS).toBe(8000)
    })

    it('goes after its time, but waits while held', () => {
      vi.useFakeTimers()
      try {
        useUndoStore.getState().pushWithToast(makeItem({ description: 'Snoozed task' }))
        vi.advanceTimersByTime(4000)
        useUndoStore.getState().holdToast(true)
        vi.advanceTimersByTime(20000)
        expect(useUndoStore.getState().toast?.description).toBe('Snoozed task')
        useUndoStore.getState().holdToast(false)
        vi.advanceTimersByTime(UNDO_TOAST_MS - 1)
        expect(useUndoStore.getState().toast).not.toBeNull()
        vi.advanceTimersByTime(1)
        expect(useUndoStore.getState().toast).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('dismissToast', () => {
    it('clears toast', () => {
      useUndoStore.setState({ toast: { description: 'test' } })
      useUndoStore.getState().dismissToast()
      expect(useUndoStore.getState().toast).toBeNull()
    })
  })

  describe('side effects', () => {
    it('undo voids case log entries via IPC', async () => {
      mockInvoke.mockResolvedValue(undefined)
      const item = makeItem({
        sideEffects: [{ type: 'void_case_log', caseLogId: 42 }],
      })
      useUndoStore.getState().push(item)

      await useUndoStore.getState().undo()
      // Should call CASE_LOG_VOID
      expect(mockInvoke).toHaveBeenCalledWith(
        'case-log:void',
        42,
        'Undone action',
      )
    })

    it('a failed undo leaves its note alone (AUDIT-023)', async () => {
      mockInvoke.mockResolvedValue({ ok: true, data: null })
      const item = makeItem({
        sideEffects: [{ type: 'void_case_log', caseLogId: 42 }],
        undo: vi.fn().mockRejectedValue(new Error("That can't be undone any more.")),
      })
      useUndoStore.getState().push(item)
      await useUndoStore.getState().undo()
      expect(mockInvoke).not.toHaveBeenCalledWith('case-log:void', 42, 'Undone action')
      expect(useUndoStore.getState().undoStack).toHaveLength(1)
    })

    it('a failed redo leaves its note voided (AUDIT-023)', async () => {
      mockInvoke.mockResolvedValue({ ok: true, data: null })
      const item = makeItem({
        sideEffects: [{ type: 'void_case_log', caseLogId: 42 }],
        redo: vi.fn().mockRejectedValue(new Error('nope')),
      })
      useUndoStore.getState().push(item)
      await useUndoStore.getState().undo()
      mockInvoke.mockClear()
      await useUndoStore.getState().redo()
      expect(mockInvoke).not.toHaveBeenCalledWith('case-log:unvoid', 42)
    })

    it('undoing back to a step leaves the failed step\'s note alone (AUDIT-023)', async () => {
      mockInvoke.mockResolvedValue({ ok: true, data: null })
      const first = makeItem({ sideEffects: [{ type: 'void_case_log', caseLogId: 1 }], undo: vi.fn().mockRejectedValue(new Error('nope')) })
      const second = makeItem({ sideEffects: [{ type: 'void_case_log', caseLogId: 2 }] })
      useUndoStore.getState().push(first)
      useUndoStore.getState().push(second)
      await useUndoStore.getState().undoTo(first.id)
      expect(mockInvoke).toHaveBeenCalledWith('case-log:void', 2, 'Undone action')
      expect(mockInvoke).not.toHaveBeenCalledWith('case-log:void', 1, 'Undone action')
    })
  })
})
