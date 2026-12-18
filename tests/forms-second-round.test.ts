/**
 * Forms, second round (tests/fixtures/templates/forms-second-round.pulse): a move of the form's own
 * record and on an existing record, a move or "also" that depends on an answer, add on to this
 * record, one answer to several places, a starting value from the linked record (a calculated
 * column), a fixed or limited dropdown answer, and emptying columns on the linked record. Each is
 * read from the file by name, kept by ids, undone and redone, ignored when what it points at is
 * gone, written back out by name and compared by a template update.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'fs'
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

import { parseStarter } from '../src/shared/starters/schema'
import { listForms, getForm, saveForm, submitForm, undoFormSubmit, redoFormSubmit, formStartValues, FormError } from '../src/main/forms'
import { applyStarter, exportWorkspaceStarter } from '../src/main/starters'
import { alsoList, type Form, type FormChange } from '../src/shared/forms'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'forms-second-round.pulse')
const file = () => JSON.parse(readFileSync(FIXTURE, 'utf8'))
const opts = { lists: ['bikes', 'riders', 'trips'], applyWords: false, applyFeatures: false, sampleData: true }

let dir: string
let bikes: number, trips: number
let blue: number, red: number
beforeEach(() => {
  testDb = createTestDb()
  dir = mkdtempSync(join(tmpdir(), 'pulse-forms-2-'))
  const res = applyStarter({ filePath: write(file()) }, opts)
  expect(res.warnings).toEqual([])
  bikes = res.gridIds.bikes!
  trips = res.gridIds.trips!
  ;[blue, red] = (testDb.db.prepare('SELECT id FROM rows WHERE grid_id = ? ORDER BY id').all(bikes) as Array<{ id: number }>).map(r => r.id) as [number, number]
})
afterEach(() => { cleanupTestDb(testDb); rmSync(dir, { recursive: true, force: true }) })

const write = (data: unknown) => { const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(data)); return p }
const col = (grid: number, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
const cell = (rowId: number, grid: number, name: string) => (testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, col(grid, name)) as { value: string | null } | undefined)?.value ?? null
const setCell = (rowId: number, grid: number, name: string, v: string | null) => testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, col(grid, name), v)
const form = (grid: number, name: string): Form => listForms(grid).find(f => f.name === name)!
const riderLinks = (bikeId: number) => (testDb.db.prepare('SELECT COUNT(*) AS n FROM record_links WHERE from_row_id = ?').get(bikeId) as { n: number }).n
const answers = (grid: number, a: Record<string, string | number[]>) => Object.fromEntries(Object.entries(a).map(([k, v]) => [String(col(grid, k)), v]))

describe('require the full amount when adding', () => {
  function payment(ask = true) {
    const linkColumnId = col(trips, 'Bike')
    const columnId = col(bikes, 'Deposit')
    const typeId = (testDb.db.prepare('SELECT id FROM link_types WHERE from_grid_id = ? AND to_grid_id = ?').get(trips, bikes) as { id: number }).id
    const back = { typeId, direction: 'backward' as const, rowId: blue }
    const amount = col(trips, 'Amount')
    const { id } = saveForm({
      grid_id: trips, name: 'Refund deposit',
      fields: [
        ...(ask ? [{ kind: 'column' as const, columnId: linkColumnId }] : []),
        { kind: 'column', columnId: amount, start: { linkColumnId, columnId, fullAmount: true }, also: { linkColumnId, columnId, how: 'subtract' } },
      ],
      move: { linkColumnId, stage: 'Docked' },
      clear: { linkColumnId, columnIds: [col(bikes, 'Checked out on')] },
    })
    setCell(blue, bikes, 'Deposit', '$1,115.50')
    return { id, linkColumnId, amount, columnId, back }
  }

  it('checks the current amount exactly before adding, carrying, clearing or moving, and leaves edits alone', () => {
    const { id, linkColumnId, amount, back } = payment()
    const picked = { [linkColumnId]: [blue] }
    expect(formStartValues(id, null, picked, null)).toEqual({ [amount]: '1115.5' })
    const before = testDb.db.prepare('SELECT COUNT(*) AS n FROM rows').get()
    expect(() => submitForm(id, null, picked)).toThrow(FormError)
    for (const v of [null, '', '0', '-1', '1', '1115.49', '1115.51', '1115.5000001', '1,11,5.50', '1115.5\0', 'no']) {
      expect(() => submitForm(id, null, { ...picked, [amount]: v })).toThrow(FormError)
    }
    for (const ids of [[], [blue, red], [blue, blue], [blue, 99999]]) {
      expect(() => submitForm(id, null, { [linkColumnId]: ids, [amount]: '1115.5' })).toThrow(FormError)
    }
    expect(() => submitForm(id, null, { ...picked, [amount]: '1115.5' }, {}, { ...back, rowId: red })).toThrow(FormError)
    setCell(blue, bikes, 'Deposit', '1115.51')
    expect(() => submitForm(id, null, { ...picked, [amount]: '1115.5' })).toThrow(/full amount/)
    expect(testDb.db.prepare('SELECT COUNT(*) AS n FROM rows').get()).toEqual(before)
    const state = () => ['Deposit', 'Checked out on', 'Status'].map(n => cell(blue, bikes, n))
    expect(state()).toEqual(['1115.51', '2026-11-20', 'Out'])
    const change = submitForm(id, null, { ...picked, [amount]: '$1,115.51' })
    expect(state()).toEqual(['0', null, 'Docked'])
    undoFormSubmit(change)
    expect(state()).toEqual(['1115.51', '2026-11-20', 'Out'])
    expect(redoFormSubmit(change)).toBe(true)
    expect(state()).toEqual(['0', null, 'Docked'])
    submitForm(id, change.rowId, { [amount]: '1000' })
    expect(cell(change.rowId, trips, 'Amount')).toBe('1000')
  })

  it('checks the actual link back when the link is not asked, even with an extra answer', () => {
    const { id, amount, back, linkColumnId } = payment(false)
    expect(formStartValues(id, null, {}, back)).toEqual({ [amount]: '1115.5' })
    expect(() => submitForm(id, null, { [linkColumnId]: [blue], [amount]: '1115.5' }, {}, { ...back, rowId: red })).toThrow(FormError)
    submitForm(id, null, { [amount]: '1115.5' }, {}, back)
    expect(cell(blue, bikes, 'Deposit')).toBe('0')
  })

  it('cannot use a missing, invalid or nonpositive source', () => {
    const { id, amount, linkColumnId } = payment()
    for (const bad of [null, '', '0', '-1', '1,1', 'NaN', '0.001', '99999999999999999']) {
      setCell(blue, bikes, 'Deposit', bad)
      expect(formStartValues(id, null, { [linkColumnId]: [blue] }, null)).toEqual({})
      expect(() => submitForm(id, null, { [linkColumnId]: [blue], [amount]: '1' })).toThrow(FormError)
    }
  })

  it.each(['question', 'link', 'source'])('keeps the check when the %s is gone', which => {
    const { id, linkColumnId, amount, columnId } = payment()
    testDb.db.prepare('DELETE FROM columns WHERE id = ?').run(which === 'question' ? amount : which === 'link' ? linkColumnId : columnId)
    expect(getForm(id)?.fullAmountProblem).toBeTruthy()
    expect(() => submitForm(id, null, { [linkColumnId]: [blue], [amount]: '1115.50' })).toThrow(/full amount/)
    expect(cell(blue, bikes, 'Checked out on')).toBe('2026-11-20')
    const leftOut: string[] = []
    expect(JSON.stringify(exportWorkspaceStarter(leftOut))).not.toContain('Refund deposit')
    expect(leftOut.join(' ')).toContain('Refund deposit')
  })

  it('keeps the check in a shared setup and detects a change to the setting alone', async () => {
    const { planStarterUpdate, applyStarterUpdate } = await import('../src/main/starter-update')
    const d = file()
    d.version = 1
    const start = { link: 'Bike', column: 'Hourly rate', fullAmount: true }
    d.lists[2].forms[0].fields[3].start = start
    cleanupTestDb(testDb)
    testDb = createTestDb()
    const res = applyStarter({ filePath: write(d) }, opts)
    expect(res.warnings).toEqual([])
    const read = () => form(res.gridIds.trips!, 'Return a bike').fields[3]
    expect(read()).toMatchObject({ start: { fullAmount: true } })
    const out = parseStarter(exportWorkspaceStarter())
    expect(out.ok && out.starter.lists?.find(l => l.name === 'Trips')?.forms?.[0]?.fields[3]).toMatchObject({ start })
    d.version = 2
    expect(planStarterUpdate(d).nothingToDo).toBe(true)
    delete d.lists[2].forms[0].fields[3].start.fullAmount
    expect(planStarterUpdate(d).groups.flatMap(g => g.items).filter(i => i.kind === 'form').map(i => i.action)).toEqual(['change'])
    d.lists[2].forms[0].fields[3].start = { link: 'Bike', column: 'Odometer', fullAmount: true }
    expect(applyStarterUpdate(d, { take: [] }).warnings.join(' ')).toMatch(/skipped the form/)
    expect(read()).toMatchObject({ start: { fullAmount: true } })
  })
})

describe('forms, second round, from a template file', () => {
  it('is read by names and kept by ids', () => {
    const ret = form(trips, 'Return a bike')
    const bikeLink = col(trips, 'Bike')
    expect(ret.moves).toEqual([{ linkColumnId: bikeLink, stage: 'Needs a check', when: { columnId: col(trips, 'Condition'), values: ['Damaged'] } }])
    expect(ret.clears).toEqual([{ linkColumnId: bikeLink, columnIds: [col(bikes, 'Rider'), col(bikes, 'Checked out on')] }])
    const odo = ret.fields.find(f => f.kind === 'column' && f.columnId === col(trips, 'Odometer at return'))!
    expect(alsoList(odo as { also?: never })).toHaveLength(2)
    expect(ret.fields.find(f => f.kind === 'column' && f.columnId === col(trips, 'Kind'))).toMatchObject({ fixed: 'Rental' })
    expect(ret.fields.find(f => f.kind === 'column' && f.columnId === col(trips, 'Rate'))).toMatchObject({ start: { linkColumnId: bikeLink, columnId: col(bikes, 'Rate with tax') } })
    expect(form(bikes, 'Check done').moves).toEqual([{ stage: 'Docked', onlyFrom: ['Needs a check'], on: 'first', when: { columnId: col(bikes, 'Passed'), values: ['true'] } }])
    expect(form(trips, 'Take a payment').fields.find(f => f.kind === 'column' && f.columnId === col(trips, 'Kind'))).toMatchObject({ offer: ['Rental', 'Repair fee'] })
  })

  it('return a bike: fixed answer, one answer to two places, a move only when damaged, the bike emptied; undo and redo put everything back', () => {
    const ret = form(trips, 'Return a bike')
    const before = { odo: cell(blue, bikes, 'Odometer'), last: cell(blue, bikes, 'Odometer at last check'), out: cell(blue, bikes, 'Checked out on'), status: cell(blue, bikes, 'Status') }
    expect(riderLinks(blue)).toBe(1)
    // "Kind" is fixed: what's sent for it is ignored
    let change = submitForm(ret.id, null, answers(trips, { Trip: 'T1', Bike: [blue], Kind: 'Deposit', Condition: 'Good', 'Odometer at return': '150' }))
    expect(cell(change.rowId, trips, 'Kind')).toBe('Rental')
    expect([cell(blue, bikes, 'Odometer'), cell(blue, bikes, 'Odometer at last check')]).toEqual(['150', '150'])
    expect(cell(blue, bikes, 'Status')).toBe('Out') // Good: not moved
    expect(cell(blue, bikes, 'Checked out on')).toBeNull()
    expect(riderLinks(blue)).toBe(0)
    undoFormSubmit(change)
    expect({ odo: cell(blue, bikes, 'Odometer'), last: cell(blue, bikes, 'Odometer at last check'), out: cell(blue, bikes, 'Checked out on'), status: cell(blue, bikes, 'Status') }).toEqual(before)
    expect(riderLinks(blue)).toBe(1)
    expect(redoFormSubmit(change)).toBe(true)
    expect(cell(blue, bikes, 'Checked out on')).toBeNull()
    expect(riderLinks(blue)).toBe(0)
    undoFormSubmit(change)

    // Damaged: the odometer goes to Odometer only, and the bike moves to Needs a check
    change = submitForm(ret.id, null, answers(trips, { Trip: 'T2', Bike: [blue], Condition: 'Damaged', 'Odometer at return': '160' }))
    expect([cell(blue, bikes, 'Odometer'), cell(blue, bikes, 'Odometer at last check')]).toEqual(['160', before.last])
    expect(cell(blue, bikes, 'Status')).toBe('Needs a check')
    undoFormSubmit(change)
    expect(cell(blue, bikes, 'Status')).toBe('Out')
    expect(cell(blue, bikes, 'Odometer')).toBe(before.odo)
  })

  it('an "also" whose condition becomes true on a later save passes the answer on then', () => {
    const ret = form(trips, 'Return a bike')
    const first = submitForm(ret.id, null, answers(trips, { Trip: 'T1', Bike: [blue], Condition: 'Damaged', 'Odometer at return': '170' }))
    expect(cell(blue, bikes, 'Odometer at last check')).toBeNull()
    submitForm(ret.id, first.rowId, answers(trips, { Trip: 'T1', Bike: [blue], Condition: 'Good', 'Odometer at return': '170' }))
    expect(cell(blue, bikes, 'Odometer at last check')).toBe('170')
  })

  it('starts the rate from the bike\'s calculated rate, through the link picked, the record edited or the one started from', () => {
    const ret = form(trips, 'Return a bike')
    const rate = col(trips, 'Rate')
    const bikeLink = col(trips, 'Bike')
    expect(formStartValues(ret.id, null, { [bikeLink]: [blue] }, null)).toEqual({ [rate]: '11' })
    // Red has no hourly rate: nothing to start from; two bikes: no single one
    expect(formStartValues(ret.id, null, { [bikeLink]: [red] }, null)).toEqual({})
    expect(formStartValues(ret.id, null, { [bikeLink]: [blue, red] }, null)).toEqual({})
    const linkType = (testDb.db.prepare('SELECT id FROM link_types WHERE from_grid_id = ? AND to_grid_id = ?').get(trips, bikes) as { id: number }).id
    expect(formStartValues(ret.id, null, {}, { typeId: linkType, direction: 'backward', rowId: blue })).toEqual({ [rate]: '11' })
    const made = submitForm(ret.id, null, answers(trips, { Trip: 'T1', Bike: [blue], Condition: 'Good' }))
    expect(formStartValues(ret.id, made.rowId, {}, null)).toEqual({ [rate]: '11' })
    // A bike in the Trash isn't a starting point
    testDb.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(blue)
    expect(formStartValues(ret.id, null, { [bikeLink]: [blue] }, null)).toEqual({})
  })

  it('offers only some answers: another is refused, one the record already had may stay', () => {
    const pay = form(trips, 'Take a payment')
    expect(() => submitForm(pay.id, null, answers(trips, { Trip: 'P1', Kind: 'Deposit' }))).toThrow(FormError)
    const made = submitForm(pay.id, null, answers(trips, { Trip: 'P1', Kind: 'Repair fee', Bike: [blue], Amount: '20' }))
    expect(cell(blue, bikes, 'Paid so far')).toBe('20')
    setCell(made.rowId, trips, 'Kind', 'Deposit')
    expect(() => submitForm(pay.id, made.rowId, answers(trips, { Trip: 'P1 again', Kind: 'Deposit' }))).not.toThrow()
  })

  it('check done on an existing bike: adds the deposit to its own total once, and moves it only the first time, only when passed', () => {
    const check = form(bikes, 'Check done')
    // Not passed: no move, and the first save is used up
    let change = submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-25', Passed: 'false', Deposit: '50' }))
    expect(cell(red, bikes, 'Status')).toBe('Needs a check')
    expect(cell(red, bikes, 'Paid so far')).toBe('50')
    expect(change.used).toEqual({ formId: check.id })
    // Undo takes the deposit back and forgets the use: saving again counts as the first time
    undoFormSubmit(change)
    expect(cell(red, bikes, 'Paid so far')).toBeNull()
    change = submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-25', Passed: 'true', Deposit: '50' }))
    expect(cell(red, bikes, 'Status')).toBe('Docked')
    expect(cell(red, bikes, 'Paid so far')).toBe('50')
    // A later save: no second move (first time only), and the unchanged deposit isn't added again
    setCell(red, bikes, 'Status', 'Needs a check')
    const again = submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-26', Passed: 'true', Deposit: '50' }))
    expect(cell(red, bikes, 'Status')).toBe('Needs a check')
    expect(cell(red, bikes, 'Paid so far')).toBe('50')
    expect(again.used).toBeUndefined()
    undoFormSubmit(again)
    undoFormSubmit(change)
    expect(cell(red, bikes, 'Status')).toBe('Needs a check')
  })

  it('"every time" moves on each save; "only when the form adds" never moves on an existing record', () => {
    const check = form(bikes, 'Check done')
    const fields = check.fields
    saveForm({ id: check.id, grid_id: bikes, name: check.name, fields, moves: [{ stage: 'Docked', on: 'every' }] })
    setCell(red, bikes, 'Status', 'Out')
    submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-25' }))
    expect(cell(red, bikes, 'Status')).toBe('Docked')
    setCell(red, bikes, 'Status', 'Out')
    submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-26' }))
    expect(cell(red, bikes, 'Status')).toBe('Docked')
    saveForm({ id: check.id, grid_id: bikes, name: check.name, fields, moves: [{ stage: 'Docked' }] })
    setCell(red, bikes, 'Status', 'Out')
    submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-27' }))
    expect(cell(red, bikes, 'Status')).toBe('Out')
  })

  it('leaves off what points at something gone, never an error', () => {
    const ret = form(trips, 'Return a bike')
    const opts = (c: number, o: string[]) => testDb.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ options: o }), c)
    // "Damaged" is no longer a choice: the move that depends on it is left off; "Rental" gone: the fixed answer is left off
    opts(col(trips, 'Condition'), ['Good', 'Scratched'])
    opts(col(trips, 'Kind'), ['Deposit', 'Repair fee'])
    // The linked columns to empty and copy to are deleted
    testDb.db.prepare('DELETE FROM columns WHERE id IN (?, ?)').run(col(bikes, 'Checked out on'), col(bikes, 'Odometer'))
    const read = getForm(ret.id)!
    expect(read.moves).toBeUndefined()
    expect(read.clears).toEqual([{ linkColumnId: col(trips, 'Bike'), columnIds: [col(bikes, 'Rider')] }])
    expect(read.fields.find(f => f.kind === 'column' && f.columnId === col(trips, 'Kind'))).not.toHaveProperty('fixed')
    const odo = read.fields.find(f => f.kind === 'column' && f.columnId === col(trips, 'Odometer at return'))!
    expect(alsoList(odo as { also?: never })).toHaveLength(1)
    expect(() => submitForm(ret.id, null, answers(trips, { Trip: 'T', Bike: [blue], Condition: 'Good', 'Odometer at return': '10' }))).not.toThrow()
    // The question a condition is on taken off the form: the "also" with that condition goes too
    const noCondition = read.fields.filter(f => !(f.kind === 'column' && f.columnId === col(trips, 'Condition')))
    expect(() => saveForm({ id: ret.id, grid_id: trips, name: ret.name, fields: noCondition })).toThrow(/isn't on this form/)
  })

  it('refuses a worked-out column as a place an answer goes or a column to empty, with the "worked out by Pulse" reason', () => {
    const pay = form(trips, 'Take a payment')
    const amount = col(trips, 'Amount')
    const fields = pay.fields.map(f => (f.kind === 'column' && f.columnId === amount ? { ...f, also: { linkColumnId: col(trips, 'Bike'), columnId: col(bikes, 'Rate with tax'), how: 'add' as const } } : f))
    expect(() => saveForm({ id: pay.id, grid_id: trips, name: pay.name, fields })).toThrow(/worked out by Pulse/)
    expect(() => saveForm({ id: pay.id, grid_id: trips, name: pay.name, fields: pay.fields, clear: { linkColumnId: col(trips, 'Bike'), columnIds: [col(bikes, 'Rate with tax')] } })).toThrow(/worked out by Pulse/)
  })

  it('is written back out by name, reads back the same, and a newer file that changes one of them is an update', async () => {
    const out = exportWorkspaceStarter()
    const lists = (out as { lists: Array<{ key: string; name: string; forms?: unknown[] }> }).lists
    const byName = (n: string) => lists.find(l => l.name === n)!
    const original = file().lists as Array<{ name: string; forms?: unknown[] }>
    for (const name of ['Bikes', 'Trips']) expect(byName(name).forms).toEqual(original.find(l => l.name === name)!.forms)
    expect(parseStarter(out)).toMatchObject({ ok: true })

    const { planStarterUpdate } = await import('../src/main/starter-update')
    const v = (n: number, change?: (d: ReturnType<typeof file>) => void) => { const d = { ...file(), version: n }; change?.(d); return d }
    cleanupTestDb(testDb); testDb = createTestDb()
    applyStarter({ filePath: write(v(1)) }, opts)
    expect(planStarterUpdate(v(2)).nothingToDo).toBe(true)
    const changes: Array<(d: ReturnType<typeof file>) => void> = [
      d => { d.lists[2].forms[0].move.when.is = ['Good'] },
      d => { d.lists[2].forms[0].clear.columns = ['Rider'] },
      d => { d.lists[2].forms[0].fields[2].fixed = 'Deposit' },
      d => { d.lists[2].forms[0].fields[3].start.column = 'Hourly rate' },
      d => { d.lists[0].forms[0].move.on = 'every' },
    ]
    for (const c of changes) {
      const plan = planStarterUpdate(v(2, c))
      expect(plan.groups.flatMap(g => g.items).filter(i => i.kind === 'form').map(i => i.action)).toEqual(['change'])
    }
  })

  it('is refused by the file format when malformed, and checked by the cross-reference script', () => {
    const bad = (change: (d: ReturnType<typeof file>) => void) => { const d = file(); change(d); return d }
    expect(parseStarter(bad(d => { d.lists[2].forms[0].clear.columns = [] }))).toMatchObject({ ok: false })
    expect(parseStarter(bad(d => { d.lists[2].forms[0].move.on = 'sometimes' }))).toMatchObject({ ok: false })
    expect(parseStarter(bad(d => { d.lists[2].forms[0].fields[5].also = [] }))).toMatchObject({ ok: false })
    const check = (data: unknown) => {
      try { return execFileSync('python3', ['-I', join(__dirname, '..', 'scripts', 'starters', 'check_starter.py'), write(data)], { encoding: 'utf8' }) } catch (err) { return String((err as { stdout?: string }).stdout) }
    }
    expect(check(file())).toMatch(/^no errors/)
    expect(check(bad(d => { d.lists[2].forms[0].clear.columns = ['Rider', 'Rate with tax'] }))).toMatch(/"Rate with tax" is worked out by Pulse/)
    expect(check(bad(d => { d.lists[2].forms[0].move.when.column = 'Amount' }))).toMatch(/"Amount" is not a dropdown, status or checkbox question on this form/)
    expect(check(bad(d => { d.lists[2].forms[0].fields[2].fixed = 'Refund' }))).toMatch(/"Refund" is not a choice of Kind/)
    expect(check(bad(d => { d.lists[2].forms[0].fields[3].start.column = 'Colour' }))).toMatch(/"Colour" is not a column of bikes/)
    expect(check(bad(d => { d.lists[2].forms[0].fields[3].start.fullAmount = true }))).toMatch(/both columns must be currency/)
    expect(parseStarter(bad(d => { d.lists[2].forms[0].fields[3].start.fullAmount = false }))).toMatchObject({ ok: false })
    expect(check(bad(d => { d.lists[0].forms[0].fields[2].also.column = 'Rate with tax' }))).toMatch(/"Rate with tax" is worked out by Pulse/)
  })
})

describe('emptying that depends on an answer, and on this record', () => {
  it('a failed check empties this bike\'s date (only then, only the first time); Undo puts it back and the next save counts as the first again', () => {
    const check = form(bikes, 'Check done')
    const passed = col(bikes, 'Passed')
    saveForm({ id: check.id, grid_id: bikes, name: check.name, fields: check.fields, moves: check.moves,
      clears: [{ columnIds: [col(bikes, 'Checked out on')], on: 'first', when: { columnId: passed, values: ['false'] } }] })
    expect(getForm(check.id)!.clears).toEqual([{ columnIds: [col(bikes, 'Checked out on')], on: 'first', when: { columnId: passed, values: ['false'] } }])
    setCell(red, bikes, 'Checked out on', '2026-11-20')
    // Passed: nothing emptied, though the first save is used up
    const ok = submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-25', Passed: 'true' }))
    expect(cell(red, bikes, 'Checked out on')).toBe('2026-11-20')
    undoFormSubmit(ok)
    // Failed: emptied, through the normal edit path (history), in the same step as the rest
    const failed = submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-25', Passed: 'false' }))
    expect(cell(red, bikes, 'Checked out on')).toBeNull()
    expect(failed.carried).toEqual([expect.objectContaining({ rowId: red, columnId: col(bikes, 'Checked out on'), previous: '2026-11-20', next: null })])
    expect(testDb.db.prepare('SELECT COUNT(*) AS n FROM cell_history WHERE row_id = ? AND column_id = ?').get(red, col(bikes, 'Checked out on'))).toEqual({ n: 1 })
    // Only the first time: a later failed save on it leaves a newly entered date alone
    setCell(red, bikes, 'Checked out on', '2026-11-26')
    const later = submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-26', Passed: 'false' }))
    expect(cell(red, bikes, 'Checked out on')).toBe('2026-11-26')
    undoFormSubmit(later)
    setCell(red, bikes, 'Checked out on', null)
    // One Undo puts the emptied date back (and forgets the first use: the next save empties it again)
    undoFormSubmit(failed)
    expect(cell(red, bikes, 'Checked out on')).toBe('2026-11-20')
    submitForm(check.id, red, answers(bikes, { 'Checked on': '2026-11-27', Passed: 'false' }))
    expect(cell(red, bikes, 'Checked out on')).toBeNull()
  })

  it('a linked emptying only for some answers; a column asked on the form can\'t be emptied on this record', () => {
    const ret = form(trips, 'Return a bike')
    const condition = col(trips, 'Condition')
    saveForm({ id: ret.id, grid_id: trips, name: ret.name, fields: ret.fields, moves: ret.moves,
      clears: [{ linkColumnId: col(trips, 'Bike'), columnIds: [col(bikes, 'Checked out on')], when: { columnId: condition, values: ['Good'] } }] })
    setCell(blue, bikes, 'Checked out on', '2026-11-20')
    submitForm(ret.id, null, answers(trips, { Trip: 'T1', Bike: [blue], Condition: 'Damaged' }))
    expect(cell(blue, bikes, 'Checked out on')).toBe('2026-11-20')
    submitForm(ret.id, null, answers(trips, { Trip: 'T2', Bike: [blue], Condition: 'Good' }))
    expect(cell(blue, bikes, 'Checked out on')).toBeNull()
    expect(() => saveForm({ id: ret.id, grid_id: trips, name: ret.name, fields: ret.fields, clears: [{ columnIds: [col(trips, 'Trip')] }] })).toThrow(/asked on this form/)
  })

  it('is written to a file by name, read back the same, and changes the form\'s fingerprint', async () => {
    const check = form(bikes, 'Check done')
    const clears = [{ columnIds: [col(bikes, 'Checked out on')], on: 'first' as const, when: { columnId: col(bikes, 'Passed'), values: ['false'] } }]
    saveForm({ id: check.id, grid_id: bikes, name: check.name, fields: check.fields, moves: check.moves, clears })
    const out = exportWorkspaceStarter() as { lists: Array<{ name: string; forms?: Array<{ name: string; clear?: unknown }> }> }
    const fileForm = out.lists.find(l => l.name === 'Bikes')!.forms!.find(f => f.name === 'Check done')!
    expect(fileForm.clear).toEqual({ columns: ['Checked out on'], on: 'first', when: { column: 'Passed', is: ['not ticked'] } })
    expect(parseStarter(out)).toMatchObject({ ok: true })
    const { dbShape, fingerprint } = await import('../src/main/template-items')
    const withClear = fingerprint(dbShape(testDb.db, 'form', check.id))
    saveForm({ id: check.id, grid_id: bikes, name: check.name, fields: check.fields, moves: check.moves })
    expect(fingerprint(dbShape(testDb.db, 'form', check.id))).not.toBe(withClear)
    // Read back from the file: the same emptying, by ids
    cleanupTestDb(testDb); testDb = createTestDb()
    const keys = (out as unknown as { lists: Array<{ key: string; name: string }> }).lists
    const res = applyStarter({ filePath: write(out) }, { ...opts, lists: keys.map(l => l.key) })
    const back = listForms(res.gridIds[keys.find(l => l.name === 'Bikes')!.key]!).find(f => f.name === 'Check done')!
    expect(back.clears).toHaveLength(1)
    expect(back.clears![0]).toMatchObject({ on: 'first', when: { values: ['false'] } })
  })
})

describe('the fixture with conditional emptying and a second date limit', () => {
  it('applies with no warnings: the summary counts only the policy already started, and a payment in full empties here and on the owner', () => {
    cleanupTestDb(testDb); testDb = createTestDb()
    const res = applyStarter({ filePath: join(__dirname, 'fixtures', 'templates', 'clear-when-and-within.pulse') }, { ...opts, lists: ['owners', 'policies'] })
    expect(res.warnings).toEqual([])
    const owners = res.gridIds.owners!, policies = res.gridIds.policies!
    const ann = (testDb.db.prepare('SELECT id FROM rows WHERE grid_id = ?').get(owners) as { id: number }).id
    const pay = form(policies, 'Take a payment')
    expect(pay.clears).toHaveLength(2)
    setCell(ann, owners, 'Sale date', '2026-12-01')
    const made = submitForm(pay.id, null, answers(policies, { Policy: 'P-3', Owner: [ann], 'Paid in full': 'false' }))
    expect(cell(ann, owners, 'Sale date')).toBe('2026-12-01')
    setCell(made.rowId, policies, 'Note', 'part paid')
    submitForm(pay.id, made.rowId, answers(policies, { 'Paid in full': 'true' }))
    expect(cell(ann, owners, 'Sale date')).toBeNull()
    expect(cell(made.rowId, policies, 'Note')).toBeNull()
    const exam = form(owners, 'Exam result')
    setCell(ann, owners, 'Certified on', '2026-10-01')
    submitForm(exam.id, ann, answers(owners, { Result: 'Failed' }))
    expect(cell(ann, owners, 'Certified on')).toBeNull()
  })
})

describe('a change kept before this round', () => {
  it('undoes with none of the new parts', () => {
    const ret = form(trips, 'Return a bike')
    const change = submitForm(ret.id, null, answers(trips, { Trip: 'T1', Bike: [blue], Condition: 'Good' }))
    const { unlinked: _u, used: _used, ...older } = change
    expect(() => undoFormSubmit(older as FormChange)).not.toThrow()
  })
})
