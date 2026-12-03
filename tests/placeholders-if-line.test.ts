/** `{{if …}}`: a letter's line left out when the placeholder it names is blank or zero. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))

import { resolvePlaceholders, placeholderScope, unknownPlaceholders, placeholderRef } from '../src/main/placeholders'

let g: { gridId: number; rowIds: number[]; columnIds: number[] }
const set = (rowId: number, columnId: number, value: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnId, value)
const col = (id: number, name: string, type: string) => t.db.prepare('UPDATE columns SET name = ?, column_type = ? WHERE id = ?').run(name, type, id)

beforeEach(() => {
  t = createTestDb()
  g = seedGrid(t.db, { name: 'Jobs', rowCount: 1, columnCount: 4 })
  const [name, tax, paid, note] = g.columnIds as [number, number, number, number]
  col(name, 'Job', 'text'); col(tax, 'Sales tax', 'currency'); col(paid, 'Paid so far', 'number'); col(note, 'Note', 'text')
  set(g.rowIds[0]!, name, 'Roof')
})
afterEach(() => cleanupTestDb(t))

const LETTER = 'Job: {{field:Job}}\n{{if field:Sales tax}}Sales tax: {{field:Sales tax}}\nPaid so far: {{field:Paid so far}}{{if field:Paid so far}}\nThanks.'
const fill = (content = LETTER) => resolvePlaceholders(content, g.rowIds[0]!, g.gridId, new Date(2026, 2, 20))

describe('{{if …}} leaves a line out', () => {
  it('when the value is blank', () => {
    expect(fill()).toEqual({ text: 'Job: Roof\nThanks.', unknown: [], empty: [] })
  })

  it('when the value is zero, as a number or as money', () => {
    set(g.rowIds[0]!, g.columnIds[1]!, '0'); set(g.rowIds[0]!, g.columnIds[2]!, '0.00')
    expect(fill().text).toBe('Job: Roof\nThanks.')
  })

  it('prints the line, and nothing for itself, when there is a value', () => {
    set(g.rowIds[0]!, g.columnIds[1]!, '12.5'); set(g.rowIds[0]!, g.columnIds[2]!, '-40')
    expect(fill().text).toBe('Job: Roof\nSales tax: $12.50\nPaid so far: -40\nThanks.')
    // A text that only starts with a zero is a value
    set(g.rowIds[0]!, g.columnIds[3]!, '0 left to do')
    expect(fill('{{if field:Note}}Note: {{field:Note}}').text).toBe('Note: 0 left to do')
  })

  it('treats a checkbox that was ticked and then unticked like one never touched', () => {
    const paid = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Paid', 'checkbox', 9)").run(g.gridId).lastInsertRowid)
    const letter = 'Hello\n{{if field:Paid}}Thank you for your payment.\nPaid: {{field:Paid}}'
    expect(fill(letter).text).toBe('Hello\nPaid: No')
    set(g.rowIds[0]!, paid, 'false')
    expect(fill(letter).text).toBe('Hello\nPaid: No')
    set(g.rowIds[0]!, paid, 'true')
    expect(fill(letter).text).toBe('Hello\nThank you for your payment.\nPaid: Yes')
    // The older snake-case name tests the same box
    set(g.rowIds[0]!, paid, 'false')
    expect(fill('{{if paid}}Thanks\nEnd').text).toBe('End')
  })

  it('keeps an unknown one visible, reported, with its line', () => {
    const r = fill('{{if field:Discount}}Discount: {{field:Discount}}\nEnd')
    expect(r.text).toBe('{{if field:Discount}}Discount: {{field:Discount}}\nEnd')
    expect(r.unknown).toEqual(['{{if field:Discount}}', '{{field:Discount}}'])
    expect(unknownPlaceholders('{{if field:Discount}} {{if table: X | show A}} {{if if field:Job}}', placeholderScope(g.gridId)))
      .toEqual(['{{if field:Discount}}', '{{if table: X | show A}}', '{{if if field:Job}}'])
  })

  it('is about the column it names, so a rename can follow it', () => {
    expect(placeholderRef('if field:Sales tax', placeholderScope(g.gridId))).toEqual({ kind: 'if', inner: { kind: 'column', form: 'field', columnId: g.columnIds[1]! } })
  })
})
