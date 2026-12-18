/**
 * How Pulse tells an untouched sample entry from one the user has made their
 * own. Shared by sample-data.ts and migration 047, so it has no dependency
 * on the open database or on Electron.
 *
 * Each sample row keeps a fingerprint of its cells as loaded, plus the highest
 * id in each table that can hang off a record at that moment. Anything newer on
 * the row (a note, a file, an appointment, a link…) was added by the user.
 *
 * Careful (AUDIT-109): migration 047 imports trackSampleRows, so it runs this
 * live code against a v46/v47 database. Before changing anything here to read
 * a table or column added after schema v47, first freeze a copy of the current
 * logic for 047 (e.g. sample-marks-v47.ts) and point the migration at it.
 * tests/migration-047.test.ts covers the upgrade.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { createHash } from 'node:crypto'
import { NOTE_DRAFT_PREFIX } from '../shared/noteDraft'

/** A restored sample may receive a different auto number without a single user edit. */
const FINGERPRINT_SQL = `SELECT
  COALESCE((SELECT group_concat(column_id || ':' || value, char(30)) FROM (
    SELECT c.column_id, c.value FROM cells c JOIN columns col ON col.id = c.column_id
    WHERE c.row_id = r.id AND col.column_type != 'auto_number' AND c.value IS NOT NULL AND c.value != '' ORDER BY c.column_id)), '')
  || char(29) || COALESCE(r.acuity_level_id, '') || char(29) || COALESCE(r.manual_contacts, '') AS fp
FROM rows r WHERE r.id = ?`

export function sampleFingerprint(db: Database, rowId: number): string {
  return (db.prepare(FINGERPRINT_SQL).get(rowId) as { fp: string } | undefined)?.fp ?? ''
}

/**
 * Whether a sample row's cells still read as they did when it was loaded.
 * Ignore deleted columns and auto numbers saved in older fingerprints.
 */
export function sampleFingerprintMatches(db: Database, rowId: number, stored: string): boolean {
  const now = sampleFingerprint(db, rowId)
  if (now === stored) return true
  const [cells = '', ...rest] = stored.split('\u001d')
  const pairs = cells === '' ? [] : cells.split('\u001e')
  const ids = [...new Set(pairs.map(p => Number(p.slice(0, p.indexOf(':')))))].filter(Number.isInteger)
  if (ids.length === 0) return false
  const exists = db.prepare("SELECT 1 FROM columns WHERE id = ? AND column_type != 'auto_number'")
  const live = new Set(ids.filter(id => exists.get(id)))
  if (live.size === ids.length) return false
  const kept = pairs.filter(p => live.has(Number(p.slice(0, p.indexOf(':')))))
  return now === [kept.join('\u001e'), ...rest].join('\u001d')
}

/**
 * Run a change to a whole list (deleting, restoring or retyping a column,
 * renaming a choice) without it counting as an edit to its sample entries:
 * entries untouched before the change are re-fingerprinted after it.
 */
export function keepSamplesUntouched<T>(db: Database, gridId: number, change: () => T): T {
  const tracked = db.prepare('SELECT row_id, fingerprint FROM sample_rows WHERE grid_id = ?').all(gridId) as Array<{ row_id: number; fingerprint: string }>
  const untouched = tracked.filter(r => sampleFingerprintMatches(db, r.row_id, r.fingerprint)).map(r => r.row_id)
  const result = change()
  const update = db.prepare('UPDATE sample_rows SET fingerprint = ? WHERE row_id = ?')
  for (const id of untouched) update.run(sampleFingerprint(db, id), id)
  return result
}

export interface SampleMarks {
  log: number; file: number; appt: number; series: number; item: number; link: number; contact: number
  visits?: Record<number, string>
}

// An appointment edit keeps its id and can land in the same second as
// creation. Compare the original fields without keeping a copy of the text.
const VISIT_FIELDS = 'json_array(title, start_at, end_at, all_day, location, activity_type_key, status, notes)'
const visitDigest = (fields: string) => createHash('sha256').update(fields).digest('base64')

function appointmentChanged(db: Database, rowId: number, m: SampleMarks): boolean {
  const visits = db.prepare(`SELECT id, series_id, ${VISIT_FIELDS} AS fields,
    (updated_at != created_at OR is_exception = 1 OR COALESCE(trim(notes), '') != '') AS edited
    FROM appointments WHERE row_id = ?`).all(rowId) as Array<{ id: number; series_id: number | null; fields: string; edited: number }>
  return visits.some(v => {
    // A weekly series can add occurrences by itself.
    if (v.id > m.appt) return v.series_id === null || v.series_id > m.series || !!v.edited
    // Historical imports have no original fields to compare. Err on the
    // side of keeping the record if there's a note or evidence of an edit.
    return m.visits ? m.visits[v.id] !== visitDigest(v.fields) : !!v.edited
  })
}

/** The highest id in each table right now; rows added after this are the user's */
export function currentSampleMarks(db: Database): SampleMarks {
  const max = (table: string) => (db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).get() as { n: number }).n
  return {
    log: max('case_log'), file: max('attachments'), appt: max('appointments'), series: max('appointment_series'),
    item: max('checklist_items'), link: max('record_links'), contact: max('provider_client_links'),
  }
}

export function parseSampleMarks(json: string | null): SampleMarks {
  const zero: SampleMarks = { log: 0, file: 0, appt: 0, series: 0, item: 0, link: 0, contact: 0 }
  try { return { ...zero, ...(JSON.parse(json || '{}') as Partial<SampleMarks>) } } catch { return zero }
}

/** Start tracking rows as sample data (call once they're fully loaded) */
export function trackSampleRows(db: Database, rowIds: number[], fromTemplate = false): void {
  if (rowIds.length === 0) return
  const marks = currentSampleMarks(db)
  // Only a fresh template load knows which appointment details were
  // supplied. Migration 047 sees existing records that may already be edited.
  const visits = new Map<number, Record<number, string>>()
  if (fromTemplate && marks.appt) {
    const appts = db.prepare(`SELECT id, row_id, ${VISIT_FIELDS} AS fields FROM appointments
      WHERE row_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rowIds)) as Array<{ id: number; row_id: number; fields: string }>
    for (const appt of appts) {
      const row = visits.get(appt.row_id) ?? {}
      row[appt.id] = visitDigest(appt.fields)
      visits.set(appt.row_id, row)
    }
  }
  const gridOf = db.prepare('SELECT grid_id FROM rows WHERE id = ?')
  const ins = db.prepare('INSERT OR REPLACE INTO sample_rows (row_id, grid_id, fingerprint, marks, asked) VALUES (?, ?, ?, ?, 0)')
  for (const id of rowIds) {
    const g = gridOf.get(id) as { grid_id: number } | undefined
    if (g) ins.run(id, g.grid_id, sampleFingerprint(db, id), JSON.stringify({ ...marks, visits: fromTemplate ? visits.get(id) ?? {} : undefined }))
  }
}

/**
 * Whether the user has added something to this sample row since it was loaded:
 * a note (or edited a made-up one), a file, an appointment, a checklist item,
 * a link to another record, a linked contact or scratch-pad text.
 */
export function sampleRowHasUserAdditions(db: Database, rowId: number, m: SampleMarks): boolean {
  const any = (sql: string, ...args: unknown[]) => !!db.prepare(sql).get(...args)
  return any("SELECT 1 FROM case_log WHERE row_id = ? AND ((id > ? AND log_type != 'system') OR edited_at IS NOT NULL) LIMIT 1", rowId, m.log)
    || any('SELECT 1 FROM attachments WHERE row_id = ? AND id > ? LIMIT 1', rowId, m.file)
    || appointmentChanged(db, rowId, m)
    || any('SELECT 1 FROM checklist_items WHERE row_id = ? AND id > ? LIMIT 1', rowId, m.item)
    || any('SELECT 1 FROM record_links WHERE (from_row_id = ? OR to_row_id = ?) AND id > ? LIMIT 1', rowId, rowId, m.link)
    || any('SELECT 1 FROM provider_client_links WHERE row_id = ? AND id > ? LIMIT 1', rowId, m.contact)
    || any('SELECT 1 FROM settings WHERE key = ?', NOTE_DRAFT_PREFIX + rowId)
    || any("SELECT 1 FROM scrap_notes WHERE row_id = ? AND trim(COALESCE(content, '')) NOT IN ('', '<p></p>') LIMIT 1", rowId)
}
