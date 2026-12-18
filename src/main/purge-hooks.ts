import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Called inside the transaction that permanently deletes records, before the rows go,
 * by the 30-day Trash purge in database.ts. list-trash.ts registers here so purged
 * records are also scrubbed from Trash snapshots. A separate module with no imports,
 * because list-trash imports database.ts and database.ts can't import it back.
 */
export const rowsPurgedHooks: Array<(rowIds: number[]) => void> = []

function inChunks(ids: number[], fn: (chunk: number[], marks: string) => void): void {
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    fn(chunk, chunk.map(() => '?').join(','))
  }
}

/**
 * What the foreign keys don't take with records deleted for good (Q-030). Every
 * permanent delete (Delete forever, Empty the Trash, a list deleted for good, the
 * 30-day purge) calls this in its transaction, before the rows go.
 *
 * A repeating appointment's series keeps its record id inside its template, with
 * the title, location and notes, so no cascade reaches it.
 */
export function purgeRecordLeftovers(db: Database, rowIds: number[]): void {
  if (!rowIds.length) return
  const del = (marks: string) => db.prepare(`DELETE FROM appointment_series WHERE json_extract(template, '$.row_id') IN (${marks})`)
  inChunks(rowIds, (chunk, marks) => { del(marks).run(...chunk) })
  rememberPurgedAppointments(db, rowIds)
  // A form's note that it was used on a record ("form_used:<formId>:<rowId>", FORM_USED_PREFIX in shared/forms.ts)
  const gone = new Set(rowIds)
  const used = (db.prepare("SELECT key FROM settings WHERE substr(key, 1, 10) = 'form_used:'").all() as Array<{ key: string }>)
    .filter(r => gone.has(Number(r.key.slice(r.key.lastIndexOf(':') + 1))))
  const delUsed = db.prepare('DELETE FROM settings WHERE key = ?')
  for (const r of used) delUsed.run(r.key)
  // What a record's answers carried elsewhere ("form_carry:<rowId>", form-carry.ts): nothing more happens once it's gone
  for (const id of rowIds) {
    delUsed.run(`form_carry:${id}`)
    delUsed.run(`form_carry_reset:${id}`)
  }
  // An unsent note ("note_draft:<rowId>", note-drafts.ts): its text mustn't outlive the record
  for (const id of rowIds) delUsed.run(`note_draft:${id}`)
}

/**
 * After the rows went: link history kept only for records that are now all gone
 * (no live record's audit trail can show it), and pinned dashboard reports whose
 * report went with a deleted list, and the saved bookkeeper matches of a list deleted
 * for good. History with one live end stays: that record's audit trail still shows the
 * link, to "(deleted)".
 */
export function pruneAfterPurge(db: Database, rowIds: number[]): void {
  scheduleReclaimFreePages(db)
  // A list's saved "Export for your bookkeeper…" matches ("bookkeeper_presets:<list id>",
  // bookkeeper-export.ts) go with the list once it is deleted for good; a list in the
  // Trash still has its row, so its matches are there when it comes back
  db.prepare(`DELETE FROM settings WHERE substr(key, 1, ${BOOKKEEPER_PREFIX.length}) = '${BOOKKEEPER_PREFIX}'
    AND CAST(substr(key, ${BOOKKEEPER_PREFIX.length + 1}) AS INTEGER) NOT IN (SELECT id FROM grids)`).run()
  // Unsent notes of records already gone (a purge from before drafts went with their record);
  // this also runs on every unlock, with the 30-day purge
  db.prepare(`DELETE FROM settings WHERE substr(key, 1, ${NOTE_DRAFT_KEY.length}) = '${NOTE_DRAFT_KEY}'
    AND CAST(substr(key, ${NOTE_DRAFT_KEY.length + 1}) AS INTEGER) NOT IN (SELECT id FROM rows)`).run()
  if (rowIds.length) {
    inChunks(rowIds, (chunk, marks) => {
      db.prepare(`DELETE FROM record_link_history WHERE (from_row_id IN (${marks}) OR to_row_id IN (${marks}))
        AND NOT EXISTS (SELECT 1 FROM rows WHERE id = from_row_id) AND NOT EXISTS (SELECT 1 FROM rows WHERE id = to_row_id)`).run(...chunk, ...chunk)
    })
  }
  const pinned = db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string } | undefined
  if (!pinned) return
  let ids: unknown
  try { ids = JSON.parse(pinned.value) } catch { return }
  if (!Array.isArray(ids)) return
  const exists = db.prepare('SELECT 1 FROM report_definitions WHERE id = ?')
  const next = ids.filter(id => typeof id === 'number' && exists.get(id))
  if (next.length !== ids.length) db.prepare("UPDATE settings SET value = ? WHERE key = 'dashboard_reports'").run(JSON.stringify(next))
}

/** REMOVED_KEY in appointments.ts (this module has no imports) */
const REMOVED_APPOINTMENTS_KEY = 'calendar_removed_appointments'

/**
 * A record's appointments go with it (foreign key). While it sat in the Trash, a calendar
 * file sent its scheduled and cancelled ones as cancelled; remember them as removed, as
 * appointments.ts does for one deleted by hand, so the next file still cancels them in a
 * calendar that imported them, instead of dropping them without a word.
 */
function rememberPurgedAppointments(db: Database, rowIds: number[]): void {
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const gone: Array<{ id: number; start_at: string; end_at: string | null; all_day: number; removed: string; event: number }> = []
  inChunks(rowIds, (chunk, marks) => {
    gone.push(...(db.prepare(`SELECT id, start_at, end_at, all_day FROM appointments WHERE status IN ('scheduled', 'cancelled') AND row_id IN (${marks}) ORDER BY id`)
      .all(...chunk) as Array<{ id: number; start_at: string; end_at: string | null; all_day: number }>).map(a => ({ ...a, removed: today, event: 0 })))
  })
  if (gone.length === 0) return
  const raw = (db.prepare('SELECT value FROM settings WHERE key = ?').get(REMOVED_APPOINTMENTS_KEY) as { value: string } | undefined)?.value
  let kept: unknown[] = []
  try { const v = raw ? JSON.parse(raw) as unknown : []; kept = Array.isArray(v) ? v : [] } catch { kept = [] }
  const ids = new Set(gone.map(g => g.id))
  // appointments.ts keeps the newest 5000 and drops those past 30 days on its next write and on every read
  const next = [...kept.filter(r => !ids.has((r as { id?: unknown }).id as number)), ...gone].slice(-5000)
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(REMOVED_APPOINTMENTS_KEY, JSON.stringify(next))
}

/** NOTE_DRAFT_PREFIX in shared/noteDraft.ts (this module has no imports) */
const NOTE_DRAFT_KEY = 'note_draft:'

/** The settings key prefix of a list's saved bookkeeper matches (bookkeeper-export.ts presetKey) */
export const BOOKKEEPER_PREFIX = 'bookkeeper_presets:'

const RECLAIM_PAGES_PER_STEP = 512   // 2 MB at 4 KB pages: short enough not to stall the window
let reclaimTimer: ReturnType<typeof setTimeout> | null = null
let reclaimDb: Database | null = null

/**
 * After something is deleted for good: give the freed pages back so the file
 * shrinks and what was deleted no longer sits in it (A22-12). Runs shortly
 * after, outside the delete's transaction, a few megabytes at a time until the
 * free list is empty; stops if the database closes. Best effort: a failure
 * only means the space is reclaimed later (the unlock clean-up does some too).
 */
export function scheduleReclaimFreePages(db: Database, delayMs = 1000): void {
  // One pending run per open database; a run left for a closed one is replaced
  if (reclaimTimer && reclaimDb === db) return
  if (reclaimTimer) clearTimeout(reclaimTimer)
  reclaimDb = db
  const step = (): void => {
    if (reclaimDb !== db) return  // replaced by a run for a newer connection
    reclaimTimer = null
    try {
      if (!db.open) return
      db.pragma(`incremental_vacuum(${RECLAIM_PAGES_PER_STEP})`)
      if (Number(db.pragma('freelist_count', { simple: true })) > 0) reclaimTimer = setTimeout(step, 0)
    } catch {
      // Busy or closing: the next purge or unlock tries again
    }
  }
  reclaimTimer = setTimeout(step, delayMs)
  reclaimTimer.unref?.()
}
