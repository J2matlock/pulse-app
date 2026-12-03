/**
 * Updating a setup from a newer template file (6c) when the file has summary
 * and calculated columns: they are remembered with how they're worked out,
 * a newer version that adds or changes one updates it like any other column
 * setting, one the customer changed is kept (with the switch to take the
 * template's), an equivalent formula written differently is no change, and
 * "Save my setup" writes them back by name.
 *
 * Files are made here from tests/fixtures/templates/members-and-charges.pulse.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql), registerCloseHook: () => {} }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter, exportWorkspaceStarter, loadStarter } from '../src/main/starters'
import { planStarterUpdate, applyStarterUpdate } from '../src/main/starter-update'
import { revertSetupChange } from '../src/main/setup-change'
import { updateOffer } from '../src/main/template-items'
import { buildGridQuery } from '../src/main/database'
import { gridWorkedOut } from '../src/main/worked-out'
import type { UpdatePlan } from '../src/shared/starters/update'
import type { Column, GridRow } from '../src/shared/types'

type FileColumn = { name: string; column_type: string; position: number; config?: string }
type File = { id: string; version?: number; changes?: unknown[]; lists: Array<{ key: string; columns: FileColumn[] }> } & Record<string, unknown>

const BASE = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'templates', 'members-and-charges.pulse'), 'utf8')) as File
const BILL = '(This reading - Last reading) × Rate'
const formula = (text: string, result = 'currency', decimals = 2) => JSON.stringify({ formula: { text, result, decimals } })
const UNPAID = JSON.stringify({ summary: { link: 'Charges', show: 'total', column: 'Amount', where: { column: 'Paid', op: 'is_not', values: ['true'] } } })

/** The fixture as version n, with these columns added to Members (or replacing one of the same name) */
function version(n: number, members: FileColumn[]): File {
  const f = structuredClone(BASE)
  f.id = 'members-and-charges'
  f.version = n
  f.changes = n > 1 ? [{ version: n, notes: ['Worked-out columns'] }] : []
  const list = f.lists.find(l => l.key === 'members')!
  for (const c of members) {
    const at = list.columns.findIndex(x => x.name === c.name)
    if (at >= 0) list.columns[at] = c
    else list.columns.push(c)
  }
  return f
}
const V1 = () => version(1, [{ name: 'Bill', column_type: 'formula', position: 4, config: formula(BILL) }])
const V2 = () => version(2, [
  { name: 'Bill', column_type: 'formula', position: 4, config: formula(`${BILL} + 5`) },
  { name: 'Unpaid', column_type: 'summary', position: 5, config: UNPAID },
  { name: 'Owed', column_type: 'formula', position: 6, config: formula('Bill + Unpaid') },
])

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-update-worked-out-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const db = () => testDb.db
const save = (f: File) => { const p = join(dir, `v-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(f)); return { filePath: p } }
const apply = (f: File) => applyStarter(save(f), { lists: ['members', 'charges'], applyWords: false, applyFeatures: false, sampleData: true })
const members = () => (db().prepare("SELECT id FROM grids WHERE name = 'Members' AND is_active = 1").get() as { id: number }).id
const colOf = (name: string) => db().prepare('SELECT * FROM columns WHERE grid_id = ? AND name = ?').get(members(), name) as Column | undefined
const actionOf = (plan: UpdatePlan, id: string) => plan.groups.flatMap(g => g.items).find(i => i.id === id)
/** Ann's values, worked out the way the list shows them */
function ann(): Record<string, string | null> {
  const gridId = members()
  const cols = db().prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = db().prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(db(), cols, gridId))).all(gridId) as GridRow[]
  const name = cols.find(c => c.is_name_column)!
  const r = rows.find(x => x[`col_${name.id}`] === 'Ann Example')!
  return Object.fromEntries(cols.map(c => [c.name, (r[`col_${c.id}`] as string | null) ?? null]))
}

describe('a template update with summary and calculated columns', () => {
  it('remembers them with how they are worked out, adds new ones and changes a changed one', () => {
    expect(apply(V1()).warnings).toEqual([])
    expect(ann()).toMatchObject({ Bill: '37.50' })
    const fp = db().prepare("SELECT fingerprint, file_fingerprint FROM template_items WHERE kind = 'column' AND item_key = 'members/bill'").get() as { fingerprint: string; file_fingerprint: string }
    // What's here is what the file said
    expect(fp.fingerprint).toBe(fp.file_fingerprint)

    const v2 = loadStarter(save(V2()))
    expect(updateOffer(db(), v2).kind).toBe('update')
    const plan = planStarterUpdate(v2)
    expect(actionOf(plan, 'column:members/bill')).toMatchObject({ action: 'change', detail: 'Gets a different way of working it out.' })
    expect(actionOf(plan, 'column:members/unpaid')?.action).toBe('add')
    expect(actionOf(plan, 'column:members/owed')?.action).toBe('add')

    const before = ann()
    const res = applyStarterUpdate(v2, { take: [] })
    expect(res.warnings).toEqual([])
    // 1250 - 1000 = 250 × 0.15 = 37.50, + 5; the Locker (40) is unpaid, the Towels paid
    expect(ann()).toMatchObject({ Bill: '42.50', Unpaid: '40.00', Owed: '82.50' })
    expect(JSON.parse(colOf('Unpaid')!.config!)).toMatchObject({ summary: { show: 'total', money: true } })
    // Done once: the same file again has nothing to do
    expect(planStarterUpdate(v2).nothingToDo).toBe(true)

    // Undo puts the setup back exactly
    revertSetupChange(res.undoToken, 'undo', db())
    expect(colOf('Unpaid')).toBeUndefined()
    expect(ann()).toEqual(before)
  })

  it('a calculation written another way that works out the same is not a change', () => {
    apply(V1())
    const same = version(2, [{ name: 'Bill', column_type: 'formula', position: 4, config: formula('([This reading] - [last reading]) * [Rate]') }])
    const plan = planStarterUpdate(loadStarter(save(same)))
    expect(actionOf(plan, 'column:members/bill')).toBeUndefined()
    expect(plan.nothingToDo).toBe(true)
  })

  it('keeps a calculation the customer changed, and takes the template\'s when asked', () => {
    apply(V1())
    const bill = colOf('Bill')!
    const reading = colOf('This reading')!.id, rate = colOf('Rate')!.id
    db().prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ formula: { expr: `[#${reading}] * [#${rate}]`, result: 'currency', decimals: 2 } }), bill.id)
    expect(ann().Bill).toBe('187.50')
    const v2 = loadStarter(save(V2()))
    const kept = actionOf(planStarterUpdate(v2), 'column:members/bill')!
    expect(kept).toMatchObject({ action: 'kept', canTake: true })
    expect(kept.detail).toMatch(/different way of working it out/)
    applyStarterUpdate(v2, { take: [] })
    expect(ann()).toMatchObject({ Bill: '187.50', Owed: '227.50' })
  })

  it('takes the template\'s when asked; one that can\'t be matched here keeps what it had, and says so', () => {
    apply(V1())
    const reading = colOf('This reading')!.id, rate = colOf('Rate')!.id
    db().prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ formula: { expr: `[#${reading}] * [#${rate}]`, result: 'currency', decimals: 2 } }), colOf('Bill')!.id)
    const v2 = loadStarter(save(V2()))
    applyStarterUpdate(v2, { take: ['column:members/bill'] })
    expect(ann().Bill).toBe('42.50')

    // A newer version again, and the customer has renamed Rate here: remembered, so the new Bill still finds it (6c-2)
    const v3 = version(3, [{ name: 'Bill', column_type: 'formula', position: 4, config: formula(`${BILL} + 6`) }])
    db().prepare("UPDATE columns SET name = 'Tariff' WHERE id = ?").run(rate)
    expect(applyStarterUpdate(loadStarter(save(v3)), { take: ['column:members/bill'] }).warnings).toEqual([])
    expect(ann().Bill).toBe('43.50')
    expect(colOf('Tariff')!.id).toBe(rate)
    expect(JSON.parse(colOf('Bill')!.config!).formula.expr).toContain(`[#${rate}]`)

    // Once the customer has removed Tariff, the next Bill can't be matched: it keeps what it had, and says so
    const before = JSON.parse(colOf('Bill')!.config!) as unknown
    db().prepare('DELETE FROM cells WHERE column_id = ?').run(rate)
    db().prepare('DELETE FROM columns WHERE id = ?').run(rate)
    const v4 = version(4, [{ name: 'Bill', column_type: 'formula', position: 4, config: formula(`${BILL} + 7`) }])
    const res = applyStarterUpdate(loadStarter(save(v4)), { take: ['column:members/bill'] })
    expect(res.warnings).toEqual(['“Bill” in Members is still worked out the way it was: the template\'s new way uses something this list doesn\'t have.'])
    expect(JSON.parse(colOf('Bill')!.config!)).toEqual(before)
  })

  it('"Save my setup as a template file" writes the updated columns by name', () => {
    apply(V1())
    applyStarterUpdate(loadStarter(save(V2())), { take: [] })
    const saved = exportWorkspaceStarter()
    const cols = saved.lists!.find(l => l.name === 'Members')!.columns
    const cfg = (n: string) => JSON.parse(cols.find(c => c.name === n)!.config!) as Record<string, unknown>
    expect(cfg('Unpaid').summary).toEqual({ link: 'Charges', show: 'total', column: 'Amount', where: { column: 'Paid', op: 'is_not', values: ['true'] } })
    expect(cfg('Owed').formula).toEqual({ text: '[Bill] + [Unpaid]', result: 'currency', decimals: 2 })
    expect((cfg('Bill').formula as { text: string }).text).toBe('([This reading] - [Last reading]) * [Rate] + 5')
  })
})
