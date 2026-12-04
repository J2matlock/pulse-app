/**
 * A believable past for starter sample data, so reports have something to
 * show: records "added" across the last year and everyday notes every few
 * weeks. Worked out from the starter's own samples (no per-starter writing)
 * and seeded so it comes out the same each time.
 *
 * It adds no records. Copies of finished jobs, linked to the same customer,
 * changed totals, balances and counts the template's author wrote (a $100
 * credit read as $945 owed) and every report on the list, not only the
 * by-month one; a file that wants a year of finished work writes it itself.
 */
import { getDb } from './database'
import { loadDeadlines } from './deadlines'
import { summaryConfigOf } from '../shared/workedOut'

/** A year back; notes stop 5 weeks short of today so the hand-written recent ones stay on top */
const HISTORY_DAYS = 365
const NOTES_UNTIL_DAYS_AGO = 35

/** Everyday note types and neutral words for them; anything else isn't used for made-up history */
const EVERYDAY: Array<{ keys: string[]; texts: string[] }> = [
  { keys: ['call', 'phone'], texts: ['Called to check in.', 'Left a message.', 'Returned their call.', 'Quick call about next steps.'] },
  { keys: ['email', 'text'], texts: ['Sent an update.', 'Replied to their message.', 'Sent a reminder.'] },
  { keys: ['visit', 'site_visit', 'home_visit', 'meeting'], texts: ['Visited; all on track.', 'Stopped by to check in.', 'Met to go over the plan.'] },
  { keys: ['note'], texts: ['Quick update.', 'All on track.', 'Followed up on the last visit.', 'Nothing new to report.'] },
]

/** Every sentence the made-up history uses (tests tell generated notes apart by these) */
export const SAMPLE_HISTORY_TEXTS: readonly string[] = EVERYDAY.flatMap(e => e.texts)

/** mulberry32 seeded from a string: repeatable "random" choices */
function seeded(seed: string): () => number {
  let a = 0
  for (let i = 0; i < seed.length; i++) a = (Math.imul(31, a) + seed.charCodeAt(i)) | 0
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const daysAgoText = (n: number) => `-${Math.round(n)} days`

/** Adds the history for sample records just loaded (list → its sample row ids) */
export function addSampleHistory(seed: string, rowsByGrid: Map<number, number[]>): void {
  const db = getDb()
  const rand = seeded(seed)
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!

  // Note types this workspace has that read as everyday contact, minus any something counts: a quota
  // (authorizations stay as written), a requirement or a column counting notes, so no count the file wrote changes
  const haveTypes = new Set((db.prepare('SELECT key FROM activity_types WHERE is_archived = 0').all() as Array<{ key: string }>).map(r => r.key))
  const quotaTypes = new Set<string>()
  for (const r of db.prepare("SELECT rule_config FROM alert_rules WHERE kind = 'quota'").all() as Array<{ rule_config: string | null }>) {
    try { for (const k of (JSON.parse(r.rule_config || '{}') as { activityTypes?: string[] }).activityTypes ?? []) quotaTypes.add(k) } catch { /* unreadable: ignore */ }
  }
  for (const r of db.prepare('SELECT note_types FROM contact_requirements').all() as Array<{ note_types: string | null }>) {
    try {
      const v = JSON.parse(r.note_types || '[]') as unknown
      if (Array.isArray(v)) for (const k of v) if (typeof k === 'string') quotaTypes.add(k)
    } catch { /* unreadable: ignore */ }
  }
  for (const c of db.prepare("SELECT column_type, config FROM columns WHERE column_type = 'summary'").all() as Array<{ column_type: string; config: string | null }>) {
    for (const k of summaryConfigOf(c)?.notes?.types ?? []) quotaTypes.add(k)
  }
  const pools = EVERYDAY.flatMap(e => e.keys.filter(k => (haveTypes.has(k) || k === 'note') && !quotaTypes.has(k)).map(k => ({ key: k, texts: e.texts })))
  const notePools = pools.length ? pools : []

  const setCreated = db.prepare("UPDATE rows SET created_at = datetime('now', ?) WHERE id = ?")
  const insNote = db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, ?, datetime('now', ?), datetime('now', ?))")

  // Onboarding / incomplete-paperwork sample rows ("Due while empty") are recent additions, not year-old backlogs
  const allRowIds = [...rowsByGrid.values()].flat()
  const missingRowIds = new Set(
    allRowIds.length
      ? loadDeadlines({ rowIds: allRowIds }).filter(d => d.rule_kind === 'missing').map(d => d.row_id)
      : []
  )

  for (const [gridId, rowIds] of rowsByGrid) {
    const kind = (db.prepare('SELECT record_kind FROM grids WHERE id = ?').get(gridId) as { record_kind: string | null } | undefined)?.record_kind ?? 'person'
    const isJob = kind === 'job'
    for (const rowId of rowIds) {
      // Jobs are current work (added in the last two months); onboarding rows with Missing deadlines stay recent;
      // established people and things have been around up to a year
      const added = missingRowIds.has(rowId)
        ? Math.floor(rand() * 5)
        : (isJob ? 5 + rand() * 55 : 40 + rand() * (HISTORY_DAYS - 40))
      setCreated.run(daysAgoText(added), rowId)
      if (isJob || missingRowIds.has(rowId) || notePools.length === 0) continue
      // A note every 3–7 weeks from when it was added until five weeks ago
      for (let t = added - (7 + rand() * 20); t >= NOTES_UNTIL_DAYS_AGO; t -= 21 + rand() * 28) {
        const pool = pick(notePools)
        insNote.run(rowId, pick(pool.texts), pool.key, daysAgoText(t), daysAgoText(t))
      }
    }
  }
}
