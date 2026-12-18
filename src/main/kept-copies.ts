/**
 * Undo for deletes that don't go through the Trash: a contact (or a batch of
 * imported contacts), a contact category, one of a category's details, a
 * priority level, and tasks with their completion history. Like library-restore.ts, the delete copies every row it
 * removes, as stored, into main's memory under a random token; Undo hands the
 * token back and the rows go back under their own ids, with no new notes.
 * Rows whose parents were removed for good meanwhile (a record deleted
 * forever) are left out, as a column restore does. Values that the delete
 * cleared on rows that stay (a contact's category, a record's priority) are
 * set again, unless something else was chosen since.
 *
 * Table and column names come from the code here, never from the renderer.
 * Copies live for the session (the newest MAX_KEPT) and go when the database
 * closes (lock, quit, backup restore).
 */
import { randomUUID } from 'crypto'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { getDb, registerCloseHook } from './database'
import { insertRow } from './list-trash'

export type KeptKind = 'contact' | 'contact-category' | 'contact-detail' | 'interaction' | 'priority-level' | 'task'

type Row = Record<string, unknown>

/** Rows of one table, parents before children */
export interface KeptPart { table: string; rows: Row[] }
/** A value the delete cleared on rows that stay */
export interface KeptReset { table: string; column: string; value: number; ids: number[] }

interface Kept { kind: KeptKind; parts: KeptPart[]; resets: KeptReset[] }

/** Thrown with a message written for people */
export class KeptRestoreError extends Error {}

export const MAX_KEPT = 200
const kept = new Map<string, Kept>()

const quoteId = (s: string) => `"${s.replace(/"/g, '""')}"`

/** Every row of `table` where `column` is one of `ids` */
export function rowsWhere(db: Database, table: string, column: string, ids: number[]): Row[] {
  const out: Row[] = []
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    out.push(...db.prepare(`SELECT * FROM ${quoteId(table)} WHERE ${quoteId(column)} IN (${chunk.map(() => '?').join(', ')})`).all(...chunk) as Row[])
  }
  return out
}

/**
 * Copy what `collect` names, then run `del` (the delete itself), in one
 * transaction. Returns the token for Undo, or null when nothing was removed.
 */
export function deleteKeepingRows(
  kind: KeptKind,
  collect: (db: Database) => { parts: KeptPart[]; resets?: KeptReset[] },
  del: () => void,
): string | null {
  const db = getDb()
  return db.transaction(() => {
    const { parts, resets = [] } = collect(db)
    del()
    if (!parts[0]?.rows.length) return null
    const token = randomUUID()
    kept.set(token, { kind, parts, resets: resets.filter(r => r.ids.length > 0) })
    while (kept.size > MAX_KEPT) {
      const oldest = kept.keys().next().value
      if (oldest === undefined) break
      kept.delete(oldest)
    }
    return token
  })()
}

/**
 * Put the rows back under their own ids. The first part is what was deleted
 * (the contact, category, detail or level): if one of those can't go back the
 * whole restore stops. The token works once. Returns the ids of the first part.
 */
export function restoreKeptRows(token: string, kinds: readonly KeptKind[]): { kind: KeptKind; ids: number[] } {
  const item = kept.get(token)
  if (!item || !kinds.includes(item.kind)) throw new KeptRestoreError("That can't be brought back any more.")
  const db = getDb()
  const [main, ...rest] = item.parts
  const ids = (main?.rows ?? []).map(r => Number(r.id))
  db.transaction(() => {
    if (!main) return
    const taken = db.prepare(`SELECT 1 FROM ${quoteId(main.table)} WHERE id = ?`)
    if (ids.some(id => taken.get(id))) {
      throw new KeptRestoreError("That can't be brought back: something new is using its place.")
    }
    for (const row of main.rows) {
      if (!insertRow(main.table, row)) {
        throw new KeptRestoreError("That can't be brought back: something it belonged to is gone.")
      }
    }
    for (const part of rest) for (const row of part.rows) insertRow(part.table, row)
    for (const reset of item.resets) {
      const col = quoteId(reset.column)
      for (let i = 0; i < reset.ids.length; i += 500) {
        const chunk = reset.ids.slice(i, i + 500)
        // Only where nothing else was chosen since
        db.prepare(`UPDATE ${quoteId(reset.table)} SET ${col} = ? WHERE id IN (${chunk.map(() => '?').join(', ')}) AND ${col} IS NULL`)
          .run(reset.value, ...chunk)
      }
    }
  })()
  kept.delete(token)
  return { kind: item.kind, ids }
}

// ── What each delete removes ─────────────────────────────────────────────────

/** Rows of every table with a foreign key to `parent` that point at `ids` (found from the schema, so later tables are covered) */
function childParts(db: Database, parent: string, ids: number[]): KeptPart[] {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(t => t.name)
  const out: KeptPart[] = []
  for (const table of tables) {
    for (const fk of db.prepare('SELECT "table" AS parent, "from" AS col FROM pragma_foreign_key_list(?)').all(table) as Array<{ parent: string; col: string }>) {
      if (fk.parent === parent) out.push({ table, rows: rowsWhere(db, table, fk.col, ids) })
    }
  }
  return out
}

const filled = (rows: Row[]) => rows.filter(r => typeof r.value === 'string' && r.value.trim() !== '')

/** Contacts as stored, with their tags, details, history and every link, whatever state the linked record is in */
export function deleteContactsKeepingCopy(ids: number[], del: () => void): string | null {
  return deleteKeepingRows('contact', db => ({
    parts: [{ table: 'providers', rows: rowsWhere(db, 'providers', 'id', ids) }, ...childParts(db, 'providers', ids)],
  }), del)
}

// Older edit steps need the original interaction id, even when the directory is showing someone else.
export function deleteInteractionKeepingCopy(id: number, del: () => void): string | null {
  return deleteKeepingRows('interaction', db => ({
    parts: [{ table: 'provider_interactions', rows: rowsWhere(db, 'provider_interactions', 'id', [id]) }],
  }), del)
}

/** A category, its details and their values; its contacts get it back */
export function deleteCategoryKeepingCopy(id: number, del: () => void): { token: string | null; contacts: number; values: number } {
  let contacts = 0
  let values = 0
  const token = deleteKeepingRows('contact-category', db => {
    const fields = rowsWhere(db, 'provider_custom_fields', 'category_id', [id])
    const vals = rowsWhere(db, 'provider_custom_values', 'custom_field_id', fields.map(f => Number(f.id)))
    const members = db.prepare('SELECT id FROM providers WHERE category_id = ?').pluck().all(id) as number[]
    contacts = members.length
    values = filled(vals).length
    return {
      parts: [
        { table: 'provider_categories', rows: rowsWhere(db, 'provider_categories', 'id', [id]) },
        { table: 'provider_custom_fields', rows: fields },
        { table: 'provider_custom_values', rows: vals },
      ],
      resets: [{ table: 'providers', column: 'category_id', value: id, ids: members }],
    }
  }, del)
  return { token, contacts, values }
}

/** One of a category's details and every contact's value for it */
export function deleteDetailKeepingCopy(fieldId: number, del: () => void): { token: string | null; values: number } {
  let values = 0
  const token = deleteKeepingRows('contact-detail', db => {
    const vals = rowsWhere(db, 'provider_custom_values', 'custom_field_id', [fieldId])
    values = filled(vals).length
    return {
      parts: [
        { table: 'provider_custom_fields', rows: rowsWhere(db, 'provider_custom_fields', 'id', [fieldId]) },
        { table: 'provider_custom_values', rows: vals },
      ],
    }
  }, del)
  return { token, values }
}

/** A priority level; the records that had it (archived and trashed ones too) get it back */
export function deleteLevelKeepingCopy(levelId: number, del: () => void): { token: string | null; records: number } {
  let records = 0
  const token = deleteKeepingRows('priority-level', db => {
    const had = db.prepare('SELECT id FROM rows WHERE acuity_level_id = ?').pluck().all(levelId) as number[]
    records = had.length
    return {
      parts: [{ table: 'acuity_levels', rows: rowsWhere(db, 'acuity_levels', 'id', [levelId]) }],
      resets: [{ table: 'rows', column: 'acuity_level_id', value: levelId, ids: had }],
    }
  }, del)
  return { token, records }
}

/** Tasks as stored, with every time they were ticked off (the supervisor report's task summary) */
export function deleteTasksKeepingCopy(ids: number[], del: () => void): string | null {
  return deleteKeepingRows('task', db => ({
    parts: [{ table: 'caseload_tasks', rows: rowsWhere(db, 'caseload_tasks', 'id', ids) }, ...childParts(db, 'caseload_tasks', ids)],
  }), del)
}

/** For tests, and when the data behind the copies is gone */
export function forgetKeptRows(): void {
  kept.clear()
}

registerCloseHook(forgetKeptRows)
