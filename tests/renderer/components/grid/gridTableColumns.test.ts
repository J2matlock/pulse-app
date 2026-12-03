import { describe, it, expect } from 'vitest'
import { buildTableColumns } from '../../../../src/renderer/components/grid/gridTableColumns'
import type { Column } from '../../../../src/shared/types'

const col = (id: number, type = 'text'): Column => ({
  id, grid_id: 1, name: `Column ${id}`, column_type: type, position: id - 1, width: 150, is_visible: 1,
  is_name_column: id === 1 ? 1 : 0, is_required: 0, config: null, created_at: '2026-01-01 00:00:00',
} as Column)

function build(columns: Column[], acuityEnabled = false) {
  // As DataGrid reads them: each column's settings parsed once
  const parsedColumnConfigs = new Map(columns.filter(c => c.config).map(c => [c.id, { config: JSON.parse(c.config!) as Record<string, unknown>, conditionalFormat: [] }]))
  return buildTableColumns({
    columns, acuityEnabled, acuityLevels: [], alertRuleMap: new Map(), alertRules: [], parsedColumnConfigs,
    sortDescRef: { current: new Map() },
  })
}

describe('buildTableColumns: the search', () => {
  // The search function reads the whole record, so the table must ask it once per record.
  // Left on for every column, a record that doesn't match was searched once per column.
  it('runs through exactly one column, the first list column', () => {
    for (const acuity of [false, true]) {
      const defs = build([col(1), col(2), col(3, 'number'), col(4, 'phone')], acuity)
      expect(defs.filter(d => d.enableGlobalFilter === true).map(d => d.id)).toEqual(['col_1'])
      expect(defs.every(d => d.enableGlobalFilter === true || d.enableGlobalFilter === false)).toBe(true)
    }
  })

  it('a list without columns still has a column to search tags through when priorities are on', () => {
    expect(build([], true).filter(d => d.enableGlobalFilter === true).map(d => d.id)).toEqual(['_acuity_points'])
  })
})

describe('buildTableColumns: sort order', () => {
  const rowOf = (id: number, values: Record<string, string | null>) => ({ row_id: id, ...values })
  const sortBy = (defs: ReturnType<typeof build>, colId: string, rows: Array<{ row_id: number }>) => {
    const sortFn = defs.find(d => d.id === colId)!.sortFn as (a: unknown, b: unknown) => number
    return [...rows].sort((a, b) => sortFn({ original: a }, { original: b })).map(r => r.row_id)
  }

  it('sorts an Age column youngest first going up, blanks last', () => {
    const age = { ...col(2, 'age_from_dob'), config: JSON.stringify({ source_column_id: 1 }) } as Column
    const defs = build([col(1, 'date'), age])
    const rows = [rowOf(1, { col_1: '1940-05-01' }), rowOf(2, { col_1: null }), rowOf(3, { col_1: '2001-02-03' }), rowOf(4, { col_1: '1975-12-31' })]
    expect(sortBy(defs, 'col_2', rows)).toEqual([3, 4, 1, 2])
  })

  it('sorts a status or dropdown column in its choices\' order, others after, blanks last', () => {
    const stage = { ...col(2, 'status'), config: JSON.stringify({ options: [{ label: 'Intake' }, { label: 'Active' }, { label: 'Closed' }] }) } as Column
    const pick = { ...col(3, 'dropdown'), config: JSON.stringify({ options: ['High', 'Low'] }) } as Column
    const defs = build([col(1), stage, pick])
    const rows = [rowOf(1, { col_2: 'Closed', col_3: 'Low' }), rowOf(2, { col_2: null, col_3: null }), rowOf(3, { col_2: 'Intake', col_3: 'Old one' }), rowOf(4, { col_2: 'Active', col_3: 'High' })]
    expect(sortBy(defs, 'col_2', rows)).toEqual([3, 4, 1, 2])
    expect(sortBy(defs, 'col_3', rows)).toEqual([4, 1, 3, 2])
  })
})
