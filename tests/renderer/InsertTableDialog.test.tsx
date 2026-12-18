// @vitest-environment jsdom
/** "Insert a table…" in the letter editor: plain-word choices write the {{table: … }} placeholder, with a live preview. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
const scope = {
  links: [{ label: 'Charges', listName: 'Charges', columns: [
    { name: 'Date', kind: 'date' }, { name: 'Item', kind: 'text' }, { name: 'Amount', kind: 'money' }, { name: 'Paid', kind: 'yesno' }, { name: 'Age', kind: null },
  ], far: [{ link: 'Unit', listName: 'Units', columns: [{ name: 'Address', kind: 'text' }, { name: 'Age', kind: null }] }] }],
  own: [{ name: 'Amount owed', kind: 'money' }, { name: 'Start', kind: 'date' }, { name: 'End', kind: 'date' }],
}
const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'letter-table:options') return { ok: true, data: scope }
  if (channel === 'letter-table:preview') {
    const bad = String(args[1]).includes('Paid is ticked')
    return { ok: true, data: bad
      ? { table: null, problem: 'Something is off.', rowId: 4, recordName: 'Avery' }
      : { table: { text: 'Date  Item  Amount\nPREVIEW-ROW' }, problem: null, rowId: 4, recordName: 'Avery' } }
  }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { InsertTableDialog } from '../../src/renderer/views/letter-template/InsertTableDialog'
import { setWords } from './vocabFixture'

beforeEach(() => { setWords(); invoke.mockClear() })

describe('Insert a table', () => {
  it('starts from the link\'s first columns, adds a total, a condition and a line, and inserts the placeholder', async () => {
    const onInsert = vi.fn()
    render(<InsertTableDialog gridId={7} onInsert={onInsert} onClose={() => {}} />)
    await screen.findByText('Columns to show')
    // A column that can't be listed isn't offered
    expect(screen.queryByLabelText('Age')).toBeNull()
    await waitFor(() => expect((screen.getByLabelText('Date') as HTMLInputElement).checked).toBe(true))
    expect((screen.getByLabelText('Add up Amount') as HTMLInputElement).checked).toBe(true)
    fireEvent.change(screen.getByLabelText('Which dates'), { target: { value: 'this_month' } })
    fireEvent.click(screen.getByText('Add a line'))
    fireEvent.change(screen.getByLabelText('Shown as'), { target: { value: 'Amount due' } })
    fireEvent.change(screen.getByLabelText("When there's nothing to list, say"), { target: { value: 'No charges | this month.' } })
    await waitFor(() => expect(screen.getByTestId('table-preview').textContent).toContain('PREVIEW-ROW'))
    expect(screen.getByText('Preview for Avery')).toBeTruthy()
    fireEvent.click(screen.getByText('Insert table'))
    expect(onInsert).toHaveBeenCalledWith('{{table: Charges | show Date, Item, Amount | period Date this month | sort Date oldest first | total Amount | then Amount owed as Amount due | if none No charges this month.}}')
  })

  it('offers columns one link away under the link\'s name, and a balance carried forward with its own label', async () => {
    const onInsert = vi.fn()
    render(<InsertTableDialog gridId={7} onInsert={onInsert} onClose={() => {}} />)
    await screen.findByText('Columns to show')
    await waitFor(() => expect((screen.getByLabelText('Date') as HTMLInputElement).checked).toBe(true))
    expect(screen.getByText('From each one\'s Unit (Units)')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Address'))
    fireEvent.change(screen.getByLabelText('Which dates'), { target: { value: 'this_month' } })
    fireEvent.click(screen.getByLabelText('Add up Amount'))
    fireEvent.click(screen.getByText('Add a running total column'))
    fireEvent.click(screen.getByText('Start with the balance carried forward'))
    fireEvent.change(screen.getByLabelText('Balance carried forward label'), { target: { value: 'Opening balance' } })
    await waitFor(() => expect(screen.getByTestId('table-preview').textContent).toContain('PREVIEW-ROW'))
    fireEvent.click(screen.getByText('Insert table'))
    expect(onInsert).toHaveBeenCalledWith('{{table: Charges | show Date, Item, Amount, Unit.Address | period Date this month | sort Date oldest first | running total Amount | carried forward as Opening balance}}')
  })

  it('offers a carried balance for month to date and drops it when switching to all history through today', async () => {
    const onInsert = vi.fn()
    render(<InsertTableDialog gridId={7} onInsert={onInsert} onClose={() => {}} />)
    const dates = await screen.findByLabelText('Which dates')
    await waitFor(() => expect((screen.getByLabelText('Date') as HTMLInputElement).checked).toBe(true))
    fireEvent.click(screen.getByText('Add a running total column'))
    fireEvent.change(dates, { target: { value: 'month_to_date' } })
    fireEvent.click(screen.getByText('Start with the balance carried forward'))
    expect(screen.getByText(/period Date month to date.*carried forward/)).toBeTruthy()
    fireEvent.change(dates, { target: { value: 'through_today' } })
    expect(screen.queryByText('Start with the balance carried forward')).toBeNull()
    fireEvent.click(screen.getByText('Insert table'))
    expect(onInsert).toHaveBeenCalledWith('{{table: Charges | show Date, Item, Amount | period Date through today | sort Date oldest first | total Amount | running total Amount}}')
  })

  it('requires both date choices before inserting a custom range', async () => {
    render(<InsertTableDialog gridId={7} onInsert={() => {}} onClose={() => {}} />)
    const dates = await screen.findByLabelText('Which dates')
    await waitFor(() => expect((screen.getByLabelText('Date') as HTMLInputElement).checked).toBe(true))
    fireEvent.change(dates, { target: { value: 'between' } })
    const insert = screen.getByText('Insert table').closest('button')!
    fireEvent.change(screen.getByLabelText('From'), { target: { value: 'Start' } })
    expect(insert.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'End' } })
    expect(insert.disabled).toBe(false)
  })

  it('shows why a table can\'t be filled in, and won\'t insert it', async () => {
    const onInsert = vi.fn()
    render(<InsertTableDialog gridId={7} onInsert={onInsert} onClose={() => {}} />)
    await screen.findByText('Columns to show')
    await waitFor(() => expect((screen.getByLabelText('Date') as HTMLInputElement).checked).toBe(true))
    fireEvent.click(screen.getByText('Add a condition'))
    fireEvent.change(screen.getByLabelText('Column'), { target: { value: 'Paid' } })
    await act(async () => { await new Promise(r => setTimeout(r, 300)) })
    await waitFor(() => expect(screen.getByText('Something is off.')).toBeTruthy())
    expect((screen.getByText('Insert table').closest('button') as HTMLButtonElement).disabled).toBe(true)
  })
})
