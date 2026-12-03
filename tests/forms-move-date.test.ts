/**
 * A form's move can fill in its stage's date with one of the form's date
 * answers (the day it happened) instead of today: a haul on Friday logged on
 * Monday keeps Friday. Undo puts the old date back, redo fills in the same
 * answer again; a blank answer, a question gone and a template file that
 * names a column that isn't a date question all fall back to today.
 */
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
vi.mock('../src/main/appointments', async (actual) => ({ ...await actual<typeof import('../src/main/appointments')>(), rematerializeForRecord: vi.fn() }))

import { saveForm, listForms, submitForm, undoFormSubmit, redoFormSubmit, moveProblem } from '../src/main/forms'
import { saveLinkType } from '../src/main/links'
import { saveStageConfig } from '../src/main/stages'
import { applyPortableForms, portableForms } from '../src/main/form-portable'
import { localDateString } from '../src/shared/dates'
import type { FormMove } from '../src/shared/forms'

let jobs: { gridId: number; rowIds: number[]; columnIds: number[] }
let boats: { gridId: number; rowIds: number[]; columnIds: number[] }
let what: number, doneOn: number, notes: number, stage: number, hauledOn: number, link: number

const cell = (rowId: number, col: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, col) as { value: string | null } | undefined)?.value ?? null
const setCell = (rowId: number, col: number, v: string) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, col, v)
const jobForm = (move: FormMove) => saveForm({ grid_id: jobs.gridId, name: 'Haul-out done', fields: [{ kind: 'column', columnId: what }, { kind: 'column', columnId: link }, { kind: 'column', columnId: doneOn }], move })

beforeEach(() => {
  t = createTestDb()
  jobs = seedGrid(t.db, { name: 'Jobs', rowCount: 0, columnCount: 3, columnTypes: ['text', 'date', 'text'] })
  boats = seedGrid(t.db, { name: 'Boats', rowCount: 2, columnCount: 3, columnTypes: ['text', 'status', 'date'] })
  ;[what, doneOn, notes] = jobs.columnIds as [number, number, number]
  ;[, stage, hauledOn] = boats.columnIds as [number, number, number]
  t.db.prepare("UPDATE columns SET name = 'Done on' WHERE id = ?").run(doneOn)
  t.db.prepare("UPDATE columns SET name = 'Notes' WHERE id = ?").run(notes)
  t.db.prepare("UPDATE columns SET name = 'Stage', config = ? WHERE id = ?")
    .run(JSON.stringify({ options: [{ label: 'In the water', color: '#64748b' }, { label: 'Hauled out', color: '#64748b' }] }), stage)
  t.db.prepare("UPDATE columns SET name = 'Hauled on' WHERE id = ?").run(hauledOn)
  saveStageConfig(stage, { options: [{ value: 'In the water' }, { value: 'Hauled out', onEnter: { stampColumnId: hauledOn, restamp: true } }] })
  const lt = saveLinkType({ from_grid_id: jobs.gridId, to_grid_id: boats.gridId, label_forward: 'Boat', label_backward: 'Jobs', cardinality: 'many_to_one' })
  link = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Boat', 'link', 9, ?)")
    .run(jobs.gridId, JSON.stringify({ link_type_id: lt.id, direction: 'forward' })).lastInsertRowid)
  for (const id of boats.rowIds) setCell(id, stage, 'In the water')
  setCell(boats.rowIds[0]!, hauledOn, '2025-10-02')
})
afterEach(() => cleanupTestDb(t))

describe("a move that fills in the stage's date from an answer", () => {
  it('is saved and read back', () => {
    const f = jobForm({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    expect(f.moves?.[0]).toEqual({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    expect(listForms(jobs.gridId)[0]!.moves?.[0]?.dateFromColumnId).toBe(doneOn)
  })

  it('fills in the answer, not today; undo puts the old date back and redo the answer again', () => {
    const boat = boats.rowIds[0]!
    const f = jobForm({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    const change = submitForm(f.id, null, { [what]: 'Haul', [link]: [boat], [doneOn]: '2026-11-20' })
    expect([cell(boat, stage), cell(boat, hauledOn)]).toEqual(['Hauled out', '2026-11-20'])
    expect(change.moved![0]!.stampOn).toBe('2026-11-20')
    undoFormSubmit(change)
    expect([cell(boat, stage), cell(boat, hauledOn)]).toEqual(['In the water', '2025-10-02'])
    redoFormSubmit(change)
    expect([cell(boat, stage), cell(boat, hauledOn)]).toEqual(['Hauled out', '2026-11-20'])
    undoFormSubmit(change)
    expect([cell(boat, stage), cell(boat, hauledOn)]).toEqual(['In the water', '2025-10-02'])
  })

  it('a blank answer fills in today, as a drag on the board does', () => {
    const boat = boats.rowIds[1]!
    const f = jobForm({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    const change = submitForm(f.id, null, { [what]: 'Haul', [link]: [boat], [doneOn]: null })
    expect(cell(boat, hauledOn)).toBe(localDateString())
    expect(change.moved![0]!.stampOn).toBeUndefined()
  })

  it('a stage that keeps a date already there keeps it, whatever the answer', () => {
    saveStageConfig(stage, { options: [{ value: 'In the water' }, { value: 'Hauled out', onEnter: { stampColumnId: hauledOn } }] })
    const boat = boats.rowIds[0]!
    const f = jobForm({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    submitForm(f.id, null, { [what]: 'Haul', [link]: [boat], [doneOn]: '2026-11-20' })
    expect(cell(boat, hauledOn)).toBe('2025-10-02')
  })

  it('must be a date question on the form; a stored one since taken off falls back to today', () => {
    expect(moveProblem(jobs.gridId, { linkColumnId: link, stage: 'Hauled out', dateFromColumnId: notes }, [{ kind: 'column', columnId: notes }])).toMatch(/date question on this form/)
    expect(moveProblem(jobs.gridId, { linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn }, [{ kind: 'column', columnId: what }])).toMatch(/date question on this form/)
    const f = jobForm({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(doneOn)
    expect(listForms(jobs.gridId)[0]!.moves?.[0]).toEqual({ linkColumnId: link, stage: 'Hauled out' })
    const boat = boats.rowIds[1]!
    submitForm(f.id, null, { [what]: 'Haul', [link]: [boat] })
    expect(cell(boat, hauledOn)).toBe(localDateString())
  })

  it('goes into a template file by name and back; a name that is not a date question keeps the move with today', () => {
    jobForm({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    const file = portableForms(t.db, jobs.gridId)
    expect(file[0]!.move).toEqual({ link: 'Boat', stage: 'Hauled out', dateFrom: 'Done on' })
    t.db.prepare('DELETE FROM settings WHERE key LIKE ?').run('form_move:%')
    t.db.prepare('DELETE FROM forms').run()
    const ok = applyPortableForms(t.db, jobs.gridId, 'Jobs', file)
    expect(ok).toEqual([])
    expect(listForms(jobs.gridId)[0]!.moves?.[0]).toEqual({ linkColumnId: link, stage: 'Hauled out', dateFromColumnId: doneOn })
    t.db.prepare('DELETE FROM settings WHERE key LIKE ?').run('form_move:%')
    t.db.prepare('DELETE FROM forms').run()
    const warned = applyPortableForms(t.db, jobs.gridId, 'Jobs', [{ ...file[0]!, name: 'Again', move: { link: 'Boat', stage: 'Hauled out', dateFrom: 'Notes' } }])
    expect(warned.join(' ')).toMatch(/today's date instead/)
    expect(listForms(jobs.gridId)[0]!.moves?.[0]).toEqual({ linkColumnId: link, stage: 'Hauled out' })
  })
})
