// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'

const mockInvoke = vi.fn()
const mockOn = vi.fn().mockReturnValue(() => {})

Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: mockOn },
  writable: true,
})

// Mock lucide-react
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)

// Mock react-hot-toast
vi.mock('react-hot-toast', () => {
  const fn = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() })
  return { default: fn }
})

// Mock undoStore
const pushUndo = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/renderer/stores/undoStore', () => ({
  useUndoStore: Object.assign(() => ({}), {
    getState: () => ({ push: pushUndo, pushWithToast: vi.fn() }),
  }),
}))

// Mock snippetExpander (the real one when a test turns it on)
const snippetMode = vi.hoisted(() => ({ real: false }))
vi.mock('../../../../src/renderer/utils/snippetExpander', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/renderer/utils/snippetExpander')>('../../../../src/renderer/utils/snippetExpander')
  return {
    ...actual,
    detectTrigger: (s: string) => snippetMode.real ? actual.detectTrigger(s) : null,
    matchSnippets: (...a: Parameters<typeof actual.matchSnippets>) => snippetMode.real ? actual.matchSnippets(...a) : [],
    expandVariables: (s: string, ...rest: unknown[]) => snippetMode.real ? actual.expandVariables(s, ...(rest as [string | undefined])) : s,
  }
})

import { CaseLog } from '../../../../src/renderer/components/profile/CaseLog'
import type { CaseLogEntry } from '../../../../src/shared/types'
import { setWords, setFeatures, EXISTING_FEATURES } from '../../vocabFixture'
import { checklistLogLine, isChecklistLogLine, LOG_FILTER_CHANGES, LOG_FILTER_CHECKLIST } from '../../../../src/shared/checklistLog'
import { renderSettled } from '../../renderSettled'
import { clearAllNoteDrafts, setNoteDraft } from '../../../../src/renderer/utils/noteDrafts'

function makeEntry(overrides: Partial<CaseLogEntry> = {}): CaseLogEntry {
  return {
    id: 1,
    row_id: 10,
    content: 'Called client about appointment.',
    log_type: 'phone',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    is_pinned: 0,
    follow_up_date: null,
    follow_up_completed: 0,
    original_content: null,
    edited_at: null,
    voided_at: null,
    voided_reason: null,
    source_action_id: null,
    ...overrides,
  }
}

beforeEach(() => { setWords() })

describe('CaseLog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Default: return empty entries for CASE_LOG_GET and empty snippets
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: [] })
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })
  })

  it('saves a note in one of the workspace\'s formats as one entry with headings', async () => {
    mockInvoke.mockImplementation((channel: string, arg?: unknown) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: [] })
      if (channel === 'case-log:create') return Promise.resolve({ ok: true, data: makeEntry({ id: 9 }) })
      if (channel === 'settings:get' && arg === 'note_formats') return Promise.resolve({ ok: true, data: JSON.stringify([{ id: 'visit', name: 'Visit', fields: ['Seen', 'Asked', 'Next'] }]) })
      return Promise.resolve({ ok: true, data: null })
    })
    await renderSettled(<CaseLog rowId={10} />)
    // When and Format sit under "More options" so Add stays on screen (C-12)
    expect(screen.queryByLabelText('Format')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /More options/ }))
    expect(await screen.findByRole('option', { name: 'Visit — Seen, Asked, Next' })).toBeTruthy()
    // Pulse offers no formats of its own
    expect(screen.queryByRole('option', { name: /^DAP/ })).toBeNull()
    expect(screen.queryByRole('option', { name: /Edit formats/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit formats' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'visit' } })
    fireEvent.change(screen.getByLabelText('Seen'), { target: { value: 'At home' } })
    fireEvent.change(screen.getByLabelText('Next'), { target: { value: 'Call Friday' } })
    fireEvent.click(screen.getByTitle('Add a case note'))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('case-log:create', 10, 'Seen: At home\n\nNext: Call Friday', 'note', null, { minutes: null, miles: null, extra: {} }, null, true))
    // The format isn't remembered across records (C-06): nothing is saved, and another record's box is free text
    expect(mockInvoke).not.toHaveBeenCalledWith('settings:update', 'note_format_last', expect.anything())
    await renderSettled(<CaseLog rowId={11} />)
    expect(screen.getAllByPlaceholderText(/Add a note entry/).length).toBeGreaterThan(0)
  })

  it('keeps earlier text and its headings when changing formats, including back to free text', async () => {
    const original = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation(async (ch: string, key: unknown) => {
      if (ch === 'settings:get' && key === 'note_formats') return { ok: true, data: JSON.stringify([
        { id: 'visit', name: 'Visit', fields: ['Seen', 'Next'] },
        { id: 'call', name: 'Call', fields: ['Caller'] },
      ]) }
      if (ch === 'case-log:create') return { ok: true, data: makeEntry({ id: 90 }) }
      return original(ch)
    })
    await renderSettled(<CaseLog rowId={100} />)
    fireEvent.change(screen.getByPlaceholderText(/Add a note entry/), { target: { value: 'Met Friday' } })
    fireEvent.click(screen.getByRole('button', { name: /More options/ }))
    const picker = screen.getByLabelText('Format')
    fireEvent.change(picker, { target: { value: 'visit' } })
    expect(screen.getByDisplayValue('Met Friday')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Next'), { target: { value: 'Check Monday' } })
    fireEvent.change(picker, { target: { value: 'call' } })
    expect((screen.getByLabelText('Text before the headings') as HTMLTextAreaElement).value).toBe('Met Friday\n\nNext: Check Monday')
    fireEvent.change(screen.getByLabelText('Caller'), { target: { value: 'Lee' } })
    fireEvent.change(picker, { target: { value: '' } })
    const content = 'Met Friday\n\nNext: Check Monday\n\nCaller: Lee'
    expect((screen.getByPlaceholderText(/Add a note entry/) as HTMLTextAreaElement).value).toBe(content)
    fireEvent.click(screen.getByTitle('Add a case note'))
    await waitFor(() => expect(mockInvoke.mock.calls.find(([ch]) => ch === 'case-log:create')?.[2]).toBe(content))
  })

  it('keeps a draft editable after its format is removed', async () => {
    setNoteDraft(101, { format: 'removed', content: '', fieldValues: ['', 'Check Monday'], followUp: '', minutes: '', miles: '', extra: {} })
    await renderSettled(<CaseLog rowId={101} />)
    const input = screen.getByDisplayValue('Check Monday') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'Check Friday' } })
    expect(input.value).toBe('Check Friday')
    clearAllNoteDrafts()
  })

  it('replays an added note across the delete window and never voids on an ordinary error', async () => {
    let removed = 0
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === 'case-log:get') return { ok: true, data: [] }
      if (channel === 'case-log:create') return { ok: true, data: makeEntry({ id: 99 }) }
      if (channel === 'case-log:delete') {
        if (++removed === 1) return { ok: false, error: 'Busy' }
        return { ok: true, data: { reverted_dates: [], voided: removed > 2 } }
      }
      return { ok: true, data: null }
    })
    await renderSettled(<CaseLog rowId={10} />)
    fireEvent.change(screen.getByPlaceholderText(/Add a note entry/), { target: { value: 'Follow up' } })
    fireEvent.click(screen.getByTitle('Add a case note'))
    await waitFor(() => expect(pushUndo).toHaveBeenCalledOnce())
    const step = pushUndo.mock.calls[0]![0] as { undo(): Promise<void>; redo(): Promise<void> }
    await expect(step.undo()).rejects.toThrow('Busy')
    await step.undo()
    await step.redo()
    await step.undo()
    await step.redo()
    expect(mockInvoke.mock.calls.filter(([channel]) => ['case-log:restore', 'case-log:void', 'case-log:unvoid'].includes(channel))).toEqual([
      ['case-log:restore', expect.objectContaining({ id: 99 })],
      ['case-log:unvoid', 99, { undoOnly: true }],
    ])
  })

  it('snippets expand in the headed fields of a note format too', async () => {
    snippetMode.real = true
    try {
      mockInvoke.mockImplementation((channel: string, arg?: unknown) => {
        if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: [] })
        if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [{ id: 1, trigger_text: 'fu', expansion: 'Follow up next week', category: null }] })
        if (channel === 'settings:get' && arg === 'note_formats') return Promise.resolve({ ok: true, data: JSON.stringify([{ id: 'visit', name: 'Visit', fields: ['Seen', 'Plan'] }]) })
        return Promise.resolve({ ok: true, data: null })
      })
      await renderSettled(<CaseLog rowId={10} clientName="Ana" />)
      fireEvent.click(screen.getByRole('button', { name: /More options/ }))
      await screen.findByRole('option', { name: 'Visit — Seen, Plan' })
      fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'visit' } })
      const plan = screen.getByLabelText('Plan') as HTMLTextAreaElement
      plan.focus()
      fireEvent.change(plan, { target: { value: 'Next: /fu', selectionStart: 9, selectionEnd: 9 } })
      fireEvent.keyDown(plan, { key: 'Tab' })
      await waitFor(() => expect((screen.getByLabelText('Plan') as HTMLTextAreaElement).value).toBe('Next: Follow up next week'))
      expect((screen.getByLabelText('Seen') as HTMLTextAreaElement).value).toBe('')
    } finally { snippetMode.real = false }
  })

  it('keeps the save hint as static text under the box, not in the placeholder (C-12)', async () => {
    await renderSettled(<CaseLog rowId={10} />)
    expect(screen.getByText(/Ctrl\+Enter saves/)).toBeTruthy()
    expect((screen.getByPlaceholderText(/Add a note entry/) as HTMLTextAreaElement).placeholder).not.toMatch(/Ctrl/)
  })

  it('offers time tracking when a note mentions minutes and time is off', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: [] })
      if (channel === 'case-log:create') return Promise.resolve({ ok: true, data: makeEntry({ id: 9 }) })
      return Promise.resolve({ ok: true, data: null })
    })
    await renderSettled(<CaseLog rowId={10} />)
    fireEvent.change(screen.getByPlaceholderText(/Add a note entry/), { target: { value: 'Phone call, 45 min' } })
    fireEvent.click(screen.getByTitle('Add a case note'))
    expect(await screen.findByText(/mentions time/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy()
  })

  it('makes one offer for a note with time and miles, time first, in the workspace words (Q1b)', async () => {
    setWords({ record: { one: 'job', many: 'jobs', article: 'a' }, activity: { one: 'work note', many: 'work notes', article: 'a' } })
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: [] })
      if (channel === 'case-log:create') return Promise.resolve({ ok: true, data: makeEntry({ id: 9 }) })
      return Promise.resolve({ ok: true, data: null })
    })
    await renderSettled(<CaseLog rowId={10} />)
    fireEvent.change(screen.getByPlaceholderText(/Add a note entry/), { target: { value: 'Drove 12 miles, 45 min visit' } })
    fireEvent.click(screen.getByTitle('Add a work note'))
    expect(await screen.findByText('This work note mentions time. Record minutes on work notes and total them each month?')).toBeTruthy()
    expect(screen.queryByText(/mentions miles/)).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Turn on' })).toHaveLength(1)
  })

  it('renders the Case Log header', async () => {
    await renderSettled(<CaseLog rowId={10} />)
    expect(screen.getByText('Case log')).toBeTruthy()
  })

  it('uses generic words in a new workspace', async () => {
    setWords({})
    await renderSettled(<CaseLog rowId={10} />)
    expect(screen.getByText('Activity log')).toBeTruthy()
    expect(screen.getByTitle('Add a note')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('No notes yet')).toBeTruthy())
    // No formats saved, so no Format control: Pulse offers none of its own
    expect(screen.queryByLabelText('Format')).toBeNull()
  })

  it('shows empty state when no entries', async () => {
    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      expect(screen.getByText('No case notes yet')).toBeTruthy()
    })
  })

  it('renders case log entries', async () => {
    const entries = [
      makeEntry({ id: 1, content: 'First entry' }),
      makeEntry({ id: 2, content: 'Second entry' }),
    ]
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: entries })
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })

    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      expect(screen.getByText('First entry')).toBeTruthy()
      expect(screen.getByText('Second entry')).toBeTruthy()
    })
  })

  it('shows entry count in header', async () => {
    const entries = [
      makeEntry({ id: 1, content: 'Entry one' }),
      makeEntry({ id: 2, content: 'Entry two' }),
      makeEntry({ id: 3, content: 'Entry three' }),
    ]
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: entries })
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })

    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      expect(screen.getByText('(3)')).toBeTruthy()
    })
  })

  it('search filters entries by content', async () => {
    const entries = [
      makeEntry({ id: 1, content: 'Called about housing' }),
      makeEntry({ id: 2, content: 'Meeting with doctor' }),
    ]
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
      // Search runs in the database (1.31): this stands in for it
      if (channel === 'case-log:get') { const q = (args[5] as { query?: string } | undefined)?.query ?? ''; return Promise.resolve({ ok: true, data: entries.filter(e => e.content.toLowerCase().includes(q.toLowerCase())) }) }
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })

    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      expect(screen.getByText('Called about housing')).toBeTruthy()
    })

    const searchInput = screen.getByPlaceholderText('Search case log…')
    fireEvent.change(searchInput, { target: { value: 'doctor' } })

    await waitFor(() => expect(screen.queryByText('Called about housing')).toBeNull())
    expect(screen.getByText('Meeting with doctor')).toBeTruthy()
    expect(mockInvoke).toHaveBeenCalledWith('case-log:get', 10, false, false, 51, 0, { query: 'doctor', oldestFirst: false })
  })

  it('shows "No entries match your search" when search has no results', async () => {
    const entries = [makeEntry({ id: 1, content: 'Some note' })]
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
      // Search runs in the database (1.31): this stands in for it
      if (channel === 'case-log:get') { const q = (args[5] as { query?: string } | undefined)?.query ?? ''; return Promise.resolve({ ok: true, data: entries.filter(e => e.content.toLowerCase().includes(q.toLowerCase())) }) }
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })

    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      expect(screen.getByText('Some note')).toBeTruthy()
    })

    const searchInput = screen.getByPlaceholderText('Search case log…')
    fireEvent.change(searchInput, { target: { value: 'nonexistent' } })

    expect(await screen.findByText('No entries match your search.')).toBeTruthy()
  })

  it('with "Changes only" showing nothing, does not claim the record has no notes', async () => {
    const entries = [makeEntry({ id: 1, content: 'Some note' })]
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel === 'case-log:get') {
        const opts = args[5] as { logType?: string } | undefined
        return Promise.resolve({ ok: true, data: opts?.logType === LOG_FILTER_CHANGES ? [] : entries })
      }
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })

    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => expect(screen.getByText('Some note')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('What to show'), { target: { value: 'changes' } })
    expect(await screen.findByText(/Nothing of this kind yet/)).toBeTruthy()
    expect(screen.queryByText('No case notes yet')).toBeNull()
  })

  describe('checklist items have their own "Show" choice', () => {
    /** A log with a note, a column change and two checklist lines; main's filters answer like the real handler */
    const log = [
      makeEntry({ id: 1, content: 'Home visit went well', log_type: 'visit' }),
      makeEntry({ id: 2, content: 'Status changed from Open to Active', log_type: 'system' }),
      makeEntry({ id: 3, content: checklistLogLine(true, 'Call doctor'), log_type: 'system' }),
      makeEntry({ id: 4, content: checklistLogLine(false, 'Call doctor'), log_type: 'system' }),
    ]
    const shown = (includeSystem: boolean, logType?: string) => log.filter(e =>
      logType === LOG_FILTER_CHECKLIST ? isChecklistLogLine(e)
        : logType === LOG_FILTER_CHANGES ? e.log_type === 'system' && !isChecklistLogLine(e)
          : logType ? e.log_type === logType
            : includeSystem || e.log_type !== 'system')
    function answerLikeMain(checklistLines = 2) {
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
        const opts = (channel === 'case-log:get' ? args[5] : args[3]) as { logType?: string } | undefined
        if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: shown(!!args[1], opts?.logType) })
        if (channel === 'case-log:counts') {
          return Promise.resolve({ ok: true, data: { total: shown(!!args[1], opts?.logType).length, changes: 1 + checklistLines, checklist: checklistLines, voided: 0 } })
        }
        if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
        return Promise.resolve({ ok: true, data: null })
      })
    }
    const lastGetFilter = () => {
      const calls = mockInvoke.mock.calls.filter(c => c[0] === 'case-log:get')
      const last = calls[calls.length - 1]!
      return { includeSystem: last[2], logType: (last[6] as { logType?: string }).logType }
    }

    it('lists them alone, keeps them out of "Column changes only", and shows all three together', async () => {
      answerLikeMain()
      await renderSettled(<CaseLog rowId={10} />)
      await waitFor(() => expect(screen.getByText('Home visit went well')).toBeTruthy())
      const select = screen.getByLabelText('What to show') as HTMLSelectElement
      expect(within(select).getByRole('option', { name: 'Case notes, column changes and checklist items' })).toBeTruthy()
      expect(within(select).getByRole('option', { name: 'Column changes only' })).toBeTruthy()
      // "Notes only" says what it hides, by kind
      expect(screen.getByText('1 change and 2 checklist items are hidden —')).toBeTruthy()

      fireEvent.change(select, { target: { value: LOG_FILTER_CHECKLIST } })
      await waitFor(() => expect(screen.getByText('Completed checklist item: Call doctor')).toBeTruthy())
      expect(screen.getByText('Reopened checklist item: Call doctor')).toBeTruthy()
      expect(screen.queryByText('Status changed from Open to Active')).toBeNull()
      expect(screen.queryByText('Home visit went well')).toBeNull()
      expect(lastGetFilter()).toEqual({ includeSystem: true, logType: LOG_FILTER_CHECKLIST })

      fireEvent.change(select, { target: { value: 'changes' } })
      await waitFor(() => expect(screen.getByText('Status changed from Open to Active')).toBeTruthy())
      expect(screen.queryByText(/checklist item: Call doctor/)).toBeNull()
      expect(lastGetFilter()).toEqual({ includeSystem: true, logType: LOG_FILTER_CHANGES })

      fireEvent.change(select, { target: { value: 'everything' } })
      await waitFor(() => expect(screen.getByText('Completed checklist item: Call doctor')).toBeTruthy())
      expect(screen.getByText('Status changed from Open to Active')).toBeTruthy()
      expect(screen.getByText('Home visit went well')).toBeTruthy()
      expect(lastGetFilter()).toEqual({ includeSystem: true, logType: undefined })
    })

    it('with Checklists off, offers the choice only while the record has checklist lines', async () => {
      setFeatures({ ...EXISTING_FEATURES, checklists: false })
      answerLikeMain(0)
      const { unmount } = await renderSettled(<CaseLog rowId={10} />)
      let select = screen.getByLabelText('What to show') as HTMLSelectElement
      await waitFor(() => expect(within(select).getByRole('option', { name: 'Case notes and column changes' })).toBeTruthy())
      expect(within(select).queryByRole('option', { name: 'Checklist items only' })).toBeNull()
      expect(screen.getByText('1 change is hidden —')).toBeTruthy()
      unmount()

      answerLikeMain(2)
      await renderSettled(<CaseLog rowId={10} />)
      select = screen.getByLabelText('What to show') as HTMLSelectElement
      await waitFor(() => expect(within(select).getByRole('option', { name: 'Checklist items only' })).toBeTruthy())
      expect(within(select).getByRole('option', { name: 'Case notes, column changes and checklist items' })).toBeTruthy()
    })
  })

  it('shows pinned section when entries are pinned', async () => {
    const entries = [
      makeEntry({ id: 1, content: 'Pinned entry', is_pinned: 1 }),
      makeEntry({ id: 2, content: 'Unpinned entry', is_pinned: 0 }),
    ]
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: entries })
      if (channel === 'snippet:get-all') return Promise.resolve({ ok: true, data: [] })
      return Promise.resolve({ ok: true, data: null })
    })

    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      expect(screen.getByText(/Pinned \(1\)/)).toBeTruthy()
    })
  })

  it('add button is disabled when content is empty', async () => {
    await renderSettled(<CaseLog rowId={10} />)
    await waitFor(() => {
      const addBtn = screen.getByText('Add')
      expect((addBtn as HTMLButtonElement).disabled).toBe(true)
    })
  })

  it('renders type selector buttons', async () => {
    await renderSettled(<CaseLog rowId={10} />)
    // The kinds also appear in the list's "Show" menu, so look in the note box
    const box = within(screen.getByTestId('note-composer'))
    expect(box.getByText('Note')).toBeTruthy()
    expect(box.getByText('Phone')).toBeTruthy()
    expect(box.getByText('Meeting')).toBeTruthy()
    expect(box.getByText('Email')).toBeTruthy()
    expect(box.getByText('Visit')).toBeTruthy()
  })
})

describe('CaseLog — a late contact opens the note box with its kind (Q2)', () => {
  const visit = { typeKey: 'visit', columnName: 'Last Face-to-Face', daysLate: 12 }
  let lastType: string | null = null
  beforeEach(() => {
    vi.clearAllMocks()
    clearAllNoteDrafts()
    lastType = null
    mockInvoke.mockImplementation((channel: string, key?: string) => {
      if (channel === 'case-log:get') return Promise.resolve({ ok: true, data: [] })
      if (channel === 'settings:get' && key === 'note_type_last') return Promise.resolve({ ok: true, data: lastType })
      return Promise.resolve({ ok: true, data: null })
    })
  })
  const pressed = (name: string, i = 0) => within(screen.getAllByTestId('note-composer')[i]!).getByRole('button', { name }).getAttribute('aria-pressed')

  it('opens the box with the kind picked and says why, without moving focus or remembering the kind', async () => {
    const focusRef = { current: null as (() => void) | null }
    await renderSettled(<CaseLog rowId={70} focusRef={focusRef} suggestion={visit} />)
    expect(screen.getByRole('region', { name: 'New case note' }).hidden).toBe(false)
    expect(pressed('Visit')).toBe('true')
    expect(screen.getByTestId('note-suggestion').textContent).toBe('Last Face-to-Face is 12 days overdue, so Visit is picked.')
    expect(document.activeElement).toBe(document.body)
    expect(mockInvoke).not.toHaveBeenCalledWith('settings:update', 'note_type_last', expect.anything())
  })

  it('wins over the remembered kind, whichever loads first', async () => {
    lastType = 'phone'
    await renderSettled(<CaseLog rowId={71} suggestion={visit} />)
    expect(pressed('Visit')).toBe('true')
    // A suggestion arriving after the remembered kind loaded wins too
    const { rerender } = await renderSettled(<CaseLog rowId={72} suggestion={null} />)
    expect(pressed('Phone', 1)).toBe('true')
    rerender(<CaseLog rowId={72} suggestion={visit} />)
    expect(pressed('Visit', 1)).toBe('true')
  })

  it('with no kind to pick, opens the box with the reason only', async () => {
    await renderSettled(<CaseLog rowId={73} focusRef={{ current: null }} suggestion={{ typeKey: null, columnName: 'Last Contact', daysLate: 1 }} />)
    expect(screen.getByRole('region', { name: 'New case note' }).hidden).toBe(false)
    expect(screen.getByTestId('note-suggestion').textContent).toBe('Last Contact is 1 day overdue.')
    expect(pressed('Note')).toBe('true')
  })

  it('an unsaved draft wins over a suggestion', async () => {
    setNoteDraft(74, { content: 'Half-written', fieldValues: [], followUp: '', minutes: '', miles: '', extra: {} })
    await renderSettled(<CaseLog rowId={74} suggestion={visit} />)
    expect((screen.getByPlaceholderText(/Add a note entry/) as HTMLTextAreaElement).value).toBe('Half-written')
    expect(pressed('Note')).toBe('true')
    expect(screen.queryByTestId('note-suggestion')).toBeNull()
  })

  it('applies once: a later suggestion does not re-pick, and a chip picked by hand works as always', async () => {
    const { rerender } = await renderSettled(<CaseLog rowId={75} suggestion={visit} />)
    // After the note is saved the deadline is met: the reason goes, nothing re-opens or re-picks
    rerender(<CaseLog rowId={75} suggestion={null} />)
    expect(screen.queryByTestId('note-suggestion')).toBeNull()
    rerender(<CaseLog rowId={75} suggestion={{ typeKey: 'phone', columnName: 'Last Phone Call', daysLate: 2 }} />)
    expect(pressed('Visit')).toBe('true')
    fireEvent.click(within(screen.getByTestId('note-composer')).getByRole('button', { name: 'Email' }))
    expect(pressed('Email')).toBe('true')
    expect(mockInvoke).toHaveBeenCalledWith('settings:update', 'note_type_last', 'email')
  })
})
