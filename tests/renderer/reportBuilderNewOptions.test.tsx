// @vitest-environment jsdom
/** Report builder (app features 2026-11, feature 4): any number of days, match any, other lists, columns one link away. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const recordFields = [
  { id: 'rec:created', label: 'Date added', kind: 'date', group: 'Client' },
  { id: 'col:2', label: 'Job', kind: 'text', group: 'Client', hint: 'name' },
  { id: 'col:3', label: 'Cost', kind: 'currency', group: 'Client' },
  { id: 'lnk:9:20', label: 'Customer: Town', kind: 'text', group: 'Linked Customer' },
]
const deadlineFields = [
  { id: 'dl:rule', label: 'Deadline', kind: 'text', group: 'Deadline' },
  { id: 'dl:state', label: 'State', kind: 'text', group: 'Deadline' },
  { id: 'dl:due', label: 'Due date', kind: 'date', group: 'Deadline' },
  ...recordFields,
]
const multiFields = [
  { id: 'dl:list', label: 'Caseload', kind: 'text', group: 'Deadline' },
  { id: 'dl:record', label: 'Client', kind: 'text', group: 'Deadline', hint: 'name' },
  { id: 'dl:rule', label: 'Deadline', kind: 'text', group: 'Deadline' },
  { id: 'dl:state', label: 'State', kind: 'text', group: 'Deadline' },
  { id: 'dl:due', label: 'Due date', kind: 'date', group: 'Deadline' },
]
const result = { columns: [{ key: 'v0', label: 'How many', kind: 'number' }], rows: [{ v0: 3 }], totals: { v0: 3 }, matched: 3, truncated: null }
const notes = [
  { linkColumnId: 9, linkName: 'Customer', otherListName: 'Customers', offered: true },
  { linkColumnId: 10, linkName: 'Crew', otherListName: 'Crews', offered: false, why: 'Each client can have several in "Crew", so a line wouldn\'t know which one to show.' },
]
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'reports:fields') return { ok: true, data: args[1] === 'deadlines' ? (args[2] ? multiFields : deadlineFields) : recordFields }
  if (channel === 'reports:run') return { ok: true, data: result }
  if (channel === 'reports:link-notes') return { ok: true, data: notes }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { ReportBuilder, forgetReportDraft } from '../../src/renderer/components/reports/ReportBuilder'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { setWords } from './vocabFixture'

const wait = (ms = 700) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const lastRun = () => invoke.mock.calls.filter(c => c[0] === 'reports:run').at(-1)![2] as Record<string, unknown>
const sentence = () => screen.getByText(/^(Counting|Listing) /).textContent

beforeEach(() => {
  setWords(); invoke.mockClear(); forgetReportDraft('new')
  useGridStore.setState({ grids: [{ id: 1, name: 'Jobs' }, { id: 2, name: 'Customers' }, { id: 3, name: 'Crews' }] as never, activeGridId: 1 })
})

describe('the report builder', () => {
  it('takes a number of days ahead on a due date, and back on any date', async () => {
    render(<ReportBuilder initial={null} onSaved={vi.fn()} onDeleted={vi.fn()} />)
    await wait()
    fireEvent.change(screen.getByLabelText('Date range field'), { target: { value: 'rec:created' } })
    const options = () => [...(screen.getByLabelText('Date range') as HTMLSelectElement).options].map(o => o.textContent)
    expect(options()).toContain('Last … days (you choose)')
    expect(options()).not.toContain('Next … days (you choose)')
    fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'last_n_days' } })
    expect((screen.getByLabelText('How many days') as HTMLInputElement).value).toBe('30')
    fireEvent.change(screen.getByLabelText('How many days'), { target: { value: '45' } })
    await wait()
    expect(lastRun().dateRange).toEqual({ field: 'rec:created', preset: 'last_n_days', days: 45 })
    expect(sentence()).toMatch(/with Date added in the last 45 days/)
    // Too many is held at the most allowed
    fireEvent.change(screen.getByLabelText('How many days'), { target: { value: '5000' } })
    expect((screen.getByLabelText('How many days') as HTMLInputElement).value).toBe('730')

    fireEvent.click(screen.getByRole('radio', { name: 'Deadlines' }))
    await wait()
    fireEvent.change(screen.getByLabelText('Date range field'), { target: { value: 'dl:due' } })
    fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'next_n_days' } })
    fireEvent.change(screen.getByLabelText('How many days'), { target: { value: '60' } })
    await wait()
    expect(lastRun().dateRange).toMatchObject({ field: 'dl:due', preset: 'next_n_days', days: 60 })
    expect(sentence()).toMatch(/in the next 60 days/)
  })

  it('"Match any of these" appears with two filters, is sent and said in words; all is the default', async () => {
    render(<ReportBuilder initial={null} onSaved={vi.fn()} onDeleted={vi.fn()} />)
    await wait()
    fireEvent.click(screen.getByRole('button', { name: /Add a filter/ }))
    expect(screen.queryByTestId('report-filter-match')).toBeNull()
    fireEvent.change(screen.getByLabelText('Filter 1 field'), { target: { value: 'col:2' } })
    fireEvent.change(screen.getByLabelText('Filter 1 condition'), { target: { value: 'is_empty' } })
    fireEvent.click(screen.getByRole('button', { name: /Add a filter/ }))
    fireEvent.change(screen.getByLabelText('Filter 2 field'), { target: { value: 'lnk:9:20' } })
    fireEvent.change(screen.getByLabelText('Filter 2 condition'), { target: { value: 'is_empty' } })
    expect((screen.getByRole('radio', { name: 'Match all of these' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: 'Match any of these' }))
    await wait()
    expect(lastRun().match).toBe('any')
    expect(sentence()).toMatch(/where Job is empty or Customer: Town is empty \(any of these\)/)
    fireEvent.click(screen.getByRole('radio', { name: 'Match all of these' }))
    await wait()
    expect(lastRun().match).toBeUndefined()
  })

  it('says which links lend their columns and why the others don\'t, and offers the linked ones', async () => {
    render(<ReportBuilder initial={null} onSaved={vi.fn()} onDeleted={vi.fn()} />)
    await wait()
    const text = screen.getByTestId('report-link-notes').textContent
    expect(text).toMatch(/Columns of the linked Customers are offered below, under "Linked Customer"\./)
    expect(text).toMatch(/Columns of Crews \(through "Crew"\) aren't offered\. Each client can have several in "Crew"/)
    expect([...(screen.getByLabelText('Add a column') as HTMLSelectElement).querySelectorAll('optgroup')].map(g => g.label)).toContain('Linked Customer')
  })

  it('a deadlines report can count other lists too, with the list as a column', async () => {
    render(<ReportBuilder initial={null} onSaved={vi.fn()} onDeleted={vi.fn()} />)
    await wait()
    expect(screen.queryByTestId('report-other-lists')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Deadlines' }))
    await wait()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Customers' }))
    await wait()
    expect(invoke.mock.calls.filter(c => c[0] === 'reports:fields').at(-1)).toEqual(['reports:fields', 1, 'deadlines', [2]])
    await waitFor(() => expect(lastRun()).toMatchObject({ source: 'deadlines', lists: [2], columns: ['dl:list', 'dl:record', 'dl:rule', 'dl:state', 'dl:due'] }))
    expect(sentence()).toMatch(/in Jobs and Customers/)
    expect(screen.queryByTestId('report-link-notes')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Customers' }))
    await wait()
    await waitFor(() => expect(lastRun().lists).toBeUndefined())
  })
})
