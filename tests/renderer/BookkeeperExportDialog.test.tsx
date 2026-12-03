// @vitest-environment jsdom
/** "Export for your bookkeeper…": saved choices come back filled in, the preview is the file, refusals stop it. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const notice = vi.hoisted(() => vi.fn())
vi.mock('../../src/renderer/utils/exportNotice', () => ({ noteUnencryptedExport: notice }))

const options = {
  listName: 'Payments',
  columns: [{ id: 1, name: 'Paid on', kind: 'date' }, { id: 2, name: 'Amount', kind: 'money' }, { id: 3, name: 'From', kind: 'text' }],
  guesses: { qbo_bank_3: { date: 1, amount: 2 }, qbo_bank_4: { date: 1, amount: 2 }, qbo_invoices: { date: 1, amount: 2 }, plain: { date: 1, amount: 2 } },
  presets: [{ name: 'Monthly', destination: 'qbo_bank_3', match: { date: 1, amount: 2, payee: 3 }, range: { preset: 'last_month' } }],
  dateExample: '03/31/2026', hasSample: false,
}
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'bookkeeper:options') return { ok: true, data: options }
  if (channel === 'bookkeeper:preview') {
    const spec = _args[1] as { destination: string }
    return { ok: true, data: spec.destination === 'qbo_invoices'
      ? { headers: [], rows: [], count: 0, skipped: { noDate: 0, noAmount: 0, negative: 0, incomplete: 0 }, refusals: ['Choose the column for “Reference or receipt number”.'] }
      : { headers: ['Date', 'Description', 'Amount'], rows: [['02/03/2026', 'Ann', '12.50']], count: 1, skipped: { noDate: 1, noAmount: 0, negative: 0, incomplete: 0 }, refusals: [] } }
  }
  if (channel === 'bookkeeper:export') return { ok: true, data: { filePath: '/tmp/x.csv', count: 1 } }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { BookkeeperExportDialog } from '../../src/renderer/components/bookkeeper/BookkeeperExportDialog'
import { BANK_FEED_WARNING } from '../../src/shared/bookkeeper'
import { setWords } from './vocabFixture'

beforeEach(() => { setWords(); invoke.mockClear(); notice.mockClear() })

describe('Export for your bookkeeper', () => {
  it('opens on the saved choices, previews the file and saves it', async () => {
    const onClose = vi.fn()
    render(<BookkeeperExportDialog gridId={4} onClose={onClose} />)
    await waitFor(() => expect((screen.getByLabelText("Where it's going") as HTMLSelectElement).value).toBe('qbo_bank_3'))
    expect((screen.getByLabelText('Who it was from or to') as HTMLSelectElement).value).toBe('3')
    await waitFor(() => expect(screen.getByTestId('bookkeeper-preview').textContent).toContain('02/03/2026'))
    expect(screen.getByText(/Left out: 1 with no date/)).toBeTruthy()
    expect(screen.getByText(/not a tax return|isn't a tax return/)).toBeTruthy()
    fireEvent.click(screen.getByText('Save the file…'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(invoke).toHaveBeenCalledWith('bookkeeper:export', 4, { destination: 'qbo_bank_3', match: { date: 1, amount: 2, payee: 3 }, range: { preset: 'last_month' } })
    expect(notice).toHaveBeenCalled()
  })

  it('says why a destination can\'t be made and won\'t save it', async () => {
    render(<BookkeeperExportDialog gridId={4} onClose={() => {}} />)
    await waitFor(() => expect((screen.getByLabelText("Where it's going") as HTMLSelectElement).value).toBe('qbo_bank_3'))
    fireEvent.change(screen.getByLabelText("Where it's going"), { target: { value: 'qbo_invoices' } })
    await waitFor(() => expect(screen.getByText(/Choose the column for “Reference or receipt number”/)).toBeTruthy())
    expect((screen.getByText('Save the file…').closest('button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('says a bank-transactions file can count payments twice, for those destinations only', async () => {
    render(<BookkeeperExportDialog gridId={4} onClose={() => {}} />)
    const dest = () => screen.getByLabelText("Where it's going") as HTMLSelectElement
    await waitFor(() => expect(dest().value).toBe('qbo_bank_3'))
    expect(screen.getByTestId('bookkeeper-bank-feed').textContent).toBe(BANK_FEED_WARNING)
    for (const [value, shown] of [['qbo_bank_4', true], ['qbo_invoices', false], ['plain', false]] as const) {
      fireEvent.change(dest(), { target: { value } })
      await waitFor(() => expect(dest().value).toBe(value))
      expect(screen.queryByTestId('bookkeeper-bank-feed') !== null).toBe(shown)
    }
  })
})
