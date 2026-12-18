/**
 * Records that move along their board by themselves (PLAN 6b-3), against a
 * real database: through moveStage, the cause ledger (never twice for one
 * cause, never fighting a person), undo, loops refused, and which records move.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), registerCloseHook: () => {} }))

import { saveStageConfig, moveStage, StageError } from '../src/main/stages'
import { runAutoMoves, recentAutoMoves, markAutoMovesSeen, undoAutoMoves, setColumnAutoMoves } from '../src/main/auto-moves'
import { trackSampleRows } from '../src/main/sample-marks'
import { answerSampleRow, markSampleRows, planSampleRemoval } from '../src/main/sample-data'
import { createAppointment, updateAppointment } from '../src/main/appointments'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'
import type { AutoMove } from '../src/shared/autoMoves'

const TODAY = localDateString()
let gridId: number, status: number, due: number, owed: number, stamp: number
let rows: number[]

const cell = (rowId: number, col: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, col) as { value: string | null } | undefined)?.value ?? null
const put = (rowId: number, col: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)
  ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value`).run(rowId, col, value)
const notes = (rowId: number) => (t.db.prepare('SELECT content FROM case_log WHERE row_id = ? ORDER BY id').all(rowId) as Array<{ content: string }>).map(n => n.content)

const OVERDUE: AutoMove = { when: 'overdue', columnId: 0, to: 'Past due', from: ['Rented'] }
const PAID: AutoMove = { when: 'number', columnId: 0, op: 'lte', number: 0, to: 'Rented', from: ['Past due'] }
let checklist: number

function setMoves(moves: AutoMove[]): void {
  saveStageConfig(status, {
    options: [{ value: 'Vacant' }, { value: 'Rented' }, { value: 'Past due', onEnter: { checklistTemplateId: checklist, stampColumnId: stamp } }],
    autoMoves: moves,
  })
}

beforeEach(() => {
  t = createTestDb()
  const g = seedGrid(t.db, { name: 'Units', rowCount: 4, columnCount: 5 })
  gridId = g.gridId
  rows = g.rowIds
  ;[, status, due, owed, stamp] = g.columnIds as [number, number, number, number, number]
  const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days, kind) VALUES ('Rent', '[]', 0, 'interval')").run().lastInsertRowid)
  t.db.prepare("UPDATE columns SET name = 'Status', column_type = 'dropdown', config = ? WHERE id = ?").run(JSON.stringify({ options: ['Vacant', 'Rented', 'Past due'] }), status)
  t.db.prepare("UPDATE columns SET name = 'Rent due date', column_type = 'date', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: rule }), due)
  t.db.prepare("UPDATE columns SET name = 'Rent owed', column_type = 'currency' WHERE id = ?").run(owed)
  t.db.prepare("UPDATE columns SET name = 'Late since', column_type = 'date' WHERE id = ?").run(stamp)
  checklist = Number(t.db.prepare("INSERT INTO checklist_templates (name, items) VALUES ('Late rent', '[\"Call the renter\"]')").run().lastInsertRowid)
  OVERDUE.columnId = due
  PAID.columnId = owed
  rows.forEach((r, i) => t.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run(`Unit ${i + 1}`, r))
  setStages(true)
})
afterEach(() => cleanupTestDb(t))

function setStages(on: boolean): void {
  t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_features', ?)").run(JSON.stringify({ stages: on }))
}

describe('with "Stages and board" switched off', () => {
  beforeEach(() => {
    setMoves([OVERDUE])
    put(rows[0]!, status, 'Rented'); put(rows[0]!, due, addDays(TODAY, -3))
    put(rows[2]!, status, 'Rented'); put(rows[2]!, due, addDays(TODAY, 2))
  })

  it('moves nothing, stamps no date, writes no note, adds no checklist and logs nothing', () => {
    setStages(false)
    expect(runAutoMoves()).toEqual({ moved: 0, rowIds: [], gridIds: [] })
    expect(cell(rows[0]!, status)).toBe('Rented')
    expect(cell(rows[0]!, stamp)).toBeNull()
    expect(notes(rows[0]!)).toEqual([])
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM checklist_items WHERE row_id = ?').get(rows[0])).toEqual({ n: 0 })
    expect(recentAutoMoves().total).toBe(0)
  })

  it('switched back on, moves only what a rule would move now, not what came and went while it was off', () => {
    setStages(false)
    runAutoMoves()
    // Overdue while it was off, then paid up (a new date in the future) before it came back
    put(rows[2]!, due, addDays(TODAY, -1))
    runAutoMoves()
    put(rows[2]!, due, addDays(TODAY, 30))
    setStages(true)
    expect(runAutoMoves().rowIds).toEqual([rows[0]])
    expect(cell(rows[2]!, status)).toBe('Rented')
  })
})

describe('when a deadline becomes overdue', () => {
  beforeEach(() => {
    setMoves([OVERDUE])
    put(rows[0]!, status, 'Rented'); put(rows[0]!, due, addDays(TODAY, -3))
    put(rows[1]!, status, 'Vacant'); put(rows[1]!, due, addDays(TODAY, -3))
    put(rows[2]!, status, 'Rented'); put(rows[2]!, due, addDays(TODAY, 5))
  })

  it('moves a record in an "only from" stage through moveStage, with a note saying why', () => {
    const run = runAutoMoves()
    expect(run).toMatchObject({ moved: 1, rowIds: [rows[0]], gridIds: [gridId] })
    expect(cell(rows[0]!, status)).toBe('Past due')
    expect(cell(rows[1]!, status)).toBe('Vacant')
    expect(cell(rows[2]!, status)).toBe('Rented')
    // What entering the stage does: the date, the checklist, the history
    expect(cell(rows[0]!, stamp)).toBe(TODAY)
    expect(t.db.prepare('SELECT title FROM checklist_items WHERE row_id = ?').all(rows[0])).toEqual([{ title: 'Call the renter' }])
    expect(t.db.prepare('SELECT old_value, new_value FROM cell_history WHERE row_id = ? AND column_id = ?').all(rows[0], status)).toEqual([{ old_value: 'Rented', new_value: 'Past due' }])
    expect(notes(rows[0]!)[0]).toMatch(/^Moved to Past due by itself: Rent due date passed on /)
  })

  it('is idempotent and never moves twice for one cause, so a person who moves it back is not overruled', () => {
    runAutoMoves()
    expect(runAutoMoves().moved).toBe(0)
    moveStage(rows[0]!, status, 'Rented')
    expect(runAutoMoves().moved).toBe(0)
    expect(cell(rows[0]!, status)).toBe('Rented')
    // A new due date that passes is a new cause
    put(rows[0]!, due, addDays(TODAY, -1))
    expect(runAutoMoves().rowIds).toEqual([rows[0]])
    expect(cell(rows[0]!, status)).toBe('Past due')
  })

  it('does not move a record put into an "only from" stage after the cause first appeared', () => {
    runAutoMoves()
    moveStage(rows[1]!, status, 'Rented')
    expect(runAutoMoves().moved).toBe(0)
    expect(cell(rows[1]!, status)).toBe('Rented')
  })

  it('moves records whose date passes when the day comes', () => {
    runAutoMoves()
    expect(runAutoMoves({ today: addDays(TODAY, 6) }).rowIds).toEqual([rows[2]])
  })

  it('leaves trashed and archived records alone, and moves sample records keeping them untouched samples', () => {
    put(rows[2]!, due, addDays(TODAY, -3))
    put(rows[3]!, status, 'Rented'); put(rows[3]!, due, addDays(TODAY, -3))
    t.db.prepare("UPDATE rows SET deleted_at = datetime('now'), is_active = 0 WHERE id = ?").run(rows[2])
    t.db.prepare("UPDATE rows SET archived_at = datetime('now'), is_active = 0 WHERE id = ?").run(rows[0])
    trackSampleRows(t.db, [rows[3]!])
    expect(runAutoMoves().rowIds).toEqual([rows[3]])
    expect(cell(rows[2]!, status)).toBe('Rented')
    expect(cell(rows[0]!, status)).toBe('Rented')
    expect(planSampleRemoval().remove).toEqual([rows[3]])
  })

  it('preserves original sample appointments across a move and its Undo', () => {
    const rowId = rows[0]!
    const visit = createAppointment({ row_id: rowId, title: 'Weekly check', start_at: TODAY, all_day: true })
    markSampleRows([rowId])
    expect(runAutoMoves().rowIds).toEqual([rowId])
    expect(planSampleRemoval().remove).toEqual([rowId])
    undoAutoMoves([recentAutoMoves().items[0]!.id])
    expect(planSampleRemoval().remove).toEqual([rowId])
    updateAppointment(visit.ids[0]!, { location: 'Workshop' })
    t.db.prepare('UPDATE appointments SET updated_at = created_at WHERE id = ?').run(visit.ids[0])
    expect(planSampleRemoval().keep).toEqual([rowId])
  })

  it('distinguishes automatic checklist items from items added before or after a practice move', () => {
    const before = rows[0]!, after = rows[2]!
    put(after, due, addDays(TODAY, -3))
    markSampleRows([before, after])
    for (const rowId of [before, after]) {
      answerSampleRow(rowId, 'sample')
      put(rowId, owed, '15')
    }
    const add = t.db.prepare("INSERT INTO checklist_items (row_id, title) VALUES (?, 'Collect keys')")
    add.run(before)
    expect(runAutoMoves().moved).toBe(2)
    expect(planSampleRemoval()).toMatchObject({ keep: [before], remove: [after] })
    add.run(after)
    undoAutoMoves(recentAutoMoves().items.map(m => m.id))
    expect(planSampleRemoval().keep).toEqual([before, after])
    expect(t.db.prepare('SELECT title FROM checklist_items').pluck().all()).toEqual(['Collect keys', 'Collect keys'])
  })

  it('lists the moves since the person last looked, and undoes them as the board does', () => {
    runAutoMoves()
    const recent = recentAutoMoves()
    expect(recent.total).toBe(1)
    expect(recent.items[0]).toMatchObject({ rowId: rows[0], name: 'Unit 1', from: 'Rented', to: 'Past due', gridName: 'Units' })
    const res = undoAutoMoves([recent.items[0]!.id])
    expect(res).toEqual({ undone: [rows[0]], skipped: [] })
    expect(cell(rows[0]!, status)).toBe('Rented')
    expect(cell(rows[0]!, stamp)).toBeNull()
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM checklist_items WHERE row_id = ?').get(rows[0])).toEqual({ n: 0 })
    expect(notes(rows[0]!)).toEqual([])
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM cell_history WHERE row_id = ?').get(rows[0])).toEqual({ n: 0 })
    expect(recentAutoMoves().total).toBe(0)
    // The cause stays handled: undone is not moved again
    expect(runAutoMoves().moved).toBe(0)
    expect(undoAutoMoves([recent.items[0]!.id]).undone).toEqual([])
  })

  it('leaves a record that moved again since, and keeps a date a person changed since', () => {
    runAutoMoves()
    const id = recentAutoMoves().items[0]!.id
    put(rows[0]!, stamp, '2020-01-01')
    expect(undoAutoMoves([id]).undone).toEqual([rows[0]])
    expect(cell(rows[0]!, stamp)).toBe('2020-01-01')
    runAutoMoves()
    put(rows[0]!, due, addDays(TODAY, -2))
    runAutoMoves()
    const again = recentAutoMoves().items[0]!.id
    moveStage(rows[0]!, status, 'Vacant')
    expect(undoAutoMoves([again]).skipped).toEqual([{ id: again, name: 'Unit 1', why: 'It has moved to "Vacant" since, so it was left there.' }])
    expect(cell(rows[0]!, status)).toBe('Vacant')
  })

  it('counts only moves after the person last looked', () => {
    runAutoMoves()
    markAutoMovesSeen(recentAutoMoves().items[0]!.id)
    expect(recentAutoMoves().total).toBe(0)
  })
})

describe('when a figure crosses a line', () => {
  beforeEach(() => {
    setMoves([OVERDUE, PAID])
    put(rows[0]!, status, 'Past due'); put(rows[0]!, owed, '$50.00')
    put(rows[1]!, status, 'Vacant'); put(rows[1]!, owed, '0')
  })

  it('moves only from the stages it names, and again only after the figure has been back over the line', () => {
    expect(runAutoMoves().moved).toBe(0)
    put(rows[0]!, owed, '0.00')
    expect(runAutoMoves().rowIds).toEqual([rows[0]])
    expect(cell(rows[0]!, status)).toBe('Rented')
    expect(notes(rows[0]!).at(-1)).toBe('Moved to Rented by itself: Rent owed reached 0 or less (now $0.00)')
    expect(cell(rows[1]!, status)).toBe('Vacant')
    // A person moves it back while nothing is owed: left there
    moveStage(rows[0]!, status, 'Past due')
    expect(runAutoMoves().moved).toBe(0)
    // Owed again, then paid: a new crossing
    put(rows[0]!, owed, '20'); runAutoMoves()
    put(rows[0]!, owed, '-5'); expect(runAutoMoves().rowIds).toEqual([rows[0]])
  })

  it('reads a blank or unreadable figure as nothing', () => {
    put(rows[0]!, owed, 'TBD')
    expect(runAutoMoves().moved).toBe(0)
    put(rows[0]!, owed, null)
    expect(runAutoMoves().moved).toBe(0)
  })
})

describe('the settings', () => {
  it('refuse two moves on the same facts that would send a record back and forth', () => {
    expect(() => setMoves([
      { when: 'number', columnId: owed, op: 'gte', number: 0, to: 'Past due', from: ['Rented'] },
      { when: 'number', columnId: owed, op: 'lte', number: 10, to: 'Rented', from: ['Past due'] },
    ])).toThrow(/back and forth/)
    expect(() => setMoves([
      { when: 'number', columnId: owed, op: 'gt', number: 0, to: 'Past due', from: ['Rented'] },
      { when: 'number', columnId: owed, op: 'lte', number: 0, to: 'Rented', from: ['Past due'] },
    ])).not.toThrow()
    expect(() => setMoves([{ ...PAID, to: 'Rented', from: ['Rented'] }])).toThrow(StageError)
    expect(() => setMoves([{ ...PAID, to: 'Gone' }])).toThrow(/isn't one of the stages/)
  })

  it('drop a move whose column has no rule or is not a number, instead of refusing the board', () => {
    setMoves([{ when: 'overdue', columnId: owed, to: 'Past due' }, { ...PAID, columnId: due }])
    const cfg = JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(status) as { config: string }).config) as { stage: { autoMoves?: unknown } }
    expect(cfg.stage.autoMoves).toBeUndefined()
  })

  it('a rule editor sets a column\'s overdue moves next to the board\'s others', () => {
    setMoves([PAID])
    setColumnAutoMoves(due, [OVERDUE])
    const cfg = () => JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(status) as { config: string }).config) as { stage: { autoMoves?: AutoMove[] } }
    expect(cfg().stage.autoMoves).toEqual([PAID, OVERDUE])
    setColumnAutoMoves(due, [])
    expect(cfg().stage.autoMoves).toEqual([PAID])
  })

  it('a record is moved at most three times in one pass', () => {
    // A stage that fills in a date that is already past starts the next move; capped
    setMoves([OVERDUE, PAID])
    put(rows[0]!, status, 'Rented'); put(rows[0]!, due, addDays(TODAY, -3)); put(rows[0]!, owed, '0')
    const run = runAutoMoves()
    // Overdue sends it to Past due; nothing owed brings it back once: two moves, then it settles
    expect(run.rowIds).toEqual([rows[0]])
    expect(cell(rows[0]!, status)).toBe('Rented')
    expect(recentAutoMoves().total).toBe(2)
    expect(runAutoMoves().moved).toBe(0)
  })
})

describe('a series of steps', () => {
  it('moves the record when a step comes due', () => {
    const seq = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Notices', '[]', 'sequence', ?)").run(JSON.stringify({
      kind: 'sequence', anchorColumnId: 'self', steps: [{ label: 'First notice', offset: { days: 0 } }, { label: 'Second notice', offset: { days: 10 } }],
    })).lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: seq }), due)
    setMoves([{ when: 'step', columnId: due, step: 1, to: 'Past due', from: ['Rented'] }])
    put(rows[0]!, status, 'Rented'); put(rows[0]!, due, addDays(TODAY, -2))
    t.db.prepare('INSERT INTO deadline_progress (row_id, column_id, step, anchor_value, done_at) VALUES (?, ?, 0, ?, ?)').run(rows[0], due, addDays(TODAY, -2), TODAY)
    expect(runAutoMoves().moved).toBe(0)
    expect(runAutoMoves({ today: addDays(TODAY, 8) }).rowIds).toEqual([rows[0]])
    expect(notes(rows[0]!).at(-1)).toMatch(/^Moved to Past due by itself: Second notice of Rent due date came due on /)
  })
})
