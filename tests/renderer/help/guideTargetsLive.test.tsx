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

import { findTarget, resolveGuideTarget } from '../../../src/renderer/components/help/findTarget'
import { HelpHost } from '../../../src/renderer/components/help/HelpHost'
import { useHelpStore } from '../../../src/renderer/stores/helpStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import SettingsView from '../../../src/renderer/views/SettingsView'
import { setWords, setFeatures } from '../vocabFixture'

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
            <button type="button">Take a payment</button>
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
  })
})

describe('SettingsView & GuideOverlay integration', () => {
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
