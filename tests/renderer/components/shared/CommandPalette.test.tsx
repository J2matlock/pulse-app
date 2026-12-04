// @vitest-environment jsdom
/**
 * CommandPalette component tests.
 *
 * Key workaround: lucide-react must be mocked with explicit icon names,
 * NOT a Proxy object. Proxy-based mocks deadlock vitest's module resolver.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'

const mockNavigate = vi.fn()

vi.mock('cmdk', () => {
  const R = require('react') as typeof React // eslint-disable-line
  const el = R.createElement.bind(R)
  return {
    Command: Object.assign(
      (p: Record<string, unknown>) => el('div', null, p.children),
      {
        Input: (p: Record<string, unknown>) =>
          el('input', {
            placeholder: p.placeholder,
            style: p.style,
            className: p.className,
            autoFocus: p.autoFocus,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              if (typeof p.onValueChange === 'function')
                (p.onValueChange as (v: string) => void)(e.target.value)
            },
          }),
        List: (p: Record<string, unknown>) => el('div', null, p.children),
        Item: (p: Record<string, unknown>) =>
          el('div', { onClick: p.onSelect }, p.children),
        Group: (p: Record<string, unknown>) => el('div', null, p.heading as React.ReactNode, p.children),
        Empty: (p: Record<string, unknown>) => el('div', null, p.children),
      },
    ),
  }
})

vi.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }))
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: Function) => fn }))

// Explicit icon mocks — do NOT use Proxy (causes vitest deadlock)
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)

const gridReads = vi.hoisted(() => ({ n: 0, loadedGridId: 1 as number | null, rows: [] as unknown[], columns: [] as unknown[] }))
vi.mock('../../../../src/renderer/stores/gridStore', () => ({
  useGridStore: Object.assign(
    (s: Function) => { gridReads.n++; return s({
      rows: gridReads.rows, columns: gridReads.columns,
      grids: [{ id: 1, name: 'Test Grid' }],
      activeGridId: 1,
      loadedGridId: gridReads.loadedGridId,
      addRow: vi.fn(),
    }) },
    { getState: () => ({ loadGrid: vi.fn() }) },
  ),
}))
const mockPrune = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/renderer/stores/profileStore', () => ({
  useProfileStore: Object.assign((s: Function) => s({ recentProfiles: [] }), { getState: () => ({ pruneRecentProfiles: mockPrune }) }),
}))
vi.mock('../../../../src/renderer/stores/settingsStore', () => ({
  useSettingsStore: (s: Function) => s({ lock: vi.fn() }),
}))
vi.mock('../../../../src/renderer/utils/clientName', () => ({
  getClientName: () => '',
}))
vi.mock('../../../../src/shared/ipc-channels', () => ({
  IPC: { SEARCH_CLIENTS_CROSS_GRID: 'SEARCH_CLIENTS_CROSS_GRID', ROW_SEARCH_ELSEWHERE: 'ROW_SEARCH_ELSEWHERE' },
}))

if (!(window as Record<string, unknown>).api) {
  Object.defineProperty(window, 'api', {
    value: { invoke: vi.fn().mockResolvedValue({ ok: true, data: [] }) },
    writable: true,
  })
}

import { CommandPalette } from '../../../../src/renderer/components/shared/CommandPalette'
import { setWords } from '../../vocabFixture'
import { useEverydayModeStore } from '../../../../src/renderer/stores/everydayModeStore'
import { HUMAN_SERVICES_VOCAB } from '../../../../src/shared/vocab'

beforeEach(() => { setWords() })

describe('CommandPalette', () => {
  let onOpenChange: ReturnType<typeof vi.fn>

  afterEach(() => cleanup())
  beforeEach(() => {
    vi.clearAllMocks()
    onOpenChange = vi.fn()
  })

  it('renders dialog when open', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(screen.getByRole('dialog')).toBeDefined()
  })

  it('checks Recent when it opens, so records moved to the Trash meanwhile leave it (Q-048)', () => {
    const { rerender } = render(<CommandPalette open={false} onOpenChange={onOpenChange} />)
    expect(mockPrune).not.toHaveBeenCalled()
    rerender(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(mockPrune).toHaveBeenCalledTimes(1)
  })

  it('reads nothing from the list while closed, so a cell edit doesn\'t redraw it (plan-Q9 fix 4)', () => {
    gridReads.n = 0
    const { rerender } = render(<CommandPalette open={false} onOpenChange={onOpenChange} />)
    rerender(<CommandPalette open={false} onOpenChange={onOpenChange} />)
    expect(gridReads.n).toBe(0)
    rerender(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(gridReads.n).toBeGreaterThan(0)
  })

  it('opens with an empty box each time', () => {
    const { rerender } = render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'Dash' } })
    rerender(<CommandPalette open={false} onOpenChange={onOpenChange} />)
    rerender(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect((screen.getByRole('dialog').querySelector('input') as HTMLInputElement).value).toBe('')
  })

  it('asks main for other lists\' records without the open list\'s', async () => {
    const invoke = vi.mocked(window.api.invoke)
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'Ann' } })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('SEARCH_CLIENTS_CROSS_GRID', 'Ann', 0, 1))
  })

  it('searches the open list through main too while its records aren\'t loaded (after an unlock elsewhere)', async () => {
    gridReads.loadedGridId = null
    try {
      const invoke = vi.mocked(window.api.invoke)
      render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
      fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'Ann' } })
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('SEARCH_CLIENTS_CROSS_GRID', 'Ann', 0, undefined))
      expect(invoke).not.toHaveBeenCalledWith('SEARCH_CLIENTS_CROSS_GRID', 'Ann', 0, 1)
    } finally { gridReads.loadedGridId = 1 }
  })

  it('says when more of the open list match than it lists, and offers the list\'s own search for them', () => {
    gridReads.columns = [{ id: 2, grid_id: 1, name: 'Family', column_type: 'text', is_name_column: 0, config: '{}' }]
    gridReads.rows = Array.from({ length: 9 }, (_, i) => ({ row_id: i + 1, col_2: 'Garcia' }))
    try {
      render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
      fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'Garcia' } })
      expect(screen.getByText('1 more: search Test Grid for "Garcia"')).toBeTruthy()
    } finally { gridReads.rows = []; gridReads.columns = [] }
  })

  it('with no record found anywhere, says when a match is archived or in the Trash', async () => {
    const invoke = vi.mocked(window.api.invoke)
    invoke.mockImplementation(async (channel: string) => channel === 'ROW_SEARCH_ELSEWHERE'
      ? { ok: true, data: { archived: { count: 1, firstRowId: 4, firstName: 'Maria Lopez' }, trashed: { count: 0, firstRowId: null, firstName: null } } }
      : { ok: true, data: [] })
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'Maria' } })
    await waitFor(() => expect(screen.getByText('Maria Lopez is archived')).toBeTruthy())
    expect(invoke).toHaveBeenCalledWith('ROW_SEARCH_ELSEWHERE', 1, 'Maria')
    invoke.mockReset()
    invoke.mockResolvedValue({ ok: true, data: [] })
  })

  it('does not render when closed', () => {
    render(<CommandPalette open={false} onOpenChange={onOpenChange} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows quick actions when input is empty', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(screen.getByText('Quick actions')).toBeDefined()
    expect(screen.getByText('Go to the dashboard')).toBeDefined()
    expect(screen.getByText('Go to Tasks')).toBeDefined()
    expect(screen.getByText('Lock Pulse')).toBeDefined()
  })

  it('names the contacts page with the workspace word (AUDIT-067)', () => {
    setWords({ ...HUMAN_SERVICES_VOCAB, contactDirectory: { one: 'resource list', many: 'resource lists', article: 'a' } })
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(screen.getByText('Go to Resource list')).toBeDefined()
    expect(screen.queryByText('Go to Contacts')).toBeNull()
  })

  it('offers no Templates page in Everyday mode, empty or searched (the sidebar hides it too)', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(screen.getByText('Go to Templates')).toBeDefined()
    cleanup()
    useEverydayModeStore.setState({ everydayMode: true })
    try {
      render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
      expect(screen.queryByText('Go to Templates')).toBeNull()
      fireEvent.change(screen.getByPlaceholderText(/Search clients in every caseload/), { target: { value: 'templates' } })
      expect(screen.queryByText('Go to Templates')).toBeNull()
    } finally {
      useEverydayModeStore.setState({ everydayMode: false })
    }
  })

  it('does not show Navigation/Actions groups when input is empty', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    expect(screen.queryByText('Navigation')).toBeNull()
    expect(screen.queryByText('Actions')).toBeNull()
  })

  it('has a search input with placeholder', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    const input = screen.getByPlaceholderText(/Search clients in every caseload/)
    expect(input).toBeDefined()
  })

  it('filters commands based on input', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    const input = screen.getByPlaceholderText(/Search clients in every caseload/)
    fireEvent.change(input, { target: { value: 'dashboard' } })
    expect(screen.getByText('Go to the dashboard')).toBeDefined()
    expect(screen.queryByText('Go to Tasks')).toBeNull()
  })

  it('opens any list, Calendar, Help and Trash by name (audit N-09)', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    const input = screen.getByPlaceholderText(/Search clients in every caseload/)
    fireEvent.change(input, { target: { value: 'test grid' } })
    expect(screen.getByText('Go to Test Grid')).toBeDefined()
    for (const page of ['calendar', 'help', 'trash']) {
      fireEvent.change(input, { target: { value: page } })
      expect(screen.getByText(`Go to ${page[0]!.toUpperCase()}${page.slice(1)}`)).toBeDefined()
    }
    expect(screen.queryByText('Go to Grid')).toBeNull()
  })

  it('finds how-to answers from the help box and opens them in its window', async () => {
    const { useHelpStore } = await import('../../../../src/renderer/stores/helpStore')
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    fireEvent.change(screen.getByPlaceholderText(/Search clients in every caseload/), { target: { value: 'dark mode' } })
    fireEvent.click(screen.getByText(/switch between light and dark/i))
    expect(useHelpStore.getState().topicId).toBe('set-theme')
    expect(useHelpStore.getState().open).toBe(true)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('closes when backdrop is clicked', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    const backdrop = screen.getByRole('presentation')
    fireEvent.click(backdrop)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('navigates on command selection', () => {
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />)
    fireEvent.click(screen.getByText('Go to the dashboard'))
    expect(mockNavigate).toHaveBeenCalledWith('/dashboard')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

// ---- fuzzyMatch pure function tests ----
describe('fuzzyMatch (CommandPalette internal logic)', () => {
  function fuzzyMatch(query: string, text: string): number {
    const q = query.toLowerCase()
    const t = text.toLowerCase()
    let qi = 0, score = 0, consecutive = 0
    if (q.length === 0) return 1
    for (let ti = 0; ti < t.length && qi < q.length; ti++) {
      if (t[ti] === q[qi]) {
        score += 1 + consecutive * 2
        if (qi === 0 && ti === 0) score += 5
        consecutive++
        qi++
      } else { consecutive = 0 }
    }
    return qi === q.length ? score : 0
  }

  it('matches substring', () => {
    expect(fuzzyMatch('dash', 'Go to the dashboard')).toBeGreaterThan(0)
  })

  it('returns 0 for non-match', () => {
    expect(fuzzyMatch('xyz', 'Dashboard')).toBe(0)
  })

  it('returns 1 for empty query', () => {
    expect(fuzzyMatch('', 'anything')).toBe(1)
  })

  it('gives prefix bonus', () => {
    expect(fuzzyMatch('go', 'Go to the dashboard')).toBeGreaterThan(
      fuzzyMatch('to', 'Go to the dashboard'),
    )
  })

  it('is case-insensitive', () => {
    expect(fuzzyMatch('DASH', 'dashboard')).toBeGreaterThan(0)
  })
})
