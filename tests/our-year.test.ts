/**
 * "Our year starts in" (settings `year_start`): the one helper for a year's
 * edges (shared/dates.ts), and what reports and summaries make of it. With
 * January everything is as before; with July, years and quarters run
 * Jul–Jun, across the turn of the calendar year.
 */
import { describe, it, expect } from 'vitest'
import { ourYearBounds, ourQuarterBounds, ourQuarterOf, ourYearOf, ourYearLabel, ourQuarterLabel, yearStartMonth } from '../src/shared/dates'
import { bucketDate, formatReportCell, presetRange, presetWords, explainReport, describeReport, suggestReportName, type ReportConfig, type ReportField } from '../src/shared/reports'
import { periodBounds } from '../src/shared/workedOut'

/** Local noon on a calendar day, so no time zone moves it */
const noon = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y!, m! - 1, d!, 12) }

describe('the year helper', () => {
  it('reads a stored month, and anything else as January', () => {
    expect([yearStartMonth('7'), yearStartMonth(10), yearStartMonth(undefined), yearStartMonth('13'), yearStartMonth('0'), yearStartMonth('July'), yearStartMonth(' 12 ')]).toEqual([7, 10, 1, 1, 1, 1, 12])
  })

  it('puts each side of the turn of the year in the right year, for a July start and for January', () => {
    expect(ourYearBounds('2026-06-30', 7)).toEqual({ from: '2025-07-01', to: '2026-06-30' })
    expect(ourYearBounds('2026-07-01', 7)).toEqual({ from: '2026-07-01', to: '2027-06-30' })
    expect(ourYearBounds('2027-01-01', 7)).toEqual({ from: '2026-07-01', to: '2027-06-30' })
    expect(ourYearBounds('2026-12-31', 7, -1)).toEqual({ from: '2025-07-01', to: '2026-06-30' })
    expect(ourYearBounds('2026-12-31', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    expect(ourYearBounds('2027-01-01', 1, -1)).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    // A leap February at the end of an October year
    expect(ourYearBounds('2028-02-29', 3)).toEqual({ from: '2027-03-01', to: '2028-02-29' })
    expect([ourYearOf(2027, 3, 7), ourYearOf(2026, 7, 7), ourYearOf(2026, 12, 1)]).toEqual([2026, 2026, 2026])
  })

  it('counts quarters from the first month', () => {
    expect(ourQuarterOf(2026, 7, 7)).toEqual({ year: 2026, quarter: 1 })
    expect(ourQuarterOf(2027, 1, 7)).toEqual({ year: 2026, quarter: 3 })
    expect(ourQuarterOf(2027, 6, 7)).toEqual({ year: 2026, quarter: 4 })
    expect(ourQuarterBounds('2026-12-15', 10)).toEqual({ from: '2026-10-01', to: '2026-12-31' })
    expect(ourQuarterBounds('2027-01-15', 11)).toEqual({ from: '2026-11-01', to: '2027-01-31' })
    expect(ourQuarterBounds('2026-05-10', 1)).toEqual({ from: '2026-04-01', to: '2026-06-30' })
  })

  it('names years and quarters without a bare code', () => {
    expect(ourYearLabel(2026, 7)).toBe('Jul 2026 – Jun 2027')
    expect(ourYearLabel(2026, 1)).toBe('2026')
    expect(ourQuarterLabel(2026, 1, 7)).toBe('Q1 (Jul – Sep 2026)')
    expect(ourQuarterLabel(2026, 2, 11)).toBe('Q2 (Feb – Apr 2027)')
    expect(ourQuarterLabel(2026, 1, 12)).toBe('Q1 (Dec 2026 – Feb 2027)')
  })
})

describe('reports', () => {
  it('group by year and quarter as before with January, and by the year with July', () => {
    for (const d of ['2026-03-31', '2026-10-02']) {
      expect(bucketDate(d, 'year')).toBe(bucketDate(d, 'year', 'sunday', 1))
      expect(bucketDate(d, 'quarter')).toBe(bucketDate(d, 'quarter', 'sunday', 1))
    }
    expect(bucketDate('2026-10-02', 'quarter', 'sunday', 1)).toBe('2026 Q4')
    expect(bucketDate('2027-03-31', 'year', 'sunday', 7)).toBe('2026 FY07')
    expect(bucketDate('2026-07-01', 'year', 'sunday', 7)).toBe('2026 FY07')
    expect(bucketDate('2026-06-30', 'year', 'sunday', 7)).toBe('2025 FY07')
    expect(bucketDate('2027-03-31', 'quarter', 'sunday', 7)).toBe('2026 FY07 Q3')
    // Months and weeks don't move
    expect(bucketDate('2027-03-31', 'month', 'sunday', 7)).toBe('2027-03')
    // The keys sort in time order and read as dates
    expect(['2026 FY07', '2025 FY07'].sort()).toEqual(['2025 FY07', '2026 FY07'])
    expect(formatReportCell('2026 FY07', 'date', 'year')).toBe('Jul 2026 – Jun 2027')
    expect(formatReportCell('2026 FY07 Q3', 'date', 'quarter')).toBe('Q3 (Jan – Mar 2027)')
    expect(formatReportCell('2026', 'date', 'year')).toBe('2026')
    expect(formatReportCell('2026 Q4', 'date', 'quarter')).toBe('Q4 2026')
  })

  it('take "this year", "last year", "year to date" and "this quarter" from the year', () => {
    const jan = noon('2027-02-10')
    expect(presetRange('this_year', jan)).toEqual({ from: '2027-01-01', to: '2027-12-31' })
    expect(presetRange('this_year', jan, 30, 1)).toEqual(presetRange('this_year', jan))
    expect(presetRange('this_quarter', jan)).toEqual({ from: '2027-01-01', to: '2027-03-31' })
    expect(presetRange('year_to_date', jan)).toEqual({ from: '2027-01-01', to: '2027-02-10' })
    expect(presetRange('this_year', jan, 30, 7)).toEqual({ from: '2026-07-01', to: '2027-06-30' })
    expect(presetRange('last_year', jan, 30, 7)).toEqual({ from: '2025-07-01', to: '2026-06-30' })
    expect(presetRange('year_to_date', jan, 30, 7)).toEqual({ from: '2026-07-01', to: '2027-02-10' })
    expect(presetRange('this_quarter', jan, 30, 7)).toEqual({ from: '2027-01-01', to: '2027-03-31' })
    expect(presetRange('this_quarter', noon('2027-02-10'), 30, 10)).toEqual({ from: '2027-01-01', to: '2027-03-31' })
    expect(presetRange('this_quarter', noon('2026-11-10'), 30, 11)).toEqual({ from: '2026-11-01', to: '2027-01-31' })
    // Other ranges don't move
    expect(presetRange('last_month', jan, 30, 7)).toEqual(presetRange('last_month', jan))
  })

  it('say whose year it is in words when it is not January, and nothing new when it is', () => {
    const fields: ReportField[] = [{ id: 'col:1', label: 'Paid on', kind: 'date', group: 'Record' }, { id: 'col:2', label: 'Amount', kind: 'currency', group: 'Record' }]
    const config: ReportConfig = { source: 'records', filters: [], dateRange: { field: 'col:1', preset: 'this_year' }, groupBy: [{ field: 'col:1', bucket: 'quarter' }], values: [{ fn: 'sum', field: 'col:2' }] }
    const words = { one: 'Grant', many: 'Grants' }
    expect(explainReport(config, fields, words, 'Grants')).toBe(explainReport(config, fields, words, 'Grants', null, 1))
    expect(explainReport(config, fields, words, 'Grants')).toBe('Counting grants, this year, one line per quarter of Paid on, showing the total Amount.')
    expect(explainReport(config, fields, words, 'Grants', null, 7)).toBe('Counting grants, this year (starting in July), one line per quarter of Paid on (of your year), showing the total Amount.')
    expect(describeReport(config, fields, 'Grants', 'Grants', 7)).toBe('Grants · Paid on: this year (starting in July) · by quarter of your year')
    expect(describeReport(config, fields, 'Grants', 'Grants')).toBe('Grants · Paid on: this year')
    expect(suggestReportName({ ...config, groupBy: [{ field: 'col:1', bucket: 'year' }] }, fields, 'Grants', 7)).toBe('Total Amount per year, starting in July, this year (starting in July)')
    expect(presetWords({ preset: 'year_to_date' }, 10)).toBe('so far this year (since October 1)')
    expect(presetWords({ preset: 'last_n_days', days: 5 }, 10)).toBe('in the last 5 days')
  })
})

describe('summary columns', () => {
  it('"this year" follows the year, and is the calendar year with January', () => {
    expect(periodBounds('this_year', '2027-02-10')).toEqual({ from: '2027-01-01', to: '2027-12-31' })
    expect(periodBounds('this_year', '2027-02-10', undefined, 7)).toEqual({ from: '2026-07-01', to: '2027-06-30' })
    expect(periodBounds('this_month', '2027-02-10', undefined, 7)).toEqual({ from: '2027-02-01', to: '2027-02-28' })
  })
})
