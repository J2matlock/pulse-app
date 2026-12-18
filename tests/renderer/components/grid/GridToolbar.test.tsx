// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render as rtlRender, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
// The Export menu links to Reports, so the toolbar needs a router
const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: MemoryRouter })

// ── Global mocks ────────────────────────────────────────────────────────────

const mockInvoke = vi.fn().mockResolvedValue({ ok: true, data: null })
const mockOn = vi.fn().mockReturnValue(vi.fn())
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: mockOn },
  writable: true,
})

if (!globalThis.crypto?.randomUUID) {
  vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid-' + Math.random().toString(36).slice(2) })
}

// ── Module mocks ────────────────────────────────────────────────────────────

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))

vi.mock('zustand/react/shallow', () => ({
  useShallow: <T,>(selector: (state: unknown) => T) => {
    let prev: T | undefined
    return (state: unknown): T => {
      const next = selector(state)
      if (prev !== undefined && shallowEqual(prev, next)) return prev
      prev = next
      return next
    }
  },
}))

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const keysA = Object.keys(a as Record<string, unknown>)
  const keysB = Object.keys(b as Record<string, unknown>)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  }
  return true
}

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  motion: {
    div: React.forwardRef((props: Record<string, unknown>, ref: React.Ref<HTMLDivElement>) => {
      const { variants, initial, animate, exit, ...rest } = props
      return <div ref={ref} {...rest} />
    }),
    button: React.forwardRef((props: Record<string, unknown>, ref: React.Ref<HTMLButtonElement>) => {
      const { variants, initial, animate, exit, whileHover, ...rest } = props
      return <button ref={ref} {...rest} />
    }),
  },
}))

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)

vi.mock('../../../../src/renderer/utils/animations', () => ({
  dropdownVariants: {},
  backdropVariants: {},
  modalPanelVariants: {},
}))

vi.mock('../../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: vi.fn().mockResolvedValue({ ok: false, error: 'test-mock' }),
  storeInvoke: vi.fn().mockRejectedValue(new Error('test-mock')),
}))

vi.mock('../../../../src/renderer/utils/rendererLogger', () => ({
  rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// Mock child components to isolate GridToolbar
vi.mock('../../../../src/renderer/components/grid/ImportWizard', () => ({
  ImportWizard: ({ onClose, onImported }: { onClose: () => void; onImported: (r: { imported: number; undone?: boolean }) => void }) => (
    <>
      <button type="button" onClick={onClose}>Close the import</button>
      <button type="button" onClick={() => { onImported({ imported: 2 }); onClose() }}>Finish the import</button>
      <button type="button" onClick={() => { onImported({ imported: 2, undone: true }); onClose() }}>Undo and close the import</button>
    </>
  ),
}))
vi.mock('../../../../src/renderer/components/grid/SupervisorReportDialog', () => ({
  SupervisorReportDialog: () => null,
}))
vi.mock('../../../../src/renderer/components/grid/FilterBar', () => ({
  FilterBar: () => null,
  FilterControls: () => <div data-testid="filter-controls" data-tour="filter-controls">FilterControls</div>,
}))
vi.mock('../../../../src/renderer/components/grid/GroupingBar', () => ({
  GroupingBar: () => <div data-testid="grouping-bar">GroupingBar</div>,
}))
vi.mock('../../../../src/renderer/components/grid/AcuityConfigPanel', () => ({
  AcuityConfigPanel: () => null,
}))
vi.mock('../../../../src/renderer/components/grid/SavedViewsDropdown', () => ({
  SavedViewsDropdown: () => null,
}))
// The rule editor: says which rule it opened on, and "saves" as the test asks
const ruleEditorSaves = { id: 77 as number | undefined }
vi.mock('../../../../src/renderer/components/alerts/AlertRuleEditor', () => ({
  AlertRuleEditor: ({ rule, onClose }: { rule?: { id: number }; onClose: (id?: number) => void }) => (
    <div data-testid="rule-editor-stub">
      <span>{rule ? `Editing rule ${rule.id}` : 'New rule'}</span>
      <button type="button" onClick={() => void onClose(ruleEditorSaves.id)}>Save stub rule</button>
    </div>
  ),
}))
vi.mock('../../../../src/renderer/components/shared/ColumnSelectDialog', () => ({
  ColumnSelectDialog: ({ open, onConfirm }: { open: boolean; onConfirm: (ids: number[]) => void }) =>
    open ? <button type="button" onClick={() => onConfirm([1])}>Confirm columns</button> : null,
}))

// ── Store imports ───────────────────────────────────────────────────────────

import { useGridStore } from '../../../../src/renderer/stores/gridStore'
import { useAlertStore } from '../../../../src/renderer/stores/alertStore'
import { GridToolbar, toolbarTierFor } from '../../../../src/renderer/components/grid/GridToolbar'
import { resolveGuideTarget } from '../../../../src/renderer/components/help/findTarget'
import { pulseEvents, queueGridAction } from '../../../../src/renderer/events'
import type { Column } from '../../../../src/shared/types'
import { setWords, setFeatures, EXISTING_FEATURES } from '../../vocabFixture'

function makeColumn(id: number, name: string, type = 'text'): Column {
  return {
    id, grid_id: 1, name, column_type: type, position: id - 1, width: 150,
    is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: 0,
    default_value: null, description: null, config: '{}', conditional_format: '[]',
    created_at: '2026-01-01T00:00:00Z',
  } as Column
}

function setupStores(overrides: Record<string, unknown> = {}) {
  useGridStore.setState({
    columns: [makeColumn(1, 'Name'), makeColumn(2, 'Age', 'number')],
    hiddenColumns: [],
    activeGridId: 1,
    showArchived: false,
    acuityEnabled: false,
    addRow: vi.fn(),
    addColumn: vi.fn(),
    toggleColumnVisibility: vi.fn(),
    setShowArchived: vi.fn(),
    ...overrides,
  } as unknown as Parameters<typeof useGridStore.setState>[0])
}

beforeEach(() => { setWords() })

describe('GridToolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupStores()
  })

  it('says why an export failed, like the file being open in Excel (R5)', async () => {
    const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
    const toast = (await import('react-hot-toast')).default
    vi.mocked(safeInvoke).mockImplementation((async (channel: string) => channel === 'app:show-save-dialog'
      ? { ok: true, data: { canceled: false, filePath: '/tmp/x.csv' } }
      : { ok: false, error: "Pulse couldn't write that file. If it's open in Excel, close it and try again." }) as never)
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    fireEvent.click(screen.getByText('Save as CSV…'))
    await act(async () => { fireEvent.click(screen.getByText('Confirm columns')) })
    expect(toast.error).toHaveBeenCalledWith("Pulse couldn't write that file. If it's open in Excel, close it and try again.")
    vi.mocked(safeInvoke).mockResolvedValue({ ok: false, error: 'test-mock' } as never)
  })

  describe('a list made just for an import (New list → A spreadsheet)', () => {
    const calls = async () => vi.mocked((await import('../../../../src/renderer/utils/safeInvoke')).safeInvoke).mock.calls.map(c => [c[0], c[1]])
    async function openFresh() {
      const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
      vi.mocked(safeInvoke).mockResolvedValue({ ok: true, data: true } as never)
      setupStores({ loadGridList: vi.fn().mockResolvedValue(undefined), loadGrid: vi.fn() })
      queueGridAction({ kind: 'open-import', gridId: 1, fresh: true })
      render(<GridToolbar />)
    }
    afterEach(async () => {
      vi.mocked((await import('../../../../src/renderer/utils/safeInvoke')).safeInvoke).mockResolvedValue({ ok: false, error: 'test-mock' } as never)
    })

    it('is removed again when the wizard is closed without importing', async () => {
      await openFresh()
      await act(async () => { fireEvent.click(screen.getByText('Close the import')) })
      expect(await calls()).toEqual([['grid:delete', 1], ['grid:purge', 1]])
      expect(useGridStore.getState().activeGridId).toBeNull()
    })

    it('stays once something was imported', async () => {
      await openFresh()
      await act(async () => { fireEvent.click(screen.getByText('Finish the import')) })
      expect((await calls()).filter(c => c[0] === 'grid:delete')).toEqual([])
    })

    it('goes to the Trash with its records after an undone import', async () => {
      await openFresh()
      await act(async () => { fireEvent.click(screen.getByText('Undo and close the import')) })
      expect(await calls()).toEqual([['grid:delete', 1]])
    })

    it('a list opened for import any other way is never removed', async () => {
      const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
      vi.mocked(safeInvoke).mockResolvedValue({ ok: true, data: true } as never)
      render(<GridToolbar />)
      act(() => { pulseEvents.emit('grid:open-import') })
      await act(async () => { fireEvent.click(screen.getByText('Close the import')) })
      expect((await calls()).filter(c => c[0] === 'grid:delete')).toEqual([])
    })
  })

  it('board setup offers only columns a board can hold, and says why one with more than 30 choices is left out', () => {
    setFeatures({ ...EXISTING_FEATURES, stages: true })
    const many = makeColumn(3, 'State', 'dropdown')
    many.config = JSON.stringify({ options: Array.from({ length: 31 }, (_, i) => `State ${i + 1}`) })
    const few = makeColumn(4, 'Phase', 'dropdown')
    few.config = JSON.stringify({ options: ['New', 'Done'] })
    setupStores({ columns: [makeColumn(1, 'Name'), many, few], updateColumn: vi.fn().mockResolvedValue(true) })
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(screen.getByRole('button', { name: /Use “Phase”/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Use “State”/ })).toBeNull()
    expect(screen.getByText(/“State” has 31 choices, more than the 30 lanes a board can have/)).toBeTruthy()
    setFeatures()
  })

  it('keeps every button\'s name at every width: nothing hides a label (UX-B-09)', () => {
    const { container } = render(<GridToolbar />)
    expect((container.firstElementChild as HTMLElement).className).toContain('@container')
    const show = screen.getByRole('button', { name: 'Show' })
    expect(show.querySelector('span')!.className).not.toMatch(/hidden/)
    expect(screen.getByRole('button', { name: 'Reports' })).toBeTruthy()
    expect(screen.getByText('Add Client').className).not.toMatch(/hidden/)
    expect(container.innerHTML).not.toContain('@max-5xl:hidden')
  })

  it('folds Show, Reports and the settings into More on a 1366 laptop, and Add column too under 960px (UX-B-08)', () => {
    expect(toolbarTierFor(1500)).toBe('wide')
    expect(toolbarTierFor(1146)).toBe('mid')
    expect(toolbarTierFor(873)).toBe('narrow')
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1146)
    const { unmount } = render(<GridToolbar />)
    expect(screen.queryByRole('button', { name: 'Show' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reports' })).toBeNull()
    expect(screen.queryByLabelText('Caseload settings')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add column' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    for (const item of ['Show', 'Reports', 'Caseload settings…']) expect(screen.getByRole('menuitem', { name: item })).toBeTruthy()
    // The folded Show opens its own menu, under More
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show' }))
    expect(screen.getByRole('menu', { name: 'Show' })).toBeTruthy()
    expect(screen.getByText('Show archived clients')).toBeTruthy()
    unmount()
    widthSpy.mockReturnValue(873)
    render(<GridToolbar />)
    expect(screen.queryByRole('button', { name: 'Add column' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    expect(screen.getByRole('menuitem', { name: 'Add a column…' })).toBeTruthy()
    widthSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('leaves room for the list at high zoom and gives Pip a route to the folded controls', () => {
    expect(toolbarTierFor(402)).toBe('compact')
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(402)
    try {
      render(<GridToolbar />)
      const toggle = screen.getByRole('button', { name: 'Views & filters' })
      const views = document.getElementById(toggle.getAttribute('aria-controls')!)!
      expect(views.hidden).toBe(true)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(resolveGuideTarget({ tour: 'filter-controls' }).el).toBe(toggle)
      fireEvent.click(toggle)
      expect(views.hidden).toBe(false)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(resolveGuideTarget({ tour: 'filter-controls' }).el).toBe(screen.getByTestId('filter-controls'))
      fireEvent.click(toggle)
      expect(views.hidden).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: /^More/ }))
      expect(screen.getByRole('menuitem', { name: 'Reports' })).toBeTruthy()
    } finally {
      widthSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('offers Find and replace by mouse from the More menu (UX-B-15)', () => {
    const opened = vi.fn()
    const off = pulseEvents.on('open-find-replace', opened)
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    fireEvent.click(screen.getByText('Find and replace…'))
    expect(opened).toHaveBeenCalled()
    off()
  })

  it('toolbar menus work from the keyboard: focus goes in, arrows move, Escape or Tab closes and focus comes back (AUDIT-044)', () => {
    render(<GridToolbar />)
    for (const name of [/^Show/, /^Reports/, /^More/]) {
      const btn = screen.getByRole('button', { name })
      btn.focus()
      fireEvent.click(btn)
      const menu = screen.getByRole('menu')
      const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
      expect(items.length).toBeGreaterThan(1)
      expect(document.activeElement).toBe(items[0])
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(items[1])
      fireEvent.keyDown(document.activeElement!, { key: 'End' })
      expect(document.activeElement).toBe(items[items.length - 1])
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(menu.isConnected).toBe(false)
      expect(document.activeElement).toBe(btn)
      fireEvent.click(btn)
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(btn)
    }
  })

  it('the Add a column panel closes on Escape (AUDIT-044)', () => {
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    const name = screen.getByLabelText('Column name')
    expect(document.activeElement).toBe(name)
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(screen.queryByLabelText('Column name')).toBeNull()
  })

  it('renders Add Client button', () => {
    render(<GridToolbar />)
    expect(screen.getByText('Add Client')).toBeTruthy()
  })

  it("uses the open list's own word, then the workspace's, then generic", () => {
    setWords({ record: { one: 'customer', many: 'customers', article: 'a' } }, { 1: { record: { one: 'vehicle', many: 'vehicles', article: 'a' } } })
    const { unmount } = render(<GridToolbar />)
    expect(screen.getByText('Add Vehicle')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Show/ }))
    expect(screen.getByText('Show archived vehicles')).toBeTruthy()
    unmount()
    setWords({})
    render(<GridToolbar />)
    expect(screen.getByText('Add Record')).toBeTruthy()
  })

  it('keeps the toolbar short: Add up front, Add column before More, the rest under Show, Reports and More (G-22, UX-B-03)', () => {
    render(<GridToolbar />)
    for (const name of [/^Show/, /^Reports/, /^More/]) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add column' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    for (const item of ['Show or hide columns…', 'Find and replace…', 'Import from CSV or Excel…', 'Save as CSV…', 'Save as PDF…', 'Letters and labels…']) expect(screen.getByText(item)).toBeTruthy()
    expect(screen.queryByText('Add a column…')).toBeNull()
    expect(screen.getByLabelText('Caseload settings')).toBeTruthy()
  })

  it('the "+" header cell and the empty list open the same Add column form (UX-B-03)', () => {
    render(<GridToolbar />)
    act(() => { pulseEvents.emit('grid:add-column') })
    expect(screen.getByLabelText('Column name')).toBeTruthy()
  })

  it('names the Reports items plainly: "Change history (PDF)…", not "Audit trail" (UX-B-40)', () => {
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: /^Reports/ }))
    expect(screen.getByText('Change history (PDF)…')).toBeTruthy()
    expect(screen.queryByText(/Audit trail/)).toBeNull()
  })

  it('offers the requirements summary only while requirements are on (audit X-31)', () => {
    const { unmount } = render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: /^Reports/ }))
    expect(screen.queryByText('Monthly summary…')).toBeTruthy()
    unmount()
    setFeatures({ ...EXISTING_FEATURES, requirements: false })
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: /^Reports/ }))
    expect(screen.queryByText('Monthly summary…')).toBeNull()
  })


  it('renders filter controls', () => {
    render(<GridToolbar />)
    expect(screen.getByTestId('filter-controls')).toBeTruthy()
  })

  it('renders grouping bar', () => {
    render(<GridToolbar />)
    expect(screen.getByTestId('grouping-bar')).toBeTruthy()
  })

  it('shows archived records from the Show menu (F-03)', () => {
    const setShowArchived = vi.fn()
    setupStores({ setShowArchived })
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: /^Show/ }))
    fireEvent.click(screen.getByText('Show archived clients'))
    expect(setShowArchived).toHaveBeenCalledWith(true)
  })

  it('clicking Add Client calls addRow', () => {
    const addRow = vi.fn()
    setupStores({ addRow })
    render(<GridToolbar />)
    fireEvent.click(screen.getByText('Add Client'))
    expect(addRow).toHaveBeenCalledOnce()
  })

  it('offers every type with a plain name and a description, and asks Age for its date (G-19)', async () => {
    const addColumn = vi.fn().mockResolvedValue(9)
    setupStores({ addColumn, columns: [makeColumn(1, 'Name'), { ...makeColumn(2, 'Born'), column_type: 'date' }] })
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    const type = screen.getByLabelText('Type') as HTMLSelectElement
    const labels = [...type.options].map(o => o.text)
    for (const l of ['Notes', 'Age', 'Days until', 'Web link']) expect(labels).toContain(l)
    fireEvent.change(screen.getByLabelText('Column name'), { target: { value: 'Age' } })
    fireEvent.change(type, { target: { value: 'age_from_dob' } })
    expect(screen.getByText('Worked out from a birth date column')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Worked out from'), { target: { value: '2' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })) })
    expect(addColumn).toHaveBeenCalledWith('Age', 'age_from_dob', JSON.stringify({ source_column_id: 2 }), expect.anything())
  })

  it('Add a column… opens the add column form', () => {
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    expect(screen.getByLabelText('Column name')).toBeTruthy()
    expect(screen.getByLabelText('Type')).toBeTruthy()
  })

  it('asks whether a new date comes due again, and reuses a matching rule (D-15)', async () => {
    const addColumn = vi.fn().mockResolvedValue(9)
    setupStores({ addColumn })
    const createRule = vi.fn()
    useAlertStore.setState({ rules: [{ id: 3, name: 'Yearly', description: null, is_system: 0, thresholds: [], interval_days: null, interval_months: 12, end_of_month: 0, kind: 'interval', created_at: '' }], createRule } as never)
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    fireEvent.change(screen.getByLabelText('Column name'), { target: { value: 'Annual review' } })
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'date' } })
    expect(screen.getByText('Does this date come due again?')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Yes, every'))
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Months or years'), { target: { value: 'years' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })) })
    expect(createRule).not.toHaveBeenCalled()
    expect(addColumn).toHaveBeenCalledWith('Annual review', 'date', JSON.stringify({ alert_rule_id: 3 }), expect.anything())
  })

  it('makes a plain rule when none matches', async () => {
    const addColumn = vi.fn().mockResolvedValue(9)
    setupStores({ addColumn })
    const createRule = vi.fn().mockResolvedValue(21)
    useAlertStore.setState({ rules: [], createRule } as never)
    render(<GridToolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    fireEvent.change(screen.getByLabelText('Column name'), { target: { value: 'Lease end' } })
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'date' } })
    fireEvent.click(screen.getByLabelText("It's a one-off due date (color it as it gets close)"))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })) })
    expect(createRule).toHaveBeenCalledWith(expect.objectContaining({ name: 'The date entered is the deadline', interval_days: null, interval_months: null }))
    expect(addColumn).toHaveBeenCalledWith('Lease end', 'date', JSON.stringify({ alert_rule_id: 21 }), expect.anything())
  })

  it('shows Columns button with hidden count when columns are hidden', () => {
    setupStores({
      hiddenColumns: [makeColumn(3, 'Hidden Col')],
    })
    render(<GridToolbar />)
    // The count lives in the More menu, not on the button, so the row stays short (UX-B-08)
    expect(screen.queryByText('1 hidden')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    expect(screen.getByText('1 hidden')).toBeTruthy()
    fireEvent.click(screen.getByText('Show or hide columns…'))
    expect(screen.getByText('Hidden Col')).toBeTruthy()
  })
})

describe('GridToolbar: the rule editor opened for a column (quick action, More options…)', () => {
  const hiddenDate = (config: Record<string, unknown>): Column => ({
    ...makeColumn(5, 'Review date', 'date'), is_visible: 0, config: JSON.stringify(config),
  } as Column)

  beforeEach(() => {
    vi.clearAllMocks()
    ruleEditorSaves.id = 77
    useAlertStore.setState({ rules: [
      { id: 5, name: 'Annual review', description: null, is_system: 0, thresholds: [], interval_days: null, interval_months: 12, end_of_month: 0, kind: 'interval', created_at: '' },
      { id: 77, name: 'New one', description: null, is_system: 0, thresholds: [], interval_days: null, interval_months: 6, end_of_month: 0, kind: 'interval', created_at: '' },
    ] } as never)
  })

  it("keeps a hidden column's own settings when a new rule is saved on it", async () => {
    const updateColumn = vi.fn().mockResolvedValue(true)
    setupStores({ updateColumn, hiddenColumns: [hiddenDate({ required: true, date_only: false, note_updates: ['visit'], log_changes: true })] })
    render(<GridToolbar />)
    act(() => { pulseEvents.emit('grid:open-rule-editor', { columnId: 5 }) })
    expect(screen.getByText('New rule')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('Save stub rule')) })
    expect(updateColumn).toHaveBeenCalledTimes(1)
    const [colId, updates] = updateColumn.mock.calls[0] as [number, { config: string }]
    expect(colId).toBe(5)
    expect(JSON.parse(updates.config)).toEqual({ required: true, date_only: false, note_updates: ['visit'], log_changes: true, alert_rule_id: 77 })
  })

  it('opens on the rule a column already has, so saving never swaps it out unseen', async () => {
    const updateColumn = vi.fn().mockResolvedValue(true)
    setupStores({ updateColumn, hiddenColumns: [hiddenDate({ alert_rule_id: 5, required: true })] })
    render(<GridToolbar />)
    act(() => { pulseEvents.emit('grid:open-rule-editor', { columnId: 5 }) })
    expect(screen.getByText('Editing rule 5')).toBeTruthy()
    // An edit of that rule closes without a new id: the column is left as it is
    ruleEditorSaves.id = undefined
    await act(async () => { fireEvent.click(screen.getByText('Save stub rule')) })
    expect(updateColumn).not.toHaveBeenCalled()
  })

  it('does not replace a rule the column got while the editor was open', async () => {
    const toast = (await import('react-hot-toast')).default
    const updateColumn = vi.fn().mockResolvedValue(true)
    setupStores({ updateColumn, hiddenColumns: [hiddenDate({})] })
    render(<GridToolbar />)
    act(() => { pulseEvents.emit('grid:open-rule-editor', { columnId: 5 }) })
    act(() => { useGridStore.setState({ hiddenColumns: [hiddenDate({ alert_rule_id: 5 })] }) })
    await act(async () => { fireEvent.click(screen.getByText('Save stub rule')) })
    expect(updateColumn).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Review date'), expect.anything())
  })
})
