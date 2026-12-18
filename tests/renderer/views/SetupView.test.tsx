/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
const eventHandlers = new Map<string, Set<() => void>>()
const mockOn = vi.fn((channel: string, cb: () => void) => {
  if (!eventHandlers.has(channel)) eventHandlers.set(channel, new Set())
  eventHandlers.get(channel)!.add(cb)
  return () => { eventHandlers.get(channel)?.delete(cb) }
})
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: mockOn }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }))
// The import wizard and the template dialog have their own tests; here they just finish
vi.mock('../../../src/renderer/components/grid/ImportWizard', () => ({
  ImportWizard: ({ onImported, onClose }: { onImported: (r: { imported: number; undone?: boolean }) => void; onClose: () => void }) => <>
    <button onClick={() => { onImported({ imported: 3 }); onClose() }}>finish import</button>
    <button onClick={onClose}>cancel import</button>
    <button onClick={() => { onImported({ imported: 3, undone: true }); onClose() }}>undo and close</button>
  </>,
}))
const example = vi.hoisted(() => ({ warnings: [] as string[] }))
vi.mock('../../../src/renderer/components/starters/ApplyStarterDialog', () => ({
  ApplyStarterDialog: ({ onApplied, onClose, initial, withSamples, mode }: { onApplied: (r: { warnings: string[] }) => void; onClose: () => void; initial: { summary: { name: string } }; withSamples?: boolean; mode: string }) => <div role="dialog" aria-label={initial.summary.name} data-samples={String(!!withSamples)} data-mode={mode}>
    <button onClick={() => onApplied({ warnings: example.warnings })}>apply template</button>
    <button onClick={onClose}>close template</button>
  </div>,
}))

import SetupView from '../../../src/renderer/views/SetupView'
import { IPC } from '../../../src/shared/ipc-channels'
import { HUMAN_SERVICES_VOCAB } from '../../../src/shared/vocab'
import { setWords } from '../vocabFixture'

const ws = { vocab: {}, features: {}, gridVocab: {} }
const opened = { source: { fileToken: '11111111-1111-4111-8111-111111111111' }, summary: { name: 'Neighborhood library', variants: [] } }
/** What the main-process file chooser answers: a file, cancelled (null), or a refusal */
let openFile: { ok: true; data: typeof opened | null } | { ok: false; error: string } = { ok: true, data: opened }
let onComplete = vi.fn()
beforeEach(() => {
  onComplete = vi.fn()
  openFile = { ok: true, data: opened }
  eventHandlers.clear()
  setWords({}, {}, {})
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => {
    switch (channel) {
      case IPC.GRID_CREATE: return Promise.resolve({ ok: true, data: 7 })
      case IPC.GRID_GET: return Promise.resolve({ ok: true, data: { columns: [
        { id: 70, name: 'Truck', column_type: 'text' }, { id: 71, name: 'Last inspection', column_type: 'date' }], hiddenColumns: [] } })
      case IPC.WORKSPACE_UPDATE: case IPC.GRID_SETTINGS_UPDATE: return Promise.resolve({ ok: true, data: ws })
      case IPC.ONBOARDING_SETUP_GRID: return Promise.resolve({ ok: true, data: { gridId: 8, colIdByName: {} } })
      case IPC.STARTER_OPEN_FILE: return Promise.resolve(openFile)
      default: return Promise.resolve({ ok: true, data: 1 })
    }
  })
})

function toStart() {
  render(<SetupView onComplete={onComplete} />)
  fireEvent.click(screen.getByRole('button', { name: /Get started/ }))
  fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Dana Lee' } })
  fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
}

describe('SetupView', () => {
  it('saves the name and offers three ways to start, with no second "just looking" entry (UX-A-17)', async () => {
    toStart()
    await screen.findByText('How do you want to start?')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.SETTINGS_UPDATE, 'profile_name', 'Dana Lee')
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SETTINGS_UPDATE, 'profile_title', expect.anything())
    const cards = [/Bring in a spreadsheet/, /Start blank/, /Open a template file…/].map(name => screen.getByRole('button', { name }))
    expect(cards).toHaveLength(3)
    expect(cards[2]!.textContent).toMatch(/\.pulse setup/)
    // No examples ship with Pulse any more, and no "just looking" entry
    expect(screen.queryByText(/example/i)).toBeNull()
    expect(screen.queryByText(/Just looking/)).toBeNull()
    expect(screen.queryByRole('button', { name: /sample data/ })).toBeNull()
  })

  it('keeps setup local until the user asks to browse, with a copyable address on failure', async () => {
    toStart()
    const browse = await screen.findByRole('button', { name: 'Browse free setups online' })
    const url = 'https://baringasoft.com/download#free-business'
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.APP_OPEN_EXTERNAL, expect.anything())
    mockInvoke.mockResolvedValueOnce({ ok: false, error: 'No browser' })
    fireEvent.click(browse)
    expect((await screen.findByRole('alert')).textContent).toContain(url)
    expect(mockInvoke).toHaveBeenCalledWith(IPC.APP_OPEN_EXTERNAL, url)
    fireEvent.click(browse)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('template file: opens the file chooser, then the template with sample data ticked, and finishes setup', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Neighborhood library' })
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_OPEN_FILE)
    expect(dialog.dataset.samples).toBe('true')
    expect(dialog.dataset.mode).toBe('setup')
    fireEvent.click(screen.getByRole('button', { name: 'apply template' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_COMPLETE)
  })

  it('template file: cancelling the file chooser, or closing the template, stays on the start step', async () => {
    toStart()
    openFile = { ok: true, data: null }
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_OPEN_FILE))
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()

    openFile = { ok: true, data: opened }
    fireEvent.click(screen.getByRole('button', { name: /Open a template file…/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'close template' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ONBOARDING_COMPLETE)
  })

  it.each([
    ["This isn't a Pulse template file. Choose a file whose name ends in .pulse.", "This isn't a Pulse template file. Choose a file whose name ends in .pulse."],
    ['That file is too large to be a Pulse template file (they are at most 2 MB).', 'That file is too large to be a Pulse template file (they are at most 2 MB).'],
    ['This template file is damaged or incomplete.', 'This template file is damaged or incomplete.'],
    // Developer text never reaches the screen
    ['Invalid ID', "We couldn't open that file. It may be damaged, or it isn't a Pulse template file (those end in .pulse)."],
  ])('template file: a refused file says why on the start step (%s)', async (error, shown) => {
    openFile = { ok: false, error }
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    expect((await screen.findByRole('alert')).textContent).toBe(shown)
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('template file: shown again from an empty workspace, it goes straight to the file chooser once', async () => {
    render(<SetupView start="template-file" onCancel={vi.fn()} onComplete={onComplete} />)
    expect(await screen.findByRole('dialog', { name: 'Neighborhood library' })).toBeTruthy()
    expect(mockInvoke.mock.calls.filter(c => c[0] === IPC.STARTER_OPEN_FILE)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'close template' }))
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy()
  })

  it('a template file never applies the social-work words on its own (audit F-10)', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'apply template' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.WORKSPACE_UPDATE, expect.objectContaining({ vocab: HUMAN_SERVICES_VOCAB }))
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_COMPLETE)
  })

  it('spreadsheet: no name screen; the list is made at once and finishing the import finishes setup (Q1a)', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Bring in a spreadsheet/ }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_CREATE, 'My list'))
    expect(screen.queryByLabelText('List name')).toBeNull()
    // Its place is saved, so a lock or a closed window resumes here
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_SAVE_PROGRESS, { step: 'sheet-import', gridId: 7, listName: 'My list' }))
    fireEvent.click(await screen.findByRole('button', { name: 'finish import' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_COMPLETE)
    // The rows and dates questions are on the import summary now
    expect(screen.queryByRole('heading', { name: 'Each line of your spreadsheet is one…' })).toBeNull()
    expect(screen.queryByText('Which of these dates repeat?')).toBeNull()
  })

  it('spreadsheet: cancelling removes the empty list for good, rather than leaving it in the Trash', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Bring in a spreadsheet/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'cancel import' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_PURGE, 7))
    expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_DELETE, 7)
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_SAVE_PROGRESS, null)
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
  })

  it('spreadsheet: an undone import goes back to the start, and its records stay in the Trash', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Bring in a spreadsheet/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'undo and close' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_DELETE, 7))
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.GRID_PURGE, 7)
    expect(screen.queryByText("You're all set")).toBeNull()
    expect(screen.getByText('How do you want to start?')).toBeTruthy()
  })

  it('spreadsheet: an interrupted import reopens on the list it made', async () => {
    mockInvoke.mockImplementation((channel: string) => channel === IPC.ONBOARDING_CHECK
      ? Promise.resolve({ ok: true, data: { complete: false, progress: { step: 'sheet-import', gridId: 7, listName: 'Caseload export' } } })
      : Promise.resolve({ ok: true, data: channel === IPC.GRID_GET ? { rows: [] } : ws }))
    render(<SetupView onComplete={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'finish import' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.GRID_CREATE, expect.anything())
  })

  it('checks for already imported records before offering to import or cancel a resumed sheet', async () => {
    let failed = true
    mockInvoke.mockImplementation(async (ch: string) => {
      if (ch === IPC.ONBOARDING_CHECK) return { ok: true, data: { progress: { step: 'sheet-import', gridId: 7, listName: 'Fleet' } } }
      if (ch === IPC.GRID_GET) {
        if (failed) return { ok: false, error: 'Busy' }
        return { ok: true, data: { rows: [{ row_id: 44 }], columns: [
          { id: 71, name: 'First check', column_type: 'date', config: '{"alert_rule_id":8}' },
          { id: 72, name: 'Inspection', column_type: 'date' },
        ], hiddenColumns: [] } }
      }
      return { ok: true, data: true }
    })
    render(<SetupView onComplete={vi.fn()} />)
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't check/)
    expect(screen.queryByText('cancel import')).toBeNull()
    failed = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText(/saved 1 row in “Fleet”/)
    expect(screen.queryByText('cancel import')).toBeNull()
    expect(screen.queryByLabelText('First check')).toBeNull()
    fireEvent.change(screen.getByLabelText('Inspection'), { target: { value: 'due' } })
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_DATE_RULES, 7, [{ columnId: 72, repeat: 'due' }])
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.GRID_DELETE, 7)
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.GRID_PURGE, 7)
  })

  it('retries only the final setup step after a refused save', async () => {
    const base = mockInvoke.getMockImplementation()!
    let fail = true
    mockInvoke.mockImplementation((ch: string, ...args: unknown[]) =>
      fail && ch === IPC.ONBOARDING_COMPLETE ? Promise.resolve({ ok: false, error: 'Busy' }) : base(ch, ...args))
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Bring in a spreadsheet/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'finish import' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't finish setup/)
    expect(screen.queryByText("You're all set")).toBeNull()
    expect(screen.queryByText('cancel import')).toBeNull()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText("You're all set")
    expect(mockInvoke.mock.calls.filter(([ch]) => ch === IPC.GRID_CREATE)).toHaveLength(1)
  })

  it('spreadsheet (setup saved by an older version): the rows question, then which dates repeat', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      switch (channel) {
        case IPC.ONBOARDING_CHECK: return Promise.resolve({ ok: true, data: { complete: false, progress: { step: 'sheet-rows', gridId: 7, listName: 'Fleet' } } })
        case IPC.GRID_GET: return Promise.resolve({ ok: true, data: { columns: [
          { id: 70, name: 'Truck', column_type: 'text' }, { id: 71, name: 'Last inspection', column_type: 'date' }], hiddenColumns: [] } })
        default: return Promise.resolve({ ok: true, data: ws })
      }
    })
    render(<SetupView onComplete={vi.fn()} onStartTour={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Vehicles' }))
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    await screen.findByText('Which of these dates repeat?')
    const term = { one: 'vehicle', many: 'vehicles', article: 'a' }
    expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_SETTINGS_UPDATE, 7, { record_kind: 'thing', vocab: { record: term } })
    expect(mockInvoke).toHaveBeenCalledWith(IPC.WORKSPACE_UPDATE, { vocab: { record: term } })
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(screen.getByRole('heading', { name: 'Each line of your spreadsheet is one…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    await screen.findByText('Which of these dates repeat?')
    fireEvent.change(screen.getByLabelText('Last inspection'), { target: { value: 'every' } })
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '6' } })
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'months' } })
    fireEvent.click(screen.getByRole('button', { name: /Finish/ }))
    await screen.findByText("You're all set")
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_DATE_RULES, 7, [{ columnId: 71, repeat: 'every', n: 6, unit: 'months' }])
  })

  it('picks up an interrupted setup where it stopped (audit F-02)', async () => {
    mockInvoke.mockImplementation((channel: string) => channel === IPC.ONBOARDING_CHECK
      ? Promise.resolve({ ok: true, data: { complete: false, progress: { step: 'sheet-rows', gridId: 7, listName: 'Customers' } } })
      : Promise.resolve({ ok: true, data: ws }))
    render(<SetupView onComplete={onComplete} />)
    await screen.findByRole('heading', { name: 'Each line of your spreadsheet is one…' })
    expect(screen.getByText('Picking up where you left off.')).toBeTruthy()
    expect((screen.getByRole('radio', { name: 'Customers' }) as HTMLInputElement).checked).toBe(true)
  })

  it('blank: opens the guided start', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Start blank/ }))
    expect(screen.getByText("What's your first list called?")).toBeTruthy()
    expect(screen.getByText('Step 1 of 6')).toBeTruthy()
  })

  it('template file: shows what didn\'t come in (audit F-15)', async () => {
    example.warnings = ['The lists were added, but the sample data couldn\'t be loaded.']
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'apply template' }))
    await screen.findByText("You're all set")
    expect(screen.getByText("Some of the template didn't come in:")).toBeTruthy()
    expect(screen.getByText('The lists were added, but the sample data couldn\'t be loaded.')).toBeTruthy()
    example.warnings = []
  })

  describe('asks about the automatic update check on the last screen (AUDIT-087)', () => {
    const label = /Check for new versions when Pulse opens/
    const paths: Array<[string, () => Promise<void>]> = [
      ['template file', async () => {
        fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'apply template' }))
      }],
      ['spreadsheet', async () => {
        fireEvent.click(await screen.findByRole('button', { name: /Bring in a spreadsheet/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'finish import' }))
      }],
      ['blank', async () => {
        fireEvent.click(await screen.findByRole('button', { name: /Start blank/ }))
        for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Just the name column' }))
        await screen.findByText('A few quick questions')
        fireEvent.click(screen.getByRole('button', { name: /Finish/ }))
      }],
    ]

    it.each(paths)('%s: on by default, says what it sends, and saves a change to the Settings → About setting', async (_path, walk) => {
      toStart()
      await walk()
      await screen.findByText("You're all set")
      const box = screen.getByRole('checkbox', { name: label }) as HTMLInputElement
      expect(box.checked).toBe(true)
      expect(screen.getByText(/checks the version on GitHub.*GitHub can see your IP address/)).toBeTruthy()
      // Small print: after the one way on, not the first thing under the headline (UX-A-18)
      const open = screen.getByRole('button', { name: /^Open my / })
      expect(open.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // One way on, and no tour question (UX pass Q7)
      expect(document.querySelectorAll('.btn-primary')).toHaveLength(1)
      expect(screen.queryByRole('button', { name: /Show me around|explore on my own/ })).toBeNull()
      fireEvent.click(box)
      await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.SETTINGS_UPDATE, 'auto_update_check', 'false'))
      expect(box.checked).toBe(false)
    })

    it('ends with one button, "Open my caseload" in the template\'s words, which finishes setup (UX pass Q7)', async () => {
      toStart()
      setWords(HUMAN_SERVICES_VOCAB)
      await paths[0]![1]()
      await screen.findByText("You're all set")
      const open = screen.getByRole('button', { name: 'Open my caseload' })
      expect(screen.queryByText(/quick tour/)).toBeNull()
      fireEvent.click(open)
      expect(onComplete).toHaveBeenCalledTimes(1)
    })

    it('shows the setting as saved when it was already switched off', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
        channel === IPC.SETTINGS_GET && args[0] === 'auto_update_check' ? Promise.resolve({ ok: true, data: 'false' }) : base(channel, ...args))
      toStart()
      await paths[0]![1]()
      await screen.findByText("You're all set")
      await waitFor(() => expect((screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked).toBe(false))
    })
  })

  it('template file: finishes setup once the template is added', async () => {
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'apply template' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_COMPLETE)
  })

  it('double-clicking a v2 workspace .pulse file on first run opens ApplyStarterDialog directly and clears pending', async () => {
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
      channel === IPC.FILE_ASSOC_GET_PENDING
        ? Promise.resolve({ ok: true, data: { requestId: 'first', filePath: '', preview: null, workspace: opened } })
        : base(channel, ...args))
    render(<SetupView onComplete={onComplete} />)
    const dialog = await screen.findByRole('dialog', { name: 'Neighborhood library' })
    expect(dialog.dataset.mode).toBe('setup')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_CLEAR_PENDING, 'first')
    fireEvent.click(screen.getByRole('button', { name: 'apply template' }))
    await screen.findByText("You're all set")
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_COMPLETE)
  })

  it('leaves the current review intact and opens the next file after Cancel', async () => {
    let workspace = opened
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === IPC.FILE_ASSOC_GET_PENDING
      ? Promise.resolve({ ok: true, data: { requestId: workspace === opened ? 'first' : 'second', workspace } }) : base(channel, ...args))
    render(<SetupView onComplete={onComplete} />)
    await screen.findByRole('dialog', { name: opened.summary.name })
    workspace = { source: { fileToken: 'second' }, summary: { name: 'Second setup', variants: [] } }
    await act(async () => { for (const cb of eventHandlers.get(IPC.FILE_ASSOC_PENDING_ARRIVED) ?? []) cb() })
    expect(screen.getByRole('dialog', { name: opened.summary.name })).toBeTruthy()
    expect(mockInvoke.mock.calls.filter(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'close template' }))
    await screen.findByRole('dialog', { name: 'Second setup' })
    expect(mockInvoke.mock.calls.filter(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING).map(c => c[1])).toEqual(['first', 'second'])
  })

  it('queues an arrival during the file chooser and leaves it for the main screen after adding', async () => {
    let finish!: (r: unknown) => void
    const choosing = new Promise(resolve => { finish = resolve })
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === IPC.STARTER_OPEN_FILE
      ? choosing : base(channel, ...args))
    render(<SetupView start="template-file" onComplete={onComplete} />)
    await act(async () => { for (const cb of eventHandlers.get(IPC.FILE_ASSOC_PENDING_ARRIVED) ?? []) cb() })
    await act(async () => { finish({ ok: true, data: opened }) })
    await screen.findByRole('dialog', { name: opened.summary.name })
    fireEvent.click(screen.getByRole('button', { name: 'apply template' }))
    expect(await screen.findByText(/opens once you leave this screen/)).toBeTruthy()
    expect(mockInvoke.mock.calls.some(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toBe(false)
  })

  it('ignores an old pending lookup that finishes after a newer file has opened', async () => {
    let finish!: (r: unknown) => void
    const stale = new Promise(resolve => { finish = resolve })
    const base = mockInvoke.getMockImplementation()!
    let first = true
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel !== IPC.FILE_ASSOC_GET_PENDING) return base(channel, ...args)
      if (first) { first = false; return stale }
      return Promise.resolve({ ok: true, data: { requestId: 'first', workspace: opened } })
    })
    render(<SetupView onComplete={onComplete} />)
    await act(async () => { for (const cb of eventHandlers.get(IPC.FILE_ASSOC_PENDING_ARRIVED) ?? []) cb() })
    await screen.findByRole('dialog', { name: opened.summary.name })
    await act(async () => { finish({ ok: true, data: { requestId: 'old', workspace: { source: { fileToken: 'old' }, summary: { name: 'Old setup' } } } }) })
    expect(screen.getByRole('dialog', { name: opened.summary.name })).toBeTruthy()
    expect(mockInvoke.mock.calls.filter(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toHaveLength(1)
  })

  it('a template file that arrives mid-step waits, keeps what was typed, and opens back at the start', async () => {
    let pending: { requestId: string; filePath: string; preview: null; workspace: typeof opened } | null = null
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
      channel === IPC.FILE_ASSOC_GET_PENDING ? Promise.resolve({ ok: true, data: pending }) : base(channel, ...args))
    render(<SetupView onComplete={onComplete} />)
    fireEvent.click(await screen.findByRole('button', { name: /Get started/ }))
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Dana Lee' } })

    pending = { requestId: 'first', filePath: '', preview: null, workspace: opened }
    for (const cb of eventHandlers.get(IPC.FILE_ASSOC_PENDING_ARRIVED) ?? []) cb()
    expect(await screen.findByText(/Your template file is ready/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('Dana Lee')
    expect(mockInvoke.mock.calls.some(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    expect(await screen.findByRole('dialog', { name: 'Neighborhood library' })).toBeTruthy()
    expect(mockInvoke).toHaveBeenCalledWith(IPC.SETTINGS_UPDATE, 'profile_name', 'Dana Lee')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_CLEAR_PENDING, 'first')
  })

  it('on "You\'re all set" a template file stays for the main screen instead of sending setup back to the start', async () => {
    let pending: { requestId: string; filePath: string; preview: null; workspace: typeof opened } | null = null
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
      channel === IPC.FILE_ASSOC_GET_PENDING ? Promise.resolve({ ok: true, data: pending }) : base(channel, ...args))
    toStart()
    fireEvent.click(await screen.findByRole('button', { name: /Open a template file…/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'apply template' }))
    await screen.findByText("You're all set")
    pending = { requestId: 'first', filePath: '', preview: null, workspace: opened }
    for (const cb of eventHandlers.get(IPC.FILE_ASSOC_PENDING_ARRIVED) ?? []) cb()
    expect(await screen.findByText(/opens once you leave this screen/)).toBeTruthy()
    expect(screen.getByText("You're all set")).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mockInvoke.mock.calls.some(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toBe(false)
  })

  it('opens a newly arrived v2 workspace .pulse file when FILE_ASSOC_PENDING_ARRIVED fires during setup', async () => {
    let pending: { requestId: string; filePath: string; preview: null; workspace: typeof opened } | null = null
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
      channel === IPC.FILE_ASSOC_GET_PENDING
        ? Promise.resolve({ ok: true, data: pending })
        : base(channel, ...args))
    render(<SetupView onComplete={onComplete} />)
    await screen.findByRole('button', { name: /Get started/ })
    expect(screen.queryByRole('dialog')).toBeNull()

    pending = { requestId: 'first', filePath: '', preview: null, workspace: opened }
    for (const cb of eventHandlers.get(IPC.FILE_ASSOC_PENDING_ARRIVED) ?? []) cb()
    const dialog = await screen.findByRole('dialog', { name: 'Neighborhood library' })
    expect(dialog.dataset.mode).toBe('setup')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_CLEAR_PENDING, 'first')
  })
})
