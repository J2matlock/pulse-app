// @vitest-environment jsdom
/**
 * "Write a help note for this setup…": the editor in the help window, what it
 * sends to main, the note listed and opened afterwards, deleted with Undo,
 * and the "where to begin" path on a workspace with no lists.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import { pulseEvents } from '../../../src/renderer/events'
import { saveNote } from '../../../src/renderer/components/help/helpNotes'
import { HelpHost } from '../../../src/renderer/components/help/HelpHost'
import { useHelpStore } from '../../../src/renderer/stores/helpStore'
import { useUndoStore } from '../../../src/renderer/stores/undoStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import { setWords, setFeatures } from '../vocabFixture'
import { noteFromDraft, emptyDraft, draftFromNote, targetKey } from '../../../src/shared/help/noteDraft'
import type { GridGetFullResult } from '../../../src/shared/ipc-contract'

const SETUP = {
  lists: [{ name: 'Units', kind: 'thing', one: 'unit', many: 'units', description: null, columns: ['Unit', 'Paid through'],
    stage: { column: 'Status', stages: [{ value: 'Free', done: false, onEnter: [] }, { value: 'Rented', done: false, onEnter: [] }] },
    rules: [], forms: [{ name: 'Take a payment', also: [] }] }],
  reports: [{ name: 'Rent owed', list: 'Units', about: null }], checklists: [], letters: [],
}

// The prerequisite guide opens this list through the real grid store.
const units: GridGetFullResult = {
  grid: {
    id: 4, name: 'Units', record_kind: 'thing', description: null, created_at: '', updated_at: '',
    sort_config: '[]', filter_config: '[]', column_order: '[1]', frozen_columns: 1, row_height: 'comfortable',
    show_gridlines: 1, show_row_numbers: 1, show_alternating_rows: 1, position: 0, is_active: 1, acuity_enabled: 0,
  },
  columns: [{
    id: 1, grid_id: 4, name: 'Unit', column_type: 'text', width: 150, position: 0,
    is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: 1, default_value: null,
    description: null, config: '{}', conditional_format: '[]', created_at: '',
  }],
  hiddenColumns: [], rows: [], acuityLevels: [], cellFormats: [], rowTagsMap: {}, savedViews: [],
  customGroups: null, tagsColSetting: null, viewModeSetting: null, sampleRows: {},
}

let notes: Array<Record<string, unknown>> = []
let setup: unknown = SETUP
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'grid:get-full' && args[0] === units.grid.id) return { ok: true, data: units }
  if (channel === 'deadlines:grid-context') return { ok: true, data: useGridStore.getInitialState().deadlineContext }
  if (channel === 'help:setup-summary') return { ok: true, data: setup }
  if (channel === 'starter:tips-list') return { ok: true, data: notes }
  if (channel === 'help:note-save') {
    const [id, note] = args as [number | null, Record<string, unknown>]
    const was = notes.find(n => n.id === id)
    // A template's tip stays the template's (main marks it changed); a new one is a note written here
    const saved = was && !was.own ? { ...note, id, changed: true } : { ...note, id: id ?? 41, own: true }
    notes = [...notes.filter(n => n.id !== saved.id), saved]
    return { ok: true, data: saved }
  }
  if (channel === 'help:note-delete') {
    const tip = notes.find(n => n.id === args[0])!
    notes = notes.filter(n => n !== tip)
    return { ok: true, data: { tip, templateId: '', position: 0 } }
  }
  if (channel === 'help:note-restore') {
    const d = args[0] as { tip: Record<string, unknown> }
    notes = [...notes, d.tip]
    return { ok: true, data: d.tip }
  }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

async function settle() { await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }
const App = () => <MemoryRouter initialEntries={['/grid']}><HelpHost /></MemoryRouter>

beforeEach(() => {
  vi.useFakeTimers()
  setWords()
  setFeatures()
  notes = []
  setup = SETUP
  invoke.mockClear()
  try { localStorage.clear() } catch { /* jsdom has it */ }
  useHelpStore.setState({ open: false, minimized: false, topicId: null, section: null, query: '', guide: null, noteDraft: null, tips: [], runtimeTopics: [] })
  useUndoStore.setState({ undoStack: [], redoStack: [], toast: null })
  useGridStore.setState(useGridStore.getInitialState())
})
afterEach(() => { vi.useRealTimers() })

describe('a help note written in the app', () => {
  it('drops replies from a locked workspace, including an unfinished note save', async () => {
    const pending = useHelpStore.getState().loadRuntime()
    const saving = saveNote(null, { title: 'A private note', body: 'How we work' }, null)
    pulseEvents.emit('app:locked')
    await pending
    expect(await saving).toBeNull()
    expect(useHelpStore.getState().runtimeTopics).toEqual([])
    expect(useHelpStore.getState().setup.lists).toEqual([])
    expect(useUndoStore.getState().undoStack).toEqual([])
  })

  it('accepts only the newest setup reply', async () => {
    let release!: () => void
    invoke.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ ok: true, data: [{ id: 5, title: 'Outdated', body: 'Old' }] })
    }))
    const earlier = useHelpStore.getState().loadRuntime()
    setup = { ...SETUP, lists: [] }
    await useHelpStore.getState().loadRuntime()
    release()
    await earlier
    expect(useHelpStore.getState().setup.lists).toEqual([])
    expect(useHelpStore.getState().tips).toEqual([])
  })

  it('restores a created note by id before replaying an edit to it', async () => {
    const before = await saveNote(null, { title: 'Deposit', body: 'First' }, null)
    await saveNote(before!.id!, { title: 'Deposit', body: 'Revised' }, before)
    await useUndoStore.getState().undo()
    await useUndoStore.getState().undo()
    expect(notes).toEqual([])
    await useUndoStore.getState().redo()
    expect(invoke).toHaveBeenCalledWith('help:note-restore', expect.objectContaining({ tip: before }))
    await useUndoStore.getState().redo()
    expect(notes).toEqual([{ ...before, body: 'Revised' }])
  })

  it('is written in the help window with a step pointing at the setup\'s own form, saved, opened and found', async () => {
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    fireEvent.click(within(win).getByRole('button', { name: 'Write a help note for this setup…' }))
    fireEvent.change(within(win).getByLabelText('Title'), { target: { value: 'How we take a deposit' } })
    // Saving with what it is left blank says what to fill in
    fireEvent.click(within(win).getByRole('button', { name: 'Save the help note' }))
    expect(within(win).getByRole('alert').textContent).toContain('what this is about')
    fireEvent.change(within(win).getByLabelText('What it is'), { target: { value: 'Half the rent up front holds a unit.' } })
    fireEvent.change(within(win).getByLabelText('Questions people would ask'), { target: { value: 'take a deposit\ncustomer pays half now\nhold a unit' } })
    fireEvent.change(within(win).getByLabelText('When you would do this'), { target: { value: 'every-day' } })
    const step = within(win).getByRole('group', { name: 'Step 1' })
    fireEvent.change(within(step).getByLabelText('What to do'), { target: { value: 'Click "Use a form", then Take a payment.' } })
    fireEvent.change(within(step).getByLabelText('What it is for'), { target: { value: 'The deposit is a payment.' } })
    fireEvent.change(within(step).getByLabelText('What happens next'), { target: { value: 'The form opens.' } })
    const select = within(step).getByLabelText('What it points at') as HTMLSelectElement
    expect([...select.options].map(o => o.text)).toEqual(expect.arrayContaining(['The form Take a payment', 'The Rented stage on the board', 'The Rent owed report', 'The Paid through column']))
    fireEvent.change(select, { target: { value: targetKey({ list: 'Units', form: 'Take a payment' }) } })
    fireEvent.click(within(win).getByRole('button', { name: 'Add more for those who want it' }))
    fireEvent.change(within(win).getByLabelText('What it does not do'), { target: { value: 'It does not take card payments.' } })
    fireEvent.click(within(win).getByRole('button', { name: 'Save the help note' }))
    await settle()

    const sent = invoke.mock.calls.find(c => c[0] === 'help:note-save')!
    expect(sent[1]).toBeNull()
    expect(sent[2]).toEqual({
      title: 'How we take a deposit', body: 'Half the rent up front holds a unit.',
      asks: ['take a deposit', 'customer pays half now', 'hold a unit'],
      steps: [{ do: 'Click "Use a form", then Take a payment.', why: 'The deposit is a payment.', next: 'The form opens.', target: { list: 'Units', form: 'Take a payment' } }],
      when: 'every-day', sections: { not: ['It does not take card payments.'] },
    })
    // It opens as a topic, with its "Show me", its when, and its section closed
    expect(within(win).getByRole('heading', { name: 'How we take a deposit' })).toBeTruthy()
    expect(win.textContent).toContain('Every day')
    expect(within(win).getByRole('button', { name: 'Show me' })).toBeTruthy()
    expect(within(win).getByRole('button', { name: 'What it does not do', expanded: false })).toBeTruthy()
    expect(useUndoStore.getState().undoStack.at(-1)?.description).toBe('Wrote the help note How we take a deposit')
    // Found by the search, as one of yours
    act(() => useHelpStore.getState().ask('customer pays half now'))
    await settle()
    const first = within(screen.getByRole('list', { name: 'Answers, best first' })).getAllByRole('button')[0]!
    expect(first.textContent).toContain('How we take a deposit')
    expect(first.textContent).toContain('Your help note')
  })

  it('is listed under Your help notes, deleted at once, and Undo brings it back', async () => {
    notes = [{ id: 5, own: true, title: 'Closing up', body: 'Lock the gate.' }]
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const region = screen.getByRole('region', { name: 'This setup' })
    expect(region.textContent).toContain('Your help notes')
    fireEvent.click(within(region).getByRole('button', { name: 'Delete the help note Closing up' }))
    await settle()
    expect(screen.getByRole('region', { name: 'This setup' }).textContent).not.toContain('Closing up')
    await act(async () => { await useUndoStore.getState().undo() })
    await settle()
    expect(screen.getByRole('region', { name: 'This setup' }).textContent).toContain('Closing up')
  })
})

describe("a template's own tip", () => {
  it('can be changed in This setup, says yours is kept on update, and is marked Changed by you', async () => {
    notes = [{ id: 7, title: 'Taking a payment', body: 'Open the unit and use the form.', asks: ['take a payment', 'renter paid', 'record rent'] }]
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const region = screen.getByRole('region', { name: 'This setup' })
    expect(region.textContent).toContain('Tips from your template')
    expect(within(region).queryByTestId('tip-changed')).toBeNull()
    // Template tips can't be deleted from here, only changed
    expect(within(region).queryByRole('button', { name: 'Delete the help note Taking a payment' })).toBeNull()
    fireEvent.click(within(region).getByRole('button', { name: 'Change the tip Taking a payment' }))
    await settle()
    expect(screen.getByRole('heading', { name: 'Change this tip from your template' })).toBeTruthy()
    expect(screen.getByTestId('tip-change-kept').textContent).toContain('added beside yours')
    fireEvent.change(screen.getByLabelText('What it is'), { target: { value: 'We take cash at the desk.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save the help note' }))
    await settle()
    const save = invoke.mock.calls.find(c => c[0] === 'help:note-save')!
    expect(save[1]).toBe(7)
    expect(save[2]).toMatchObject({ title: 'Taking a payment', body: 'We take cash at the desk.' })
    expect(save[2]).not.toHaveProperty('changed')
    act(() => useHelpStore.getState().ask())
    await settle()
    expect(within(screen.getByRole('region', { name: 'This setup' })).getByTestId('tip-changed').textContent).toBe('Changed by you')
  })
})

describe('This setup on a workspace with no lists', () => {
  it('is a short where-to-begin path, each with Show me', async () => {
    setup = { lists: [], reports: [], checklists: [], letters: [] }
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const region = screen.getByRole('region', { name: 'This setup' })
    expect(region.textContent).toContain('Nothing is set up yet')
    expect(within(region).getAllByRole('button', { name: /^Show me:/ }).length).toBe(3)
    expect(within(region).queryByRole('button', { name: 'Write a help note for this setup…' })).toBeNull()
  })
})

describe('a topic whose needs are not there yet', () => {
  it('says what is missing, shows how to make it first, then carries on with the one asked for', async () => {
    // One list, no date column yet
    setup = { lists: [{ name: 'Units', kind: 'thing', one: 'unit', many: 'units', description: null, columns: ['Unit'], stage: null, rules: [], forms: [], dates: [], records: 0 }], reports: [], checklists: [], letters: [] }
    useGridStore.setState({ grids: [units.grid] })
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    act(() => useHelpStore.getState().openTopic('dl-add-rule'))
    await settle()
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    expect(win.textContent).toContain('Before this, you need a date column')
    fireEvent.click(within(win).getByRole('button', { name: 'Show me how to do that first' }))
    await settle()
    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    expect(bubble.getAttribute('aria-label')).toBe('Show me: Add a date column')
    expect(useGridStore.getState()).toMatchObject({ loadedGridId: units.grid.id, loadError: null, columns: units.columns })
    expect(bubble.textContent).toContain('it is needed for “Put a deadline rule on a date column”')
    // They add the date column; at the end the guide asked for carries on
    setup = { ...(setup as object), lists: [{ ...(setup as { lists: object[] }).lists[0], columns: ['Unit', 'Due'], dates: ['Due'] }] }
    const steps = useHelpStore.getState().guide!.steps.length
    for (let i = 0; i < steps; i++) act(() => useHelpStore.getState().next())
    await settle()
    expect(useHelpStore.getState().guide?.topicId).toBe('dl-add-rule')
  })

  it('when the person did not make it, comes back to the topic instead of going round', async () => {
    setup = { lists: [], reports: [], checklists: [], letters: [] }
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    act(() => useHelpStore.getState().startGuide('col-add'))
    expect(useHelpStore.getState().guide?.topicId).toBe('list-new')
    const steps = useHelpStore.getState().guide!.steps.length
    for (let i = 0; i < steps; i++) act(() => useHelpStore.getState().next())
    await settle()
    expect(useHelpStore.getState().guide).toBeNull()
    expect(useHelpStore.getState().topicId).toBe('col-add')
    expect(screen.getByRole('dialog', { name: 'How do I…?' }).textContent).toContain('Before this, you need a caseload')
  })
})

describe('the note editor\'s boxes', () => {
  it('drop empty steps, need all three parts of a step, and keep what the editor does not show', () => {
    const d = { ...emptyDraft(), title: 'T', body: 'B', steps: [{ do: '', why: '', next: '', target: '' }, { do: 'Do', why: '', next: 'N', target: '' }] }
    expect(noteFromDraft(d)).toEqual({ ok: false, error: expect.stringContaining('Step 2 needs all three') })
    expect(noteFromDraft({ ...d, steps: [d.steps[0]!] })).toEqual({ ok: true, note: { title: 'T', body: 'B' } })
    const file = { title: 'T', body: 'B', covers: ['Take a payment'], list: 'Units', sections: { examples: [{ goal: 'G', example: ['E'] }], why: ['W'] } }
    const again = noteFromDraft(draftFromNote(3, file))
    expect(again).toEqual({ ok: true, note: { title: 'T', body: 'B', list: 'Units', covers: ['Take a payment'], sections: { why: ['W'], examples: [{ goal: 'G', example: ['E'] }] } } })
  })
})
