// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const invoke = vi.fn(async (channel: string) => {
  if (channel === 'settings:update') return { ok: true, data: true }
  if (channel === 'settings:get') return { ok: true, data: 'false' }
  if (channel === 'workspace:get') return { ok: true, data: { vocab: {}, features: { stages: true, forms: true }, gridVocab: {}, measures: [], calendar: { holidays: [], weekend: [0, 6] } } }
  return { ok: true, data: [] }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { WorkspaceSection } from '../../src/renderer/components/settings/WorkspaceSection'
import { ChecklistToolbar } from '../../src/renderer/components/profile/ChecklistToolbar'
import { TemplateManager } from '../../src/renderer/components/profile/Checklist'
import { EVERYDAY_MODE_HELP_TEXT } from '../../src/renderer/components/help/everydayModeHelp'
import { HELP_TOPICS } from '../../src/shared/help/topics'
import { GridToolbar } from '../../src/renderer/components/grid/GridToolbar'
import { useEverydayModeStore } from '../../src/renderer/stores/everydayModeStore'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { setWords, EXISTING_FEATURES } from './vocabFixture'
import toast from 'react-hot-toast'
import { cleanup } from '@testing-library/react'
import { FeatureOffer } from '../../src/renderer/components/shared/FeatureOffer'
import { NotesSection } from '../../src/renderer/components/settings/NotesSection'
import { DaysOffSection } from '../../src/renderer/components/settings/DaysOffSection'
import { ContactRequirementsSettings } from '../../src/renderer/components/contact-req/ContactRequirementsSettings'
import { useActivityTypeStore } from '../../src/renderer/stores/activityTypeStore'
import { useWorkspaceStore } from '../../src/renderer/stores/workspaceStore'
import { FilesStorageSection } from '../../src/renderer/components/settings/FilesStorageSection'

beforeEach(() => {
  invoke.mockClear()
  localStorage.clear()
  setWords(undefined, {}, { ...EXISTING_FEATURES, stages: true, forms: true })
  useEverydayModeStore.setState({ everydayMode: false, isLoaded: true })
  useGridStore.setState({
    activeGridId: 1,
    grids: [{ id: 1, name: 'Jobs' }],
    columns: [
      { id: 1, grid_id: 1, name: 'Job', column_type: 'text', config: '{}', position: 0, is_name_column: 1, is_visible: 1 },
      { id: 2, grid_id: 1, name: 'Stage', column_type: 'status', config: JSON.stringify({ stage: { options: [{ value: 'New' }, { value: 'Done', done: true }] } }), position: 1, is_name_column: 0, is_visible: 1 },
    ],
    hiddenColumns: [],
    rows: [],
    viewMode: 'table',
    selectedRowIds: new Set(),
    activeFilters: [],
    sortConfig: [],
    savedFilters: [],
    savedViews: [],
    acuityEnabled: false,
    acuityLevels: [],
    showArchived: false,
    showTagsColumn: false,
  } as never)
})

describe('Everyday mode (hide setup tools)', () => {
  it('toggles Everyday mode in WorkspaceSection and persists to settings', async () => {
    render(<MemoryRouter><WorkspaceSection /></MemoryRouter>)
    const toggle = screen.getByTestId('everyday-mode-toggle')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => { fireEvent.click(toggle) })
    expect(useEverydayModeStore.getState().everydayMode).toBe(true)
    expect(invoke).toHaveBeenCalledWith('settings:update', 'everyday_mode', 'true')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('hides words, feature switches and template files in Words & features, and keeps the switch', () => {
    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    render(<MemoryRouter><WorkspaceSection /></MemoryRouter>)
    expect(screen.getByTestId('everyday-mode-toggle')).toBeTruthy()
    expect(screen.queryByText('Open a template file…')).toBeNull()
    expect(document.querySelector('[id^="feature-"]')).toBeNull()
    expect(screen.getByTestId('workspace-everyday-hidden')).toBeTruthy()
  })

  it("keeps \"Templates…\" in a record's checklist: adding a template is everyday work, only editing it is hidden", () => {
    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    render(<ChecklistToolbar loading={false} total={0} doneCount={0} onOpenTemplates={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'More checklist actions' }))
    expect(screen.getByText('Templates…')).toBeTruthy()
  })

  it('the template picker applies templates but offers no new, edit or delete in Everyday mode', async () => {
    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    invoke.mockImplementation(async (channel: string) => channel === 'cl-template:get-all'
      ? { ok: true, data: [{ id: 3, name: 'Intake', description: null, items: '[]', is_recurring: 0, recurrence_days: null }] }
      : { ok: true, data: [] })
    await act(async () => { render(<TemplateManager onApply={() => {}} onClose={() => {}} />) })
    expect(screen.getByRole('button', { name: 'Apply' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Edit the template/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Delete the template/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /New template/ })).toBeNull()
  })

  it('is described as hiding setup from accidents, never as a lock that keeps people out', () => {
    expect(EVERYDAY_MODE_HELP_TEXT).toContain('Anyone can switch it off')
    const text = HELP_TOPICS.flatMap(t => [t.title, t.intro, ...t.steps]).filter(s => /everyday mode/i.test(s))
    expect(text.length).toBeGreaterThan(0)
    for (const s of text) {
      expect(s).not.toMatch(/lock setup|setup locked|counter staff|staff can/i)
    }
  })

  it('feature offers stay quiet, and the trace Settings keeps answers "Turn on" with the Everyday mode line', async () => {
    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    const { container } = render(<FeatureOffer feature="timeTracking" notDismissed message="Turn on time?" />)
    expect(container.textContent).toBe('')
    cleanup()
    render(<FeatureOffer feature="timeTracking" always message="Turn on time?" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })) })
    expect(invoke).not.toHaveBeenCalledWith('workspace:update', expect.anything())
    expect(vi.mocked(toast)).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ id: 'everyday-mode-refused' }))
  })

  it('Settings shows note kinds, requirements and days off without ways to change them, and hides the note switches', async () => {
    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    useActivityTypeStore.setState({ types: [{ id: 1, key: 'visit', label: 'Home visit', icon: null, color: 'blue', position: 0, is_archived: 0 }], isLoaded: true } as never)
    await act(async () => { render(<NotesSection />) })
    expect(await screen.findByText('Home visit')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Add a kind/ })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /Record time on/ })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /Record mileage on/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /formats/ })).toBeNull()
    expect(screen.getByTestId('notes-everyday-hidden')).toBeTruthy()
    cleanup()

    useWorkspaceStore.setState({ calendar: { holidays: ['2099-07-04'], weekend: [0, 6] } } as never)
    render(<DaysOffSection />)
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /federal holidays/ })).toBeNull()
    expect((screen.getByRole('checkbox', { name: 'Saturday' }) as HTMLInputElement).disabled).toBe(true)
    cleanup()

    await act(async () => { render(<ContactRequirementsSettings />) })
    expect(screen.getByText('Jobs')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Set up…|Change…/ })).toBeNull()
  })

  it('shows the unit, the rate per mile and the room for files without a way to change them', async () => {
    setWords(undefined, {}, { ...EXISTING_FEATURES, timeTracking: true, mileage: true })
    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    await act(async () => { render(<NotesSection />) })
    expect((screen.getByLabelText(/One unit is/) as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByLabelText(/Rate per mile/) as HTMLInputElement).disabled).toBe(true)
    cleanup()

    invoke.mockImplementationOnce(async () => ({ ok: true, data: { count: 2, bytes: 1024, limitBytes: 500 * 1024 * 1024 } }) as never)
    await act(async () => { render(<FilesStorageSection />) })
    expect((await screen.findByLabelText(/Room for files/) as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    // Emptying the Trash is not setup: it stays, as on the Trash page
    expect(screen.getByRole('button', { name: 'Remove files in the Trash now' })).toBeTruthy()
    cleanup()

    // With Everyday mode off, all three can be changed
    useEverydayModeStore.setState({ everydayMode: false, isLoaded: true })
    await act(async () => { render(<NotesSection />) })
    expect((screen.getByLabelText(/One unit is/) as HTMLSelectElement).disabled).toBe(false)
    expect((screen.getByLabelText(/Rate per mile/) as HTMLInputElement).disabled).toBe(false)
  })

  it('hides the dashboard\'s Customize and a pinned report\'s Unpin, as the report page hides its pin', async () => {
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'reports:run-saved'
      ? { ok: true, data: { report: { id: 7, name: 'Visits this month', config: { groupBy: [] } }, result: { columns: [], rows: [], totals: {}, matched: 0, truncated: null } } } as never
      : channel === 'dashboard:get-all'
        ? { ok: true, data: { stats: { totalActive: 0, followUpsPending: 0, activeByList: [] }, deadlines: [], followUps: [], archived: [] } } as never
        : base(channel, ...args as []))
    onTestFinished(() => { invoke.mockImplementation(base) })
    const { default: DashboardView } = await import('../../src/renderer/views/DashboardView')
    const { SavedReportCard } = await import('../../src/renderer/views/dashboard/cards/SavedReportCard')
    const page = () => render(<MemoryRouter><DashboardView /><SavedReportCard id={7} onUnpin={() => {}} /></MemoryRouter>)
    const first = page()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(screen.getByRole('button', { name: /Customize/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Unpin / })).toBeTruthy()
    first.unmount()

    act(() => { useEverydayModeStore.setState({ everydayMode: true }) })
    page()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(screen.queryByRole('button', { name: /Customize/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Unpin / })).toBeNull()
  })

  it('hides Add column and List settings in GridToolbar while keeping Add and Table | Board visible', () => {
    useEverydayModeStore.setState({ everydayMode: false, isLoaded: true })
    const { rerender } = render(<MemoryRouter><GridToolbar /></MemoryRouter>)
    expect(screen.getByRole('button', { name: /Add column/ })).toBeTruthy()
    expect(screen.getByTestId('toolbar-view-switch')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Table' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Board' })).toBeTruthy()

    act(() => { useEverydayModeStore.setState({ everydayMode: true }) })
    rerender(<MemoryRouter><GridToolbar /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: /Add column/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Add / })).toBeTruthy()
    expect(screen.getByTestId('toolbar-view-switch')).toBeTruthy()
  })

  it('leaves the priority levels out of the Show menu, where they can be renamed, re-scored and deleted', () => {
    setWords(undefined, {}, { ...EXISTING_FEATURES, priority: true })
    const { unmount } = render(<MemoryRouter><GridToolbar /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByRole('menuitem', { name: /acuity levels…|priorit/i })).toBeTruthy()
    unmount()

    useEverydayModeStore.setState({ everydayMode: true, isLoaded: true })
    render(<MemoryRouter><GridToolbar /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByRole('menuitemcheckbox', { name: /Show archived/ })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /acuity levels…|priorit/i })).toBeNull()
  })
})
