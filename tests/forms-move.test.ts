/** Forms: saving a form that adds a record also moves a linked record along its board (app features 2026-11, feature 2). */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_k: string, sql: string) => t.db.prepare(sql),
  upsertCell: (rowId: number, columnId: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value`).run(rowId, columnId, value),
  registerCloseHook: () => {},
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
const rematerialize = vi.hoisted(() => vi.fn())
vi.mock('../src/main/appointments', async (actual) => ({ ...await actual<typeof import('../src/main/appointments')>(), rematerializeForRecord: rematerialize }))

import { saveForm, listForms, getForm, submitForm, undoFormSubmit, redoFormSubmit, deleteForm, FormError } from '../src/main/forms'
import { saveLinkType } from '../src/main/links'
import { saveStageConfig, moveStage, undoStageMove } from '../src/main/stages'
import { deleteKeepingCopy, restoreLibraryItem } from '../src/main/library-restore'
import { movePhrase, formInputSchema, type FormChange, type FormMove } from '../src/shared/forms'

let pay: { gridId: number; rowIds: number[]; columnIds: number[] }
let unit: { gridId: number; rowIds: number[]; columnIds: number[] }
let entry: number, amount: number
let unitName: number, stage: number, rentedOn: number
let unitLink: number, checklist: number

const cell = (rowId: number, col: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, col) as { value: string | null } | undefined)?.value ?? null
const setCell = (rowId: number, col: number, v: string) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, col, v)
const count = (sql: string, ...args: unknown[]) => (t.db.prepare(sql).get(...args) as { n: number }).n
/** Everything a stage move leaves on a record: its stage, date, notes, checklist items and stage history */
const footprint = (rowId: number) => ({
  stage: cell(rowId, stage),
  rentedOn: cell(rowId, rentedOn),
  notes: (t.db.prepare('SELECT content FROM case_log WHERE row_id = ? AND voided_at IS NULL ORDER BY id').all(rowId) as Array<{ content: string }>).map(n => n.content),
  checklist: count('SELECT COUNT(*) AS n FROM checklist_items WHERE row_id = ?', rowId),
  history: count('SELECT COUNT(*) AS n FROM cell_history WHERE row_id = ?', rowId),
})

function payForm(move?: FormMove | null) {
  return saveForm({ grid_id: pay.gridId, name: 'Take a payment', fields: [{ kind: 'column', columnId: entry }, { kind: 'column', columnId: unitLink }, { kind: 'column', columnId: amount }], move })
}

beforeEach(() => {
  t = createTestDb()
  rematerialize.mockClear()
  pay = seedGrid(t.db, { name: 'Payments', rowCount: 0, columnCount: 2, columnTypes: ['text', 'currency'] })
  unit = seedGrid(t.db, { name: 'Units', rowCount: 3, columnCount: 3, columnTypes: ['text', 'status', 'date'] })
  ;[entry, amount] = pay.columnIds as [number, number]
  ;[unitName, stage, rentedOn] = unit.columnIds as [number, number, number]
  t.db.prepare("UPDATE columns SET name = 'Status', config = ? WHERE id = ?")
    .run(JSON.stringify({ options: [{ label: 'Free', color: '#64748b' }, { label: 'Held', color: '#64748b' }, { label: 'Rented', color: '#64748b' }] }), stage)
  t.db.prepare("UPDATE columns SET name = 'Rented on' WHERE id = ?").run(rentedOn)
  checklist = Number(t.db.prepare("INSERT INTO checklist_templates (name, items) VALUES ('Move-in', ?)").run(JSON.stringify(['Hand over keys', 'Take photos'])).lastInsertRowid)
  saveStageConfig(stage, { options: [{ value: 'Free' }, { value: 'Held' }, { value: 'Rented', onEnter: { stampColumnId: rentedOn, checklistTemplateId: checklist } }] })
  const lt = saveLinkType({ from_grid_id: pay.gridId, to_grid_id: unit.gridId, label_forward: 'Unit', label_backward: 'Payments', cardinality: 'many_to_one' })
  unitLink = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Unit', 'link', 9, ?)")
    .run(pay.gridId, JSON.stringify({ link_type_id: lt.id, direction: 'forward' })).lastInsertRowid)
  for (const id of unit.rowIds) setCell(id, stage, 'Free')
  void unitName
})
afterEach(() => cleanupTestDb(t))

describe('a form that also moves a linked record along its board', () => {
  it('is saved, read back with the stage as the board names it, and cleared', () => {
    const f = payForm({ linkColumnId: unitLink, stage: 'rented', onlyFrom: ['free', 'Held', 'FREE'] })
    expect(f.moves?.[0]).toEqual({ linkColumnId: unitLink, stage: 'Rented', onlyFrom: ['Free', 'Held'] })
    expect(listForms(pay.gridId)[0]!.moves?.[0]).toEqual(f.moves?.[0])
    const cleared = saveForm({ id: f.id, grid_id: pay.gridId, name: 'Take a payment', fields: f.fields, move: null })
    expect(cleared.moves?.[0]).toBeUndefined()
    expect(count("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'form_move:%'")).toBe(0)
  })

  it('moves the linked record exactly as a move on the board does: date, checklist, notes and stage history', () => {
    const [u1, u2] = unit.rowIds as [number, number, number]
    // The same move made on the board, on another record, for comparison
    moveStage(u2, stage, 'Rented')
    const f = payForm({ linkColumnId: unitLink, stage: 'Rented' })
    const change = submitForm(f.id, null, { [entry]: 'May', [unitLink]: [u1], [amount]: '90' })
    expect(change.moved).toHaveLength(1)
    expect(change.moved![0]).toMatchObject({ rowId: u1, columnId: stage, stage: 'Rented', result: { previous: 'Free', changed: true } })
    expect(footprint(u1)).toEqual(footprint(u2))
    expect(footprint(u1)).toMatchObject({ stage: 'Rented', checklist: 2, notes: ['Status changed to "Rented"'] })
    expect(cell(u1, rentedOn)).not.toBeNull()
    // A filled-in date can end repeating appointments, as after a date edit
    expect(rematerialize).toHaveBeenCalledWith(u1)
  })

  it('undo takes the move and everything it caused back, redo moves it again, and undo again takes that back', () => {
    const u = unit.rowIds[0]!
    const before = footprint(u)
    const f = payForm({ linkColumnId: unitLink, stage: 'Rented' })
    const change = submitForm(f.id, null, { [entry]: 'May', [unitLink]: [u] })
    const after = footprint(u)
    expect(after.stage).toBe('Rented')

    undoFormSubmit(change)
    expect(footprint(u)).toEqual(before)

    const redo = structuredClone(change)
    expect(redoFormSubmit(redo)).toBe(true)
    expect(footprint(u)).toEqual(after)
    // The redone move has its own notes and items; the next undo takes those away
    expect(redo.moved![0]!.result.sysLogIds).not.toEqual(change.moved![0]!.result.sysLogIds)
    undoFormSubmit(redo)
    expect(footprint(u)).toEqual(before)
  })

  it('does nothing, and records nothing, when the record is already in that stage or not in an "only when" stage', () => {
    const [u1, u2, u3] = unit.rowIds as [number, number, number]
    setCell(u1, stage, 'Rented')
    t.db.prepare('DELETE FROM cells WHERE row_id = ? AND column_id = ?').run(u3, stage)
    const f = payForm({ linkColumnId: unitLink, stage: 'Rented', onlyFrom: ['Held'] })
    const before = [footprint(u1), footprint(u2), footprint(u3)]
    for (const u of [u1, u2, u3]) expect(submitForm(f.id, null, { [entry]: 'x', [unitLink]: [u] }).moved).toBeUndefined()
    expect([footprint(u1), footprint(u2), footprint(u3)]).toEqual(before)
    setCell(u2, stage, 'Held')
    expect(submitForm(f.id, null, { [entry]: 'x', [unitLink]: [u2] }).moved).toHaveLength(1)
    expect(cell(u2, stage)).toBe('Rented')
  })

  it('never moves on an edit of a saved record through the form', () => {
    const [u1, u2] = unit.rowIds as [number, number, number]
    const f = payForm({ linkColumnId: unitLink, stage: 'Held' })
    const first = submitForm(f.id, null, { [entry]: 'x' })
    expect(first.moved).toBeUndefined()
    const edit = submitForm(f.id, first.rowId, { [entry]: 'x', [unitLink]: [u1], [amount]: '5' })
    expect(edit.moved).toBeUndefined()
    expect(cell(u1, stage)).toBe('Free')
    void u2
  })

  it('skips a linked record in the Trash', () => {
    const u = unit.rowIds[0]!
    const f = payForm({ linkColumnId: unitLink, stage: 'Rented' })
    const change = submitForm(f.id, null, { [entry]: 'x', [unitLink]: [u] })
    undoFormSubmit(change)
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(u)
    expect(redoFormSubmit(change)).toBe(true)
    expect(cell(u, stage)).toBe('Free')
  })

  it('reaches the record a form started from another record\'s page links back to', () => {
    const u = unit.rowIds[1]!
    const lt = (t.db.prepare('SELECT id FROM link_types').get() as { id: number }).id
    const f = saveForm({ grid_id: pay.gridId, name: 'Pay', fields: [{ kind: 'column', columnId: entry }], move: { linkColumnId: unitLink, stage: 'Held' } })
    submitForm(f.id, null, { [entry]: 'x' }, {}, { typeId: lt, direction: 'backward', rowId: u })
    expect(cell(u, stage)).toBe('Held')
  })

  it('refuses, in plain words, a move that can\'t work', () => {
    expect(() => payForm({ linkColumnId: amount, stage: 'Rented' })).toThrow(/link it uses isn't on this/)
    expect(() => payForm({ linkColumnId: unitLink, stage: 'Gone' })).toThrow(/"Gone" isn't one of the stages of "Status"/)
    expect(() => payForm({ linkColumnId: unitLink, stage: 'Rented', onlyFrom: ['Lost'] })).toThrow(FormError)
    saveStageConfig(stage, null)
    expect(() => payForm({ linkColumnId: unitLink, stage: 'Rented' })).toThrow(/has no stages/)
    expect(formInputSchema.safeParse({ grid_id: 1, name: 'x', fields: [{ kind: 'note', label: 'q' }], move: { linkColumnId: 1, stage: '' } }).success).toBe(false)
  })

  it('ignores a stored move whose stage, stage column or link is gone, and never throws', () => {
    const u = unit.rowIds[0]!
    const f = payForm({ linkColumnId: unitLink, stage: 'Rented', onlyFrom: ['Free', 'Held'] })
    // A stage it comes from is renamed: the other still counts
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ options: [{ label: 'Free', color: '#64748b' }, { label: 'Rented', color: '#64748b' }] }), stage)
    saveStageConfig(stage, { options: [{ value: 'Free' }, { value: 'Rented' }] })
    expect(getForm(f.id)!.moves?.[0]).toEqual({ linkColumnId: unitLink, stage: 'Rented', onlyFrom: ['Free'] })
    // None of the stages it comes from is left: it could never move, so it's left off
    t.db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ linkColumnId: unitLink, stage: 'Rented', onlyFrom: ['Held'] }), `form_move:${f.id}`)
    expect(getForm(f.id)!.moves?.[0]).toBeUndefined()
    // The stage it moves to is gone
    t.db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ linkColumnId: unitLink, stage: 'Leased' }), `form_move:${f.id}`)
    expect(getForm(f.id)!.moves?.[0]).toBeUndefined()
    expect(submitForm(f.id, null, { [entry]: 'x', [unitLink]: [u] }).moved).toBeUndefined()
    // Not readable at all
    t.db.prepare("UPDATE settings SET value = '{nope' WHERE key = ?").run(`form_move:${f.id}`)
    expect(getForm(f.id)!.moves?.[0]).toBeUndefined()
    // The list stops having a stage
    t.db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ linkColumnId: unitLink, stage: 'Rented' }), `form_move:${f.id}`)
    saveStageConfig(stage, null)
    expect(getForm(f.id)!.moves?.[0]).toBeUndefined()
    expect(() => submitForm(f.id, null, { [entry]: 'x', [unitLink]: [u] })).not.toThrow()
    // The link column is deleted
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(unitLink)
    expect(getForm(f.id)!.moves?.[0]).toBeUndefined()
  })

  it('undo skips a move whose record was deleted for good, and an older change with no moves still undoes', () => {
    const u = unit.rowIds[0]!
    const f = payForm({ linkColumnId: unitLink, stage: 'Rented' })
    const change = submitForm(f.id, null, { [entry]: 'x', [unitLink]: [u] })
    t.db.prepare('DELETE FROM rows WHERE id = ?').run(u)
    expect(() => undoFormSubmit(change)).not.toThrow()
    const { moved: _m, ...old } = submitForm(f.id, null, { [entry]: 'y' })
    expect(() => undoFormSubmit(old as FormChange)).not.toThrow()
    expect(() => undoFormSubmit({ ...change, moved: [{ rowId: 'x' }] } as unknown as FormChange)).not.toThrow()
  })

  it('goes with the form when it is deleted, and comes back with Undo', () => {
    const f = payForm({ linkColumnId: unitLink, stage: 'Held' })
    const token = deleteKeepingCopy('form', f.id, () => deleteForm(f.id))
    expect(count("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'form_move:%'")).toBe(0)
    restoreLibraryItem(token!)
    expect(getForm(f.id)!.moves?.[0]).toEqual({ linkColumnId: unitLink, stage: 'Held' })
  })

  it('is said in words', () => {
    expect(movePhrase({ stage: 'Rented' }, 'unit')).toBe('Also moves the linked unit to Rented')
    expect(movePhrase({ stage: 'Rented', onlyFrom: ['Free'] }, 'unit')).toBe('Also moves the linked unit to Rented when it is now in Free')
    expect(movePhrase({ stage: 'Done', onlyFrom: ['A', 'B', 'C'] }, 'job')).toBe('Also moves the linked job to Done when it is now in A, B or C')
  })

  it('the board\'s undo and the form\'s undo leave the same record behind', () => {
    const [u1, u2] = unit.rowIds as [number, number, number]
    const board = moveStage(u2, stage, 'Rented')
    undoStageMove(u2, stage, board)
    const change = submitForm(payForm({ linkColumnId: unitLink, stage: 'Rented' }).id, null, { [entry]: 'x', [unitLink]: [u1] })
    undoFormSubmit(change)
    expect(footprint(u1)).toEqual(footprint(u2))
  })
})
