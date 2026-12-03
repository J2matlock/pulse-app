/**
 * @vitest-environment jsdom
 *
 * A report's Print… says what Save as PDF says: what it covers, how many matched,
 * and that lines were left out when the report stopped at its limit (F-023).
 */
import { describe, it, expect, afterEach } from 'vitest'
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

afterEach(() => { document.body.innerHTML = '' })

describe('printReportResult', () => {
  it('names what the report covers and how many matched, and says when lines were left out', () => {
    expect(printReportResult('Rent', 'For the board', 'Units · Rent due is after Dec 1, 2026', result('Showing the first 2 of 5,000 lines.'))).toBe(true)
    const html = printed()
    expect(html).toContain('For the board')
    expect(html).toContain('Units · Rent due is after Dec 1, 2026')
    expect(html).toContain('5,000 matched')
    expect(html).toContain('Showing the first 2 of 5,000 lines.')
    // 11 pt at the least, like the PDFs
    expect(html).not.toMatch(/font-size:\s*(?:[0-9]|10)(?:\.\d+)?pt/)
  })

  it('says nothing about left-out lines when none were', () => {
    printReportResult('Rent', null, 'Units', result(null))
    expect(printed()).not.toContain('class="cut"')
  })

  it('escapes what it prints', () => {
    printReportResult('<b>x</b>', null, '<img src=x>', result(null))
    const html = printed()
    expect(html).not.toContain('<img src=x>')
    expect(html).toContain('&lt;img src=x&gt;')
  })
})
