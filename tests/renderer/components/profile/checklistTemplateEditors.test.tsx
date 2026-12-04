// @vitest-environment jsdom
/**
 * Editing a checklist that came from a template file: the file stores each
 * item as plain text, and both editors must open with the words filled in,
 * not the right number of empty boxes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('../../../../src/renderer/utils/rendererLogger', () => ({
  rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const FROM_FILE = {
  id: 4, name: 'Shelve a returned book', description: null,
  items: '["Check for damage","Clear the due date","Put it back on its shelf"]',
  is_recurring: 0 as const, recurrence_days: null, is_system: 0 as const, created_at: '2026-12-01 10:00:00',
}
const invoke = vi.fn(async (channel: string) => channel === 'cl-template:get-all'
  ? { ok: true, data: [FROM_FILE] }
  : { ok: true, data: [] })
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true })
class RO { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', RO)
Element.prototype.scrollIntoView = function scrollIntoView() {}

import { ChecklistTemplateEditor } from '../../../../src/renderer/components/profile/ChecklistTemplateEditor'
import { TemplateManager } from '../../../../src/renderer/components/profile/Checklist'
import { setWords } from '../../vocabFixture'

beforeEach(() => { setWords() })
afterEach(() => cleanup())

const WORDS = ['Check for damage', 'Clear the due date', 'Put it back on its shelf']

describe('a checklist template that came from a template file', () => {
  it('opens in the Templates page editor with its items filled in', async () => {
    await act(async () => { render(<ChecklistTemplateEditor open template={FROM_FILE} onClose={() => {}} onSaved={() => {}} />) })
    for (const [i, word] of WORDS.entries()) {
      expect((screen.getByRole('textbox', { name: `Item ${i + 1} title` }) as HTMLInputElement).value).toBe(word)
    }
  })

  it("opens in a record's checklist template editor with its items filled in", async () => {
    await act(async () => { render(<TemplateManager onApply={() => {}} onClose={() => {}} />) })
    await act(async () => { fireEvent.click(await screen.findByTitle('Edit template')) })
    const values = screen.getAllByRole('textbox').map(b => (b as HTMLInputElement).value)
    for (const word of WORDS) expect(values).toContain(word)
  })
})
