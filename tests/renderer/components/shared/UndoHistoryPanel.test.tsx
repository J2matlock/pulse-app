// @vitest-environment jsdom
/** The action history panel: a redo entry redoes up to itself, not whichever step is next. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)

import { UndoHistoryPanel } from '../../../../src/renderer/components/shared/UndoHistoryPanel'
import { useUndoStore } from '../../../../src/renderer/stores/undoStore'
import type { UndoItem } from '../../../../src/renderer/stores/undoStore'
import { setWords } from '../../vocabFixture'

const done: string[] = []
function step(id: string): UndoItem {
  return {
    id, description: `Changed ${id}`, timestamp: Date.now(), category: 'silent', icon: 'pencil',
    undo: vi.fn().mockResolvedValue(undefined),
    redo: vi.fn(async () => { done.push(id) }),
  }
}

beforeEach(() => {
  setWords()
  done.length = 0
  useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
})
afterEach(() => cleanup())

describe('UndoHistoryPanel', () => {
  it('clicking the third redo entry redoes three steps, in order', async () => {
    for (const s of [step('A'), step('B'), step('C')]) useUndoStore.getState().push(s)
    await act(async () => { await useUndoStore.getState().undoTo('A') })
    const anchor = { current: document.createElement('div') }
    const onClose = vi.fn()
    render(<UndoHistoryPanel anchorRef={anchor} onClose={onClose} />)
    const entry = screen.getByText('Changed C').closest('button')!
    expect(entry.getAttribute('title')).toBe('Redo to here (3 actions)')
    expect(screen.getByText('Changed A').closest('button')!.getAttribute('title')).toBe('Redo this action')
    await act(async () => { fireEvent.click(entry) })
    expect(done).toEqual(['A', 'B', 'C'])
    expect(useUndoStore.getState().redoStack).toEqual([])
    expect(onClose).toHaveBeenCalled()
  })
})
