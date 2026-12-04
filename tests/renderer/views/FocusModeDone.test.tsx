// @vitest-environment jsdom
/**
 * Focus Mode's Done goes through the deadline engine (D-01, R-05, D-02):
 * a repeating date isn't erased, kinds keep their own Done, and dates come
 * from the engine's results.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: vi.fn().mockReturnValue(vi.fn()) }, writable: true })

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('../../../src/renderer/hooks/useFocusTrap', () => ({ useFocusTrap: () => ({ current: null }) }))

const safeInvoke = vi.fn()
vi.mock('../../../src/renderer/utils/safeInvoke', () => ({ safeInvoke: (...a: unknown[]) => safeInvoke(...a), storeInvoke: vi.fn() }))
const completeDeadlines = vi.fn()
vi.mock('../../../src/renderer/views/dashboard/completeDeadline', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../src/renderer/views/dashboard/completeDeadline')),
  completeDeadlines: (...a: unknown[]) => completeDeadlines(...a),
}))
vi.mock('../../../src/renderer/stores/gridStore', () => ({ useGridStore: (sel: (s: unknown) => unknown) => sel({ activeGridId: null, loadGrid: vi.fn() }) }))

import FocusModeView from '../../../src/renderer/views/FocusModeView'
import { focusDeadlineItems, daysFromToday } from '../../../src/renderer/views/focus-mode/focusItems'
import { localDateFromToday } from '../../../src/shared/dates'
import { IPC } from '../../../src/shared/ipc-channels'
import type { RawDeadlineRow } from '../../../src/renderer/views/focus-mode/types'

const row = (over: Partial<RawDeadlineRow>): RawDeadlineRow => ({
  row_id: 1, grid_id: 2, grid_name: 'Clients', column_id: 3, column_name: 'Annual review', column_config: '{}',
  date_value: '2025-09-01', client_name: 'Ada', interval_days: null, interval_months: 12, end_of_month: 0,
  alert_thresholds: null, due: '2026-09-01', daysUntil: -3, rule_kind: 'interval', ...over,
})

describe('focusDeadlineItems', () => {
  it('uses the engine due date and days, not its own math', () => {
    // A calendar rule: the stored date is the last time it was done, not the deadline
    const [item] = focusDeadlineItems([row({ rule_kind: 'calendar', date_value: '2025-03-31', due: '2026-10-10', daysUntil: 0, interval_months: null })])
    expect(item!.daysUntil).toBe(0)
    expect(item!.urgency).toBe('today')
    expect(item!.dueDateStr).toMatch(/2026/)
    expect(item!.ruleKind).toBe('calendar')
  })

  it('keeps the step and the done checklist', () => {
    const [item] = focusDeadlineItems([row({ rule_kind: 'sequence', step: 1, label: 'IFSP (step 2 of 4)', column_config: '{"done_checklist_id":7}' })])
    expect(item!.step).toBe(1)
    expect(item!.checklistTemplateId).toBe(7)
    expect(item!.label).toContain('IFSP (step 2 of 4)')
  })

  it('marks a used-up quota as late, with its label, even before its date (A21a-06)', () => {
    const [today] = focusDeadlineItems([row({ rule_kind: 'quota', daysUntil: 0, state: 'overdue', label: 'All 12 used' })])
    expect(today!.urgency).toBe('overdue')
    expect(today!.usedUpLabel).toBe('All 12 used')
    expect(today!.label).toBe('Annual review')
    const [later] = focusDeadlineItems([row({ rule_kind: 'quota', daysUntil: 40, state: 'overdue', label: 'All 12 used' })])
    expect(later!.urgency).toBe('overdue')
    // A plain deadline due today is still "today"
    expect(focusDeadlineItems([row({ daysUntil: 0, state: 'due' })])[0]!.urgency).toBe('today')
  })

  it('leaves out what is not due yet and has no color reached', () => {
    expect(focusDeadlineItems([row({ daysUntil: 40 })])).toEqual([])
  })
})

describe('Focus Mode Done', () => {
  beforeEach(() => {
    safeInvoke.mockReset()
    completeDeadlines.mockReset()
    completeDeadlines.mockResolvedValue([{}])
  })

  async function open(rows: RawDeadlineRow[]) {
    safeInvoke.mockImplementation(async (ch: string) => ch === 'dashboard:get-deadlines' ? { ok: true, data: rows } : { ok: true, data: [] })
    render(<MemoryRouter><FocusModeView onClose={vi.fn()} /></MemoryRouter>)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }

  it('marks a repeating deadline done through the engine instead of erasing the date', async () => {
    await open([row({})])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Mark Annual review done for Ada/ })) })
    expect(completeDeadlines).toHaveBeenCalledTimes(1)
    const [items] = completeDeadlines.mock.calls[0] as [Array<Record<string, unknown>>]
    expect(items[0]).toMatchObject({ rowId: 1, columnId: 3, ruleKind: 'interval', interval: { days: 0, months: 12, endOfMonth: false } })
    expect(safeInvoke).not.toHaveBeenCalledWith('cell:update', 1, 3, null)
  })

  it('asks for the reading on a meter rule', async () => {
    await open([row({ rule_kind: 'meter' })])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Mark Annual review done for Ada/ })) })
    expect(completeDeadlines).not.toHaveBeenCalled()
    expect(screen.getByText('Current reading')).toBeTruthy()
  })
})

describe('Focus mode row choices (UX D-07)', () => {
  beforeEach(() => {
    safeInvoke.mockReset()
    completeDeadlines.mockReset()
    completeDeadlines.mockResolvedValue([{}])
  })

  async function open(rows: RawDeadlineRow[]) {
    safeInvoke.mockImplementation(async (ch: string) => ch === 'dashboard:get-deadlines' ? { ok: true, data: rows } : { ok: true, data: [] })
    render(<MemoryRouter><FocusModeView onClose={vi.fn()} /></MemoryRouter>)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }

  it('Done on… asks the day and passes it to the engine', async () => {
    await open([row({})])
    fireEvent.click(screen.getByRole('button', { name: 'Done on another day: Annual review for Ada' }))
    const dialog = screen.getByRole('dialog', { name: 'Mark Annual review done for Ada' })
    fireEvent.change(screen.getByLabelText('Day it was done'), { target: { value: '2026-01-02' } })
    await act(async () => { fireEvent.click(dialog.querySelector('button.btn-primary')!) })
    const [items] = completeDeadlines.mock.calls[0] as [Array<Record<string, unknown>>]
    expect(items[0]).toMatchObject({ rowId: 1, columnId: 3, doneOn: '2026-01-02' })
  })

  it('Extend… opens the extension dialog, and Not now puts the row aside', async () => {
    await open([row({})])
    fireEvent.click(screen.getByRole('button', { name: 'Extend Annual review for Ada' }))
    expect(screen.getByRole('dialog', { name: 'Extend: Annual review: Ada' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Not now: Annual review for Ada' }))
    expect(screen.queryByRole('button', { name: /^Mark Annual review done for Ada/ })).toBeNull()
    expect(completeDeadlines).not.toHaveBeenCalled()
  })
})

describe('Focus mode checklist items', () => {
  beforeEach(() => { safeInvoke.mockReset() })

  it('lists an urgent checklist item with a due date once, not under both sections', async () => {
    const ci = { id: 5, row_id: 1, title: 'Home visit', description: null, is_completed: 0, due_date: '2026-10-01', priority: 'urgent', category: null, recurrence_rule: null, grid_id: 2, grid_name: 'Clients', client_name: 'Ada' }
    safeInvoke.mockImplementation(async (ch: string) =>
      ch === 'checklist:get-urgent' || ch === 'checklist:get-due' ? { ok: true, data: [ci] } : { ok: true, data: [] })
    render(<MemoryRouter><FocusModeView onClose={vi.fn()} /></MemoryRouter>)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(screen.getAllByText('Home visit')).toHaveLength(1)
  })
})

describe('Focus mode counts everything it covers', () => {
  beforeEach(() => {
    safeInvoke.mockReset()
    completeDeadlines.mockReset()
    completeDeadlines.mockResolvedValue([{}])
  })

  const many = (n: number) => Array.from({ length: n }, (_, i) => row({ row_id: i + 1, client_name: `Person ${i + 1}` }))

  async function open(data: Record<string, unknown[]>) {
    safeInvoke.mockImplementation(async (ch: string) => ({ ok: true, data: data[ch] ?? [] }))
    render(<MemoryRouter><FocusModeView onClose={vi.fn()} /></MemoryRouter>)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
  const doneButtons = () => screen.queryAllByRole('button', { name: /^Mark Annual review done for Person/ })

  it('keeps every overdue deadline, not just the first 20', () => {
    expect(focusDeadlineItems(many(25))).toHaveLength(25)
  })

  it('says how many there really are and shows the rest on "Show all"', async () => {
    await open({ 'dashboard:get-deadlines': many(25) })
    expect(screen.getByText('25 remaining')).toBeTruthy()
    expect(doneButtons()).toHaveLength(20)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 25' }))
    expect(doneButtons()).toHaveLength(25)
  })

  it('brings up the next ones as the shown ones are put aside, and is not "all caught up" while any are left', async () => {
    await open({ 'dashboard:get-deadlines': many(25) })
    for (let i = 1; i <= 20; i++) fireEvent.click(screen.getByRole('button', { name: `Not now: Annual review for Person ${i}` }))
    expect(doneButtons()).toHaveLength(5)
    expect(screen.getByText('5 remaining')).toBeTruthy()
    expect(screen.queryByText("You're all caught up!")).toBeNull()
  })

  it('leaves out tasks, follow-ups and checklist items that are not due yet, so it can be all caught up', async () => {
    const later = localDateFromToday(30)
    await open({
      [IPC.TASK_GET_DUE]: [{ id: 1, title: 'Call the landlord', category: null, priority: 'normal', due_date: later }],
      [IPC.DASHBOARD_GET_FOLLOWUPS]: [{ id: 2, row_id: 1, content: 'Check in', follow_up_date: localDateFromToday(60), grid_name: 'Clients', client_name: 'Ada' }],
      [IPC.CHECKLIST_GET_DUE]: [{ id: 3, row_id: 1, title: 'Send the form', due_date: later, priority: 'normal', grid_id: 2, grid_name: 'Clients', client_name: 'Ada' }],
      [IPC.CHECKLIST_GET_URGENT]: [{ id: 4, row_id: 1, title: 'Order the bed', due_date: later, priority: 'urgent', grid_id: 2, grid_name: 'Clients', client_name: 'Ada' }],
    })
    expect(screen.getByText("You're all caught up!")).toBeTruthy()
    expect(screen.queryByText('Call the landlord')).toBeNull()
  })

  it('lists a task due today, a late follow-up and an urgent item with no date', async () => {
    await open({
      [IPC.TASK_GET_DUE]: [{ id: 1, title: 'Call the landlord', category: null, priority: 'normal', due_date: localDateFromToday(0) }],
      [IPC.DASHBOARD_GET_FOLLOWUPS]: [{ id: 2, row_id: 1, content: 'Check in', follow_up_date: localDateFromToday(-2), grid_name: 'Clients', client_name: 'Ada' }],
      [IPC.CHECKLIST_GET_URGENT]: [{ id: 4, row_id: 1, title: 'Order the bed', due_date: null, priority: 'urgent', grid_id: 2, grid_name: 'Clients', client_name: 'Ada' }],
    })
    expect(screen.queryByText("You're all caught up!")).toBeNull()
    expect(screen.getByText('Call the landlord')).toBeTruthy()
    expect(screen.getByText('Order the bed')).toBeTruthy()
    expect(screen.getByText(/Check in/)).toBeTruthy()
  })
})

describe('daysFromToday', () => {
  it('counts calendar days, across a clock change too', () => {
    expect(daysFromToday('2026-03-09', '2026-03-07')).toBe(2)
    expect(daysFromToday('2026-11-01', '2026-11-02')).toBe(-1)
    expect(daysFromToday('2026-04-06', '2026-04-04')).toBe(2)
  })
})
