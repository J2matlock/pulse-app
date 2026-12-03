/**
 * sample-data.ts — sample entries: tracking, answering for and removing them.
 *
 * Sample rows come from a template file whose "Add sample data" was ticked
 * (marked with markSampleRows). Older versions could also add a whole sample
 * list ("Sample caseload (not real clients)", recorded in app_meta under
 * `sample_data`); installs may still hold one, so it is still recognised,
 * counted and removed here. Nothing in this file creates sample data.
 */

import { getDb } from './database'
import { word } from './vocab'
import { trashList } from './list-trash'
import { parseSampleMarks, sampleFingerprintMatches, sampleRowHasUserAdditions, trackSampleRows } from './sample-marks'
import { LIVE_GRID, NOT_TRASHED_ROW, liveGrid } from '../shared/liveRecords'
import { autoNumberValue, DEFAULT_AUTO_NUMBER, parseAutoNumberConfig } from '../shared/autoNumber'

/** A name the sample list was given, now or by an older version, in whatever words were in use then */
export function isSampleGridName(name: string): boolean {
  return /^Sample .+ \(not real .+\)$/.test(name)
}
const META_KEY = 'sample_data'

/** Ids of every sample entry still tracked (live or in the Trash) */
export function getSampleRowIds(): number[] {
  return (getDb().prepare('SELECT row_id FROM sample_rows ORDER BY row_id').all() as Array<{ row_id: number }>).map(r => r.row_id)
}

/** "Keep this as a real entry?": keep makes it real; otherwise remember the answer so it isn't asked again */
export function answerSampleRow(rowId: number, answer: 'keep' | 'sample' | 'later'): void {
  const db = getDb()
  if (answer === 'keep') db.prepare('DELETE FROM sample_rows WHERE row_id = ?').run(rowId)
  else db.prepare('UPDATE sample_rows SET asked = ? WHERE row_id = ?').run(answer === 'sample' ? 1 : 2, rowId)
}

/** Start tracking rows a template file just added */
export function markSampleRows(rowIds: number[]): void {
  trackSampleRows(getDb(), rowIds)
}

interface SampleRecord {
  gridId: number
  alertRuleIds: number[]
  providerIds: number[]
  taskIds: number[]
}

function readRecord(): SampleRecord | null {
  const row = getDb().prepare('SELECT value FROM app_meta WHERE key = ?').get(META_KEY) as { value: string } | undefined
  if (!row) return null
  try { return JSON.parse(row.value) as SampleRecord } catch { return null }
}

/** The old sample list's grid id, if an install still has it. */
export function getSampleGridId(): number | null {
  const rec = readRecord()
  if (!rec) return null
  const exists = getDb().prepare(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`).get(rec.gridId)
  return exists ? rec.gridId : null
}

/** How many sample entries are still out (not in the Trash, on their own or with their list). */
export function countSampleRows(): number {
  return (getDb().prepare(`SELECT COUNT(*) AS n FROM sample_rows s JOIN rows r ON r.id = s.row_id
    JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID} WHERE ${NOT_TRASHED_ROW}`).get() as { n: number }).n
}

export interface SampleRemovalPlan {
  /** Untouched sample entries that go to the Trash */
  remove: number[]
  /** Sample entries the user changed, added to, or moved to another list: they stay as real ones */
  keep: number[]
  /** The user's own entries in the sample list (never removed; the list stays for them) */
  ownInSampleList: number
}

/** What "Remove sample data" would do right now */
export function planSampleRemoval(): SampleRemovalPlan {
  const db = getDb()
  const rows = db.prepare(`SELECT s.row_id, s.grid_id AS loaded_in, s.fingerprint, s.marks, s.asked, r.grid_id
    FROM sample_rows s JOIN rows r ON r.id = s.row_id JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID}
    WHERE ${NOT_TRASHED_ROW} ORDER BY s.row_id`)
    .all() as Array<{ row_id: number; loaded_in: number; fingerprint: string; marks: string; asked: number; grid_id: number }>
  const remove: number[] = []
  const keep: number[] = []
  for (const r of rows) {
    const moved = r.grid_id !== r.loaded_in
    // "It's just a sample" (when asked) outweighs edits; a move to another list never does
    const touched = moved || (r.asked !== 1 && (!sampleFingerprintMatches(db, r.row_id, r.fingerprint) || sampleRowHasUserAdditions(db, r.row_id, parseSampleMarks(r.marks))))
    ;(touched ? keep : remove).push(r.row_id)
  }
  const gridId = getSampleGridId()
  const ownInSampleList = gridId === null ? 0 : (db.prepare(`SELECT COUNT(*) AS n FROM rows r WHERE r.grid_id = ? AND ${NOT_TRASHED_ROW}
    AND NOT EXISTS (SELECT 1 FROM sample_rows s WHERE s.row_id = r.id)`).get(gridId) as { n: number }).n
  return { remove, keep, ownInSampleList }
}

export interface SampleRemovalResult {
  removed: number
  kept: number
  /** New name of the sample list when it stayed for the user's own entries */
  keptListName: string | null
}

/**
 * Recompute `config.next` for every `auto_number` column on `gridIds` as
 * `max(live non-trashed parsed number on that grid) + 1`, resetting to
 * `cfg.start ?? 1` when 0 live rows remain on that grid.
 */
function recomputeAutoNumbers(db: ReturnType<typeof getDb>, gridIds: Iterable<number>): void {
  const unique = [...new Set(gridIds)].filter(id => Number.isInteger(id) && id > 0)
  if (unique.length === 0) return
  const colsStmt = db.prepare("SELECT id, config FROM columns WHERE grid_id = ? AND column_type = 'auto_number'")
  const liveCountStmt = db.prepare(`SELECT COUNT(*) AS n FROM rows r JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID} WHERE r.grid_id = ? AND ${NOT_TRASHED_ROW}`)
  const valuesStmt = db.prepare(`SELECT c.value FROM cells c JOIN rows r ON r.id = c.row_id JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID} WHERE c.column_id = ? AND r.grid_id = ? AND ${NOT_TRASHED_ROW}`)
  const updateStmt = db.prepare('UPDATE columns SET config = ? WHERE id = ?')

  for (const gridId of unique) {
    const cols = colsStmt.all(gridId) as Array<{ id: number; config: string | null }>
    if (cols.length === 0) continue
    const liveRows = (liveCountStmt.get(gridId) as { n: number }).n
    for (const col of cols) {
      let rawObj: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(col.config || '{}') as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rawObj = parsed as Record<string, unknown>
      } catch { rawObj = {} }
      const cfg = parseAutoNumberConfig(rawObj)
      const start = Number.isSafeInteger(rawObj['start']) && (rawObj['start'] as number) > 0
        ? (rawObj['start'] as number)
        : DEFAULT_AUTO_NUMBER.next
      let next = start
      if (liveRows > 0) {
        const values = valuesStmt.all(col.id, gridId) as Array<{ value: string | null }>
        const max = values.reduce((m, v) => Math.max(m, autoNumberValue(v.value) ?? 0), 0)
        next = max > 0 ? max + 1 : start
      }
      if (next !== cfg.next) {
        updateStmt.run(JSON.stringify({ ...rawObj, prefix: cfg.prefix, pad: cfg.pad, next }), col.id)
      }
    }
  }
}

/**
 * Remove sample data, keeping anything the user made their own: untouched
 * sample entries go to the Trash, changed ones become real entries, and the
 * sample list stays (renamed) while it still holds anything of theirs.
 */
export function removeSampleData(): SampleRemovalResult {
  const db = getDb()
  return db.transaction((): SampleRemovalResult => {
    const plan = planSampleRemoval()
    // When nothing in the sample list is the user's, the list goes to the Trash whole, its entries with it
    const wholeList = sampleListIsAllSamples(plan.remove)
    const affectedGrids = new Set<number>()
    if (wholeList !== null) affectedGrids.add(wholeList)
    if (plan.remove.length > 0) {
      const gridOf = db.prepare('SELECT grid_id FROM rows WHERE id = ?')
      for (const id of plan.remove) {
        const r = gridOf.get(id) as { grid_id: number } | undefined
        if (r) affectedGrids.add(r.grid_id)
      }
    }
    const inList = db.prepare('SELECT 1 FROM rows WHERE id = ? AND grid_id = ?')
    const trash = db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
    for (const id of plan.remove) if (wholeList === null || !inList.get(id, wholeList)) trash.run(id)
    // Their weekly sample series stop making new visits (visits already made come back with a restore)
    const delSeries = db.prepare("DELETE FROM appointment_series WHERE json_extract(template, '$.row_id') = ? AND id <= ?")
    const marksOf = db.prepare('SELECT marks FROM sample_rows WHERE row_id = ?')
    for (const id of plan.remove) delSeries.run(id, parseSampleMarks((marksOf.get(id) as { marks: string }).marks).series)
    const untrack = db.prepare('DELETE FROM sample_rows WHERE row_id = ?')
    for (const id of plan.keep) untrack.run(id)
    const keptListName = removeSampleCaseload(wholeList !== null)
    recomputeAutoNumbers(db, affectedGrids)
    return { removed: plan.remove.length, kept: plan.keep.length, keptListName }
  })()
}

export interface SampleRestoreResult {
  restored: number
}

/**
 * Restore trashed sample entries back into their live lists and recompute
 * `config.next` for every `auto_number` column on affected grids.
 */
export function restoreSampleData(): SampleRestoreResult {
  const db = getDb()
  return db.transaction((): SampleRestoreResult => {
    const trashed = db.prepare(`
      SELECT r.id, r.grid_id
      FROM sample_rows s
      JOIN rows r ON r.id = s.row_id
      JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID}
      WHERE r.deleted_at IS NOT NULL
    `).all() as Array<{ id: number; grid_id: number }>
    if (trashed.length === 0) return { restored: 0 }
    const restoreRow = db.prepare("UPDATE rows SET is_active = CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END, deleted_at = NULL, updated_at = datetime('now') WHERE id = ? AND deleted_at IS NOT NULL")
    let restored = 0
    const affectedGrids = new Set<number>()
    for (const row of trashed) {
      if (restoreRow.run(row.id).changes > 0) {
        restored += 1
        affectedGrids.add(row.grid_id)
      }
    }
    recomputeAutoNumbers(db, affectedGrids)
    return { restored }
  })()
}

/**
 * The open sample list's id when everything in it is a sample about to be
 * removed (or already in the Trash) and none of its tasks are the user's;
 * otherwise null, and the list stays for the user's own entries.
 */
function sampleListIsAllSamples(removing: number[]): number | null {
  const rec = readRecord()
  const gridId = getSampleGridId()
  if (!rec || gridId === null) return null
  const db = getDb()
  const theirs = (db.prepare(`SELECT COUNT(*) AS n FROM rows r WHERE r.grid_id = ? AND r.id NOT IN (SELECT value FROM json_each(?))
    AND (${NOT_TRASHED_ROW} OR NOT EXISTS (SELECT 1 FROM sample_rows s WHERE s.row_id = r.id))`).get(gridId, JSON.stringify(removing)) as { n: number }).n
  const ownTasks = (db.prepare('SELECT COUNT(*) AS n FROM caseload_tasks WHERE grid_id = ? AND (id NOT IN (SELECT value FROM json_each(?)) OR updated_at != created_at)')
    .get(gridId, JSON.stringify(rec.taskIds)) as { n: number }).n
  return theirs === 0 && ownTasks === 0 ? gridId : null
}

/**
 * The sample list itself, once its entries are dealt with: moved to the Trash
 * with them when nothing in it is the user's (so "they can come back for 30
 * days" holds), otherwise kept under a plain name. Returns that name, if kept.
 */
function removeSampleCaseload(wholeList: boolean): string | null {
  const rec = readRecord()
  if (!rec) return null
  const db = getDb()
  let keptName: string | null = null
  const grid = db.prepare('SELECT name, is_active FROM grids WHERE id = ?').get(rec.gridId) as { name: string; is_active: number } | undefined
  const delTask = db.prepare('DELETE FROM caseload_tasks WHERE id = ? AND updated_at = created_at')
  if (grid && wholeList) {
    for (const id of rec.taskIds) delTask.run(id)
    trashList(rec.gridId)
  } else if (grid?.is_active) {
    keptName = isSampleGridName(grid.name) ? `My ${word('record', { many: true, cap: true }, rec.gridId)}` : grid.name
    db.prepare("UPDATE grids SET name = ?, updated_at = datetime('now') WHERE id = ?").run(keptName, rec.gridId)
    for (const id of rec.taskIds) delTask.run(id)
  }
  // Sample contacts go unless the user edited them, linked them to someone or logged a call
  const delProvider = db.prepare(`DELETE FROM providers WHERE id = ? AND updated_at = created_at
    AND NOT EXISTS (SELECT 1 FROM provider_client_links l JOIN rows r ON r.id = l.row_id JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID}
      WHERE l.provider_id = providers.id AND ${NOT_TRASHED_ROW})
    AND NOT EXISTS (SELECT 1 FROM provider_interactions i WHERE i.provider_id = providers.id)`)
  for (const id of rec.providerIds) delProvider.run(id)
  // Only delete sample rules no column of an open list still uses. Columns of the sample list in the
  // Trash let go of them first, as when a rule is deleted, so none is left pointing at a missing rule.
  const ruleCols = `SELECT c.id FROM columns c JOIN grids g ON g.id = c.grid_id WHERE CAST(json_extract(c.config, '$.alert_rule_id') AS INTEGER) = ?`
  const inUse = db.prepare(`${ruleCols} AND ${LIVE_GRID} LIMIT 1`)
  const unlink = db.prepare(`UPDATE columns SET config = json_remove(config, '$.alert_rule_id', '$.alert_rule_name') WHERE id IN (${ruleCols})`)
  const delRule = db.prepare('DELETE FROM alert_rules WHERE id = ?')
  for (const id of rec.alertRuleIds) if (!inUse.get(id)) { unlink.run(id); delRule.run(id) }
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(META_KEY)
  return keptName
}
