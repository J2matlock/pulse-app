/**
 * An old-style sample list, as versions before 4.0 could add one ("Try it
 * with sample data"): a list named "Sample … (not real …)" recorded in
 * app_meta under `sample_data`, with its own rules, tasks and contacts.
 * Pulse no longer creates one, but installs may still hold it, so removal
 * and counting are tested on this invented stand-in.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { localDateString } from '../src/shared/dates'
import { trackSampleRows } from '../src/main/sample-marks'

export interface OldSampleList {
  gridId: number
  rowIds: number[]
  ruleIds: number[]
  taskIds: number[]
  providerIds: number[]
}

export const OLD_SAMPLE_LIST_NAME = 'Sample caseload (not real clients)'
const GROUPS = ['North', 'South', 'East', 'West']

export function seedOldSampleList(db: Database, rowCount = 25): OldSampleList {
  let seed = 7
  const rand = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n }
  const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return localDateString(d) }
  const maxPos = (db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM grids').get() as { p: number }).p
  const gridId = Number(db.prepare("INSERT INTO grids (name, position) VALUES (?, ?)").run(OLD_SAMPLE_LIST_NAME, maxPos + 1).lastInsertRowid)
  const rule = (name: string, interval: number) =>
    Number(db.prepare("INSERT INTO alert_rules (name, description, is_system, thresholds, interval_days) VALUES (?, 'Sample rule', 0, ?, ?)")
      .run(name, JSON.stringify([{ daysBefore: 7, bgClass: '#facc15', label: 'Due soon' }, { daysBefore: -1, bgClass: '#dc2626', label: 'Overdue' }]), interval).lastInsertRowid)
  const ruleIds = [rule('Sample: check every 30', 30), rule('Sample: yearly renewal', 365)]
  const col = (name: string, type: string, position: number, config: unknown = {}, nameCol = false) =>
    Number(db.prepare('INSERT INTO columns (grid_id, name, column_type, position, is_name_column, is_identifier, config) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(gridId, name, type, position, nameCol ? 1 : 0, nameCol ? 1 : 0, JSON.stringify(config)).lastInsertRowid)
  const cName = col('Name', 'text', 0, {}, true)
  const cGroup = col('Group', 'text', 1)
  const cCheck = col('Last check', 'date', 2, { alert_rule_id: ruleIds[0] })
  const cRenewal = col('Renewal', 'date', 3, { alert_rule_id: ruleIds[1] })
  const cPhone = col('Phone', 'phone', 4)
  const insRow = db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, ?)')
  const insCell = db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
  const insNote = db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Sample note', 'note')")
  const rowIds: number[] = []
  for (let i = 0; i < rowCount; i++) {
    const rowId = Number(insRow.run(gridId, i).lastInsertRowid)
    rowIds.push(rowId)
    insCell.run(rowId, cName, `Test person ${i + 1}`)
    insCell.run(rowId, cGroup, GROUPS[rand(GROUPS.length)]!)
    insCell.run(rowId, cCheck, day(-rand(45)))
    insCell.run(rowId, cRenewal, day(-rand(400)))
    insCell.run(rowId, cPhone, `(555) 01${rand(10)}-${String(1000 + rand(9000))}`)
    insNote.run(rowId)
  }
  const insTask = db.prepare("INSERT INTO caseload_tasks (grid_id, title, priority, due_date, is_completed, position, created_at, updated_at) VALUES (?, ?, 'normal', ?, 0, ?, datetime('now'), datetime('now'))")
  const taskIds = ['First sample task', 'Second sample task'].map((title, i) => Number(insTask.run(gridId, title, day(i), i).lastInsertRowid))
  const insProvider = db.prepare("INSERT INTO providers (name, notes, created_at, updated_at) VALUES (?, 'Sample contact', datetime('now'), datetime('now'))")
  const providerIds = ['Sample contact one', 'Sample contact two'].map(name => Number(insProvider.run(name).lastInsertRowid))
  trackSampleRows(db, rowIds)
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('sample_data', ?)").run(JSON.stringify({ gridId, alertRuleIds: ruleIds, providerIds, taskIds }))
  return { gridId, rowIds, ruleIds, taskIds, providerIds }
}
