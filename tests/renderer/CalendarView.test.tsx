// @vitest-environment jsdom
/** The calendar (W07 §6): month cells with events, "+N more", layers, agenda, keyboard, panel and new appointment. */
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
import { localDateString } from '../../src/shared/dates'
import { monthGrid } from '../../src/shared/calendar'
const today = localDateString()
const appt = (id: number, time: string, title: string, extra: Record<string, unknown> = {}) => ({ id, row_id: 4, series_id: null, title, start_at: `${today}T${time}`, end_at: null, all_day: 0, location: null, activity_type_key: null, status: 'scheduled', case_log_id: null, notes: null, is_exception: 0, created_at: '', updated_at: '', record_name: 'Jane', grid_id: 2, grid_name: 'Clients', ...extra })
let appointments = [appt(1, '15:00', 'Session'), appt(2, '09:00', 'Intake')]
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'appointments:list') return { ok: true, data: appointments }
  if (channel === 'calendar:items') return { ok: true, data: [
    { kind: 'deadline', key: 'deadline-4-9', date: today, title: 'Review', rowId: 4, gridId: 2, recordName: 'Jane', state: 'overdue', daysUntil: -1 },
    { kind: 'task', key: 'task-1', date: today, title: 'Order forms' },
  ] }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import CalendarView, { eventsByDay } from '../../src/renderer/views/CalendarView'
import { AppointmentDialog } from '../../src/renderer/components/calendar/AppointmentDialog'
import { useWorkspaceStore } from '../../src/renderer/stores/workspaceStore'
import { setWords } from './vocabFixture'
import { renderSettled } from './renderSettled'

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div> }
/** Let the reload a view switch starts finish before asserting on what it shows */
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

async function show(mode: 'Month' | 'Week' = 'Month') {
  render(<MemoryRouter><Routes><Route path="*" element={<><CalendarView /><Where /></>} /></Routes></MemoryRouter>)
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  // Month is the default (UX D-29); Week is a click away
  fireEvent.click(screen.getByRole('button', { name: mode }))
  await settle()
}

beforeEach(() => {
  setWords(); invoke.mockClear()
  appointments = [appt(1, '15:00', 'Session'), appt(2, '09:00', 'Intake')]
  useWorkspaceStore.setState({ features: { appointments: true, tasks: true } } as never)
})

describe('calendar events', () => {
  it('clears a failed layer and offers a retry', async () => {
    const usual = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) =>
      channel === 'appointments:list' ? { ok: false, error: 'Failed' } : usual(channel, ...args))
    await show()
    invoke.mockImplementation(usual)
    expect(screen.getByRole('alert').textContent).toMatch(/couldn't be loaded/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('put appointments first, in time order, and respect layers', () => {
    const by = eventsByDay(appointments as never, [{ kind: 'task', key: 't', date: today, title: 'X' }], new Set(['appointments', 'tasks']))
    expect(by.get(today)!.map(e => e.type === 'appointment' ? e.appt.title : e.item.title)).toEqual(['Intake', 'Session', 'X'])
    expect(eventsByDay(appointments as never, [], new Set(['tasks'])).size).toBe(0)
  })
})

describe('the calendar', () => {
  it('moves keyboard focus with Today and keeps it in the calendar when opening a day', async () => {
    await show()
    const cell = document.querySelector<HTMLElement>(`[data-day="${today}"]`)!
    cell.focus()
    fireEvent.keyDown(cell, { key: 'ArrowRight' })
    await settle()
    expect(document.activeElement).not.toBe(cell)
    fireEvent.keyDown(document.activeElement!, { key: 't' })
    await settle()
    expect(document.activeElement).toBe(document.querySelector(`[data-day="${today}"]`))
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    await settle()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
    expect(screen.getByRole('region', { name: 'Hours' })).toBeTruthy()
  })

  it('shows today\'s events in the month, with "+N more" past three', async () => {
    await show()
    const cell = document.querySelector(`[data-day="${today}"]`) as HTMLElement
    expect(within(cell).getByRole('button', { name: /9:00 am to|Intake with Jane, scheduled/ })).toBeTruthy()
    expect(within(cell).getByText('+2 more')).toBeTruthy()
    // Turning off appointments leaves the deadline and task
    fireEvent.click(screen.getByRole('checkbox', { name: 'Appointments' }))
    expect(within(cell).queryByText(/Intake/)).toBeNull()
    expect(within(cell).getByText('Jane: Review')).toBeTruthy()
  })

  it('moves the today marker at midnight (AUDIT-025)', async () => {
    await show()
    const { pulseEvents } = await import('../../src/renderer/events')
    const { localDateFromToday } = await import('../../src/shared/dates')
    // A neighbouring day in the same month, so it's on screen
    const next = Number(today.slice(8)) >= 15 ? localDateFromToday(-1) : localDateFromToday(1)
    const marker = (d: string) => (document.querySelector(`[data-day="${d}"] button`) as HTMLElement).className
    expect(marker(today)).toContain('bg-blue-600')
    expect(marker(next)).not.toContain('bg-blue-600')
    await act(async () => { pulseEvents.emit('day:changed', { date: next }) })
    expect(marker(next)).toContain('bg-blue-600')
    expect(marker(today)).not.toContain('bg-blue-600')
  })

  it('fetches deadline states again at midnight, so "due today" turns overdue', async () => {
    await show()
    const { pulseEvents } = await import('../../src/renderer/events')
    invoke.mockClear()
    await act(async () => { pulseEvents.emit('day:changed', { date: today }) })
    expect(invoke.mock.calls.filter(c => c[0] === 'calendar:items')).toHaveLength(1)
  })

  it('leaves tasks off the calendar while the Tasks feature is switched off', async () => {
    useWorkspaceStore.setState({ features: { appointments: true, tasks: false } } as never)
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Agenda' }))
    await settle()
    expect(screen.queryByText('Task: Order forms')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Tasks' })).toBeNull()
  })

  it('labels the layers, shows done with a check, and opens a clicked task (audit S-28)', async () => {
    appointments = [appt(1, '15:00', 'Session', { status: 'done' }), appt(2, '09:00', 'Intake', { status: 'cancelled' })]
    const usual = invoke.getMockImplementation()!
    onTestFinished(() => { invoke.mockImplementation(usual) })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'appointments:list') return { ok: true, data: appointments }
      if (channel === 'calendar:items') return { ok: true, data: [{ kind: 'task', key: 'task-7', date: today, title: 'Order forms', taskId: 7 }] }
      return { ok: true, data: null }
    })
    await show()
    expect(screen.getByText('Showing:')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Agenda' }))
    await settle()
    const done = screen.getByText('✓ 3:00 pm Session with Jane')
    expect(done.className).not.toMatch(/line-through/)
    expect(screen.getByText('9:00 am Intake with Jane').className).toMatch(/line-through/)
    fireEvent.click(screen.getByText('Task: Order forms'))
    expect(screen.getByTestId('where').textContent).toBe('/tasks?task=7')
  })

  it('agenda lists the day; an appointment opens its panel, a deadline its own panel (UX D-08)', async () => {
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Agenda' }))
    await settle()
    const day = screen.getByRole('region', { name: new RegExp(`^${new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date())}`) })
    expect(within(day).getAllByRole('button').map(b => b.textContent)).toEqual(['9:00 am Intake with Jane', '3:00 pm Session with Jane', 'Jane: Review', 'Task: Order forms'])
    fireEvent.click(within(day).getByRole('button', { name: /Intake with Jane/ }))
    expect(screen.getByRole('heading', { name: 'Intake' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Done/ })).toBeTruthy()
    fireEvent.click(within(day).getByText('Jane: Review'))
    await settle()
    // The page stays; the panel says what it is, when, and offers the dashboard's choices
    expect(screen.getByTestId('where').textContent).toBe('/')
    const panel = screen.getByRole('complementary')
    expect(within(panel).getByRole('heading', { name: 'Review' })).toBeTruthy()
    expect(within(panel).getByText(/^Due .* · 1 day overdue$/)).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('deadlines:get', { rowIds: [4] })
    fireEvent.click(within(panel).getByRole('button', { name: 'Open client' }))
    expect(screen.getByTestId('where').textContent).toBe('/profile/4?gridId=2')
  })

  it('the deadline panel marks done through the engine, with Done on… and Extend… beside it (UX D-08)', async () => {
    const row = { row_id: 4, grid_id: 2, grid_name: 'Clients', column_id: 9, column_name: 'Review', column_config: '{}', date_value: '2025-10-01', client_name: 'Jane',
      interval_days: 365, interval_months: null, end_of_month: 0, rule_kind: 'interval', due: today, daysUntil: -1, state: 'overdue', estimated: false, detail: 'Due yesterday' }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'appointments:list') return { ok: true, data: appointments }
      if (channel === 'calendar:items') return { ok: true, data: [{ kind: 'deadline', key: 'deadline-4-9', date: today, title: 'Review', rowId: 4, gridId: 2, recordName: 'Jane', state: 'overdue', daysUntil: -1, columnId: 9 }] }
      if (channel === 'deadlines:get') return { ok: true, data: [row] }
      if (channel === 'deadlines:mark-done') return { ok: true, data: { previous: '2025-10-01', newValue: today, finishedFor: null, sysLogId: 3, checklistItemIds: [] } }
      return { ok: true, data: null }
    })
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Agenda' }))
    await settle()
    fireEvent.click(screen.getByText('Jane: Review'))
    await settle()
    const panel = screen.getByRole('complementary')
    expect(within(panel).getByText('Last done Oct 1, 2025')).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'Done on another day: Review for Jane' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'Extend…' })).toBeTruthy()
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Mark Review done for Jane' })) })
    expect(invoke).toHaveBeenCalledWith('deadlines:mark-done', 4, 9, { kind: 'repeat' }, null, null)
    // Done closes the panel and the calendar loads again
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('shows only the weeks the month needs, so the last row is not cut off', async () => {
    await show()
    const grid = screen.getByRole('grid')
    const needed = monthGrid(today, 'sunday').filter(w => w.some(d => d.slice(0, 7) === today.slice(0, 7))).length
    expect(within(grid).getAllByRole('row')).toHaveLength(needed + 1) // + the day names
  })

  it('N opens a new appointment on the focused day', async () => {
    await show()
    const cell = document.querySelector(`[data-day="${today}"]`) as HTMLElement
    act(() => { cell.focus() })
    fireEvent.keyDown(cell, { key: 'n' })
    await settle()
    expect(screen.getByRole('heading', { name: 'New appointment' })).toBeTruthy()
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(today)
  })
})

describe('week view', () => {
  it('places appointments by time; clicking a slot starts a new one there', async () => {
    await show('Week')
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')
    const day = screen.getByRole('group', { name: new RegExp(`^${new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date())}`) })
    const intake = within(day).getByRole('button', { name: /Intake with Jane/ })
    expect((intake.parentElement as HTMLElement).style.top).toBe(`${9 * 48}px`)
    // Text starts at the top of the block, in lines short enough for two in the 44px minimum
    expect(intake.className).toMatch(/flex-col/)
    expect((intake.parentElement as HTMLElement).className).toMatch(/leading-\[18px\]/)
    // The deadline and task sit in the all-day row, not the hours
    expect(within(day).queryByText('Jane: Review')).toBeNull()
    expect(screen.getByText('Jane: Review')).toBeTruthy()
    fireEvent.click(day, { clientY: 14.5 * 48 })
    expect(screen.getByRole('heading', { name: 'New appointment' })).toBeTruthy()
    expect((screen.getByLabelText('Time') as HTMLInputElement).value).toBe('14:30')
  })

  it('dragging an appointment down moves it, snapped to 15 minutes', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'appointments:list') return { ok: true, data: appointments }
      if (channel === 'appointments:update') return { ok: true, data: { snapshot: { appointments: [], series: [], createdAppointmentIds: [], createdSeriesIds: [] }, ids: [2] } }
      return { ok: true, data: [] }
    })
    await show('Week')
    const intake = screen.getByRole('button', { name: /Intake with Jane/ })
    // Each step on its own, so the drag listeners are in place before the pointer moves
    await act(async () => { fireEvent.pointerDown(intake, { button: 0, clientX: 10, clientY: 100 }) })
    await act(async () => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 100 + 50 })) })
    await act(async () => { window.dispatchEvent(new MouseEvent('pointerup')) })
    expect(invoke).toHaveBeenCalledWith('appointments:update', 2, { start_at: `${today}T10:00`, end_at: null }, 'one')
  })
})

describe('editing a repeating appointment (audit S-18)', () => {
  it('shows its pattern, and a changed pattern applies from this one on without asking', async () => {
    const a = appt(5, '10:00', 'Session', { series_id: 3, series_rule: JSON.stringify({ freq: 'weekly', interval: 1, count: 10 }) })
    await renderSettled(<AppointmentDialog appointment={a as never} onClose={vi.fn()} />)
    expect((screen.getByLabelText('Repeats') as HTMLSelectElement).value).toBe('weekly')
    expect(screen.queryByRole('option', { name: "Doesn't repeat" })).toBeNull()
    expect((screen.getByLabelText('How many times') as HTMLInputElement).value).toBe('10')
    fireEvent.change(screen.getByLabelText('Every how many'), { target: { value: '2' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    const call = invoke.mock.calls.find(c => c[0] === 'appointments:update')!
    expect(call.slice(3)).toEqual(['following', { freq: 'weekly', interval: 2, count: 10 }])
  })
})
