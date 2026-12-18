// @vitest-environment jsdom
/**
 * Targeted coverage for live guide target resolution, highlight alignment,
 * folded/collapsed disclosures, Settings deep-link reactive routing, and
 * scroll tracking in GuideOverlay.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
Object.defineProperty(window, 'api', {
  value: {
    invoke: vi.fn(async (channel: string) =>
      channel.includes('list') || channel.includes('all') || channel.includes('templates')
        ? { ok: true, data: [] }
        : { ok: false, error: 'mock' },
    ),
    on: () => () => {},
    setZoomFactor: vi.fn(),
  },
  writable: true,
  configurable: true,
})

import { findTarget, resolveGuideTarget, ensureFirstRecordOpen, namedProblem, prepareNamed } from '../../../src/renderer/components/help/findTarget'
import { HelpHost } from '../../../src/renderer/components/help/HelpHost'
import { useHelpStore } from '../../../src/renderer/stores/helpStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import SettingsView from '../../../src/renderer/views/SettingsView'
import { setWords, setFeatures } from '../vocabFixture'
import { helpTopic } from '../../../src/shared/help/topics'

beforeEach(() => {
  vi.useFakeTimers()
  setWords()
  setFeatures()
  window.location.hash = '#/grid'
  try { localStorage.clear() } catch { /* ignore */ }
  useHelpStore.setState({ open: false, minimized: false, topicId: null, section: null, query: '', guide: null, tip: null, bubbleScale: 1, speed: 'normal', rect: null })
  useGridStore.setState({ rows: [{ row_id: 1 }], grids: [{ id: 1, name: 'Clients' }], viewMode: 'table' } as never)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('findTarget & resolveGuideTarget robustness', () => {
  it('points at the saved report or its open preview without starting a different report or unpinning one', () => {
    const clicked = vi.fn()
    const { rerender } = render(<>
      <button onClick={clicked}>New report</button>
      <button onClick={clicked} data-help-report="Weekly">Weekly</button>
    </>)
    const pin = helpTopic('report-pin')!.guide
    const save = helpTopic('report-export')!.guide
    for (const guide of [pin, save]) expect(findTarget(guide[0]!.target)?.dataset.helpReport).toBe('Weekly')
    rerender(<>
      <button onClick={clicked}>New report</button>
      <h3 id="report-preview">Preview</h3>
      <button onClick={clicked}>Take off the dashboard</button>
      <button onClick={clicked}>Save as PDF…</button>
    </>)
    for (const guide of [pin, save]) expect(findTarget(guide[0]!.target)?.id).toBe('report-preview')
    expect(findTarget(save[1]!.target)?.textContent).toBe('Save as PDF…')
    const already = resolveGuideTarget(pin[1]!.target)
    expect(already.el?.id).toBe('report-preview')
    expect(already.hint).toContain('already on the dashboard')
    expect(clicked).not.toHaveBeenCalled()
  })

  it('points at an attached file only if one is present and leaves it closed', () => {
    const open = vi.fn()
    const target = helpTopic('file-open')!.guide[0]!.target
    const { rerender } = render(<button>Add files…</button>)
    expect(findTarget(target)).toBeNull()
    rerender(<><button>Add files…</button><button data-file-open="27" onClick={open}>Invoice.pdf</button></>)
    expect(findTarget(target)?.dataset.fileOpen).toBe('27')
    expect(open).not.toHaveBeenCalled()
  })

  it('explains the second place prerequisite and follows both folder button labels', () => {
    const choose = helpTopic('backup-second-place')!.guide[1]!.target
    const test = helpTopic('backup-test')!.guide[1]!.target
    const { rerender } = render(<>
      <button>Back up now…</button>
      <section data-testid="second-place"><button>Choose a folder…</button></section>
    </>)
    expect(findTarget(choose)?.textContent).toBe('Choose a folder…')
    const before = resolveGuideTarget(test)
    expect(before.hint).toContain('choose a second place')
    expect(before.el).toBe(findTarget(choose))
    rerender(<section data-testid="second-place"><button>Test my backup</button><button>Change folder…</button></section>)
    expect(findTarget(choose)?.textContent).toBe('Change folder…')
    expect(resolveGuideTarget(test)).toEqual({ el: findTarget(test) })
    expect(findTarget(test)?.textContent).toBe('Test my backup')
  })

  it('excludes commands named like templates or lists, other forms and selection cells', () => {
    useGridStore.setState({
      grids: [{ id: 1, name: 'Reports' }],
      columns: [{ id: 12, name: 'Code', column_type: 'text' }, { id: 13, name: 'Customers', column_type: 'link' }],
    } as never)
    render(<>
      <button type="button">Delete template</button>
      <button type="button" data-help-checklist="Delete template">Delete template</button>
      <button type="button" data-help-letter="Delete template">Delete template</button>
      <button type="button" data-help-form="Delete template" data-help-grid="2">Delete template</button>
      <button type="button" data-help-form="Delete template" data-help-grid="1">Delete template</button>
      <button type="button">Reports</button>
      <button type="button" data-help-list="Reports">Reports</button>
      <div role="gridcell">Select all</div>
      <div role="gridcell" data-col-id="12">X</div>
      <div role="gridcell" data-col-id="13">Y</div>
    </>)
    const label = 'Delete template'
    expect(findTarget({ label })?.hasAttribute('data-help-checklist')).toBe(false)
    expect(findTarget({ label, template: 'checklist' })?.dataset.helpChecklist).toBe(label)
    expect(findTarget({ label, template: 'letter' })?.dataset.helpLetter).toBe(label)
    expect(findTarget({ label: 'Delete', template: 'letter' })).toBeNull()
    expect(findTarget({ list: 'Reports' })?.dataset.helpList).toBe('Reports')
    expect(findTarget({ list: 'Reports', form: label })?.dataset.helpGrid).toBe('1')
    expect(findTarget({ css: '[role="gridcell"][data-col-id]' }, undefined, document, { topicNeeds: ['link'] })?.textContent).toBe('Y')
  })

  it('matches a report by its exact name even when a button or another report starts the same way', () => {
    render(<>
      <button type="button">New report</button>
      <button type="button" data-help-report="New report monthly">New report monthly</button>
      <button type="button" data-help-report="New report"><span>New report</span><span>Sales</span></button>
    </>)
    expect(findTarget({ report: 'New report' })?.dataset.helpReport).toBe('New report')
    expect(findTarget({ report: 'New' })).toBeNull()
    expect(findTarget({ report: 'new REPORT monthly' })?.dataset.helpReport).toBe('New report monthly')
    window.location.hash = '#/reports?id=2'
    prepareNamed({ report: 'New report' })
    expect(window.location.hash).toBe('#/reports')
  })

  it('switches to the board and finds the real lane even when the label contains a count', () => {
    const setViewMode = vi.fn()
    const original = useGridStore.getState().setViewMode
    useGridStore.setState({ activeGridId: 1, loadedGridId: 1, setViewMode })
    try {
      render(<>
        <section role="listitem" aria-label="Ready, 2" data-lane-key="Ready" />
        <section role="listitem" aria-label="Ready, 2, 3" data-lane-key="Ready, 2" />
      </>)
      const target = { list: 'Clients', stage: 'Ready, 2' }
      prepareNamed(target)
      expect(setViewMode).toHaveBeenCalledWith('board')
      expect(resolveGuideTarget(target).el?.dataset.laneKey).toBe('Ready, 2')
    } finally { useGridStore.setState({ setViewMode: original }) }
  })

  it('selects the right view after list words change mid-load, ignoring a cancelled step', async () => {
    const setViewMode = vi.fn()
    const before = useGridStore.getState()
    useGridStore.setState({ activeGridId: 1, loadedGridId: null, isLoading: true, viewMode: 'table', setViewMode })
    try {
      prepareNamed({ list: 'Clients', stage: 'New' }, () => true)
      prepareNamed({ list: 'Clients', column: 'Date' })
      expect(setViewMode).not.toHaveBeenCalled()
      useGridStore.setState({ loadedGridId: 1, viewMode: 'board', isLoading: false })
      await Promise.resolve()
      expect(setViewMode.mock.calls).toEqual([['table']])
      useGridStore.setState({ isLoading: true, viewMode: 'table' })
      prepareNamed({ list: 'Clients', stage: 'New' })
      useGridStore.setState({ isLoading: false })
      await Promise.resolve()
      expect(setViewMode.mock.calls).toEqual([['table'], ['board']])
      useGridStore.setState({ isLoading: true })
      prepareNamed({ list: 'Clients', stage: 'New' })
      useGridStore.setState({ activeGridId: 2, isLoading: false, loadedGridId: 2 })
      await Promise.resolve()
      expect(setViewMode).toHaveBeenCalledTimes(2)
    } finally { useGridStore.setState(before) }
  })

  it('waits for the requested list and never opens a stale record on a failed switch', async () => {
    useGridStore.setState({ activeGridId: 1, loadedGridId: null, isLoading: true })
    const failed = ensureFirstRecordOpen(1)
    useGridStore.setState({ isLoading: false })
    expect(await failed).toBe(false)
    expect(window.location.hash).toBe('#/grid')
    useGridStore.setState({ isLoading: true })
    const pending = ensureFirstRecordOpen(1)
    useGridStore.setState({ isLoading: false, loadedGridId: 1, rows: [{ row_id: 55 }], hiddenColumns: [{ name: 'Region' }] } as never)
    expect(await pending).toBe(true)
    expect(window.location.hash).toBe('#/profile/55')
    expect(namedProblem({ list: 'Clients', column: 'Region' })).toContain('hidden')
  })

  it('resolves controls named via aria-labelledby (e.g. Toggle switches)', () => {
    render(
      <div>
        <p id="motion-lbl">Less movement</p>
        <button type="button" role="switch" aria-checked="false" aria-labelledby="motion-lbl">Off</button>
      </div>,
    )
    const found = findTarget({ label: 'Less movement' })
    expect(found).toBeTruthy()
    expect(found?.getAttribute('role')).toBe('switch')
  })

  it('uses word-boundary prefix matching so "Add" does not match "Address"', () => {
    render(
      <div>
        <button type="button">Address book</button>
        <button type="button">Add record</button>
      </div>,
    )
    const found = findTarget({ label: 'Add' })
    expect(found?.textContent).toBe('Add record')
  })

  it('ignores aria-hidden and closed details children, and prefers controls over container aria-label', () => {
    render(
      <div>
        <div role="region" aria-label="Reports">
          <button type="button" aria-hidden="true">Hidden action</button>
        </div>
        <button type="button">Reports</button>
        <details>
          <summary>More settings</summary>
          <select aria-label="Our year starts in">
            <option value="1">January</option>
          </select>
        </details>
      </div>,
    )
    const reports = findTarget({ label: 'Reports' })
    expect(reports?.tagName).toBe('BUTTON')
    expect(findTarget({ label: 'Hidden action' })).toBeNull()
    expect(findTarget({ label: 'Our year starts in' })).toBeNull()
  })

  it('redirects a target inside a closed <details> to its <summary>, then resolves the inner control once opened', () => {
    const { container } = render(
      <details>
        <summary>More settings</summary>
        <button type="button">Save my setup as a template file…</button>
      </details>,
    )
    const target = { label: 'Save my setup as a template file…' } as const
    const closedRes = resolveGuideTarget(target)
    expect(closedRes.el?.tagName).toBe('SUMMARY')
    expect(closedRes.hint).toContain('Open "More settings" first')

    const details = container.querySelector('details')!
    details.open = true
    const openRes = resolveGuideTarget(target)
    expect(openRes.el?.tagName).toBe('BUTTON')
    expect(openRes.hint).toBeUndefined()
  })

  it('redirects folded toolbar targets to the More button, and resolves items inside the open More menu', () => {
    const { rerender } = render(
      <div>
        <button type="button" data-tour="export-btn">More</button>
      </div>,
    )
    const res1 = resolveGuideTarget({ tour: 'add-column' })
    expect(res1.el?.getAttribute('data-tour')).toBe('export-btn')
    expect(res1.hint).toContain('More')

    const resShow = resolveGuideTarget({ label: 'Show' })
    expect(resShow.el?.getAttribute('data-tour')).toBe('export-btn')

    rerender(
      <div>
        <button type="button" data-tour="export-btn">More</button>
        <div role="menu" aria-label="More">
          <button type="button" role="menuitem">Add a column…</button>
          <button type="button" role="menuitem">Reports</button>
        </div>
      </div>,
    )
    const resOpenAdd = resolveGuideTarget({ tour: 'add-column' })
    expect(resOpenAdd.el?.textContent).toBe('Add a column…')
    expect(resOpenAdd.hint).toBeUndefined()

    const resOpenReports = resolveGuideTarget({ label: 'Reports' })
    expect(resOpenReports.el?.textContent).toBe('Reports')
    expect(resOpenReports.hint).toBeUndefined()
  })

  it('resolves controls inside collapsed [hidden] sections and closed <details> even when Chromium returns innerText === ""', () => {
    const { container } = render(
      <div>
        <section>
          <button type="button" aria-expanded="false" aria-controls="files-body">Files</button>
          <div id="files-body" hidden>
            <button type="button">Add file</button>
          </div>
        </section>
        <details>
          <summary>More settings</summary>
          <button type="button">Save my setup as a template file…</button>
        </details>
      </div>,
    )
    // Simulate real Chromium/Electron where display:none elements report innerText === ''
    for (const btn of container.querySelectorAll('[hidden] button, details:not([open]) button')) {
      Object.defineProperty(btn, 'innerText', { get: () => '', configurable: true })
    }

    const filesRes = resolveGuideTarget({ label: 'Add file' })
    expect(filesRes.el?.textContent).toBe('Add file' === 'Add file' ? 'Files' : '')
    expect(filesRes.hint).toContain('Files')

    const detailsRes = resolveGuideTarget({ label: 'Save my setup as a template file…' })
    expect(detailsRes.el?.tagName).toBe('SUMMARY')
    expect(detailsRes.hint).toContain('More settings')
  })

  it('prefers the matching data-column-type header when resolving Column options', () => {
    render(
      <div>
        <div data-column-id="1" data-column-type="text">
          <button type="button" aria-label="Column options" data-col="text">⋮</button>
        </div>
        <div data-column-id="2" data-column-type="date">
          <button type="button" aria-label="Column options" data-col="date">⋮</button>
        </div>
        <div data-column-id="3" data-column-type="link">
          <button type="button" aria-label="Column options" data-col="link">⋮</button>
        </div>
      </div>,
    )
    const dlBtn = findTarget({ label: 'Column options' }, t => t, document, {
      nextTarget: { label: 'Deadline rule…' },
    })
    expect(dlBtn?.getAttribute('data-col')).toBe('date')

    const linkBtn = findTarget({ label: 'Column options' }, t => t, document, {
      nextTarget: { label: 'Link settings…' },
    })
    expect(linkBtn?.getAttribute('data-col')).toBe('link')
  })

  it('keeps { list, form } on #/profile/ and checks open [role="dialog"] first for { list, column }', () => {
    window.location.hash = '#/profile/1'
    useGridStore.setState({
      grids: [{ id: 1, name: 'Units' }, { id: 2, name: 'Payments' }],
      activeGridId: 1,
      rows: [{ row_id: 1 }],
    } as never)

    const { rerender } = render(
      <div>
        <section>
          <button type="button" aria-expanded="false" aria-controls="pay-body">Payments</button>
          <div id="pay-body" hidden>
            <button type="button">+ New</button>
            <button type="button" data-help-form="Take a payment" data-help-grid="2">Take a payment</button>
          </div>
        </section>
      </div>,
    )
    const collapsed = resolveGuideTarget({ list: 'Payments', form: 'Take a payment' })
    expect(collapsed.el?.textContent).toBe('Payments')
    expect(window.location.hash).toBe('#/profile/1')

    rerender(
      <div>
        <div role="dialog" aria-label="Take a payment">
          <label htmlFor="covers">Covers through</label>
          <input id="covers" aria-label="Covers through" />
        </div>
      </div>,
    )
    const inDialog = resolveGuideTarget({ list: 'Payments', column: 'Covers through' })
    expect(inDialog.el?.id).toBe('covers')
    expect(window.location.hash).toBe('#/profile/1')
    rerender(<div role="dialog" aria-label="Take a payment">
      <button type="button">Cancel</button>
      <div data-help-column="Cancel" data-help-grid="2">
        <input aria-label="Do we need to cancel?" />
      </div>
    </div>)
    expect(findTarget({ list: 'Payments', column: 'Cancel' })?.tagName).toBe('INPUT')
    expect(findTarget({ list: 'Units', column: 'Cancel' })).toBeNull()
  })
})

describe('SettingsView & GuideOverlay integration', () => {
  it('aims from Pip itself, including after scrolling inside the guide', () => {
    document.documentElement.classList.add('reduce-motion')
    try {
      render(<MemoryRouter><button type="button" data-help-button="">Help</button><HelpHost /></MemoryRouter>)
      const control = screen.getByRole('button', { name: 'Help' })
      control.getBoundingClientRect = () => new DOMRect(80, 280, 40, 40)
      const step = { do: 'Open Help.', why: 'Ask a question.', next: 'Type it.', target: { css: '[data-help-button]' } }
      act(() => useHelpStore.getState().startSteps('Ask', [step, step]))
      const pip = screen.getByTestId('pip-mascot-compact')
      const tip = pip.querySelector('[data-pip-node="0"]')!
      const content = document.querySelector('[data-guide-content]')!
      let top = 180
      pip.parentElement!.getBoundingClientRect = () => new DOMRect(180, top, 40, 40)
      fireEvent.scroll(content)
      // From (200, 200) to (100, 300), the tip is 135 degrees clockwise.
      expect(Number(tip.getAttribute('cx'))).toBeCloseTo(28.2, 1)
      expect(Number(tip.getAttribute('cy'))).toBeCloseTo(67.8, 1)
      top = 280
      fireEvent.scroll(content)
      expect(tip.getAttribute('cx')).toBe('20')
      expect(tip.getAttribute('cy')).toBe('48')
    } finally { document.documentElement.classList.remove('reduce-motion') }
  })

  it('keeps Pip calm with no arrow when the Trash is empty', async () => {
    window.location.hash = '#/trash'
    render(<MemoryRouter><p>The Trash is empty</p><HelpHost /></MemoryRouter>)
    act(() => useHelpStore.getState().startSteps('Restore', [
      { do: 'Restore.', why: 'Bring it back.', next: 'Done.', target: { label: 'Restore' } },
    ]))
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(document.querySelector('[data-guide-why]')?.textContent).toContain('The Trash is empty')
    expect(screen.getByTestId('pip-mascot-compact').dataset.pipMood).toBe('calm')
    expect(screen.queryByTestId('guide-pointer')).toBeNull()
  })

  it('switches SettingsView active tab when window.location.hash changes while mounted', async () => {
    window.location.hash = '#/settings?tab=workspace'
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <SettingsView />
      </MemoryRouter>,
    )
    expect(document.getElementById('settings-tab-workspace')?.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      window.location.hash = '#/settings?tab=security'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(document.getElementById('settings-tab-security')?.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      window.location.hash = '#/settings?tab=backup'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(document.getElementById('settings-tab-backup')?.getAttribute('aria-selected')).toBe('true')
  })

  it('uses topic.go on Step 0 when step.place is omitted and tracks target movement on scroll', async () => {
    let top = 120
    const mockTargetRef = { current: null as HTMLButtonElement | null }

    render(
      <MemoryRouter initialEntries={['/grid']}>
        <button
          type="button"
          ref={el => {
            mockTargetRef.current = el
            if (el) {
              el.getBoundingClientRect = () => ({
                left: 80, right: 200, top, bottom: top + 40, width: 120, height: 40, x: 80, y: top,
                toJSON: () => ({}),
              })
            }
          }}
          data-help-button=""
        >
          Help
        </button>
        <HelpHost />
      </MemoryRouter>,
    )

    // start-ask Step 0 omits step.place, relies on topic.go (GRID -> '#/grid')
    window.location.hash = '#/dashboard'
    act(() => useHelpStore.getState().startGuide('start-ask'))
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })

    expect(window.location.hash).toBe('#/grid')
    expect(screen.getByTestId('guide-pointer')).toBeTruthy()
    const initialTransform = (screen.getByTestId('guide-pointer') as HTMLElement).style.transform

    // Scroll shifts element vertically -> scroll event + settle updates spotlight/pointer immediately
    top = 260
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      await vi.advanceTimersByTimeAsync(300)
    })
    const updatedTransform = (screen.getByTestId('guide-pointer') as HTMLElement).style.transform
    expect(updatedTransform).not.toBe(initialTransform)
  })

  it('auto-advances when a real user click opens the next step target, never on idle timers, and spotlights preceding opener when skipping ahead', async () => {
    const mockRect = (el: HTMLElement | null) => {
      if (!el) return
      el.getBoundingClientRect = () => ({
        left: 60, right: 180, top: 80, bottom: 120, width: 120, height: 40, x: 60, y: 80,
        toJSON: () => ({}),
      })
    }
    function OpenerHarness() {
      const [menuOpen, setMenuOpen] = React.useState(false)
      return (
        <div>
          <button type="button" ref={mockRect} data-tour="export-btn" onClick={() => setMenuOpen(true)}>More</button>
          {menuOpen && (
            <div role="menu" aria-label="More">
              <button type="button" ref={mockRect} role="menuitem">Find and replace…</button>
            </div>
          )}
          <HelpHost />
        </div>
      )
    }

    render(
      <MemoryRouter initialEntries={['/grid']}>
        <OpenerHarness />
      </MemoryRouter>,
    )

    act(() => useHelpStore.getState().startSteps('Find test', [
      { do: 'Click More.', why: 'Opens extra list tools.', next: 'The More menu opens.', target: { tour: 'export-btn' } },
      { do: 'Click Find and replace…', why: 'Finds text across cells.', next: 'The Find and replace dialog opens.', target: { label: 'Find and replace…' } },
    ]))
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(useHelpStore.getState().guide?.index).toBe(0)

    // Idle timers must NEVER auto-advance
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(useHelpStore.getState().guide?.index).toBe(0)

    // Skipping ahead before clicking More spotlights More with a "First:" cue instead of dead-ending
    act(() => useHelpStore.getState().next())
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByTestId('guide-pointer')).toBeTruthy()
    expect(screen.getByText(/First: Click More/i)).toBeTruthy()

    // Go back to Step 0 and actually click More -> follow-through auto-advances to Step 1!
    act(() => useHelpStore.getState().back())
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(useHelpStore.getState().guide?.index).toBe(0)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(useHelpStore.getState().guide?.index).toBe(1)
  })
})
