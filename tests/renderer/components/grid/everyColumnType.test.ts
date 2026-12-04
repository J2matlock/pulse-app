// @vitest-environment jsdom
/**
 * Sort, filters, grouping and colour rules over a record holding every column
 * type, with the values the grid really gets: a Files column is a number (a
 * COUNT), tags are JSON, links are id/name pairs, worked-out columns are text
 * or null. Nothing may throw on any of them: a throw while the rows draw takes
 * the whole list down.
 */
import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { COLUMN_TYPES, type ColumnType } from '../../../../src/shared/columnTraits'
import type { Column, GridRow, CellFormatRule, CellFormatOperator, FilterOperator, CustomGroupDef } from '../../../../src/shared/types'
import { buildTableColumns } from '../../../../src/renderer/components/grid/gridTableColumns'
import { matchFilter } from '../../../../src/renderer/utils/filterMatch'
import { OPERATOR_LABELS } from '../../../../src/renderer/components/grid/filterOptions'
import { evalCellFormat, operatorsForType, colorRuleType, numericRuleColumns } from '../../../../src/renderer/components/grid/cellFormatRules'
import { useGridGrouping } from '../../../../src/renderer/hooks/useGridGrouping'
import { rowMatchesSearch } from '../../../../src/renderer/utils/searchMatch'
import { LINK_FIELD_SEP, LINK_ITEM_SEP } from '../../../../src/shared/links'

const id = (t: ColumnType) => COLUMN_TYPES.indexOf(t) + 1
const DATE = id('date')

function config(t: ColumnType): string | null {
  switch (t) {
    case 'dropdown': return JSON.stringify({ options: ['Intake', 'Active', 'Closed'] })
    case 'status': return JSON.stringify({ options: [{ label: 'Intake' }, { label: 'Active' }, { label: 'Closed' }] })
    case 'age_from_dob': case 'calculated_days': return JSON.stringify({ source_column_id: DATE })
    case 'summary': return JSON.stringify({ link_column_id: id('link'), show: 'count' })
    case 'formula': return JSON.stringify({ expr: '1 + 1', decimals: 2 })
    case 'link': return JSON.stringify({ link_type_id: 1, direction: 'forward' })
    default: return null
  }
}

const columns: Column[] = COLUMN_TYPES.map((t, i) => ({
  id: i + 1, grid_id: 1, name: `Column ${t}`, column_type: t, position: i, width: 150, is_visible: 1,
  is_name_column: t === 'text' ? 1 : 0, is_required: 0, config: config(t), created_at: '2026-01-01 00:00:00',
} as Column))

const parsedColumnConfigs = new Map(columns.filter(c => c.config).map(c => [c.id, { config: JSON.parse(c.config!) as Record<string, unknown>, conditionalFormat: [] as CellFormatRule[] }]))

const link = (pairs: Array<[number, string]>) => pairs.map(([r, n]) => `${r}${LINK_FIELD_SEP}${n}`).join(LINK_ITEM_SEP)

/** Each type's value on three records, as the grid query returns it */
const VALUES: Record<ColumnType, [unknown, unknown, unknown]> = {
  text: ['Ann', 'Ben', null],
  date: ['2026-03-04', '1950-07-01', null],
  number: ['12', '3.5', null],
  checkbox: ['true', '1', 'false'],
  dropdown: ['Intake', 'Closed', null],
  phone: ['(555) 555-0113', '555 0199', null],
  email: ['a@example.org', 'b@example.org', null],
  tag: ['["urgent","new"]', 'new, old', null],
  currency: ['1200.50', '$1,200', null],
  url: ['https://example.org', 'example.org/x', null],
  notes: ['Line one\nline two', '', null],
  status: ['Closed', 'Intake', null],
  address: ['1 Main St', '2 High St', null],
  age_from_dob: [null, null, null],
  calculated_days: [null, null, null],
  auto_number: ['J-0042', 'J-0007', null],
  deadline: ['2026-01-01', 'not a date', null],
  link: [link([[7, 'Unit 12'], [8, 'Unit 2']]), link([[9, 'Unit 3']]), null],
  file_count: [3, 0, 12],
  summary: ['2', '10', null],
  formula: ['2.00', '-1.50', null],
}

const rows: GridRow[] = [0, 1, 2].map(i => {
  const r: Record<string, unknown> = { row_id: i + 1, position: i, is_active: 1, is_starred: 0, acuity_level_id: null, deleted_at: null, created_at: '', updated_at: '' }
  for (const t of COLUMN_TYPES) r[`col_${id(t)}`] = VALUES[t][i]
  return r as unknown as GridRow
})

const ALL_FILTER_OPS = Object.keys(OPERATOR_LABELS) as FilterOperator[]
const ALL_COLOR_OPS: CellFormatOperator[] = [
  'equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with', 'greater_than', 'greater_than_or_equal',
  'less_than', 'less_than_or_equal', 'between', 'before', 'after', 'on_date', 'date_between', 'is_empty', 'is_not_empty',
  'is_checked', 'is_unchecked',
]

describe('every column type', () => {
  it('sorts by any column, both ways, without throwing', () => {
    const sortDesc = new Map<string, boolean>()
    const defs = buildTableColumns({
      columns, acuityEnabled: false, acuityLevels: [], alertRuleMap: new Map(), alertRules: [], parsedColumnConfigs,
      sortDescRef: { current: sortDesc },
    })
    for (const def of defs) {
      const sortFn = def.sortFn as (a: unknown, b: unknown, c: string) => number
      for (const desc of [false, true]) {
        sortDesc.set(def.id!, desc)
        for (const a of rows) for (const b of rows) {
          expect(() => sortFn({ original: a }, { original: b }, def.id!), `${def.id} ${a.row_id}/${b.row_id}`).not.toThrow()
        }
      }
    }
  })

  it('sorts a Files column by how many, with none (0) before blank', () => {
    const defs = buildTableColumns({
      columns, acuityEnabled: false, acuityLevels: [], alertRuleMap: new Map(), alertRules: [], parsedColumnConfigs,
      sortDescRef: { current: new Map() },
    })
    const def = defs.find(d => d.id === `col_${id('file_count')}`)!
    const sortFn = def.sortFn as (a: unknown, b: unknown) => number
    const withBlank = [...rows, { ...rows[0]!, row_id: 4, [`col_${id('file_count')}`]: null } as GridRow]
    expect([...withBlank].sort((a, b) => sortFn({ original: a }, { original: b })).map(r => r.row_id)).toEqual([2, 1, 3, 4])
  })

  it('runs every filter on every column without throwing', () => {
    for (const col of columns) for (const operator of ALL_FILTER_OPS) for (const row of rows) {
      for (const value of ['', '2', 'Intake', '2026-01-01', '@today']) {
        expect(() => matchFilter(row, { columnId: col.id, operator, value }, columns, new Map(), new Map()), `${col.column_type} ${operator}`).not.toThrow()
      }
    }
  })

  it('searches every column without throwing', () => {
    for (const row of rows) for (const q of ['1', 'unit', '555']) {
      expect(() => rowMatchesSearch(row, columns, q)).not.toThrow()
    }
  })

  it('groups by every column, and by a custom group on every column, without throwing', () => {
    const tableRows = rows.map(r => ({ original: r, id: String(r.row_id) })) as never
    for (const col of columns) {
      const { result } = renderHook(() => useGridGrouping({
        tableRows, columns, groupByColumnId: col.id, acuityLevels: [], customGroups: [], activeCustomGroupId: null,
      }))
      expect(result.current.displayItems.length, col.column_type).toBeGreaterThan(0)
      const group: CustomGroupDef = { id: 'g', name: 'G', columnId: col.id, buckets: [{ label: 'Some', values: ['3', 'Intake', 'true'] }] } as CustomGroupDef
      const custom = renderHook(() => useGridGrouping({
        tableRows, columns, groupByColumnId: null, acuityLevels: [], customGroups: [group], activeCustomGroupId: 'g',
      }))
      expect(custom.result.current.displayItems.length, col.column_type).toBeGreaterThan(0)
    }
  })

  it('checks every colour-rule condition on every column without throwing', () => {
    const rowMap = new Map(rows.map(r => [r.row_id, r]))
    for (const col of columns) for (const operator of ALL_COLOR_OPS) for (const row of rows) {
      const rule = { id: 'r', sourceType: 'self', operator, value: '2', value2: '5' } as CellFormatRule
      const self = row[`col_${col.id}`] ?? null
      expect(() => evalCellFormat([rule], self, row, rowMap), `${col.column_type} ${operator}`).not.toThrow()
      const other = { ...rule, sourceType: 'same_row_column', sourceColumnId: col.id } as CellFormatRule
      expect(() => evalCellFormat([other], null, row, rowMap), `${col.column_type} ${operator} (other column)`).not.toThrow()
    }
  })

  it('a Files colour rule compares the count: "is not empty", "equals 3" and "greater than 2"', () => {
    const files = rows[0]![`col_${id('file_count')}`] ?? null
    const rule = (operator: CellFormatOperator, value = '') => ({ id: 'r', sourceType: 'self', operator, value } as CellFormatRule)
    expect(evalCellFormat([rule('is_not_empty')], files, rows[0]!, new Map())).not.toBeNull()
    expect(evalCellFormat([rule('equals', '3')], files, rows[0]!, new Map())).not.toBeNull()
    expect(evalCellFormat([rule('greater_than', '2')], files, rows[0]!, new Map())).not.toBeNull()
  })

  it('offers number conditions for money, auto numbers and file counts, and choice conditions for a status', () => {
    for (const t of ['currency', 'auto_number', 'file_count'] as const) {
      const ops = operatorsForType(colorRuleType(columns[id(t) - 1])).map(o => o.value)
      expect(ops, t).toContain('greater_than')
    }
    expect(operatorsForType(colorRuleType(columns[id('status') - 1])).map(o => o.value)).toEqual(['equals', 'not_equals', 'is_empty', 'is_not_empty'])
  })

  it('compares amounts as amounts: "$1,200" is greater than 100, "J-0042" greater than 40', () => {
    const rule = (value: string) => ({ id: 'r', sourceType: 'self', operator: 'greater_than', value } as CellFormatRule)
    expect(evalCellFormat([rule('100')], '$1,200', rows[0]!, new Map())).not.toBeNull()
    expect(evalCellFormat([rule('1300')], '$1,200', rows[0]!, new Map())).toBeNull()
    expect(evalCellFormat([rule('40')], 'J-0042', rows[0]!, new Map())).not.toBeNull()
  })

  it('"Equals" on a money or number column compares amounts; on a text column it compares the text', () => {
    const numeric = numericRuleColumns(columns)
    const money = id('currency'), text = id('text')
    expect(numeric.has(money)).toBe(true)
    expect(numeric.has(text)).toBe(false)
    const rule = (operator: CellFormatOperator, value: string, sourceColumnId?: number) =>
      ({ id: 'r', sourceType: sourceColumnId ? 'same_row_column' : 'self', sourceColumnId, operator, value } as CellFormatRule)
    const on = (self: number) => ({ ids: numeric, self })
    expect(evalCellFormat([rule('equals', '1200')], '1200.00', rows[0]!, new Map(), on(money))).not.toBeNull()
    expect(evalCellFormat([rule('equals', '$1,200')], '1200', rows[0]!, new Map(), on(money))).not.toBeNull()
    expect(evalCellFormat([rule('not_equals', '1,200.00')], '1200', rows[0]!, new Map(), on(money))).toBeNull()
    expect(evalCellFormat([rule('not_equals', '1200')], '1300', rows[0]!, new Map(), on(money))).not.toBeNull()
    // Text stays text: "007" isn't "7"
    expect(evalCellFormat([rule('equals', '7')], '007', rows[0]!, new Map(), on(text))).toBeNull()
    // A rule on another column of the record reads that column's kind
    const row = { ...rows[0]!, [`col_${money}`]: '1200.00' } as GridRow
    expect(evalCellFormat([rule('equals', '1200', money)], 'anything', row, new Map(), on(text))).not.toBeNull()
  })
})
