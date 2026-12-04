// @vitest-environment jsdom
/**
 * Unit tests for Help quick actions ("Do this step for me"), zero-dead-end
 * prerequisites ("Set up a starter one for me"), and the DIY starter launchpad
 * & goal picker in BuildPathsSection.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }),
}))

const mockInvoke = vi.fn(async () => ({ ok: true, data: [] }))
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: () => () => {} },
  writable: true,
  configurable: true,
})

import { IPC } from '../../../src/shared/ipc-channels'
import { EMPTY_SETUP } from '../../../src/shared/help/setup'
import { helpTopic } from '../../../src/shared/help/topics'
import { quickActionForNeed, runQuickAction } from '../../../src/renderer/components/help/quickActions'
import { TopicView } from '../../../src/renderer/components/help/TopicView'
import { BuildPathsSection } from '../../../src/renderer/components/help/BuildPathsSection'
import { useEverydayModeStore } from '../../../src/renderer/stores/everydayModeStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import { useHelpStore } from '../../../src/renderer/stores/helpStore'
import { useWorkspaceStore } from '../../../src/renderer/stores/workspaceStore'
import { pulseEvents } from '../../../src/renderer/events'
import { setWords, setFeatures } from '../vocabFixture'

describe('runQuickAction', () => {
  const createGrid = vi.fn()
  const loadGrid = vi.fn()
  const addColumn = vi.fn()
  const setViewMode = vi.fn()
  const loadRuntime = vi.fn(async () => {})
  const updateWorkspace = vi.fn(async (patch: { features?: Record<string, boolean> }) => {
    useWorkspaceStore.setState(s => ({
      features: { ...s.features, ...(patch.features ?? {}) },
    }))
  })

  beforeEach(() => {
    vi.clearAllMocks()
    setWords()
    setFeatures({ stages: false, links: false, forms: false, checklists: false, letters: false })
    window.location.hash = '#/help'
    mockInvoke.mockResolvedValue({ ok: true, data: [] })

    useWorkspaceStore.setState({ update: updateWorkspace } as never)
    useHelpStore.setState({
      setup: EMPTY_SETUP,
      runtimeTopics: [],
      topicId: null,
      pipFlash: null,
      loadRuntime,
    } as never)

    createGrid.mockResolvedValue(42)
    loadGrid.mockImplementation(async (id: number) => {
      useGridStore.setState({ activeGridId: id, loadedGridId: id } as never)
    })
    addColumn.mockImplementation(async (name: string, type: string, config?: string) => {
      const nextId = 100 + useGridStore.getState().columns.length
      useGridStore.setState(s => ({
        columns: [
          ...s.columns,
          { id: nextId, grid_id: s.activeGridId ?? 1, name, column_type: type, config: config ?? null, position: s.columns.length, is_visible: 1 },
        ],
      }) as never)
      return nextId
    })
    setViewMode.mockImplementation((mode: 'table' | 'board') => {
      useGridStore.setState({ viewMode: mode } as never)
    })

    useGridStore.setState({
      grids: [],
      activeGridId: null,
      loadedGridId: null,
      columns: [],
      hiddenColumns: [],
      rows: [],
      viewMode: 'table',
      createGrid,
      loadGrid,
      addColumn,
      setViewMode,
    } as never)
  })

  it('create-starter-list picks a free name in the workspace\'s own words, creates and loads the list, navigates, and refreshes runtime', async () => {
    useGridStore.setState({ grids: [{ id: 1, name: 'My caseload' }] } as never)
    const res = await runQuickAction({ kind: 'create-starter-list', summary: 'Create list' })
    expect(res.ok).toBe(true)
    // Never another trade's word ("Customers", "Items")
    expect(createGrid).toHaveBeenCalledWith('My caseload 2')
    expect(loadGrid).toHaveBeenCalledWith(42)
    expect(window.location.hash).toBe('#/grid')
    expect(loadRuntime).toHaveBeenCalled()
  })

  it('create-starter-list uses an explicit listName when provided', async () => {
    const res = await runQuickAction({ kind: 'create-starter-list', summary: 'Create list' }, { listName: 'Fleet' })
    expect(res.ok).toBe(true)
    expect(createGrid).toHaveBeenCalledWith('Fleet')
  })

  it('add-date-column adds a unique Due date column on the active list', async () => {
    useGridStore.setState({
      grids: [{ id: 5, name: 'Members' }],
      activeGridId: 5,
      loadedGridId: 5,
      columns: [{ id: 10, grid_id: 5, name: 'Due date', column_type: 'date', config: null, position: 0, is_visible: 1 }],
    } as never)

    const res = await runQuickAction({ kind: 'add-date-column', summary: 'Add date' })
    expect(res.ok).toBe(true)
    expect(addColumn).toHaveBeenCalledWith('Due date 2', 'date')
    expect(loadRuntime).toHaveBeenCalled()
  })

  it('add-stage-column turns on stages, creates a Status column, saves stage config, and reloads the grid', async () => {
    useGridStore.setState({
      grids: [{ id: 7, name: 'Jobs' }],
      activeGridId: 7,
      loadedGridId: 7,
      columns: [{ id: 1, grid_id: 7, name: 'Title', column_type: 'text', config: null, position: 0, is_visible: 1 }],
    } as never)

    const res = await runQuickAction({ kind: 'add-stage-column', summary: 'Add stage' })
    expect(res.ok).toBe(true)
    expect(updateWorkspace).toHaveBeenCalledWith({ features: { stages: true } })
    expect(addColumn).toHaveBeenCalledWith(
      'Status',
      'status',
      expect.stringContaining('"New"'),
    )
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC.STAGE_CONFIG_SAVE,
      expect.any(Number),
      {
        options: [
          { value: 'New', color: '#3b82f6' },
          { value: 'Waiting', color: '#eab308' },
          { value: 'Done', color: '#22c55e', done: true },
        ],
      },
    )
    expect(loadGrid).toHaveBeenCalledWith(7)
    expect(loadRuntime).toHaveBeenCalled()
  })

  it('switch-board-view creates a stage column if missing and switches to board view', async () => {
    useGridStore.setState({
      grids: [{ id: 9, name: 'Work Orders' }],
      activeGridId: 9,
      loadedGridId: 9,
      columns: [{ id: 1, grid_id: 9, name: 'Job', column_type: 'text', config: null, position: 0, is_visible: 1 }],
    } as never)

    const res = await runQuickAction({ kind: 'switch-board-view', summary: 'Switch to board' })
    expect(res.ok).toBe(true)
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STAGE_CONFIG_SAVE, expect.any(Number), expect.any(Object))
    expect(setViewMode).toHaveBeenCalledWith('board')
    expect(window.location.hash).toBe('#/grid')
    expect(loadRuntime).toHaveBeenCalled()
  })

  it('open-new-report navigates to #/reports?new=1 and refreshes runtime', async () => {
    const res = await runQuickAction({ kind: 'open-new-report', summary: 'New report' })
    expect(res.ok).toBe(true)
    expect(window.location.hash).toBe('#/reports?new=1')
    expect(loadRuntime).toHaveBeenCalled()
  })

  it('add-dropdown-column creates a real dropdown column with starter options and wires col-dropdown', async () => {
    expect(helpTopic('col-dropdown')?.quickAction?.kind).toBe('add-dropdown-column')
    useGridStore.setState({
      grids: [{ id: 12, name: 'Inventory' }],
      activeGridId: 12,
      loadedGridId: 12,
      columns: [{ id: 1, grid_id: 12, name: 'Item', column_type: 'text', config: null, position: 0, is_visible: 1 }],
    } as never)

    const res = await runQuickAction({ kind: 'add-dropdown-column', summary: 'Add dropdown' })
    expect(res.ok).toBe(true)
    expect(addColumn).toHaveBeenCalledWith(
      'Category',
      'dropdown',
      JSON.stringify({ options: ['Option 1', 'Option 2', 'Option 3'] }),
    )
  })

  it('enable-feature turns on a switched-off feature via feature or featureKey', async () => {
    const res = await runQuickAction({ kind: 'enable-feature', featureKey: 'forms', summary: 'Turn on Forms' })
    expect(res.ok).toBe(true)
    expect(updateWorkspace).toHaveBeenCalledWith({ features: { forms: true } })
    expect(res.message).toContain('Forms')
  })

  it('auto-minimizes HelpWindow when a modal/editor quickAction runs while HelpWindow is open', async () => {
    useHelpStore.setState({ open: true, minimized: false } as never)
    useGridStore.setState({
      grids: [{ id: 3, name: 'Customers' }],
      activeGridId: 3,
      loadedGridId: 3,
      columns: [{ id: 10, grid_id: 3, name: 'Due date', column_type: 'date', config: null, position: 0, is_visible: 1 }],
    } as never)

    const listRes = await runQuickAction({ kind: 'add-dropdown-column', summary: 'Add dropdown' })
    expect(listRes.ok).toBe(true)
    expect(useHelpStore.getState().minimized).toBe(false)

    const modalRes = await runQuickAction({ kind: 'open-deadline-rule', summary: 'Open rule editor' })
    expect(modalRes.ok).toBe(true)
    expect(useHelpStore.getState().minimized).toBe(true)
  })

  it('open-deadline-rule picks a shown date column without a rule over a hidden one or one that has a rule', async () => {
    const opened = vi.fn()
    const off = pulseEvents.on('grid:open-rule-editor', opened)
    useGridStore.setState({
      grids: [{ id: 3, name: 'Members' }],
      activeGridId: 3,
      loadedGridId: 3,
      columns: [
        { id: 10, grid_id: 3, name: 'Annual review', column_type: 'date', config: JSON.stringify({ alert_rule_id: 4 }), position: 0, is_visible: 1 },
        { id: 11, grid_id: 3, name: 'Lease end', column_type: 'date', config: null, position: 1, is_visible: 1 },
      ],
      hiddenColumns: [{ id: 12, grid_id: 3, name: 'Review date', column_type: 'date', config: JSON.stringify({ required: true }), position: 2, is_visible: 0 }],
    } as never)
    const res = await runQuickAction({ kind: 'open-deadline-rule', summary: 'Open rule editor' })
    expect(res.ok).toBe(true)
    expect(opened).toHaveBeenCalledWith({ columnId: 11 })
    expect(addColumn).not.toHaveBeenCalled()
    off()
  })

  it('open-deadline-rule on a column that has a rule says it opened that rule', async () => {
    const opened = vi.fn()
    const off = pulseEvents.on('grid:open-rule-editor', opened)
    useGridStore.setState({
      grids: [{ id: 3, name: 'Members' }],
      activeGridId: 3,
      loadedGridId: 3,
      columns: [{ id: 10, grid_id: 3, name: 'Annual review', column_type: 'date', config: JSON.stringify({ alert_rule_id: 4 }), position: 0, is_visible: 1 }],
    } as never)
    const res = await runQuickAction({ kind: 'open-deadline-rule', summary: 'Open rule editor' })
    expect(opened).toHaveBeenCalledWith({ columnId: 10 })
    expect(res.message).toBe('Opened the deadline rule "Annual review" already uses.')
    off()
  })

  it('changes no setup in Everyday mode: it says Everyday mode is on instead', async () => {
    useEverydayModeStore.setState({ everydayMode: true })
    useGridStore.setState({
      grids: [{ id: 5, name: 'Members' }],
      activeGridId: 5,
      loadedGridId: 5,
      columns: [{ id: 10, grid_id: 5, name: 'Name', column_type: 'text', config: null, position: 0, is_visible: 1 }],
    } as never)
    for (const kind of ['add-date-column', 'create-starter-list', 'open-deadline-rule', 'open-new-form', 'enable-feature'] as const) {
      const res = await runQuickAction({ kind, featureKey: 'forms', summary: 'x' })
      expect(res.ok).toBe(false)
      expect(res.message).toContain('Everyday mode is on')
    }
    // Switching to a board isn't setup, but turning Stages on to get one is
    const board = await runQuickAction({ kind: 'switch-board-view', summary: 'x' })
    expect(board.ok).toBe(false)
    expect(addColumn).not.toHaveBeenCalled()
    expect(createGrid).not.toHaveBeenCalled()
    expect(updateWorkspace).not.toHaveBeenCalled()
    expect(window.location.hash).toBe('#/help')
    useEverydayModeStore.setState({ everydayMode: false })
  })

  it('add-starter-record writes "Example" into the name column, not the first text column', async () => {
    const updateCell = vi.fn(async () => {})
    useGridStore.setState({
      grids: [{ id: 5, name: 'Members' }],
      activeGridId: 5,
      loadedGridId: 5,
      columns: [
        { id: 10, grid_id: 5, name: 'Notes', column_type: 'text', config: null, position: 0, is_visible: 1, is_name_column: 0 },
        { id: 11, grid_id: 5, name: 'Full name', column_type: 'text', config: null, position: 1, is_visible: 1, is_name_column: 1 },
      ],
      rows: [],
      addRow: vi.fn(async () => { useGridStore.setState({ lastAddedRowId: 900, rows: [{ row_id: 900 }] } as never) }),
      updateCell,
    } as never)
    const res = await runQuickAction({ kind: 'add-starter-record', summary: 'x' })
    expect(res.ok).toBe(true)
    expect(updateCell).toHaveBeenCalledWith(900, 11, 'Example')
  })

  it('provides safe starter quick actions for record and recordPage prerequisites', () => {
    expect(quickActionForNeed('record')?.kind).toBe('add-starter-record')
    expect(quickActionForNeed('recordPage')?.kind).toBe('open-first-record')
  })
})

describe('TopicView quick actions and prerequisites', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setWords()
    setFeatures()
    window.location.hash = '#/help'
    useGridStore.setState({
      grids: [],
      activeGridId: null,
      loadedGridId: null,
      columns: [],
      hiddenColumns: [],
      rows: [],
      createGrid: vi.fn(async () => 11),
      loadGrid: vi.fn(async () => {}),
      addColumn: vi.fn(async () => 22),
    } as never)
    useHelpStore.setState({
      setup: EMPTY_SETUP,
      runtimeTopics: [],
      pipFlash: null,
      loadRuntime: vi.fn(async () => {}),
    } as never)
  })

  it('renders "Do this step for me" on list-new and shows confirmation when run', async () => {
    render(
      <MemoryRouter>
        <TopicView topicId="list-new" section={null} />
      </MemoryRouter>,
    )

    const btn = screen.getByRole('button', { name: 'Do this step for me' })
    expect(btn).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Optional .* name/i), { target: { value: 'Vehicles' } })
    fireEvent.click(btn)

    await waitFor(() => {
      expect(screen.getByText('Done — want to see where it went?')).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: 'Show me where it went' })).toBeTruthy()
    expect(useHelpStore.getState().pipFlash).toBe('thumbs-up')
    // Gone once it has run: a second click would make a second list
    expect(screen.queryByRole('button', { name: 'Do this step for me' })).toBeNull()
  })

  it('renders "Set up a starter one for me" inside unmet prerequisites box', () => {
    render(
      <MemoryRouter>
        <TopicView topicId="dl-add-rule" section={null} />
      </MemoryRouter>,
    )

    expect(screen.getByRole('button', { name: 'Show me how to do that first' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Set up a starter one for me' })).toBeTruthy()
  })

  it('hides "Take me there" when a topic feature is switched off and shows it once turned on', async () => {
    setFeatures({ letters: false })
    useWorkspaceStore.setState({
      update: vi.fn(async (patch: { features?: Record<string, boolean> }) => {
        useWorkspaceStore.setState(s => ({ features: { ...s.features, ...(patch.features ?? {}) } }))
      }),
    } as never)

    render(
      <MemoryRouter>
        <TopicView topicId="letter-template" section={null} />
      </MemoryRouter>,
    )

    expect(screen.queryByRole('button', { name: 'Take me there' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Turn on Letters and documents/i }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Take me there' })).toBeTruthy()
    })
  })

  it('in Everyday mode, a switched-off feature shows the banner instead of "Turn on", and Words & features topics say it is hidden', () => {
    setFeatures({ letters: false })
    useEverydayModeStore.setState({ everydayMode: true })
    try {
      const { unmount } = render(<MemoryRouter><TopicView topicId="letter-template" section={null} /></MemoryRouter>)
      expect(screen.queryByRole('button', { name: /Turn on Letters/i })).toBeNull()
      expect(screen.getByTestId('help-everyday-mode-banner')).toBeTruthy()
      unmount()
      render(<MemoryRouter><TopicView topicId="set-words" section={null} /></MemoryRouter>)
      expect(screen.getByTestId('help-everyday-mode-banner')).toBeTruthy()
    } finally {
      useEverydayModeStore.setState({ everydayMode: false })
    }
  })

  it('shows the Everyday mode banner on setup topics and turns off Everyday mode in 1 click', async () => {
    useEverydayModeStore.setState({
      everydayMode: true,
      setEverydayMode: vi.fn(async (on: boolean) => {
        useEverydayModeStore.setState({ everydayMode: on })
        return true
      }),
    })

    render(
      <MemoryRouter>
        <TopicView topicId="col-add" section={null} />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('help-everyday-mode-banner').textContent).toContain('Everyday mode is on')
    // Nothing under the banner changes setup while it is on
    expect(screen.queryByRole('button', { name: /Do this step for me/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off Everyday mode' }))

    await waitFor(() => {
      expect(useEverydayModeStore.getState().everydayMode).toBe(false)
    })
  })
})

describe('BuildPathsSection launchpad & goal picker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setWords()
    setFeatures()
    useEverydayModeStore.setState({ everydayMode: false })
    useGridStore.setState({ grids: [], rows: [] } as never)
    useHelpStore.setState({ setup: EMPTY_SETUP, topicId: null } as never)
  })

  it('renders the starter launchpad and goal picker cards', () => {
    render(
      <MemoryRouter>
        <BuildPathsSection />
      </MemoryRouter>,
    )

    expect(screen.getByText('Build your own setup, step by step')).toBeTruthy()
    expect(screen.getByText(/Step 1 of 7/)).toBeTruthy()
    expect(screen.getByText('Build by picking a goal')).toBeTruthy()

    const payGoal = screen.getByRole('button', { name: /Track charges, payments and who owes/i })
    expect(payGoal).toBeTruthy()
    expect(screen.getByRole('button', { name: /Track renewals & expirations/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Schedule jobs on a board/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Keep staff or equipment papers/i })).toBeTruthy()

    fireEvent.click(payGoal)
    expect(useHelpStore.getState().topicId).toBe('start-blueprint-customers-payments')
  })

  it('offers "Turn on" for a switched-off feature on DIY path cards', () => {
    setFeatures({ timeTracking: false, forms: false })
    render(
      <MemoryRouter>
        <BuildPathsSection />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('help-everyday-mode-banner')).toBeNull()
    expect(screen.getByRole('button', { name: /Turn on Forms/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Do this step for me' })).toBeTruthy()
  })

  it('in Everyday mode shows the banner and no shortcut that changes setup', () => {
    setFeatures({ timeTracking: false, forms: false })
    useEverydayModeStore.setState({ everydayMode: true })

    render(
      <MemoryRouter>
        <BuildPathsSection />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('help-everyday-mode-banner')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Turn on Forms/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Do this step for me' })).toBeNull()
  })
})
