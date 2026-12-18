/**
 * Records that move along their board by themselves (PLAN 6b-3). The rules
 * and the ledger logic are in src/shared/autoMoves.ts; this file loads the
 * facts (the deadline engine's results through loadDeadlines, figures through
 * the same SQL the list uses), makes each move through moveStage (the very
 * move a drag on the board makes: date stamps, checklists, stage history,
 * the change note), and keeps two things in the settings table:
 *
 *  - the cause ledger, one row per stage column (`auto_move_ledger:<id>`):
 *    `${rowId}|${move}` → the cause it last acted on, so the same cause
 *    never moves the same record twice;
 *  - the log, one row per move (`auto_move_log:<n>`), for the dashboard's
 *    "moved by themselves" line and its Undo; the newest 2,000 are kept.
 *
 * It runs when the database opens or unlocks, when the day changes, and a
 * moment after a change is saved (any write over IPC); never on a timer
 * while locked: closing the database stops a pending run.
 *
 * Trashed and archived records never move (they're off the board). Sample
 * records do, so a demo looks alive, and still count as untouched samples.
 */
import { getDb, registerCloseHook } from './database'
import { logger } from './logger'
import { featureOn, word } from './vocab'
import { moveStage, undoStageMove, usableAutoMoves, saveStageConfig, StageError } from './stages'
import { loadDeadlines, type DeadlineItem } from './deadlines'
import { WorkedOutBuilder, columnValueSql } from './worked-out'
import { rematerializeForRecord } from './appointments'
import { sampleFingerprint, sampleFingerprintMatches, sampleRowHasUserAdditions, parseSampleMarks } from './sample-marks'
import { stageConfigOf, stageColumnOf, type StageMoveResult } from '../shared/stages'
import {
  runAutoMovePass, autoMoveReason, autoMoveNote, autoMoveKey, type AutoMove, type AutoMoveFact, type AutoMoveLedger, type AutoMovedItem,
  AUTO_MOVE_LEDGER_PREFIX, AUTO_MOVE_LOG_PREFIX, AUTO_MOVES_SEEN_KEY,
} from '../shared/autoMoves'
import { engineRuleFrom, type SequenceConfig } from '../shared/deadlineEngine'
import { parseNumberCell } from '../shared/numbers'
import { actsAs, workedOutText } from '../shared/workedOut'
import { localDateString } from '../shared/dates'
import { LIVE_GRID, LIVE_ROW, NOT_TRASHED_ROW } from '../shared/liveRecords'

type Db = ReturnType<typeof getDb>

interface StageCol { id: number; grid_id: number; name: string; column_type: string; config: string | null }
interface ColInfo { id: number; name: string; column_type: string; config: string | null }

/** What one log entry holds */
interface LogEntry {
  rowId: number
  gridId: number
  columnId: number
  from: string | null
  to: string
  reason: string
  /** The move's key and cause, as the ledger has them */
  move: string
  cause: string
  at: string
  result: StageMoveResult
  /** The date a stage filled in, so Undo leaves it alone if a person has changed it since */
  stampedValue?: string | null
  undone?: true
}

const LOG_KEEP = 2000

const pad = (n: number): string => String(n).padStart(12, '0')
/** SQL range over keys with a prefix (LIKE would read the _ as a wildcard) */
const prefixRange = (prefix: string): [string, string] => [prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)]

function readLedger(db: Db, stageColumnId: number): AutoMoveLedger {
  const raw = (db.prepare('SELECT value FROM settings WHERE key = ?').get(`${AUTO_MOVE_LEDGER_PREFIX}${stageColumnId}`) as { value: string } | undefined)?.value
  try {
    const obj = JSON.parse(raw || '{}') as Record<string, unknown>
    return new Map(Object.entries(obj).filter((e): e is [string, string] => typeof e[1] === 'string'))
  } catch { return new Map() }
}

function writeLedger(db: Db, stageColumnId: number, ledger: AutoMoveLedger, gridId: number): void {
  // Entries for records that no longer exist at all are dropped; trashed ones stay, so a restore isn't a new cause
  const exists = new Set((db.prepare('SELECT id FROM rows WHERE grid_id = ?').all(gridId) as Array<{ id: number }>).map(r => r.id))
  const kept = [...ledger].filter(([k]) => exists.has(Number(k.slice(0, k.indexOf('|')))))
  const key = `${AUTO_MOVE_LEDGER_PREFIX}${stageColumnId}`
  if (kept.length === 0) db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  else db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(Object.fromEntries(kept)))
}

/** Lists that have automatic moves: their stage columns */
function stageColumnsWithMoves(db: Db, gridIds?: number[]): StageCol[] {
  const only = gridIds?.length ? `AND c.grid_id IN (${gridIds.map(id => Math.trunc(id)).join(',')})` : ''
  const cols = db.prepare(`SELECT c.id, c.grid_id, c.name, c.column_type, c.config FROM columns c JOIN grids g ON g.id = c.grid_id AND ${LIVE_GRID}
    WHERE c.column_type IN ('status', 'dropdown') AND json_valid(COALESCE(c.config, '')) AND json_extract(c.config, '$.stage.autoMoves[0]') IS NOT NULL ${only}`).all() as StageCol[]
  return cols.filter(c => (stageConfigOf(c)?.autoMoves?.length ?? 0) > 0)
}

/** "$0.00", "3", "Mar 4, 2026": a figure the way the list shows it */
function figureText(col: ColInfo, value: number): string {
  if (col.column_type === 'summary' || col.column_type === 'formula') return workedOutText(col, String(value))
  if (actsAs(col) === 'currency') return `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return value.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

/** A sample record that still reads as untouched stays so after Pulse moves it (or undoes the move) */
function keepSampleUntouched<T extends StageMoveResult | void>(db: Db, rowId: number, change: () => T): T {
  const s = db.prepare('SELECT fingerprint, marks, asked FROM sample_rows WHERE row_id = ?').get(rowId) as { fingerprint: string; marks: string; asked: number } | undefined
  if (!s) return change()
  const marks = parseSampleMarks(s.marks)
  const untouched = sampleFingerprintMatches(db, rowId, s.fingerprint)
  if ((!untouched && s.asked !== 1) || sampleRowHasUserAdditions(db, rowId, marks)) return change()
  const result = change()
  // Only the move's own checklist additions are automatic. Preserve the
  // original appointment details and all other marks, including on Undo.
  if (result) for (const id of result.checklistItemIds) marks.item = Math.max(marks.item, id)
  db.prepare('UPDATE sample_rows SET fingerprint = ?, marks = ? WHERE row_id = ?')
    .run(untouched ? sampleFingerprint(db, rowId) : s.fingerprint, JSON.stringify(marks), rowId)
  return result
}

export interface AutoMovesRun {
  moved: number
  rowIds: number[]
  gridIds: number[]
}

/**
 * One pass over every list with automatic moves (or only `gridIds`). Safe to
 * run as often as anything changes: with nothing new it moves nothing and
 * writes nothing but the ledger entries for causes seen for the first time.
 */
export function runAutoMoves(opts: { today?: string; gridIds?: number[] } = {}): AutoMovesRun {
  const db = getDb()
  const today = opts.today ?? localDateString()
  const out: AutoMovesRun = { moved: 0, rowIds: [], gridIds: [] }
  // Switched off, Stages only hides: nothing moves, stamps dates, writes notes or adds checklists.
  // The ledger is left alone, so switching it back on moves only what a rule would move now,
  // not every cause that came and went in between.
  if (!featureOn('stages')) return out
  for (const stageCol of stageColumnsWithMoves(db, opts.gridIds)) {
    const n = db.transaction(() => passForList(db, stageCol, today))()
    if (n.length) {
      out.moved += n.length
      out.rowIds.push(...n)
      out.gridIds.push(stageCol.grid_id)
    }
  }
  if (out.moved) {
    // Only the newest entries are kept
    const [lo, hi] = prefixRange(AUTO_MOVE_LOG_PREFIX)
    db.prepare(`DELETE FROM settings WHERE key >= ? AND key < ? AND key NOT IN (SELECT key FROM settings WHERE key >= ? AND key < ? ORDER BY key DESC LIMIT ${LOG_KEEP})`).run(lo, hi, lo, hi)
  }
  return out
}

/** The pass for one list; returns the records it moved */
function passForList(db: Db, stageCol: StageCol, today: string): number[] {
  const cfg = stageConfigOf(stageCol)
  if (!cfg?.autoMoves?.length) return []
  const stages = new Set(cfg.options.map(o => o.value))
  const moves = usableAutoMoves(db, stageCol.grid_id, cfg.autoMoves).filter(m => stages.has(m.to))
  if (!moves.length) return []
  const cols = new Map((db.prepare('SELECT id, name, column_type, config FROM columns WHERE grid_id = ?').all(stageCol.grid_id) as ColInfo[]).map(c => [c.id, c]))

  const records = (db.prepare(`SELECT r.id AS rowId, c.value AS stage FROM rows r LEFT JOIN cells c ON c.row_id = r.id AND c.column_id = ?
    WHERE r.grid_id = ? AND ${LIVE_ROW} ORDER BY r.id`).all(stageCol.id, stageCol.grid_id) as Array<{ rowId: number; stage: string | null }>)
    .map(r => ({ rowId: r.rowId, stage: r.stage || null }))
  if (!records.length) return []

  const deadlineCols = [...new Set(moves.filter(m => m.when !== 'number').map(m => m.columnId))]
  const numberCols = [...new Set(moves.filter(m => m.when === 'number').map(m => m.columnId))]
  const deadlines = new Map<string, DeadlineItem>()
  const figures = new Map<string, number | null>()

  const load = (rowIds?: number[]) => {
    if (deadlineCols.length) {
      for (const d of loadDeadlines({ gridId: stageCol.grid_id, columnIds: deadlineCols, today, ...(rowIds ? { rowIds } : {}) })) deadlines.set(`${d.row_id}:${d.column_id}`, d)
    }
    if (numberCols.length) {
      const b = new WorkedOutBuilder(db, today, false)
      const ids = rowIds ? `AND r.id IN (${rowIds.map(id => Math.trunc(id)).join(',')})` : ''
      const rows = db.prepare(`SELECT r.id AS row_id ${numberCols.map((id, i) => `, ${columnValueSql(db, b, id)} AS v${i}`).join('')}
        FROM rows r WHERE r.grid_id = ? AND ${LIVE_ROW} ${ids}`).all(stageCol.grid_id) as Array<Record<string, unknown> & { row_id: number }>
      for (const r of rows) numberCols.forEach((id, i) => {
        const v = r[`v${i}`]
        figures.set(`${r.row_id}:${id}`, v === null || v === undefined ? null : parseNumberCell(String(v)))
      })
    }
  }
  load()

  const factOf = (rowId: number, m: AutoMove): AutoMoveFact => m.when === 'number'
    ? { kind: 'number', value: figures.get(`${rowId}:${m.columnId}`) ?? null }
    : { kind: 'deadline', result: deadlines.get(`${rowId}:${m.columnId}`) ?? null }

  const stepLabel = (m: AutoMove): string | undefined => {
    if (m.when !== 'step') return undefined
    const c = cols.get(m.columnId)
    let ruleId = NaN
    try { ruleId = Number((JSON.parse(c?.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id) } catch { ruleId = NaN }
    const r = Number.isInteger(ruleId) ? db.prepare('SELECT id, kind, rule_config FROM alert_rules WHERE id = ?').get(ruleId) as Parameters<typeof engineRuleFrom>[0] | undefined : undefined
    const parsed = r ? engineRuleFrom(r) : null
    return parsed?.kind === 'sequence' ? (parsed.config as SequenceConfig | null)?.steps[m.step]?.label : undefined
  }

  const ledger = readLedger(db, stageCol.id)
  const before = JSON.stringify([...ledger])
  const moved: number[] = []
  const insertLog = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')

  runAutoMovePass(records, moves, ledger, factOf, (rowId, m, cause, from) => {
    const col = cols.get(m.columnId)
    const figure = m.when === 'number' ? figures.get(`${rowId}:${m.columnId}`) : null
    const reason = autoMoveReason(m, cause, {
      column: col?.name ?? 'A column',
      ...(m.when === 'step' ? { step: stepLabel(m) } : {}),
      ...(col && figure !== null && figure !== undefined ? { value: figureText(col, figure) } : {}),
    })
    const result = keepSampleUntouched(db, rowId, () => moveStage(rowId, stageCol.id, m.to, { note: autoMoveNote(m.to, reason) }))
    if (!result.changed) return false
    const stampedValue = result.stamped
      ? (db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, result.stamped.columnId) as { value: string | null } | undefined)?.value ?? null
      : undefined
    const at = (db.prepare("SELECT datetime('now') AS t").get() as { t: string }).t
    const entry: LogEntry = {
      rowId, gridId: stageCol.grid_id, columnId: stageCol.id, from, to: m.to, reason, move: autoMoveKey(m), cause, at, result,
      ...(stampedValue !== undefined ? { stampedValue } : {}),
    }
    insertLog.run(`${AUTO_MOVE_LOG_PREFIX}${pad(result.sysLogIds[0] ?? 0)}`, JSON.stringify(entry))
    if (result.stamped) {
      try { rematerializeForRecord(rowId) } catch (err) { logger.warn('auto-moves', 'appointment series not extended', err) }
    }
    moved.push(rowId)
    return true
  }, rowIds => load(rowIds))

  if (JSON.stringify([...ledger]) !== before) writeLedger(db, stageCol.id, ledger, stageCol.grid_id)
  return [...new Set(moved)]
}

// ── The log: "moved by themselves since you last looked" ────────────────────

function readEntry(value: string): LogEntry | null {
  try {
    const e = JSON.parse(value) as Partial<LogEntry>
    if (!Number.isInteger(e.rowId) || !Number.isInteger(e.columnId) || typeof e.to !== 'string' || !e.result || typeof e.result !== 'object') return null
    return e as LogEntry
  } catch { return null }
}

const idOf = (key: string): number => Number(key.slice(AUTO_MOVE_LOG_PREFIX.length))

/** Moves since the person last looked that are still in effect, newest first; `all`: every kept one */
export function recentAutoMoves(opts: { all?: boolean } = {}): { items: AutoMovedItem[]; total: number } {
  const db = getDb()
  const seen = opts.all ? 0 : Number((db.prepare('SELECT value FROM settings WHERE key = ?').get(AUTO_MOVES_SEEN_KEY) as { value: string } | undefined)?.value ?? 0) || 0
  const [, hi] = prefixRange(AUTO_MOVE_LOG_PREFIX)
  const rows = db.prepare('SELECT key, value FROM settings WHERE key > ? AND key < ? ORDER BY key DESC').all(`${AUTO_MOVE_LOG_PREFIX}${pad(seen)}`, hi) as Array<{ key: string; value: string }>
  const rec = db.prepare(`SELECT COALESCE(NULLIF(r.display_name, ''), '(unnamed)') AS name, g.name AS grid_name, c.value AS stage
    FROM rows r JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID} LEFT JOIN cells c ON c.row_id = r.id AND c.column_id = ?
    WHERE r.id = ? AND ${NOT_TRASHED_ROW}`)
  const items: AutoMovedItem[] = []
  for (const row of rows) {
    const e = readEntry(row.value)
    if (!e || e.undone) continue
    const r = rec.get(e.columnId, e.rowId) as { name: string; grid_name: string; stage: string | null } | undefined
    if (!r) continue
    items.push({ id: idOf(row.key), rowId: e.rowId, gridId: e.gridId, name: r.name, gridName: r.grid_name, record: word('record', {}, e.gridId), records: word('record', { many: true }, e.gridId), from: e.from, to: e.to, reason: e.reason, at: e.at })
  }
  return { items: items.slice(0, 500), total: items.length }
}

/** The person has looked: the line counts only moves after these */
export function markAutoMovesSeen(upToId: number): void {
  const db = getDb()
  const now = Number((db.prepare('SELECT value FROM settings WHERE key = ?').get(AUTO_MOVES_SEEN_KEY) as { value: string } | undefined)?.value ?? 0) || 0
  if (upToId > now) db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(AUTO_MOVES_SEEN_KEY, String(upToId))
}

export interface AutoMovesUndone {
  undone: number[]
  /** Records that have moved again since, or are gone: left as they are */
  skipped: Array<{ id: number; name: string; why: string }>
}

/**
 * Undo automatic moves, newest first, as Undo of a move on the board does
 * (undoStageMove: the stage, a filled-in date, the history, notes and
 * checklist items go back). The ledger keeps the cause as handled, so the
 * record isn't moved again for it. A record a person has moved since, or
 * that's gone, is left alone; a date a person changed since stays theirs.
 */
export function undoAutoMoves(ids: number[]): AutoMovesUndone {
  const db = getDb()
  const out: AutoMovesUndone = { undone: [], skipped: [] }
  const get = db.prepare('SELECT value FROM settings WHERE key = ?')
  const put = db.prepare('UPDATE settings SET value = ? WHERE key = ?')
  const live = db.prepare(`SELECT COALESCE(NULLIF(r.display_name, ''), '(unnamed)') AS name FROM rows r JOIN columns c ON c.grid_id = r.grid_id AND c.id = ? WHERE r.id = ? AND ${NOT_TRASHED_ROW}`)
  const cell = db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?')
  db.transaction(() => {
    for (const id of [...new Set(ids)].sort((a, b) => b - a)) {
      const key = `${AUTO_MOVE_LOG_PREFIX}${pad(id)}`
      const raw = (get.get(key) as { value: string } | undefined)?.value
      const e = raw ? readEntry(raw) : null
      if (!e || e.undone) continue
      const rec = live.get(e.columnId, e.rowId) as { name: string } | undefined
      if (!rec) { out.skipped.push({ id, name: '(gone)', why: `That ${word('record', {}, e.gridId)} is in the Trash or was deleted.` }); continue }
      const now = (cell.get(e.rowId, e.columnId) as { value: string | null } | undefined)?.value ?? null
      if (now !== e.to) { out.skipped.push({ id, name: rec.name, why: `It has moved to ${now ? `"${now}"` : 'no stage'} since, so it was left there.` }); continue }
      let stamped = e.result.stamped ?? null
      let historyIds = e.result.historyIds ?? []
      if (stamped && e.stampedValue !== undefined && ((cell.get(e.rowId, stamped.columnId) as { value: string | null } | undefined)?.value ?? null) !== e.stampedValue) {
        // The date was changed since: keep the person's date and its history
        const ownHistory = new Set((db.prepare('SELECT id FROM cell_history WHERE row_id = ? AND column_id = ?').all(e.rowId, stamped.columnId) as Array<{ id: number }>).map(h => h.id))
        historyIds = historyIds.filter(h => !ownHistory.has(h))
        stamped = null
      }
      keepSampleUntouched(db, e.rowId, () => undoStageMove(e.rowId, e.columnId, { ...e.result, stamped, historyIds }))
      if (stamped) {
        try { rematerializeForRecord(e.rowId) } catch (err) { logger.warn('auto-moves', 'appointment series not extended', err) }
      }
      put.run(JSON.stringify({ ...e, undone: true }), key)
      out.undone.push(e.rowId)
    }
  })()
  return out
}

// ── When it runs ─────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null
let started = false
let notify: (run: AutoMovesRun) => void = () => {}

/** Run now (unlock, a new day), telling the windows if anything moved. Never throws. */
export function runAutoMovesNow(): AutoMovesRun {
  try {
    getDb()
  } catch { return { moved: 0, rowIds: [], gridIds: [] } }
  try {
    const run = runAutoMoves()
    if (run.moved) notify(run)
    return run
  } catch (err) {
    logger.warn('auto-moves', 'automatic moves not made', err)
    return { moved: 0, rowIds: [], gridIds: [] }
  }
}

/** A moment after a change is saved: several saves in a row make one run */
export function scheduleAutoMoves(delayMs = 400): void {
  if (!started) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; runAutoMovesNow() }, delayMs)
  timer.unref?.()
}

/** Turn on runs after saves; `onMoved` tells the windows. Locking or closing the database cancels a pending run. */
export function startAutoMoves(onMoved: (run: AutoMovesRun) => void): void {
  notify = onMoved
  if (started) return
  started = true
  registerCloseHook(() => { if (timer) { clearTimeout(timer); timer = null } })
}

/**
 * From the rule editor: the moves a deadline column's rule makes when it
 * becomes overdue or a step comes due, replacing the ones it had. They're
 * kept with the list's board, checked like the rest of its settings (loops
 * refused). Returns the ids of the columns whose settings changed.
 */
export function setColumnAutoMoves(columnId: number, moves: AutoMove[]): number[] {
  const db = getDb()
  const col = db.prepare('SELECT grid_id FROM columns WHERE id = ?').get(columnId) as { grid_id: number } | undefined
  if (!col) throw new StageError('That column no longer exists.')
  const stageCol = stageColumnOf(db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ?').all(col.grid_id) as StageCol[])
  const cfg = stageCol ? stageConfigOf(stageCol) : null
  if (!stageCol || !cfg) {
    if (moves.length) throw new StageError(`This ${word('list', {}, col.grid_id)} has no board yet, so nothing can move by itself.`)
    return []
  }
  const mine = moves.filter(m => m.when !== 'number' && m.columnId === columnId)
  const others = (cfg.autoMoves ?? []).filter(m => m.when === 'number' || m.columnId !== columnId)
  const before = JSON.stringify(cfg.autoMoves ?? [])
  const next = [...others, ...mine]
  if (JSON.stringify(next) === before) return []
  const { autoMoves: _old, ...rest } = cfg
  return saveStageConfig(stageCol.id, next.length ? { ...rest, autoMoves: next } : rest)
}
