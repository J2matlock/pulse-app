/**
 * Calculations with dates in a template file (made up, written inline): a
 * date difference in brackets after a number, and a calculation that reads a
 * Deadline column (and a summary of one). Applied, worked out, saved with "Save my setup", applied
 * again and offered as an update: the calculation survives every step.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

let testDb: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql),
    upsertCell: (rowId: number, columnId: number, value: string | null) => testDb.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter, exportWorkspaceStarter } from '../src/main/starters'
import { planStarterUpdate } from '../src/main/starter-update'
import { buildGridQuery } from '../src/main/database'
import { gridWorkedOut } from '../src/main/worked-out'
import { parseStarter } from '../src/shared/starters/schema'
import { listForms, submitForm, undoFormSubmit } from '../src/main/forms'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'
import type { Column, GridRow } from '../src/shared/types'

const THRESHOLDS = JSON.stringify([{ daysBefore: 7, bgClass: '#facc15', label: 'Due soon' }, { daysBefore: -1, bgClass: 'alert-pulse-dark', label: 'Overdue' }])
const formula = (text: string, result: 'number' | 'currency', decimals: number) => JSON.stringify({ formula: { text, result, decimals } })

/** A made-up kite repair shop: a balance with a date difference in brackets after it */
function kiteFile(version = 1) {
  return {
    pulse_template: '2.0', type: 'workspace', id: 'kite-repairs', version, name: 'Kite repairs', description: 'Made up, for tests.', icon: 'wrench',
    lists: [{
      key: 'repairs', name: 'Repairs', kind: 'job',
      columns: [
        { name: 'Repair', column_type: 'text', position: 0, is_name_column: 1 },
        { name: 'Charged', column_type: 'currency', position: 1 },
        { name: 'Paid so far', column_type: 'currency', position: 2 },
        { name: 'Opened on', column_type: 'date', position: 3 },
        { name: 'Balance', column_type: 'formula', position: 4, config: formula('[Charged] - [Paid so far] + ([Opened on] - [Opened on])', 'currency', 2) },
        { name: 'Days open', column_type: 'formula', position: 5, config: formula('[Charged] * 0 + (today - [Opened on])', 'number', 0) },
        // Counted from another column, so applying makes it a Deadline column: its date is the day the bill went out
        { name: 'Billed on', column_type: 'date', position: 6, config: JSON.stringify({ alert_rule_name: 'Send the bill', log_changes: true }) },
        { name: 'Days since billed', column_type: 'formula', position: 7, config: formula('today - [Billed on]', 'number', 0) },
      ],
      alertRules: [{
        name: 'Send the bill', kind: 'relative', thresholds: THRESHOLDS,
        rule_config: JSON.stringify({ kind: 'relative', anchorColumnId: { column: 'Opened on' }, offset: { days: 14, direction: 'after' } }),
      }],
      links: [{ to: 'customers', label_forward: 'Customer', label_backward: 'Repairs', cardinality: 'many_to_one' }],
      forms: [{ name: 'Send the bill', fields: [{ kind: 'column', column: 'Charged' }, { kind: 'column', column: 'Billed on' }] }],
    }, {
      key: 'customers', name: 'Customers', kind: 'person',
      columns: [
        { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
        { name: 'Last billed', column_type: 'summary', position: 1, config: JSON.stringify({ summary: { link: 'Repairs', show: 'latest', column: 'Billed on' } }) },
      ],
    }],
    sampleData: {
      records: {
        repairs: [{ Repair: 'Torn sail', Charged: '120', 'Paid so far': '20', 'Opened on': { daysFromToday: -30 }, 'Billed on': { daysFromToday: -10 } }],
        customers: [{ Name: 'Ada' }],
      },
      links: [{ from: 'repairs#0', to: 'customers#0', link: 'Customer' }],
    },
  }
}
const ALL = { lists: ['repairs', 'customers'], applyWords: false, applyFeatures: false, sampleData: true }

let dir: string
beforeEach(() => { testDb = createTestDb(); dir = mkdtempSync(join(tmpdir(), 'pulse-formula-dates-')) })
afterEach(() => { cleanupTestDb(testDb); rmSync(dir, { recursive: true, force: true }) })

const write = (data: unknown) => { const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(data)); return { filePath: p } }
const gridOf = (name: string) => (testDb.db.prepare('SELECT id FROM grids WHERE name = ?').get(name) as { id: number }).id

/** Each record's values by column name, as the grid's one query reads them */
function values(gridId: number): Array<Record<string, string | null>> {
  const db = testDb.db
  const cols = db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(db, cols, gridId))).all(gridId) as GridRow[]
  return rows.map(r => Object.fromEntries(cols.map(c => [c.name, (r[`col_${c.id}`] as string | null) ?? null])))
}
const formulaText = (s: ReturnType<typeof exportWorkspaceStarter>, list: string, col: string) =>
  (JSON.parse(s.lists!.find(l => l.name === list)!.columns.find(c => c.name === col)!.config!) as { formula?: { text: string } }).formula?.text

describe('a calculation with a date difference in brackets', () => {
  it('is worked out after applying, keeps its brackets in "Save my setup", and applies again the same', () => {
    expect(applyStarter(write(kiteFile()), ALL).warnings).toEqual([])
    expect(values(gridOf('Repairs'))[0]).toMatchObject({ Balance: '100.00', 'Days open': '30' })

    const saved = exportWorkspaceStarter()
    expect(formulaText(saved, 'Repairs', 'Balance')).toBe('[Charged] - [Paid so far] + ([Opened on] - [Opened on])')
    expect(formulaText(saved, 'Repairs', 'Days open')).toBe('[Charged] * 0 + (today - [Opened on])')
    expect(parseStarter(saved)).toMatchObject({ ok: true })

    cleanupTestDb(testDb); testDb = createTestDb()
    expect(applyStarter(write(saved), { ...ALL, lists: saved.lists!.map(l => l.key) }).warnings).toEqual([])
    const again = exportWorkspaceStarter()
    expect(formulaText(again, 'Repairs', 'Balance')).toBe(formulaText(saved, 'Repairs', 'Balance'))
  })

  it('an unchanged file at a newer version is nothing to update', () => {
    applyStarter(write(kiteFile(1)), ALL)
    expect(planStarterUpdate(kiteFile(2)).nothingToDo).toBe(true)
  })
})

describe('a calculation or a summary that reads a Deadline column', () => {
  it('reads the date the Deadline column holds, the one a letter prints', () => {
    expect(applyStarter(write(kiteFile()), ALL).warnings).toEqual([])
    const repairs = gridOf('Repairs')
    expect(testDb.db.prepare("SELECT column_type FROM columns WHERE grid_id = ? AND name = 'Billed on'").get(repairs)).toEqual({ column_type: 'deadline' })
    expect(values(repairs)[0]).toMatchObject({ 'Days since billed': '10' })
    expect(values(gridOf('Customers'))[0]).toMatchObject({ 'Last billed': addDays(localDateString(), -10) })
  })

  it('travels in "Save my setup" and is worked out on the other computer', () => {
    applyStarter(write(kiteFile()), ALL)
    const saved = exportWorkspaceStarter()
    expect(formulaText(saved, 'Repairs', 'Days since billed')).toBe('today - [Billed on]')
    expect(JSON.parse(saved.lists!.find(l => l.name === 'Customers')!.columns.find(c => c.name === 'Last billed')!.config!)).toMatchObject({ summary: { link: 'Repairs', show: 'latest', column: 'Billed on' } })
    // The template checker agrees with the app
    expect(execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), write(saved).filePath], { encoding: 'utf8' })).toContain('no errors')
    cleanupTestDb(testDb); testDb = createTestDb()
    expect(applyStarter(write(saved), { ...ALL, lists: saved.lists!.map(l => l.key), sampleData: false }).warnings).toEqual([])
    const repairs = gridOf('Repairs')
    const rowId = Number(testDb.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 0, datetime('now'), datetime('now'))").run(repairs).lastInsertRowid)
    const billed = (testDb.db.prepare("SELECT id FROM columns WHERE grid_id = ? AND name = 'Billed on'").get(repairs) as { id: number }).id
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, billed, addDays(localDateString(), -4))
    expect(values(repairs)[0]).toMatchObject({ 'Days since billed': '4' })
  })
})

describe('a form question on a Deadline column', () => {
  const colId = (grid: number, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
  const cell = (rowId: number, columnId: number) => (testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { value: string | null } | undefined)?.value ?? null

  it('comes from the file, fills in the date with its history, and Undo puts the old date back', () => {
    expect(applyStarter(write(kiteFile()), ALL).warnings).toEqual([])
    const repairs = gridOf('Repairs')
    const billed = colId(repairs, 'Billed on')
    const [form] = listForms(repairs)
    expect(form!.fields.flatMap(f => f.kind === 'column' ? [f.columnId] : [])).toContain(billed)

    const rowId = (testDb.db.prepare('SELECT id FROM rows WHERE grid_id = ?').get(repairs) as { id: number }).id
    const before = cell(rowId, billed)
    const twoDaysAgo = addDays(localDateString(), -2)
    const change = submitForm(form!.id, rowId, { [billed]: twoDaysAgo })
    expect(cell(rowId, billed)).toBe(twoDaysAgo)
    expect(testDb.db.prepare('SELECT old_value, new_value FROM cell_history WHERE row_id = ? AND column_id = ? ORDER BY id DESC').get(rowId, billed)).toEqual({ old_value: before, new_value: twoDaysAgo })
    expect(values(repairs)[0]).toMatchObject({ 'Days since billed': '2' })
    expect(() => submitForm(form!.id, rowId, { [billed]: 'next week' })).toThrow(/needs a date/)
    undoFormSubmit(change)
    expect(cell(rowId, billed)).toBe(before)

    // A new record from the form keeps its date too
    const added = submitForm(form!.id, null, { [colId(repairs, 'Charged')]: '50', [billed]: twoDaysAgo })
    expect(cell(added.rowId, billed)).toBe(twoDaysAgo)
  })

  it('travels in "Save my setup"', () => {
    applyStarter(write(kiteFile()), ALL)
    const saved = exportWorkspaceStarter()
    const forms = saved.lists!.find(l => l.name === 'Repairs')!.forms!
    expect(forms[0]!.fields).toEqual([{ kind: 'column', column: 'Charged' }, { kind: 'column', column: 'Billed on' }])
    cleanupTestDb(testDb); testDb = createTestDb()
    expect(applyStarter(write(saved), { ...ALL, lists: saved.lists!.map(l => l.key), sampleData: false }).warnings).toEqual([])
  })

  it('a question on a column Pulse fills in by itself is left out, and applying says so', () => {
    const f = kiteFile()
    f.lists[0]!.columns.push({ name: 'Ticket', column_type: 'auto_number', position: 8 })
    f.lists[0]!.forms!.push({ name: 'Check in', fields: [{ kind: 'column', column: 'Repair' }, { kind: 'column', column: 'Ticket' }] })
    expect(applyStarter(write(f), ALL).warnings).toEqual([
      'The form "Check in" in Repairs left out Ticket: Pulse fills that column in by itself, so it can\'t be a question.',
    ])
  })
})
