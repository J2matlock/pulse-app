/**
 * @vitest-environment jsdom
 *
 * A report's Print… says what Save as PDF says: what it covers, how many matched,
 * and that lines were left out when the report stopped at its limit (F-023).
 */
import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { installPrintDialog } from './printDialog'
import { pulseEvents } from '../../../src/renderer/events'
import { printReportResult } from '../../../src/renderer/utils/printReport'
import type { ReportResult } from '../../../src/shared/reports'

const result = (truncated: string | null): ReportResult => ({
  columns: [{ key: 'name', label: 'Name', kind: 'text' }, { key: 'amt', label: 'Amount', kind: 'currency' }] as ReportResult['columns'],
  rows: [{ name: 'Ann', amt: 10 }, { name: 'Bea', amt: 5 }],
  totals: { amt: 15 },
  matched: 5000,
  truncated,
})

function printed(): string {
  const frame = document.body.querySelector('iframe')!
  return frame.contentDocument!.documentElement.outerHTML
}

let print: ReturnType<typeof installPrintDialog>
beforeEach(() => { print = installPrintDialog() })
afterEach(() => { pulseEvents.emit('app:locked'); vi.restoreAllMocks(); vi.useRealTimers(); document.body.innerHTML = '' })

describe('printReportResult', () => {
  it('names what the report covers and how many matched, and says when lines were left out', () => {
    expect(printReportResult('Rent', 'For the board', 'Units · Rent due is after Dec 1, 2026', result('Showing the first 2 of 5,000 lines.'))).toBe(true)
    const html = printed()
    expect(html).toContain('For the board')
    expect(html).toContain('Units · Rent due is after Dec 1, 2026')
    expect(html).toContain('5,000 matched')
    expect(html).toContain('Showing the first 2 of 5,000 lines.')
    expect(html.indexOf('class="cut"')).toBeLessThan(html.indexOf('<table>'))
    // 11 pt at the least, like the PDFs
    expect(html).not.toMatch(/font-size:\s*(?:[0-9]|10)(?:\.\d+)?pt/)
  })

  it('says nothing about left-out lines when none were', () => {
    printReportResult('Rent', null, 'Units', result(null))
    expect(printed()).not.toContain('class="cut"')
  })

  it('shows a detail total from the configured calculation, once after the individual lines', () => {
    const detail = result(null)
    detail.columns[1]!.sumKey = 'v1'
    detail.totals = { v0: 2, v1: 15 }
    printReportResult('Rent', null, 'Units', detail)
    const html = printed()
    expect(html.match(/\$15\.00/g)).toHaveLength(1)
    expect(html).toContain('<tfoot><tr><td class="">Total</td><td class="num">$15.00</td>')
  })

  it('prints wide reports in numbered parts without dropping the final column', () => {
    const data = result(null)
    for (let i = 3; i <= 18; i++) data.columns.push({ key: 'k' + i, kind: 'text', label: 'Field ' + i })
    printReportResult('Wide', null, 'Units', data)
    const doc = document.querySelector('iframe')!.contentDocument!
    const tables = [...doc.querySelectorAll('table')]
    expect(tables).toHaveLength(3)
    expect(printed()).toContain('size: landscape')
    expect(printed()).toContain('Part 3 of 3')
    expect(tables.at(-1)!.textContent).toContain('Field 18')
    for (const table of tables) {
      expect(table.tHead?.rows[0]?.cells.length).toBeLessThanOrEqual(9)
      expect(table.tBodies[0]!.rows[1]!.cells[0]!.textContent).toBe('2')
      expect(table.tBodies[0]!.rows[1]!.cells[1]!.textContent).toBe('Bea')
    }
    expect(doc.querySelectorAll('tfoot')).toHaveLength(1)
  })

  it('escapes what it prints', () => {
    printReportResult('<b>x</b>', null, '<img src=x>', result(null))
    const html = printed()
    expect(html).not.toContain('<img src=x>')
    expect(html).toContain('&lt;img src=x&gt;')
  })

  it.each(['app:locking', 'app:locked'] as const)('clears the pending document on %s', event => {
    vi.useFakeTimers()
    expect(printReportResult('Private', null, 'Entries', result(null))).toBe(true)
    expect(document.querySelector('iframe')?.tabIndex).toBe(-1)
    pulseEvents.emit(event)
    expect(document.querySelector('iframe')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports a problem and removes the printout if the dialog fails', () => {
    print.mockImplementationOnce(() => { throw new Error('Printing unavailable') })
    expect(printReportResult('Private', null, 'Entries', result(null))).toBe(false)
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('removes the document if the platform never reports that printing ended', () => {
    vi.useFakeTimers()
    expect(printReportResult('Private', null, 'Entries', result(null))).toBe(true)
    expect(print).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(10 * 60_000)
    expect(document.querySelector('iframe')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the print frame until printing is over, not a fixed few seconds', () => {
    vi.useFakeTimers()
    expect(printReportResult('Rent', null, 'Units', result(null))).toBe(true)
    const frame = document.querySelector('iframe')
    expect(frame).not.toBeNull()
    vi.advanceTimersByTime(30_000)
    expect(document.querySelector('iframe')).not.toBeNull()
    frame!.contentWindow!.dispatchEvent(new Event('afterprint'))
    expect(document.querySelector('iframe')).toBeNull()
  })
})
