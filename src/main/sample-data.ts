/**
 * sample-data.ts — sample entries: tracking, answering for and removing them.
 *
 * Sample rows come from a template file whose "Add sample data" was ticked
 * (marked with markSampleRows). Older versions could also add a whole sample
 * list ("Sample caseload (not real clients)", recorded in app_meta under
 * `sample_data`); installs may still hold one, so it is still recognised,
 * counted and removed here. Nothing in this file creates sample data.
 */

import { randomUUID } from 'node:crypto'
import { getDb } from './database'
import { word } from './vocab'
import { trashList } from './list-trash'
import { carryChanged } from './carry-hooks'
import { parseSampleMarks, sampleFingerprintMatches, sampleRowHasUserAdditions, trackSampleRows } from './sample-marks'
import { LIVE_GRID, NOT_TRASHED_ROW, liveGrid } from '../shared/liveRecords'
import { autoNumberValue, parseAutoNumberConfig } from '../shared/autoNumber'
import { refreshDisplayNames } from './display-names'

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
  trackSampleRows(getDb(), rowIds, true)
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
    // "It's just a sample" permits practice edits to the fields. It doesn't
    // give up a note, file, link or other work attached to this record.
    const touched = moved || (r.asked !== 1 && !sampleFingerprintMatches(db, r.row_id, r.fingerprint))
      || sampleRowHasUserAdditions(db, r.row_id, parseSampleMarks(r.marks))
    ;(touched ? keep : remove).push(r.row_id)
  }
  const gridId = getSampleGridId()
  const ownInSampleList = gridId === null ? 0 : (db.prepare(`SELECT COUNT(*) AS n FROM rows r WHERE r.grid_id = ? AND ${NOT_TRASHED_ROW}
    AND NOT EXISTS (SELECT 1 FROM sample_rows s WHERE s.row_id = r.id)`).get(gridId) as { n: number }).n
  return { remove, keep, ownInSampleList }
}

// A count alone cannot tell whether the same entries were reviewed. Keep one
// preview per open database. A new preview supersedes it, and a lock, restore
// or reopen gets a different database connection, even if row IDs recur.
const reviewedRemovals = new WeakMap<ReturnType<typeof getDb>, { token: string; decision: string }>()

function removalDecision(plan: SampleRemovalPlan, wholeList: number | null): string {
  return JSON.stringify([getSampleGridId(), wholeList, plan.remove, plan.keep, plan.ownInSampleList])
}

export function reviewSampleRemoval() {
  const db = getDb()
  reviewedRemovals.delete(db)
  const plan = planSampleRemoval()
  const token = randomUUID()
  reviewedRemovals.set(db, { token, decision: removalDecision(plan, sampleListIsAllSamples(plan.remove)) })
  return { token, gridId: getSampleGridId(), remove: plan.remove.length, keep: plan.keep.length, ownInSampleList: plan.ownInSampleList }
}

export class SampleReviewChanged extends Error {}

export interface SampleRemovalResult {
  removed: number
  kept: number
  /** New name of the sample list when it stayed for the user's own entries */
  keptListName: string | null
}

/**
 * Give back the auto numbers the samples just removed were holding, so the
 * first real records start where they would have without samples. Numbers are
 * never reused (auto-number.ts): `next` only steps down past numbers that the
 * removed samples held and nothing else holds, and stops at the first number
 * that isn't one of theirs (a real record's, in the Trash or deleted for good,
 * since `next` already went past it). The removed samples lose the numbers
 * given back, so a sample restored from the Trash can't share one.
 */
function giveBackSampleNumbers(db: ReturnType<typeof getDb>, gridIds: Iterable<number>, removed: number[]): void {
  const removedSet = new Set(removed)
  const colsStmt = db.prepare("SELECT id, config FROM columns WHERE grid_id = ? AND column_type = 'auto_number'")
  const valuesStmt = db.prepare('SELECT row_id, value FROM cells WHERE column_id = ?')
  const updateStmt = db.prepare('UPDATE columns SET config = ? WHERE id = ?')
  const clearStmt = db.prepare('DELETE FROM cells WHERE row_id = ? AND column_id = ?')

  for (const gridId of new Set(gridIds)) {
    const cols = colsStmt.all(gridId) as Array<{ id: number; config: string | null }>
    const cleared = new Set<number>()
    for (const col of cols) {
      const cfg = parseAutoNumberConfig(col.config)
      const held = new Set<number>()
      const samples = new Map<number, number[]>()
      for (const v of valuesStmt.all(col.id) as Array<{ row_id: number; value: string | null }>) {
        const n = autoNumberValue(v.value)
        if (n === null) continue
        if (!removedSet.has(v.row_id)) { held.add(n); continue }
        const ids = samples.get(n) ?? []
        ids.push(v.row_id)
        samples.set(n, ids)
      }
      let next = cfg.next
      while (next > 1 && samples.has(next - 1) && !held.has(next - 1)) next--
      if (next === cfg.next) continue
      for (const [n, ids] of samples) {
        if (n < next) continue
        for (const id of ids) { clearStmt.run(id, col.id); cleared.add(id) }
      }
      let rawObj: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(col.config || '{}') as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rawObj = parsed as Record<string, unknown>
      } catch { rawObj = {} }
      updateStmt.run(JSON.stringify({ ...rawObj, prefix: cfg.prefix, pad: cfg.pad, next }), col.id)
    }
    if (cleared.size > 0) refreshDisplayNames(gridId, [...cleared])
  }
}

/**
 * Remove sample data, keeping anything the user made their own: untouched
 * sample entries go to the Trash, changed ones become real entries, and the
 * sample list stays (renamed) while it still holds anything of theirs.
 */
export function removeSampleData(token?: string): SampleRemovalResult {
  const db = getDb()
  const reviewed = reviewedRemovals.get(db)
  if (token !== undefined && (!reviewed || token !== reviewed.token)) throw new SampleReviewChanged()
  reviewedRemovals.delete(db)
  return db.transaction((): SampleRemovalResult => {
    const plan = planSampleRemoval()
    // When nothing in the sample list is the user's, the list goes to the Trash whole, its entries with it
    const wholeList = sampleListIsAllSamples(plan.remove)
    if (token !== undefined && reviewed?.decision !== removalDecision(plan, wholeList)) throw new SampleReviewChanged()
    // A list trashed whole keeps its numbers and handles its own carried
    // amounts. Individual samples must release theirs in this transaction too.
    const trashed = db.prepare(`UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now')
      WHERE id IN (SELECT value FROM json_each(?)) AND grid_id IS NOT ? AND deleted_at IS NULL
      RETURNING id, grid_id`).all(JSON.stringify(plan.remove), wholeList) as Array<{ id: number; grid_id: number }>
    const removedIds = trashed.map(r => r.id)
    carryChanged(removedIds, { kind: 'trash' })
    // Their weekly sample series stop making new visits (visits already made come back with a restore)
    const delSeries = db.prepare("DELETE FROM appointment_series WHERE json_extract(template, '$.row_id') = ? AND id <= ?")
    const marksOf = db.prepare('SELECT marks FROM sample_rows WHERE row_id = ?')
    for (const id of plan.remove) delSeries.run(id, parseSampleMarks((marksOf.get(id) as { marks: string }).marks).series)
    const untrack = db.prepare('DELETE FROM sample_rows WHERE row_id = ?')
    for (const id of plan.keep) untrack.run(id)
    const keptListName = removeSampleCaseload(wholeList !== null)
    giveBackSampleNumbers(db, trashed.map(r => r.grid_id), removedIds)
    return { removed: plan.remove.length, kept: plan.keep.length, keptListName }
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
  // Removing samples from a different setup must leave a list already in
  // the Trash intact, including its original sample status on restore.
  if (!rec) return null
  const db = getDb()
  const grid = db.prepare(`SELECT name FROM grids WHERE id = ? AND ${liveGrid('')}`).get(rec.gridId) as { name: string } | undefined
  if (!grid) return null
  let keptName: string | null = null
  const delTask = db.prepare('DELETE FROM caseload_tasks WHERE id = ? AND updated_at = created_at')
  for (const id of rec.taskIds) delTask.run(id)
  if (wholeList) {
    trashList(rec.gridId)
  } else {
    keptName = isSampleGridName(grid.name) ? `My ${word('record', { many: true, cap: true }, rec.gridId)}` : grid.name
    db.prepare("UPDATE grids SET name = ?, updated_at = datetime('now') WHERE id = ?").run(keptName, rec.gridId)
  }
  // Restoring a record must bring its link notes back too. Tags and custom
  // details also belong to the user and don't change the contact's timestamp.
  const delProvider = db.prepare(`DELETE FROM providers WHERE id = ? AND updated_at = created_at
    AND NOT EXISTS (SELECT 1 FROM provider_client_links l WHERE l.provider_id = providers.id)
    AND NOT EXISTS (SELECT 1 FROM provider_tags t WHERE t.provider_id = providers.id)
    AND NOT EXISTS (SELECT 1 FROM provider_custom_values v WHERE v.provider_id = providers.id AND trim(v.value) != '')
    AND NOT EXISTS (SELECT 1 FROM provider_interactions i WHERE i.provider_id = providers.id)`)
  for (const id of rec.providerIds) delProvider.run(id)
  // Other lists in the Trash need their rules on restore. Only the sample
  // list being removed whole can let go of a rule here.
  const ruleCols = `SELECT c.id FROM columns c JOIN grids g ON g.id = c.grid_id WHERE CAST(json_extract(c.config, '$.alert_rule_id') AS INTEGER) = ?`
  const inUse = db.prepare(`${ruleCols} AND g.id IS NOT ? LIMIT 1`)
  const unlink = db.prepare(`UPDATE columns SET config = json_remove(config, '$.alert_rule_id', '$.alert_rule_name') WHERE id IN (${ruleCols})`)
  const delRule = db.prepare('DELETE FROM alert_rules WHERE id = ?')
  for (const id of rec.alertRuleIds) if (!inUse.get(id, wholeList ? rec.gridId : null)) { unlink.run(id); delRule.run(id) }
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(META_KEY)
  return keptName
}
