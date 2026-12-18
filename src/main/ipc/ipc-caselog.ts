/**
 * ipc-caselog.ts — CASE_LOG_*, SCRAP_NOTE_* IPC handlers
 */

import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { ok, fail, validId, notifyCaseLogChanged, logNonFatal } from './ipc-utils'
import { handlersFor, idArg, textArg } from './ipc-define'
import { getDb, cachedStmt } from '../database'
import type { CaseLogEntry, NoteDateUpdate, NoteDateRevert } from '../../shared/types'
import type { CaseLogQuery, CaseLogCounts } from '../../shared/ipc-contract'
import { isValidLogType } from '../activity-types'
import { cleanExtraMeasures } from '../measures'
import { parseExtraMeasures } from '../../shared/measures'
import { applyNoteDateUpdates, revertNoteDates, checkOccurredOn, occurredTimestamp, localDayOf } from '../note-date-updates'
import { localDateString, ymdLocalDate } from '../../shared/dates'
import { CASE_NOTE_DELETE_WINDOW_MINUTES } from '../../shared/constants'
import { NOTE_DRAFT_PREFIX } from '../../shared/noteDraft'
import { word } from '../vocab'
import { checklistLogSql, LOG_FILTER_CHANGES, LOG_FILTER_CHECKLIST } from '../../shared/checklistLog'


interface NoteMeasures { minutes?: number | null; miles?: number | null; extra?: Record<string, number | null> | null }

/** Minutes: whole number up to a day. Miles: up to 2,000, rounded to tenths. */
function validMeasures(m: NoteMeasures | undefined | null): { minutes: number | null; miles: number | null } | string {
  const minutes = m?.minutes ?? null
  const miles = m?.miles ?? null
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) return 'Minutes must be a whole number up to 1,440'
  if (miles !== null && (typeof miles !== 'number' || !Number.isFinite(miles) || miles < 0 || miles > 2000)) return 'Miles must be a number up to 2,000'
  return { minutes: minutes || null, miles: miles ? Math.round(miles * 10) / 10 : null }
}

/** The log's checklist lines, in SQL (the same test the renderer and the Change history PDF use) */
const CHECKLIST_LINE = checklistLogSql()

/**
 * The WHERE clause shared by the note list and its count, plus a cache key for its shape;
 * null when the kind filter is neither a special value nor a kind of note this workspace has.
 * Every filter goes through here, so a page, the next page and the count always agree.
 */
function caseLogFilter(rowId: number, includeSystem?: boolean, includeVoided?: boolean, opts?: CaseLogQuery): { where: string; params: unknown[]; key: string } | null {
  const parts = ['row_id = ?']
  const params: unknown[] = [rowId]
  const logType = typeof opts?.logType === 'string' ? opts.logType : ''
  // Checklist lines alone, or the app's other lines without them: both are app-written lines, so they include them
  const special = logType === LOG_FILTER_CHECKLIST ? CHECKLIST_LINE
    : logType === LOG_FILTER_CHANGES ? `log_type = 'system' AND NOT ${CHECKLIST_LINE}`
    : null
  if (logType && !special && (logType.length > 100 || !isValidLogType(logType, { allowArchived: true }))) return null
  if (!includeSystem && !special) parts.push("log_type != 'system'")
  if (!includeVoided) parts.push('voided_at IS NULL')
  if (special) parts.push(special)
  else if (logType) { parts.push('log_type = ?'); params.push(logType) }
  const query = typeof opts?.query === 'string' ? opts.query.trim().slice(0, 200) : ''
  if (query) {
    // Match the words literally: % and _ are ordinary characters in a search box
    parts.push("content LIKE ? ESCAPE '\\'")
    params.push(`%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`)
  }
  const kind = logType === LOG_FILTER_CHECKLIST ? 'c' : logType === LOG_FILTER_CHANGES ? 'x' : logType ? 't' : ''
  return { where: parts.join(' AND '), params, key: `${includeSystem || special ? 1 : 0}${includeVoided ? 1 : 0}${kind}${query ? 'q' : ''}` }
}

/** The answer when the kind filter names no kind of note */
const unknownKind = () => fail(`That kind of ${word('activity')} isn't there any more. Choose another under Show.`)

/** Notes list in the order things happened; created_at stays the time each was written */
const CASE_LOG_COLS = `id, row_id, content, log_type, created_at, updated_at, occurred_at,
  is_pinned, follow_up_date, follow_up_completed, original_content,
  edited_at, voided_at, voided_reason, source_action_id, minutes, miles, extra_measures`

/** A note put back by undo, as CASE_LOG_DELETE's caller saved it */
interface RestoredNote {
  id: number; row_id: number; content: string; log_type: string; is_pinned: number; follow_up_date: string | null
  follow_up_completed: number; voided_at: string | null; voided_reason: string | null; created_at: string
  occurred_at?: string | null; minutes?: number | null; miles?: number | null; extra_measures?: string | null
}

const define = handlersFor('ipc-caselog')

export function registerCaseLogHandlers(): void {
  define(IPC.CASE_LOG_GET, [idArg(), z.custom<boolean | undefined>(), z.custom<boolean | undefined>(), z.custom<number | undefined>(), z.custom<number | undefined>(), z.custom<CaseLogQuery | undefined>()], (rowId, includeSystem, includeVoided, limit, offset, opts) => {
    // Whole numbers only: NaN or 1.5 would reach LIMIT/OFFSET (Q-056)
    const safeLimit = Number.isInteger(limit) ? Math.min(Math.max(limit as number, 1), 1000) : 200
    const safeOffset = Number.isInteger(offset) ? Math.max(offset as number, 0) : 0
    const f = caseLogFilter(rowId, includeSystem, includeVoided, opts)
    if (!f) return unknownKind()
    // Pinned first, then by the day it happened (then when it was written); searching and
    // "oldest first" happen here so they cover every note, not just the loaded page (1.31)
    const order = opts?.oldestFirst
      ? 'is_pinned DESC, occurred_at ASC, created_at ASC, id ASC'
      : 'is_pinned DESC, occurred_at DESC, created_at DESC, id DESC'
    const sql = `SELECT ${CASE_LOG_COLS} FROM case_log WHERE ${f.where} ORDER BY ${order} LIMIT ? OFFSET ?`
    const entries = cachedStmt(`case_log_get_${f.key}_${opts?.oldestFirst ? 'asc' : 'desc'}`, sql).all(...f.params, safeLimit, safeOffset) as CaseLogEntry[]
    return ok(entries)
  })

  define(IPC.CASE_LOG_COUNT, [idArg(), z.custom<boolean | undefined>(), z.custom<boolean | undefined>(), z.custom<CaseLogQuery | undefined>()], (rowId, includeSystem, includeVoided, opts) => {
    const f = caseLogFilter(rowId, includeSystem, includeVoided, opts)
    if (!f) return unknownKind()
    const r = cachedStmt(`case_log_count_${f.key}`, `SELECT COUNT(*) AS n FROM case_log WHERE ${f.where}`).get(...f.params) as { n: number }
    return ok(r.n)
  })

  // The notes log asked CASE_LOG_COUNT four times on every load; this is the same four in one pass.
  // changes: every line Pulse wrote (what "Notes only" hides); checklist: how many of those are checklist lines
  define(IPC.CASE_LOG_COUNTS, [idArg(), z.custom<boolean | undefined>(), z.custom<boolean | undefined>(), z.custom<CaseLogQuery | undefined>()], (rowId, includeSystem, includeVoided, opts) => {
    const f = caseLogFilter(rowId, includeSystem, includeVoided, opts)
    if (!f) return unknownKind()
    const r = cachedStmt(`case_log_counts_${f.key}`, `
      SELECT COUNT(CASE WHEN ${f.where} THEN 1 END) AS total,
             COUNT(CASE WHEN log_type = 'system' AND voided_at IS NULL THEN 1 END) AS changes,
             COUNT(CASE WHEN ${CHECKLIST_LINE} AND voided_at IS NULL THEN 1 END) AS checklist,
             COUNT(CASE WHEN voided_at IS NOT NULL THEN 1 END) AS voided
      FROM case_log WHERE row_id = ?
    `).get(...f.params, rowId) as CaseLogCounts
    return ok({ total: r.total, changes: r.changes, checklist: r.checklist, voided: r.voided })
  })

  // occurredOn: the day it happened when that isn't today (a visit written up the next morning)
  // The type's and content's messages use the workspace words, so they and the checks after them stay in the body
  define(IPC.CASE_LOG_CREATE, [
    idArg(), z.custom<string>(), z.custom<string>(), z.custom<string | null>(), z.custom<NoteMeasures | undefined>(), z.custom<string | null | undefined>(),
    z.boolean('Invalid request').optional(),
  ], (rowId, content, logType, followUpDate, measures, occurredOn, clearDraft) => {
    // New notes take an active type; archived ones only come back through restore (undo)
    if (!isValidLogType(logType)) return fail(`That kind of ${word('activity')} isn't available any more. Pick another and try again.`)
    if (typeof content !== 'string' || content.length > 100_000) return fail(`That ${word('activity')} is too long (max 100,000 characters).`)
    if (followUpDate != null && !/^\d{4}-\d{2}-\d{2}$/.test(followUpDate)) return fail('Invalid follow-up date format')
    const m = validMeasures(measures)
    if (typeof m === 'string') return fail(m)
    const extra = cleanExtraMeasures(measures?.extra)
    if (extra && typeof extra === 'object') return fail(extra.error)
    const day = checkOccurredOn(occurredOn)
    if (day && typeof day === 'object') return fail(day.error)
    const noteDay = day ?? localDateString()
    const db = getDb()
    // The note and the dates it moves are saved together: a note saying "Visit" while
    // "Last Visit" never moved would be wrong without anyone knowing (AUDIT-105)
    const { entry, updated_dates } = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO case_log (row_id, content, log_type, follow_up_date, minutes, miles, extra_measures, occurred_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
      `).run(rowId, content, logType, followUpDate ?? null, m.minutes, m.miles, extra, occurredTimestamp(noteDay))
      const entry = db.prepare(`SELECT ${CASE_LOG_COLS} FROM case_log WHERE id = ?`).get(result.lastInsertRowid) as CaseLogEntry
      // A date column can follow notes of chosen types ("Last Face-to-Face" ← Visit), set to the day it happened
      const updated_dates: NoteDateUpdate[] = applyNoteDateUpdates(rowId, logType, noteDay, entry.id)
      // Only the composer consumes a draft. A system entry leaves it in place.
      if (clearDraft) db.prepare('DELETE FROM settings WHERE key = ?').run(`${NOTE_DRAFT_PREFIX}${rowId}`)
      return { entry, updated_dates }
    })()
    notifyCaseLogChanged(rowId)
    return ok({ ...entry, updated_dates })
  }, { write: true })

  define(IPC.CASE_LOG_UPDATE, [idArg(), z.custom<string>()], (id, content) => {
    if (typeof content !== 'string' || content.length > 100_000) return fail(`That ${word('activity')} is too long (max 100,000 characters).`)
    // Emptying a note isn't a way to remove it: it would leave a blank entry in the record (R-13)
    if (!content.trim()) return fail(`${word('activity', { cap: true })} can't be empty. To remove one, use Void.`)
    const db = getDb()
    db.transaction(() => {
      // Keep every earlier version (case_log_edits) so edits never erase the record.
      // original_content still holds the very first version for older UI paths.
      const current = cachedStmt('case_log_content', 'SELECT content, occurred_at FROM case_log WHERE id = ?').get(id) as { content: string; occurred_at: string | null } | undefined
      if (current && current.content !== content) {
        cachedStmt('case_log_edit_insert', "INSERT INTO case_log_edits (case_log_id, content, occurred_at, replaced_at) VALUES (?, ?, ?, datetime('now'))").run(id, current.content, current.occurred_at)
      }
      db.prepare(`
        UPDATE case_log
        SET content          = ?,
            updated_at       = datetime('now'),
            original_content = COALESCE(original_content, content),
            edited_at        = datetime('now')
        WHERE id = ?
      `).run(content, id)
    })()
    const entry = cachedStmt('case_log_row_id', 'SELECT row_id FROM case_log WHERE id = ?').get(id) as { row_id: number } | undefined
    if (entry) notifyCaseLogChanged(entry.row_id)
    return ok(true)
  }, { write: true })

  define(IPC.CASE_LOG_DELETE, [idArg(), z.boolean('Invalid request').optional()], (id, voidIfExpired) => {
    const db = getDb()
    // Records integrity: only a note written in the last few minutes (a typo, the
    // wrong client) can be deleted outright. Older notes are voided instead, which
    // keeps them in the record.
    const note = cachedStmt('case_log_recent', `SELECT row_id, voided_at, created_at >= datetime('now', ?) AS recent FROM case_log WHERE id = ?`)
      .get(`-${CASE_NOTE_DELETE_WINDOW_MINUTES} minutes`, id) as { row_id: number; voided_at: string | null; recent: number } | undefined
    if (!note || (voidIfExpired && note.voided_at !== null)) return fail(`That ${word('activity')} is no longer available.`)
    if (!note.recent && !voidIfExpired) {
      return fail(`${word('activity', { many: true, cap: true })} older than ${CASE_NOTE_DELETE_WINDOW_MINUTES} minutes can't be deleted. Void it instead: it's kept but hidden.`)
    }
    // Dates the note moved go back first (L-05)
    const reverted_dates = db.transaction((): NoteDateRevert[] => {
      const reverted = revertNoteDates(id)
      // Only a replay can take this path. Ordinary Delete keeps its refusal.
      if (note.recent) db.prepare('DELETE FROM case_log WHERE id = ?').run(id)
      else db.prepare("UPDATE case_log SET voided_at = datetime('now'), voided_reason = 'Undone' WHERE id = ?").run(id)
      return reverted
    })()
    notifyCaseLogChanged(note.row_id)
    return ok(note.recent ? { reverted_dates } : { reverted_dates, voided: true })
  }, { write: true })

  define(IPC.CASE_LOG_GET_EDITS, [idArg()], (id) => {
    const edits = cachedStmt('case_log_edits_get', 'SELECT content, occurred_at, replaced_at FROM case_log_edits WHERE case_log_id = ? ORDER BY replaced_at ASC, id ASC')
      .all(id) as Array<{ content: string; occurred_at: string | null; replaced_at: string }>
    return ok(edits)
  })

  define(IPC.CASE_LOG_TOGGLE_PIN, [idArg(), z.boolean('Invalid request')], (id, pinned) => {
    const db = getDb()
    const rowId = db.transaction(() => {
      const entry = cachedStmt('case_log_row_id', 'SELECT row_id FROM case_log WHERE id = ?').get(id) as { row_id: number } | undefined
      db.prepare('UPDATE case_log SET is_pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id)
      return entry?.row_id ?? null
    })()
    if (rowId) notifyCaseLogChanged(rowId)
    return ok(true)
  }, { write: true })

  define(IPC.CASE_LOG_VOID, [idArg(), textArg('Invalid void reason', { max: 1000 })], (id, reason) => {
    const db = getDb()
    // A voided note no longer counts, so the dates it moved go back (L-05)
    const { rowId, reverted_dates } = db.transaction(() => {
      const entry = cachedStmt('case_log_row_id', 'SELECT row_id FROM case_log WHERE id = ?').get(id) as { row_id: number } | undefined
      db.prepare(`UPDATE case_log SET voided_at = datetime('now'), voided_reason = ? WHERE id = ?`).run(reason ?? 'Voided', id)
      return { rowId: entry?.row_id ?? null, reverted_dates: revertNoteDates(id) }
    })()
    if (rowId) notifyCaseLogChanged(rowId)
    return ok({ reverted_dates })
  }, { write: true })

  define(IPC.CASE_LOG_UNVOID, [idArg(), z.object({ logRestore: z.boolean().optional(), undoOnly: z.boolean().optional() }, 'Invalid request').optional()], (id, opts) => {
    const db = getDb()
    if (opts?.undoOnly && !db.prepare("SELECT 1 FROM case_log WHERE id = ? AND voided_at IS NOT NULL AND voided_reason = 'Undone'").get(id)) {
      return fail(`That ${word('activity')} is no longer available.`)
    }
    // Counting again, it moves its dates again
    const { rowId, updated_dates } = db.transaction(() => {
      const entry = db.prepare('SELECT row_id, log_type, occurred_at, voided_at, voided_reason FROM case_log WHERE id = ?').get(id) as { row_id: number; log_type: string; occurred_at: string | null; voided_at: string | null; voided_reason: string | null } | undefined
      db.prepare(`UPDATE case_log SET voided_at = NULL, voided_reason = NULL WHERE id = ?`).run(id)
      const moved = entry?.voided_at && entry.occurred_at ? applyNoteDateUpdates(entry.row_id, entry.log_type, localDayOf(entry.occurred_at), id) : []
      // "Restore" on a voided note leaves a trace on the timeline and in the audit trail (R-14);
      // Undo of a void just puts it back
      if (entry?.voided_at && opts?.logRestore === true) {
        db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))")
          .run(entry.row_id, `A voided ${word('activity')} was restored${entry.voided_reason ? ` (it was voided: ${entry.voided_reason})` : ''}`)
      }
      return { rowId: entry?.row_id ?? null, updated_dates: moved }
    })()
    if (rowId) notifyCaseLogChanged(rowId)
    return ok({ updated_dates })
  }, { write: true })

  define(IPC.CASE_LOG_COMPLETE_FOLLOWUP, [idArg()], (id) => {
    const db = getDb()
    let sysLogId: number | null = null
    let rowId: number | null = null
    const completeFollowUp = db.transaction(() => {
      const entry = db.prepare('SELECT row_id, follow_up_date, content FROM case_log WHERE id = ?').get(id) as
        { row_id: number; follow_up_date: string | null; content: string } | undefined
      db.prepare(`
        UPDATE case_log SET follow_up_completed = 1, updated_at = datetime('now') WHERE id = ?
      `).run(id)
      if (entry) {
        rowId = entry.row_id
        const dateStr = entry.follow_up_date
          ? ymdLocalDate(entry.follow_up_date).toLocaleDateString()
          : ''
        const snippet = entry.content.length > 60 ? entry.content.slice(0, 60).trimEnd() + '…' : entry.content
        const content = `Follow-up completed${dateStr ? ` (due ${dateStr})` : ''}: "${snippet}"`
        const logResult = db.prepare(`
          INSERT INTO case_log (row_id, content, log_type, created_at, updated_at)
          VALUES (?, ?, 'system', datetime('now'), datetime('now'))
        `).run(entry.row_id, content)
        sysLogId = logResult.lastInsertRowid as number
      }
    })
    completeFollowUp()
    if (rowId) notifyCaseLogChanged(rowId)
    return ok({ sysLogId })
  }, { write: true })

  define(IPC.CASE_LOG_UNCOMPLETE_FOLLOWUP, [idArg()], (id) => {
    const db = getDb()
    const entry = cachedStmt('case_log_row_id', 'SELECT row_id FROM case_log WHERE id = ?').get(id) as { row_id: number } | undefined
    db.prepare(`UPDATE case_log SET follow_up_completed = 0, updated_at = datetime('now') WHERE id = ?`).run(id)
    if (entry) notifyCaseLogChanged(entry.row_id)
    return ok(true)
  }, { write: true })

  // The entry is checked in the body, field by field, as before
  define(IPC.CASE_LOG_RESTORE, [z.custom<RestoredNote>()], (entry) => {
    if (!entry || !validId(entry.id) || !validId(entry.row_id)) return fail('Invalid entry format')
    if (typeof entry.content !== 'string' || entry.content.length > 100_000) return fail('Content missing or too large')
    if (!isValidLogType(entry.log_type, { allowArchived: true })) return fail(`Invalid log type: ${entry.log_type}`)
    if (entry.created_at) {
      const d = new Date(entry.created_at)
      if (isNaN(d.getTime())) return fail('Invalid created_at date')
      const now = Date.now()
      if (d.getTime() > now + 365 * 86400000 || d.getTime() < new Date('2020-01-01').getTime()) {
        return fail('created_at out of valid range')
      }
    }
    if (entry.occurred_at != null && (typeof entry.occurred_at !== 'string' || isNaN(new Date(entry.occurred_at).getTime()))) return fail('Invalid occurred_at date')
    const db = getDb()
    // Verify the ID doesn't collide with an existing record to prevent overwriting
    const existing = db.prepare('SELECT id FROM case_log WHERE id = ?').get(entry.id)
    if (existing) return fail(`That ${word('activity')} is already there.`)
    const restoredMeasures = validMeasures({ minutes: entry.minutes, miles: entry.miles })
    // A number archived since the note was written still comes back with it
    const restoredExtra = cleanExtraMeasures(parseExtraMeasures(entry.extra_measures), { allowArchived: true })
    if (restoredExtra && typeof restoredExtra === 'object') return fail(restoredExtra.error)
    if (typeof restoredMeasures === 'string') return fail(restoredMeasures)
    db.prepare(`
      INSERT INTO case_log
      (id, row_id, content, log_type, is_pinned, follow_up_date, follow_up_completed, voided_at, voided_reason, created_at, occurred_at, minutes, miles, extra_measures, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(entry.id, entry.row_id, entry.content, entry.log_type, entry.is_pinned, entry.follow_up_date ?? null, entry.follow_up_completed, entry.voided_at ?? null, entry.voided_reason ?? null, entry.created_at, entry.occurred_at ?? null, restoredMeasures.minutes, restoredMeasures.miles, restoredExtra)
    // Back in the record, it moves its dates again
    let updated_dates: NoteDateUpdate[] = []
    if (!entry.voided_at) {
      const back = db.prepare('SELECT occurred_at FROM case_log WHERE id = ?').get(entry.id) as { occurred_at: string }
      try { updated_dates = applyNoteDateUpdates(entry.row_id, entry.log_type, localDayOf(back.occurred_at), entry.id) } catch (err) { logNonFatal('ipc-caselog', 'note date updates', err) }
    }
    notifyCaseLogChanged(entry.row_id)
    return ok({ updated_dates })
  }, { write: true })

  // Time and mileage can be corrected after the fact (the note text has its own edit history)
  define(IPC.CASE_LOG_SET_MEASURES, [idArg(), z.custom<NoteMeasures>()], (id, measures) => {
    const m = validMeasures(measures)
    if (typeof m === 'string') return fail(m)
    const row = getDb().prepare('SELECT row_id FROM case_log WHERE id = ?').get(id) as { row_id: number } | undefined
    if (!row) return fail('Note not found')
    // Custom numbers change only when given; archived ones already on the note may stay
    const extra = measures && 'extra' in measures ? cleanExtraMeasures(measures.extra, { allowArchived: true }) : undefined
    if (extra && typeof extra === 'object') return fail(extra.error)
    // updated_at is left alone: it marks the note text as edited
    if (extra === undefined) getDb().prepare('UPDATE case_log SET minutes = ?, miles = ? WHERE id = ?').run(m.minutes, m.miles, id)
    else getDb().prepare('UPDATE case_log SET minutes = ?, miles = ?, extra_measures = ? WHERE id = ?').run(m.minutes, m.miles, extra, id)
    notifyCaseLogChanged(row.row_id)
    return ok(true)
  }, { write: true })

  // The day a note happened can be corrected; the day it had before is kept in its edit history
  define(IPC.CASE_LOG_SET_OCCURRED, [idArg(), z.custom<string>()], (id, occurredOn) => {
    const day = checkOccurredOn(occurredOn)
    if (day === null || typeof day === 'object') return fail(day?.error ?? 'Choose the day it happened.')
    const db = getDb()
    const note = db.prepare('SELECT row_id, content, log_type, occurred_at, voided_at FROM case_log WHERE id = ?').get(id) as
      { row_id: number; content: string; log_type: string; occurred_at: string | null; voided_at: string | null } | undefined
    if (!note) return fail('Note not found')
    if (note.log_type === 'system') return fail("Pulse's own entries keep their date.")
    if (note.occurred_at && localDayOf(note.occurred_at) === day) return ok({ occurred_at: note.occurred_at, updated_dates: [] as NoteDateUpdate[], reverted_dates: [] as NoteDateRevert[] })
    const occurred_at = occurredTimestamp(day)
    db.transaction(() => {
      db.prepare("INSERT INTO case_log_edits (case_log_id, content, occurred_at, replaced_at) VALUES (?, ?, ?, datetime('now'))").run(id, note.content, note.occurred_at)
      db.prepare(`UPDATE case_log SET occurred_at = ?, updated_at = datetime('now'), original_content = COALESCE(original_content, content),
        edited_at = datetime('now') WHERE id = ?`).run(occurred_at, id)
    })()
    // The dates it moved follow it: put back, then moved again from the new day
    let updated_dates: NoteDateUpdate[] = []
    let reverted_dates: NoteDateRevert[] = []
    if (!note.voided_at) {
      try {
        db.transaction(() => {
          reverted_dates = revertNoteDates(id)
          updated_dates = applyNoteDateUpdates(note.row_id, note.log_type, day, id)
        })()
      } catch (err) { logNonFatal('ipc-caselog', 'note date updates', err) }
    }
    notifyCaseLogChanged(note.row_id)
    return ok({ occurred_at, updated_dates, reverted_dates })
  }, { write: true })

  // ── Scrap Notes ─────────────────────────────────────────────────────────────
  define(IPC.SCRAP_NOTE_GET, [idArg()], (rowId) => {
    const note = getDb().prepare('SELECT * FROM scrap_notes WHERE row_id = ?').get(rowId)
    return ok(note ?? null)
  })

  define(IPC.SCRAP_NOTE_UPDATE, [idArg(), textArg('Scratch notes can be up to 500,000 characters.', { max: 500_000 })], (rowId, content) => {
    getDb().prepare(`
      INSERT INTO scrap_notes (row_id, content, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(row_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at
    `).run(rowId, content)
    return ok(true)
  }, { write: true })
}
