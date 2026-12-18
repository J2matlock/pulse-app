// @vitest-environment jsdom
/**
 * The help box's main path: ask in your own words, open the topic, run "Show
 * me" one step at a time (Next, Back, again, Stop, keyboard), move and resize
 * the bubble, minimise and restore the window. Plus what the owner asked for:
 * nothing advances by itself, a click jiggles but a drag doesn't, reduced
 * motion jumps instead of gliding, and the window steps aside during a guide.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
Object.defineProperty(window, 'api', { value: { invoke: vi.fn(async () => ({ ok: true, data: [] })), on: () => () => {} }, writable: true, configurable: true })

import { HelpHost } from '../../../src/renderer/components/help/HelpHost'
import { ExplainOptions } from '../../../src/renderer/components/help/ExplainOptions'
import { findTarget } from '../../../src/renderer/components/help/findTarget'
import { useEverydayModeStore } from '../../../src/renderer/stores/everydayModeStore'
import { useHelpStore } from '../../../src/renderer/stores/helpStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import { useSettingsStore } from '../../../src/renderer/stores/settingsStore'
import { useWorkspaceStore } from '../../../src/renderer/stores/workspaceStore'
import { setWords, setFeatures } from '../vocabFixture'
import { expectNoAxeViolations } from '../a11y/axe'

function App({ children }: { children?: React.ReactNode }) {
  return (
    <MemoryRouter initialEntries={['/grid']}>
      {/* What the guide points at, on the "real screen" */}
      <button type="button" data-tour="add-client">Add Client</button>
      {children}
      <HelpHost />
    </MemoryRouter>
  )
}

async function settle() { await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }

beforeEach(() => {
  vi.useFakeTimers()
  setWords()
  setFeatures()
  window.location.hash = '#/grid'
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  useHelpStore.setState(useHelpStore.getInitialState())
  useGridStore.setState({ ...useGridStore.getInitialState(), rows: [{ row_id: 1 }], grids: [{ id: 1, name: 'Members' }] } as never)
})
afterEach(() => { vi.useRealTimers() })

describe('the help box', () => {
  it('answers a question typed in your own words, best match first, and opens the topic', async () => {
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    fireEvent.change(within(win).getByLabelText('What do you want to do?'), { target: { value: 'how do i put in a new client' } })
    const answers = within(win).getByRole('list', { name: 'Answers, best first' })
    const first = within(answers).getAllByRole('button')[0]!
    expect(first.textContent).toContain('Best match')
    expect(first.textContent).toContain('Add a client')
    // Opening a topic refreshes the setup, even when the answer is built in.
    await act(async () => { fireEvent.click(first) })
    expect(document.activeElement).toBe(within(win).getByRole('heading', { name: 'Add a client' }))
    expect(within(win).getByRole('button', { name: 'Show me' })).toBeTruthy()
    expect(within(win).getByRole('button', { name: 'Take me there' })).toBeTruthy()
    vi.useRealTimers()
    await expectNoAxeViolations(win)
  })

  it('Show me runs on the real screen one step at a time, and only moves on when asked', async () => {
    render(<App />)
    act(() => useHelpStore.getState().openTopic('list-find-replace'))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }))
    await settle()
    // The window steps aside so it can't cover what the guide points at
    expect(screen.queryByRole('dialog', { name: 'How do I…?' })).toBeNull()
    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    expect(within(bubble).getByText('Step 1 of 2')).toBeTruthy()
    expect(within(bubble).getByText(/Click "More" in the toolbar/)).toBeTruthy()
    // Nothing advances by itself
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(within(bubble).getByText('Step 1 of 2')).toBeTruthy()
    fireEvent.click(within(bubble).getByRole('button', { name: 'Next' }))
    expect(within(bubble).getByText('Step 2 of 2')).toBeTruthy()
    fireEvent.click(within(bubble).getByRole('button', { name: 'Back' }))
    expect(within(bubble).getByText('Step 1 of 2')).toBeTruthy()
    const content = bubble.querySelector<HTMLElement>('[data-guide-content]')!
    Object.defineProperties(content, { scrollHeight: { value: 900 }, clientHeight: { value: 220 } })
    fireEvent.keyDown(bubble, { key: 'PageDown' })
    expect(content.scrollTop).toBeGreaterThan(0)
    fireEvent.keyDown(bubble, { key: 'ArrowRight', ctrlKey: true })
    expect(within(bubble).getByText('Step 1 of 2')).toBeTruthy()
    // The keyboard does the same: → Next, ← Back, R again, Esc stop
    fireEvent.keyDown(bubble, { key: 'ArrowRight' })
    expect(content.scrollTop).toBe(0)
    expect(within(bubble).getByText('Step 2 of 2')).toBeTruthy()
    fireEvent.keyDown(bubble, { key: 'ArrowLeft' })
    const replay = useHelpStore.getState().guide!.replay
    fireEvent.keyDown(bubble, { key: 'r' })
    expect(useHelpStore.getState().guide!.replay).toBe(replay + 1)
    fireEvent.keyDown(bubble, { key: 'Escape' })
    expect(useHelpStore.getState().guide).toBeNull()
    // The window comes back when the guide stops
    expect(screen.getByRole('dialog', { name: 'How do I…?' })).toBeTruthy()
  })

  it('says what to do first when a step\'s target isn\'t on screen', async () => {
    render(<App />)
    act(() => useHelpStore.getState().startGuide('list-find-replace'))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(screen.getByRole('dialog', { name: /^Show me:/ }).textContent).toMatch(/I can't see "Find and replace…" on the screen yet/)
  })

  it('never points at a control a dialog covers: once opened it says so, and opened before it says what is in the way', async () => {
    const doc: Partial<Pick<Document, 'elementsFromPoint'>> = document
    const rectOf = (r: { left: number; top: number; width: number; height: number }) => () => ({ ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r }) as DOMRect
    const dialog = document.createElement('div')
    doc.elementsFromPoint = () => {
      const add = document.querySelector('[data-tour="add-client"]')
      return [dialog.isConnected ? dialog : null, add].filter((e): e is Element => !!e)
    }
    const openDialog = () => {
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-label', 'A form')
      dialog.getBoundingClientRect = rectOf({ left: 0, top: 0, width: 800, height: 600 })
      document.body.appendChild(dialog)
    }
    try {
      const { unmount } = render(<App />)
      const add = document.querySelector('[data-tour="add-client"]') as HTMLElement
      add.getBoundingClientRect = rectOf({ left: 100, top: 100, width: 120, height: 44 })
      act(() => useHelpStore.getState().startGuide('rec-add'))
      await settle()
      expect(document.querySelector('[data-guide-box]')?.getAttribute('data-guide-box')).toBe('100,100,120,44')
      // A click on it opened a form over it: no box over the form, and the bubble says it's done
      fireEvent.click(add)
      act(() => openDialog())
      await settle()
      expect(document.querySelector('[data-guide-box]')).toBeNull()
      expect(screen.queryByTestId('guide-pointer')).toBeNull()
      expect(screen.getByTestId('pip-mascot-compact').dataset.pipMood).toBe('calm')
      expect(screen.getByRole('dialog', { name: /^Show me:/ }).textContent).toMatch(/That's it open/)
      act(() => useHelpStore.getState().stop())
      unmount()

      // Started with the form already open: it says the control is behind it
      const { unmount: unmount2 } = render(<App />)
      const add2 = document.querySelector('[data-tour="add-client"]') as HTMLElement
      add2.getBoundingClientRect = rectOf({ left: 100, top: 100, width: 120, height: 44 })
      act(() => useHelpStore.getState().startGuide('rec-add'))
      await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
      expect(document.querySelector('[data-guide-box]')).toBeNull()
      expect(screen.getByRole('dialog', { name: /^Show me:/ }).textContent).toMatch(/behind the box that is open now/)
      expect(screen.getByTestId('pip-mascot-compact').dataset.pipMood).toBe('puzzled')
      act(() => useHelpStore.getState().stop())
      unmount2()

      // A step whose target isn't in what is open: it says so, instead of pointing back at the covered opener
      render(<App><button type="button" data-tour="export-btn">More</button></App>)
      const more = document.querySelector('[data-tour="export-btn"]') as HTMLElement
      more.getBoundingClientRect = rectOf({ left: 300, top: 100, width: 80, height: 44 })
      act(() => useHelpStore.getState().startGuide('list-find-replace'))
      await settle()
      fireEvent.click(screen.getByRole('button', { name: 'Next' }))
      await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
      expect(document.querySelector('[data-guide-box]')).toBeNull()
      expect(screen.getByRole('dialog', { name: /^Show me:/ }).textContent).toMatch(/I can't see "Find and replace…" in what is open now/)
    } finally {
      dialog.remove()
      delete doc.elementsFromPoint
    }
  })

  it('in Everyday mode still says what to do first for a target that is not setup', async () => {
    useEverydayModeStore.setState({ everydayMode: true })
    try {
      render(<App />)
      act(() => useHelpStore.getState().startGuide('list-find-replace'))
      await settle()
      fireEvent.click(screen.getByRole('button', { name: 'Next' }))
      await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
      const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
      expect(bubble.textContent).toMatch(/I can't see "Find and replace…" on the screen yet/)
      expect(bubble.textContent).not.toContain('Everyday mode is on')
    } finally {
      act(() => useEverydayModeStore.setState({ everydayMode: false }))
    }
  })

  it('"Keep going by itself" moves on after a while, with a Pause', async () => {
    render(<App />)
    const step = { target: { tour: 'add-client' }, do: 'Click it.', why: 'It adds one.', next: 'A line appears.' }
    act(() => useHelpStore.getState().startSteps('Two steps', [step, step]))
    await settle()
    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    fireEvent.click(within(bubble).getByRole('switch'))
    expect(within(bubble).getByRole('button', { name: 'Pause' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(useHelpStore.getState().guide?.index).toBe(1)
  })

  it('a click on the bubble jiggles it; a drag moves it and stays put, and is no click', async () => {
    render(<App />)
    act(() => useHelpStore.getState().startGuide('rec-add'))
    await settle()
    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    const card = bubble.firstElementChild as HTMLElement
    fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100 })
    fireEvent.pointerUp(window)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(card.className).toContain('motion-jiggle')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 160, clientY: 140 })
    fireEvent.pointerUp(window)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(card.className).not.toContain('motion-jiggle')
    expect(useHelpStore.getState().guide?.bubbleAt).not.toBeNull()
  })

  it('moves and grows by keyboard; the size is remembered and never below its normal size', async () => {
    render(<App />)
    act(() => useHelpStore.getState().startGuide('rec-add'))
    await settle()
    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    fireEvent.keyDown(bubble, { key: 'ArrowDown', shiftKey: true })
    expect(useHelpStore.getState().guide?.bubbleAt).not.toBeNull()
    fireEvent.keyDown(bubble, { key: '+' })
    expect(useHelpStore.getState().bubbleScale).toBeCloseTo(1.1)
    expect(JSON.parse(localStorage.getItem('pulse-help-box')!).bubbleScale).toBeCloseTo(1.1)
    for (let i = 0; i < 5; i++) fireEvent.keyDown(bubble, { key: '-' })
    expect(useHelpStore.getState().bubbleScale).toBe(1)
    vi.useRealTimers()
    await expectNoAxeViolations(bubble)
  })

  it('with reduced motion the pointer jumps instead of gliding', async () => {
    document.documentElement.classList.add('reduce-motion')
    useSettingsStore.setState({ reducedMotion: true } as never)
    render(<App />)
    act(() => useHelpStore.getState().startGuide('rec-add'))
    await settle()
    expect((screen.getByTestId('guide-pointer') as HTMLElement).style.transition).toBe('none')
    document.documentElement.classList.remove('reduce-motion')
    useSettingsStore.setState({ reducedMotion: false } as never)
  })

  it('drops an in-progress glide when Less movement changes while the guide is open', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    try {
      render(<App />)
      act(() => useHelpStore.getState().startGuide('rec-add'))
      const pointer = screen.getByTestId('guide-pointer')
      expect(pointer.style.transition).toContain('1300ms')
      await act(async () => { document.documentElement.classList.add('reduce-motion') })
      expect(pointer.style.transition).toBe('none')
    } finally {
      await act(async () => { document.documentElement.classList.remove('reduce-motion') })
      vi.unstubAllGlobals()
    }
  })

  it('minimises to a small bar and comes back; Escape closes it', async () => {
    render(<App />)
    act(() => useHelpStore.getState().openTopic('rec-add'))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Minimise help' }))
    const bar = screen.getByRole('region', { name: 'Help, minimised' })
    expect(bar.textContent).toContain('Add a client')
    fireEvent.click(within(bar).getByRole('button', { name: 'Show the help window again' }))
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    fireEvent.keyDown(win, { key: 'Escape' })
    expect(useHelpStore.getState().open).toBe(false)
  })

  it('moves and resizes by keyboard, remembering where it was put', async () => {
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    fireEvent.keyDown(screen.getByRole('heading', { name: 'How do I…?' }), { key: 'ArrowLeft' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Resize the help window (arrow keys)' }), { key: 'ArrowDown' })
    const saved = JSON.parse(localStorage.getItem('pulse-help-box')!).rect
    expect(saved).toBeTruthy()
    expect(saved.h).toBeGreaterThan(0)
  })

  it('"Explain these options" opens the explanation of every choice on that screen', async () => {
    render(<App><ExplainOptions topic="col-settings" /></App>)
    fireEvent.click(screen.getByRole('button', { name: 'Explain these options' }))
    await settle()
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    expect(within(win).getByRole('button', { name: 'The options, one by one', expanded: true })).toBeTruthy()
    expect(win.textContent).toContain('Keep a history of changes')
    expect(win.textContent).toContain("What it doesn't do")
  })

  it('a topic opened from outside the help window (Explain these options, Ctrl+K) reads the setup first, so it doesn\'t ask for things already there', async () => {
    // Just after an unlock nothing has read the setup yet
    useHelpStore.setState({ setup: { lists: [], reports: [], checklists: [], letters: [] }, runtimeTopics: [] })
    const invoke = window.api.invoke as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => channel === 'help:setup-summary'
      ? { ok: true, data: { lists: [{ name: 'Members', kind: 'person', one: 'member', many: 'members', description: null, columns: ['Name', 'Renewal'], stage: null, rules: [{ column: 'Renewal', rule: 'Yearly', summary: 'every year' }], forms: [], dates: ['Renewal'], records: 3 }], reports: [], checklists: [], letters: [] } }
      : { ok: true, data: [] })
    try {
      render(<App><ExplainOptions topic="dl-add-rule" /></App>)
      fireEvent.click(screen.getByRole('button', { name: 'Explain these options' }))
      await settle()
      const win = screen.getByRole('dialog', { name: 'How do I…?' })
      expect(win.querySelector('[data-help-needs]')).toBeNull()
      expect(useHelpStore.getState().setup.lists.map(l => l.name)).toEqual(['Members'])
    } finally {
      invoke.mockImplementation(async () => ({ ok: true, data: [] }))
    }
  })

  it('deadline recipes give the settings and a worked example, with a way to try them', async () => {
    render(<App />)
    act(() => useHelpStore.getState().openTopic('dl-recipes'))
    await settle()
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    // Closed to start with: the short version first
    expect(win.textContent).not.toContain('yellow from Mar 1')
    fireEvent.click(within(win).getByRole('button', { name: 'Examples' }))
    expect(win.textContent).toContain('A reminder 30 days before each licence expires, and nothing once someone has left')
    expect(win.textContent).toContain('yellow from Mar 1')
    expect(within(win).getAllByRole('button', { name: 'Try it on a real column' }).length).toBeGreaterThan(5)
  })
})

describe('sections under a topic', () => {
  it('open one at a time, closed to start, by keyboard too, and a section asked for opens', async () => {
    render(<App />)
    act(() => useHelpStore.getState().openTopic('rec-trash'))
    await settle()
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    const why = within(win).getByRole('button', { name: 'Why you would use this' })
    const mistakes = within(win).getByRole('button', { name: 'Common mistakes and how to undo them' })
    expect(why.getAttribute('aria-expanded')).toBe('false')
    expect(win.textContent).not.toContain('Deleted the wrong one')
    fireEvent.click(mistakes)
    expect(mistakes.getAttribute('aria-expanded')).toBe('true')
    expect(within(win).getByRole('region', { name: 'Common mistakes and how to undo them' }).textContent).toContain('Deleted the wrong one')
    fireEvent.click(why)
    expect(mistakes.getAttribute('aria-expanded')).toBe('false')
    // Arrow keys move between the headings
    why.focus()
    fireEvent.keyDown(why, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('How it fits with the rest')
    // A section asked for (a search hit inside it) opens
    act(() => useHelpStore.getState().openTopic('rec-archive', 'not'))
    await settle()
    const detail = within(win).getByRole('button', { name: 'What it does not do' })
    expect(detail.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(detail)
  })

  it('remembers the kind a person opens most, and starts with it open', async () => {
    render(<App />)
    for (const id of ['rec-add', 'rec-edit', 'rec-trash']) {
      act(() => useHelpStore.getState().openTopic(id))
      await settle()
      fireEvent.click(screen.getByRole('button', { name: 'Common mistakes and how to undo them' }))
    }
    expect(JSON.parse(localStorage.getItem('pulse-help-box')!).sectionOpens.mistakes).toBe(3)
    act(() => useHelpStore.getState().openTopic('rec-archive'))
    await settle()
    expect(screen.getByRole('button', { name: 'Common mistakes and how to undo them' }).getAttribute('aria-expanded')).toBe('true')
  })
})

describe('this setup', () => {
  const SETUP = {
    lists: [{ name: 'Units', kind: 'thing', one: 'unit', many: 'units', description: null, columns: ['Unit', 'Paid through'], stage: null,
      rules: [{ column: 'Paid through', rule: 'Rent due', summary: 'this date is the deadline' }], forms: [{ name: 'Take a payment', also: [] }] }],
    reports: [], checklists: [], letters: [],
  }
  const invoke = () => window.api.invoke as unknown as ReturnType<typeof vi.fn>
  beforeEach(() => {
    invoke().mockImplementation(async (channel: string) =>
      channel === 'help:setup-summary' ? { ok: true, data: SETUP }
        : channel === 'starter:tips-list' ? { ok: true, data: [{ title: 'Spring launch order', body: 'Launch in the order hauled.' }] }
          : { ok: true, data: [] })
    useGridStore.setState({ grids: [{ id: 4, name: 'Units' }], activeGridId: 4, isLoading: false, columns: [{ id: 1, name: 'Unit' }], rows: [{ row_id: 1 }], loadGrid: vi.fn(async () => {}) } as never)
  })
  afterEach(() => { invoke().mockImplementation(async () => ({ ok: true, data: [] })) })

  it('is in the window, made from the workspace and its template\'s tips, each with Take me there', async () => {
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const section = screen.getByRole('region', { name: 'This setup' })
    expect(section.textContent).toContain('The Units list')
    expect(section.textContent).toContain('When Paid through comes due (Units)')
    expect(section.textContent).toContain('The Take a payment form (Units)')
    expect(section.textContent).toContain('Spring launch order')
    expect(within(section).getByRole('button', { name: 'Take me there: The Units list' })).toBeTruthy()
    // And they're searched with the built-in topics
    fireEvent.change(screen.getByLabelText('What do you want to do?'), { target: { value: 'spring launch order' } })
    expect(within(screen.getByRole('list', { name: 'Answers, best first' })).getAllByRole('button')[0]!.textContent).toContain('From your template')
  })

  it('describes an empty search honestly and promises no guided steps for a plain tip', async () => {
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()
    const query = screen.getByLabelText('What do you want to do?')
    const speech = () => document.querySelector('[data-pip-speech="shown"]')?.textContent
    fireEvent.change(query, { target: { value: 'qzxxywwx' } })
    expect(speech()).toMatch(/couldn't match/)
    fireEvent.change(query, { target: { value: 'spring launch order' } })
    expect(speech()).toMatch(/I found/)
    fireEvent.keyDown(query, { key: 'Enter', isComposing: true })
    expect(useHelpStore.getState().topicId).toBeNull()
    await act(async () => { fireEvent.keyDown(query, { key: 'Enter' }) })
    expect(speech()).toContain('Back to the answers')
    expect(screen.queryByRole('button', { name: 'Show me' })).toBeNull()
  })

  it('a guide naming things finds them in the live workspace, and says plainly when one is gone', async () => {
    setFeatures({ forms: true })
    render(<App><button type="button">Use a form</button></App>)
    act(() => useHelpStore.getState().ask())
    await settle()
    act(() => useHelpStore.getState().startGuide('setup:form:units:take-a-payment'))
    await settle()
    expect(screen.getByRole('dialog', { name: /^Show me:/ }).textContent).toContain('Click "Use a form", then Take a payment.')
    expect(screen.getByTestId('guide-pointer')).toBeTruthy()
    act(() => useHelpStore.getState().startSteps('Gone', [{ target: { list: 'Lockers', column: 'Size' }, do: 'Look.', why: 'Why.', next: 'Then.' }]))
    await settle()
    expect(screen.getByRole('dialog', { name: /^Show me:/ }).textContent).toContain('There\'s no list called "Lockers" in this setup any more. Choose “Done” to finish.')
  })
})

describe('blank-workspace switched-off features, Everyday mode, and multi-step quick actions', () => {
  beforeEach(() => {
    useEverydayModeStore.setState({ everydayMode: false })
  })

  it('offers FeatureOffer inside HelpWindow (F1) when searching for a switched-off feature', async () => {
    setFeatures({ forms: false, stages: false })
    render(<App />)
    act(() => useHelpStore.getState().ask())
    await settle()

    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    fireEvent.change(within(win).getByLabelText('What do you want to do?'), { target: { value: 'forms' } })
    expect(within(win).getByRole('button', { name: 'Turn on' })).toBeTruthy()
  })

  it('builds a 2-step tailored feature prerequisite guide with 1-click Turn on and continues to the topic', async () => {
    setFeatures({ forms: false })
    useWorkspaceStore.setState({
      update: vi.fn(async (patch: { features?: Record<string, boolean> }) => {
        useWorkspaceStore.setState(s => ({ features: { ...s.features, ...(patch.features ?? {}) } }))
      }),
    } as never)

    render(
      <App>
        <button type="button" data-settings-tab="workspace">Words &amp; features</button>
        <input type="checkbox" id="feature-forms" aria-label="Forms" />
      </App>,
    )

    act(() => useHelpStore.getState().startGuide('form-make'))
    await settle()

    const bubble = screen.getByRole('dialog', { name: 'Show me: Turn on Forms' })
    expect(within(bubble).getByText('Step 1 of 2')).toBeTruthy()
    expect(useHelpStore.getState().guide?.steps[1]?.target).toEqual({ css: '#feature-forms' })

    const turnOnBtn = within(bubble).getByRole('button', { name: 'Turn on Forms' })
    await act(async () => {
      fireEvent.click(turnOnBtn)
      await vi.advanceTimersByTimeAsync(1500)
    })

    expect(useWorkspaceStore.getState().features?.forms).toBe(true)
    expect(useHelpStore.getState().guide?.topicId).toBe('form-make')
  })

  it('surfaces "Do this step for me" on Step 1 of multi-step creation guides in GuideOverlay', async () => {
    setFeatures({ stages: true, forms: true, links: true })
    useGridStore.setState({
      grids: [{ id: 1, name: 'Customers' }, { id: 2, name: 'Payments' }],
      activeGridId: 1,
      rows: [{ row_id: 1 }],
    } as never)

    render(<App />)

    for (const id of ['col-dropdown', 'col-status', 'col-date', 'col-number', 'stage-setup', 'form-make', 'col-link']) {
      act(() => useHelpStore.getState().startGuide(id))
      await settle()
      const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
      expect(within(bubble).getByRole('button', { name: 'Do this step for me' }), id).toBeTruthy()
      act(() => useHelpStore.getState().stop())
    }
  })

  it('explains Everyday mode in GuideOverlay when a setup control is hidden and unlocks in 1 click', async () => {
    useEverydayModeStore.setState({
      everydayMode: true,
      setEverydayMode: vi.fn(async (on: boolean) => {
        useEverydayModeStore.setState({ everydayMode: on })
        return true
      }),
    })

    render(<App />)
    act(() => useHelpStore.getState().startGuide('col-add'))
    await settle()

    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    expect(bubble.textContent).toContain('Everyday mode is on')
    await act(async () => {
      fireEvent.click(within(bubble).getByRole('button', { name: 'Turn off Everyday mode' }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(useEverydayModeStore.getState().everydayMode).toBe(false)
  })

  it('offers no "Do this step for me" in the bubble while Everyday mode is on', async () => {
    useEverydayModeStore.setState({ everydayMode: true })
    render(<App />)
    act(() => useHelpStore.getState().startGuide('col-dropdown'))
    await settle()
    const bubble = screen.getByRole('dialog', { name: /^Show me:/ })
    expect(within(bubble).queryByRole('button', { name: 'Do this step for me' })).toBeNull()
    act(() => useHelpStore.getState().stop())
    useEverydayModeStore.setState({ everydayMode: false })
  })

  it('resolves "Before each event" whether Appointments is off or on', () => {
    const { rerender } = render(
      <label>
        Before each event
        <select defaultValue="0">
          <option value="0">No reminder</option>
        </select>
      </label>,
    )
    expect(findTarget({ label: 'Before each event' })).toBeTruthy()

    rerender(
      <label>
        Before each appointment or event
        <select defaultValue="0">
          <option value="0">No reminder</option>
        </select>
      </label>,
    )
    expect(findTarget({ label: 'Before each event' }, s => s.replace('{appointment}', 'appointment'))).toBeTruthy()
  })
})
