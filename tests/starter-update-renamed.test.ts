/**
 * Updating an older workspace whose columns were renamed (PLAN 6c-2). A
 * workspace set up before Pulse recorded where a setup came from is matched
 * to a template file by list and column names; one whose "Paid through" was
 * renamed "Rent Due Date" (by an old version, so nothing followed) found no
 * match and would have got a second column.
 *
 * The decisive test, in the spirit of starter-update.test.ts: the workspace
 * is built the way an old version did (the file applied, then what Pulse
 * remembers about it removed), the column a rule, a form, a letter, a report
 * and a help tip use is renamed, records are filled in and edited; then the
 * plan offers "This is the same as…", the update runs with the pairing, and
 * every row of every data table is identical, no second column is added,
 * everything from the file uses the renamed column, and Undo puts the setup
 * tables back exactly.
 *
 * Fixtures: tests/fixtures/templates/hillside-lockers-v1.pulse and -v2.pulse.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join: j } = require('path'); return j(tmpdir(), 'pulse-test-update-renamed') },
    getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {},
  },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql), registerCloseHook: () => {} }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter, loadStarter } from '../src/main/starters'
import { planStarterUpdate, applyStarterUpdate } from '../src/main/starter-update'
import { revertSetupChange, SETUP_TABLES } from '../src/main/setup-change'
import { moveStage } from '../src/main/stages'
import { setCellWithHistory } from '../src/main/cell-write'
import { getForm } from '../src/main/forms'
import { listTemplateTips } from '../src/main/template-tips'
import type { UpdatePlan } from '../src/shared/starters/update'
import { getCachedColMeta, setCachedColMeta } from '../src/main/column-cache'

const DIR = join(__dirname, 'fixtures', 'templates')
const V1 = { filePath: join(DIR, 'hillside-lockers-v1.pulse') }
const V2 = { filePath: join(DIR, 'hillside-lockers-v2.pulse') }
const PAIR = 'column:units/paid through'

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const db = () => testDb.db
const SETUP = new Set<string>(SETUP_TABLES.map(t => t.table))

/** Every row of every table, as text, in a fixed order */
function allTables(which: 'data' | 'setup'): Record<string, string[]> {
  const names = (db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map(t => t.name).filter(n => (which === 'setup') === SETUP.has(n))
  return Object.fromEntries(names.map(n => [n, (db().prepare(`SELECT * FROM ${n}`).all() as Array<Record<string, unknown>>)
    .map(r => JSON.stringify(r, (_k, v) => (Buffer.isBuffer(v) ? `blob:${v.toString('hex')}` : v as unknown))).sort()]))
}

const units = () => (db().prepare("SELECT id FROM grids WHERE name = 'Units' AND is_active = 1").get() as { id: number }).id
const col = (name: string) => db().prepare('SELECT * FROM columns WHERE grid_id = ? AND name = ?').get(units(), name) as { id: number; name: string; description: string | null; config: string | null } | undefined
const ruleNamed = (name: string) => db().prepare('SELECT * FROM alert_rules WHERE name = ?').get(name) as { id: number; thresholds: string; rule_config: string | null; rule_condition: string | null }
const letter = (name: string) => (db().prepare('SELECT content FROM letter_templates WHERE name = ?').get(name) as { content: string } | undefined)?.content
const formNamed = (name: string) => (db().prepare('SELECT id FROM forms WHERE grid_id = ? AND name = ?').get(units(), name) as { id: number } | undefined)?.id
const reportConfig = (name: string) => JSON.parse((db().prepare('SELECT config FROM report_definitions WHERE name = ?').get(name) as { config: string }).config) as { columns: string[] }
const items = (plan: UpdatePlan) => plan.groups.flatMap(g => g.items)
const item = (plan: UpdatePlan, id: string) => items(plan).find(i => i.id === id)

/** Set up by an old version: the file applied, then nothing remembered about where it came from */
function oldWorkspace(): void {
  applyStarter(V1, { lists: ['units'], applyWords: false, applyFeatures: true, sampleData: false })
  db().exec('DELETE FROM template_items; DELETE FROM template_sources;')
}

/** Renamed the way 2.8.0 did it: the column only, nothing following */
function renameTheOldWay(): number {
  const id = col('Paid through')!.id
  db().prepare("UPDATE columns SET name = 'Rent Due Date' WHERE id = ?").run(id)
  return id
}

/** Records filled in and edited: values with history, stage moves, notes, a file, a done date, an extension */
function fillIn(rent: number): void {
  const ins = db().prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))")
  const a = Number(ins.run(units(), 1).lastInsertRowid)
  const b = Number(ins.run(units(), 2).lastInsertRowid)
  setCellWithHistory(a, col('Unit')!.id, 'A1')
  setCellWithHistory(a, col('Unit')!.id, 'A1 (corner)')
  setCellWithHistory(a, rent, '2026-10-31')
  setCellWithHistory(a, rent, '2026-11-30')
  setCellWithHistory(a, col('Rent')!.id, '85')
  setCellWithHistory(b, col('Unit')!.id, 'B4')
  setCellWithHistory(b, rent, '2026-09-30')
  setCellWithHistory(b, col('Notice sent')!.id, '2026-10-05')
  moveStage(a, col('Status')!.id, 'Rented')
  moveStage(b, col('Status')!.id, 'Rented')
  moveStage(b, col('Status')!.id, 'Past due')
  const note = Number(db().prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Paid cash at the desk', 'note')").run(a).lastInsertRowid)
  const file = Number(db().prepare("INSERT INTO attachments (row_id, case_log_id, file_name, mime_type, size_bytes, sha256) VALUES (?, ?, 'receipt.png', 'image/png', 3, 'ab')").run(a, note).lastInsertRowid)
  db().prepare('INSERT INTO attachment_blobs (attachment_id, data) VALUES (?, ?)').run(file, Buffer.from([7, 8, 9]))
  db().prepare("INSERT INTO deadline_done (row_id, column_id, done_for) VALUES (?, ?, '2026-11-30')").run(a, rent)
  db().prepare("INSERT INTO deadline_extensions (row_id, column_id, original_due, new_due, reason) VALUES (?, ?, '2026-10-15', '2026-10-22', 'Away')").run(b, col('Notice sent')!.id)
}

describe('the column details kept for editing values', () => {
  it('are forgotten after an update and after its Undo, so a change note never names a column by its old name', () => {
    oldWorkspace()
    const rent = renameTheOldWay()
    const prime = () => { getCachedColMeta(db(), rent); setCachedColMeta(rent, { name: 'Rent Due Date', column_type: 'date', config: {} }) }
    prime()
    const out = applyStarterUpdate(loadStarter(V2), { take: [PAIR], pairs: { [PAIR]: rent } })
    expect(getCachedColMeta(db(), rent)).toBeUndefined()
    prime()
    revertSetupChange(out.undoToken, 'undo')
    expect(getCachedColMeta(db(), rent)).toBeUndefined()
  })
})

describe('updating an older workspace whose column was renamed', () => {
  it.each([['Surname', 'Family'], ['Family', 'Last name']])('pairs the file column %s to %s without changing record names', (fileName, here) => {
    oldWorkspace()
    const family = Number(db().prepare("INSERT INTO columns (grid_id,name,column_type,position) VALUES (?,?,'text',99)").run(units(), here).lastInsertRowid)
    const row = Number(db().prepare('INSERT INTO rows(grid_id, position) VALUES (?,1)').run(units()).lastInsertRowid)
    setCellWithHistory(row, col('Unit')!.id, 'A1')
    setCellWithHistory(row, family, 'Sample')
    const before = allTables('data')
    const next = loadStarter(V2)
    next.lists![0]!.columns.push({ name: fileName, column_type: 'text', position: 99 })
    next.reports!.push({ name: 'Families', list: 'units', config: { source: 'records', columns: [`col:${fileName}`], filters: [], groupBy: [], values: [] } })
    const key = `column:units/${fileName.toLowerCase()}`
    const pairs = { [key]: family }
    const paired = planStarterUpdate(next, undefined, pairs)
    expect(paired.pairs.find(p => p.item === key)?.chosen).toBe(family)
    expect(item(paired, key)?.action).not.toBe('add')
    const out = applyStarterUpdate(next, { take: [], pairs })
    expect(col(fileName)).toBeUndefined()
    expect(col(here)?.id).toBe(family)
    expect(reportConfig('Families').columns).toEqual([`col:${family}`])
    expect(allTables('data')).toEqual(before)
    revertSetupChange(out.undoToken, 'undo')
    expect(allTables('data')).toEqual(before)
  })

  it('does not redirect the template to a different column reusing a remembered name', () => {
    applyStarter(V1, { lists: ['units'], applyWords: false, applyFeatures: true, sampleData: false })
    const rent = renameTheOldWay()
    const next = loadStarter(V2)
    expect(() => planStarterUpdate(next)).not.toThrow()
    db().prepare("INSERT INTO columns (grid_id,name,column_type,position) VALUES (?,'Paid through','date',99)").run(units())
    const before = allTables('setup')
    const reason = /Paid through.*Rent Due Date.*Rename the other column/
    expect(() => planStarterUpdate(next)).toThrow(reason)
    expect(() => applyStarterUpdate(next, { take: [] })).toThrow(reason)
    expect(allTables('setup')).toEqual(before)
    expect(col('Rent Due Date')?.id).toBe(rent)
  })

  it('without a pairing would add a second column; the plan offers "This is the same as…" with a likely pair, never applied by itself', () => {
    oldWorkspace()
    const rent = renameTheOldWay()
    const plan = planStarterUpdate(loadStarter(V2))
    expect(plan.byName).toBe(true)
    expect(item(plan, PAIR)?.action).toBe('add')
    const choice = plan.pairs.find(p => p.item === PAIR)!
    expect(choice).toMatchObject({ kind: 'column', name: 'Paid through', listName: 'Units', candidates: [{ id: rent, name: 'Rent Due Date' }] })
    expect(choice.chosen).toBeUndefined()
    expect(choice.suggested?.id).toBe(rent)
    expect(choice.suggested?.why).toEqual(expect.arrayContaining(['the same kind of column', 'the deadline rule "Rent due" is on it', 'the form "Take a payment" asks for it', 'it is in the same place']))
    // A plan only reads: nothing was renamed, not even for a moment
    expect(col('Rent Due Date')?.id).toBe(rent)
    expect(col('Paid through')).toBeUndefined()

    // Paired, the plan treats it as the template's column, under its own name
    const paired = planStarterUpdate(loadStarter(V2), undefined, { [PAIR]: rent })
    expect(item(paired, PAIR)).toMatchObject({ action: 'kept', canTake: true, byName: true, hereName: 'Rent Due Date' })
    expect(paired.pairs.find(p => p.item === PAIR)).toMatchObject({ chosen: rent, candidates: [{ id: rent, name: 'Rent Due Date' }] })
    expect(col('Paid through')).toBeUndefined()
  })

  it('with the pairing: every data row is identical, no second column, and the rule, form, letter, report and tip from the file use the renamed column; Undo restores the setup exactly', () => {
    oldWorkspace()
    const rent = renameTheOldWay()
    fillIn(rent)
    const columnsBefore = (db().prepare('SELECT id FROM columns WHERE grid_id = ?').all(units()) as Array<{ id: number }>).map(c => c.id)
    const dataBefore = allTables('data')
    const setupBefore = allTables('setup')

    const out = applyStarterUpdate(loadStarter(V2), {
      take: [PAIR, 'rule:units/rent due', 'rule:units/notice follow-up'],
      pairs: { [PAIR]: rent },
    })
    expect(out.warnings).toEqual([])

    // Every row of every data table is the same (records, values, history, notes, files, stages, display names)
    expect(allTables('data')).toEqual(dataBefore)
    // No second column: only the file's new one was added, and the paired one keeps its name and gets the newer settings
    const columnsAfter = (db().prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(units()) as Array<{ id: number; name: string }>)
    expect(columnsAfter.filter(c => !columnsBefore.includes(c.id)).map(c => c.name)).toEqual(['Late fee'])
    expect(col('Paid through')).toBeUndefined()
    expect(col('Rent Due Date')).toMatchObject({ id: rent, description: 'The last day the rent covers' })

    // The rules: still on it, and the one that names it in its settings points at it
    expect(JSON.parse(col('Rent Due Date')!.config!).alert_rule_id).toBe(ruleNamed('Rent due').id)
    expect(JSON.parse(ruleNamed('Rent due').thresholds)).toHaveLength(4)
    expect(JSON.parse(ruleNamed('Notice follow-up').rule_config!)).toMatchObject({ anchorColumnId: rent, offset: { days: 14 } })
    // The form: the customer's kept, the template's new version beside it asks for the renamed column
    const newForm = getForm(formNamed('Take a payment (updated)')!)!
    expect(newForm.fields.some(f => f.kind === 'column' && f.columnId === rent)).toBe(true)
    expect(getForm(formNamed('Take a payment')!)!.fields.some(f => f.kind === 'column' && f.columnId === rent)).toBe(true)
    // The letters: the placeholder says the workspace's name (the template's new version, the new letter, and the one that had stopped filling in)
    expect(letter('Late notice (updated)')).toContain('{{field:Rent Due Date}}')
    expect(letter('Paid in full')).toContain('{{field:Rent Due Date}}')
    expect(letter('Late notice')).toContain('{{field:Rent Due Date}}')
    for (const name of ['Late notice', 'Late notice (updated)', 'Paid in full']) expect(letter(name)).not.toContain('Paid through}}')
    // The report
    expect(reportConfig('Rent due this month (updated)').columns).toContain(`col:${rent}`)
    expect(reportConfig('Rent due this month').columns).toContain(`col:${rent}`)
    // The board's move by itself still watches it
    const stage = JSON.parse(col('Status')!.config!).stage as { autoMoves: Array<{ columnId: number }> }
    expect(stage.autoMoves.map(m => m.columnId)).toEqual([rent])
    // The template's help tip, beside the one already here, points at it by its name here
    const tip = listTemplateTips().find(t => t.title === 'Taking rent (updated)')!
    expect(tip.steps?.[0]?.target).toEqual({ list: 'Units', column: 'Rent Due Date' })

    // Remembered: the next update matches it without asking
    expect(db().prepare("SELECT item_id FROM template_items WHERE kind = 'column' AND item_key = 'units/paid through'").get()).toEqual({ item_id: rent })
    const again = planStarterUpdate(loadStarter(V2))
    expect(item(again, PAIR)?.action).not.toBe('add')
    expect(again.pairs.find(p => p.item === PAIR)).toBeUndefined()
    expect(col('Rent Due Date')?.id).toBe(rent)

    // Undo: the setup tables exactly as they were; the data still untouched
    revertSetupChange(out.undoToken, 'undo', db())
    expect(allTables('setup')).toEqual(setupBefore)
    expect(allTables('data')).toEqual(dataBefore)
  })

  it('a pairing that is no longer free is not used, and says so', () => {
    oldWorkspace()
    renameTheOldWay()
    const notice = col('Notice sent')!.id
    // "Notice sent" matches the file's own column by name, so it can't also be "Paid through"
    const out = applyStarterUpdate(loadStarter(V2), { take: [], pairs: { [PAIR]: notice } })
    expect(out.warnings).toEqual(expect.arrayContaining(['"Paid through" wasn\'t paired: what it was paired with isn\'t free any more.']))
    expect(col('Notice sent')?.id).toBe(notice)
  })
})

describe('a renamed list', () => {
  it('is offered for pairing with the list most of whose columns match, and once paired keeps its name while its columns match by theirs', () => {
    applyStarter({ filePath: join(DIR, 'puppet-workshop-v1.pulse') }, { lists: ['puppets', 'puppeteers'], applyWords: false, applyFeatures: true, sampleData: false })
    db().exec('DELETE FROM template_items; DELETE FROM template_sources;')
    const performers = (db().prepare("SELECT id FROM grids WHERE name = 'Puppeteers'").get() as { id: number }).id
    db().prepare("UPDATE grids SET name = 'Performers' WHERE id = ?").run(performers)
    const v2 = loadStarter({ filePath: join(DIR, 'puppet-workshop-v2.pulse') })
    const plan = planStarterUpdate(v2)
    expect(item(plan, 'list:puppeteers')?.action).toBe('add')
    const choice = plan.pairs.find(p => p.item === 'list:puppeteers')!
    expect(choice.candidates.map(c => c.name)).toContain('Performers')
    expect(choice.suggested).toMatchObject({ id: performers, why: [expect.stringMatching(/of its \d+ columns have the same names/)] })

    const paired = planStarterUpdate(v2, undefined, { 'list:puppeteers': performers })
    expect(item(paired, 'list:puppeteers')).toBeUndefined()
    expect(paired.groups.find(g => g.listKey === 'puppeteers')?.listName).toBe('Performers')
    const data = allTables('data')
    applyStarterUpdate(v2, { take: [], pairs: { 'list:puppeteers': performers } })
    expect(allTables('data')).toEqual(data)
    expect(db().prepare("SELECT COUNT(*) AS n FROM grids WHERE name IN ('Puppeteers', 'Performers')").get()).toEqual({ n: 1 })
    expect(db().prepare("SELECT item_id FROM template_items WHERE kind = 'list' AND item_key = 'puppeteers'").get()).toEqual({ item_id: performers })
  })
})
