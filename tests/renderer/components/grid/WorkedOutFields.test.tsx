// @vitest-environment jsdom
/** Setting up a summary of linked records and a calculated column, from Add a column and "How it's worked out…". */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import type { WorkedOutSource } from '../../../../src/shared/ipc-contract'

const sources: WorkedOutSource[] = [{
  linkTypeId: 7, direction: 'backward', label: 'Policies', otherGridId: 2, otherGridName: 'Policies', records: 'policies',
  columns: [
    { id: 21, name: 'Expires', column_type: 'date', as: 'date' },
    { id: 22, name: 'Premium', column_type: 'currency', as: 'currency' },
    { id: 23, name: 'Status', column_type: 'dropdown', as: 'choice', options: ['Active', 'Lapsed'] },
    { id: 24, name: 'Renewal', column_type: 'deadline', as: null, deadline: true },
    { id: 25, name: 'Starts on', column_type: 'date', as: 'date' },
  ],
}]
const invoke = vi.fn(async (channel: string) => (channel === 'column:worked-out-sources' ? { ok: true, data: sources } : { ok: true, data: null }))
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true })

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import toast from 'react-hot-toast'
import { useGridStore } from '../../../../src/renderer/stores/gridStore'
import { useAlertStore } from '../../../../src/renderer/stores/alertStore'
import { AddColumnForm, useAddColumnDraft } from '../../../../src/renderer/components/grid/AddColumnPanel'
import { WorkedOutDialog } from '../../../../src/renderer/components/grid/WorkedOutDialog'
import { summaryFromDraft, EMPTY_SUMMARY, formulaFromDraft } from '../../../../src/renderer/components/grid/WorkedOutFields'
import type { Column } from '../../../../src/shared/types'
import { setWords } from '../../vocabFixture'

function col(id: number, name: string, type = 'text', config = '{}'): Column {
  return { id, grid_id: 1, name, column_type: type, position: id, width: 100, is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: id === 1 ? 1 : 0, default_value: null, description: null, config, conditional_format: '[]', created_at: '' } as Column
}

const columns = [col(1, 'Name'), col(2, 'This reading', 'number'), col(3, 'Last reading', 'number'), col(4, 'Rate', 'currency'), col(5, 'Phone', 'phone'), col(6, 'Check in', 'date'), col(7, 'Check out', 'date')]

function Harness() {
  const draft = useAddColumnDraft({ open: true, rowCount: 3, onAdded: () => {}, onMoreOptions: () => {} })
  return <AddColumnForm draft={draft} allColumns={columns} rowCount={3} gridCount={2} linksOn filesOn={false} onLinkColumn={() => {}} onCancel={() => {}} />
}

let addColumn: ReturnType<typeof vi.fn>
let updateColumn: ReturnType<typeof vi.fn>
beforeEach(() => {
  setWords()
  vi.mocked(toast.error).mockClear()
  addColumn = vi.fn().mockResolvedValue(9)
  updateColumn = vi.fn().mockResolvedValue(true)
  useGridStore.setState({ addColumn, updateColumn, activeGridId: 1, workedOutInfo: {} } as never)
  useAlertStore.setState({ rules: [], createRule: vi.fn() } as never)
})

const typeName = (v: string) => fireEvent.change(screen.getByLabelText('Column name'), { target: { value: v } })
const pickType = (v: string) => fireEvent.change(screen.getByLabelText('Type'), { target: { value: v } })

describe('Calculated', () => {
  it('checks the formula as it is typed, in plain words, and adds it with columns stored by id', async () => {
    render(<Harness />)
    typeName('Bill')
    pickType('formula')
    const box = screen.getByLabelText('Work out')
    fireEvent.change(box, { target: { value: 'This reading - Last readin' } })
    expect(screen.getByTestId('formula-error').textContent).toBe('We don\'t know a column called “Last readin”.')
    fireEvent.change(box, { target: { value: '(This reading - Last reading) × Rate +' } })
    expect(screen.getByTestId('formula-error').textContent).toBe('Something is missing after “+”.')
    fireEvent.change(box, { target: { value: 'Phone * 2' } })
    expect(screen.getByTestId('formula-error').textContent).toContain('“Phone” is a phone column')
    fireEvent.change(box, { target: { value: 'Check in * 2' } })
    expect(screen.getByTestId('formula-error').textContent).toContain('A date can only be taken away from another date')
    fireEvent.change(box, { target: { value: '(This reading - Last reading) × Rate' } })
    expect(screen.getByTestId('formula-ok')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Show it as'), { target: { value: 'currency' } })
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(addColumn).toHaveBeenCalledWith('Bill', 'formula', JSON.stringify({ formula: { expr: '([#2] - [#3]) * [#4]', result: 'currency', decimals: 2 } }), expect.anything())
  })

  it('puts a column in with the picker and the operator buttons', () => {
    render(<Harness />)
    pickType('formula')
    fireEvent.change(screen.getByLabelText('Put in a column'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Minus' }))
    fireEvent.change(screen.getByLabelText('Put in a column'), { target: { value: '6' } })
    expect((screen.getByLabelText('Work out') as HTMLInputElement).value).toBe('Check out − Check in')
    expect(screen.getByTestId('formula-ok')).toBeTruthy()
  })

  it('refuses to add one that can\'t be worked out, and says why', async () => {
    render(<Harness />)
    typeName('Broken')
    pickType('formula')
    fireEvent.change(screen.getByLabelText('Work out'), { target: { value: '2 (3)' } })
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(addColumn).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe('Put + − × or ÷ between “2” and “(”.')
  })

  it('a calculated column can\'t use itself', () => {
    const self = col(8, 'Total', 'formula', JSON.stringify({ formula: { expr: '[#2] + 1', result: 'number', decimals: 0 } }))
    expect(formulaFromDraft({ text: 'Total + 1', result: 'number', decimals: 0 }, [...columns, self], 8)).toEqual({ ok: false, error: 'A calculated column can\'t use itself.' })
  })
})

describe('Summary of linked records', () => {
  it('offers the links, the columns that fit each choice, and says in a sentence what it will show', async () => {
    render(<Harness />)
    typeName('Covered through')
    pickType('summary')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(screen.getByLabelText('Linked through'), { target: { value: '7:backward' } })
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'earliest' } })
    // Only date columns can give the earliest date
    const of = screen.getByLabelText('Of the date')
    expect([...of.querySelectorAll('option')].map(o => o.textContent)).toEqual(['Choose a column of Policies…', 'Expires', 'Starts on'])
    fireEvent.change(of, { target: { value: '21' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Count only some of them' }))
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: '23' } })
    fireEvent.click(screen.getByLabelText('Active'))
    expect(screen.getByTestId('summary-explained').textContent).toBe('The earliest “Expires” of the policies linked through “Policies”, counting only those where “Status” is Active. Archived policies and those in the Trash don\'t count.')
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(addColumn).toHaveBeenCalledWith('Covered through', 'summary',
      JSON.stringify({ summary: { link_type_id: 7, direction: 'backward', show: 'earliest', column_id: 21, where: { column_id: 23, op: 'is', values: ['Active'] } } }), expect.anything())
  })

  it('offers only columns with a deadline rule for the next due date, and stores it like any summary', async () => {
    render(<Harness />)
    typeName('Next renewal')
    pickType('summary')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(screen.getByLabelText('Linked through'), { target: { value: '7:backward' } })
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'next_due' } })
    const of = screen.getByLabelText('The next due date of')
    expect([...of.querySelectorAll('option')].map(o => o.textContent)).toEqual(['Choose a column of Policies…', 'Renewal'])
    fireEvent.change(of, { target: { value: '24' } })
    expect(screen.getByTestId('summary-explained').textContent).toMatch(/^The next “Renewal” due among the policies linked through “Policies”\./)
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(addColumn).toHaveBeenCalledWith('Next renewal', 'summary', JSON.stringify({ summary: { link_type_id: 7, direction: 'backward', show: 'next_due', column_id: 24 } }), expect.anything())
  })

  it('a second date limit: "And also a second date", said in words, stored with the first period', async () => {
    render(<Harness />)
    typeName('In force')
    pickType('summary')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(screen.getByLabelText('Linked through'), { target: { value: '7:backward' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Only those in a period' }))
    fireEvent.change(screen.getByLabelText('Whose'), { target: { value: '21' } })
    fireEvent.change(screen.getByLabelText('is in'), { target: { value: 'next_days' } })
    fireEvent.change(screen.getByLabelText('Days'), { target: { value: '3650' } })
    fireEvent.click(screen.getByRole('switch', { name: 'And also a second date' }))
    // The first period's date isn't offered again
    expect([...screen.getByLabelText('And its').querySelectorAll('option')].map(o => o.textContent)).toEqual(['Choose a date…', 'Starts on'])
    fireEvent.change(screen.getByLabelText('And its'), { target: { value: '25' } })
    expect(screen.getByTestId('summary-explained').textContent).toBe('How many policies are linked through “Policies”, counting only those where “Expires” is in the next 3650 days and “Starts on” is today or earlier. Archived policies and those in the Trash don\'t count.')
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(addColumn).toHaveBeenCalledWith('In force', 'summary', JSON.stringify({ summary: { link_type_id: 7, direction: 'backward', show: 'count',
      within: { column_id: 21, period: 'next_days', days: 3650 }, and_within: { column_id: 25, period: 'to_today' } } }), expect.anything())
  })

  it('a new total counts archived ones unless turned off; a count and a saved summary keep them out', async () => {
    render(<Harness />)
    typeName('Premiums')
    pickType('summary')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(screen.getByLabelText('Linked through'), { target: { value: '7:backward' } })
    const archived = () => screen.getByRole('switch', { name: 'Also count archived policies' })
    expect(archived().getAttribute('aria-checked')).toBe('false')
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'total' } })
    fireEvent.change(screen.getByLabelText('Add up'), { target: { value: '22' } })
    expect(archived().getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('summary-explained').textContent).toMatch(/Archived policies count too; those in the Trash don't\.$/)
    // Not offered for a next due date
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'next_due' } })
    expect(screen.queryByRole('switch', { name: 'Also count archived policies' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'total' } })
    fireEvent.change(screen.getByLabelText('Add up'), { target: { value: '22' } })
    await act(async () => { fireEvent.click(screen.getByText('Add')) })
    expect(addColumn).toHaveBeenCalledWith('Premiums', 'summary', JSON.stringify({ summary: { link_type_id: 7, direction: 'backward', show: 'total', column_id: 22, archived: true } }), expect.anything())
    // Turned off by hand, a total leaves them out
    expect(summaryFromDraft({ ...EMPTY_SUMMARY, link: '7:backward', show: 'total', columnId: 22, archived: false })).toEqual({ ok: true, summary: { link_type_id: 7, direction: 'backward', show: 'total', column_id: 22 } })
  })

  it('says what is still to choose', () => {
    expect(summaryFromDraft(EMPTY_SUMMARY)).toEqual({ ok: false, error: 'Choose the link to sum up.' })
    expect(summaryFromDraft({ ...EMPTY_SUMMARY, link: '7:backward', show: 'total' })).toEqual({ ok: false, error: 'Choose which column to use.' })
    const within = summaryFromDraft({ ...EMPTY_SUMMARY, link: '7:backward', within: { on: true, columnId: 21, period: 'last_days', days: 365 } })
    expect(within.ok && within.summary.within).toEqual({ column_id: 21, period: 'last_days', days: 365 })
  })

  it('"How it\'s worked out…" shows what is wrong, and saves a change through the column', async () => {
    const summary = col(9, 'Visits', 'summary', JSON.stringify({ summary: { link_type_id: 7, direction: 'backward', show: 'count' }, alert_rule_id: 3 }))
    useGridStore.setState({ workedOutInfo: { 9: { how: 'How many…', problem: 'The column it uses on the linked policies was deleted.' } } } as never)
    const onClose = vi.fn()
    render(<WorkedOutDialog column={summary} allColumns={[...columns, summary]} onClose={onClose} />)
    expect(screen.getByRole('alert').textContent).toContain('was deleted')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'total' } })
    fireEvent.change(screen.getByLabelText('Add up'), { target: { value: '22' } })
    await act(async () => { fireEvent.click(screen.getByText('Save')) })
    // The rest of the column's settings (its deadline rule) are kept
    expect(updateColumn).toHaveBeenCalledWith(9, { config: JSON.stringify({ summary: { link_type_id: 7, direction: 'backward', show: 'total', column_id: 22 }, alert_rule_id: 3 }) })
    expect(onClose).toHaveBeenCalled()
  })
})
