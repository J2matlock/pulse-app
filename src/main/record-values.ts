/**
 * Some columns' values for a set of records, in one pivot query, summaries
 * and calculations worked out in it (worked-out.ts), link columns as the
 * list shows them. For readers that need a few columns of many records at
 * once (letters' tables, the bookkeeper export) without one query each.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { workedOutSelects, type WorkedOutColumn } from './worked-out'
import { linkColumnSpecs, linkSelectSql } from '../shared/links'

export type Raw = string | null
export interface Rec { id: number; position: number; name: string | null; values: Map<number, Raw> }

/**
 * Values of `cols` for the records `where` picks (SQL on alias `r`, written
 * by the caller from checked integers and liveRecords.ts filters), and among
 * `ids` when given. Values are text, or null when blank.
 */
export function loadValues(db: Database, cols: WorkedOutColumn[], opts: { ids?: number[]; where: string; today: string }): Rec[] {
  if (opts.ids && opts.ids.length === 0) return []
  const plain = cols.filter(c => c.column_type !== 'link' && c.column_type !== 'file_count' && c.column_type !== 'summary' && c.column_type !== 'formula')
  const links = linkColumnSpecs(cols)
  const worked = workedOutSelects(db, cols, { today: opts.today, pivot: true })
  const selects = [
    ...plain.map(c => `MAX(CASE WHEN c.column_id = ${Math.trunc(c.id)} THEN c.value END) AS col_${Math.trunc(c.id)}`),
    ...(links.length ? [linkSelectSql(links)] : []),
    ...cols.filter(c => c.column_type === 'file_count').map(c => `(SELECT COUNT(*) FROM attachments a WHERE a.row_id = r.id AND a.deleted_at IS NULL) AS col_${Math.trunc(c.id)}`),
    ...worked.map(w => `${w.sql} AS col_${Math.trunc(w.columnId)}`),
  ]
  const sql = `SELECT r.id AS row_id, r.position AS position, r.display_name AS display_name${selects.length ? `, ${selects.join(', ')}` : ''}
    FROM rows r LEFT JOIN cells c ON c.row_id = r.id
    WHERE ${opts.ids ? 'r.id IN (SELECT value FROM json_each(?)) AND ' : ''}${opts.where}
    GROUP BY r.id`
  const rows = (opts.ids ? db.prepare(sql).all(JSON.stringify(opts.ids)) : db.prepare(sql).all()) as Array<Record<string, unknown>>
  return rows.map(r => ({
    id: r.row_id as number, position: Number(r.position ?? 0),
    name: typeof r.display_name === 'string' && r.display_name !== '(unnamed)' ? r.display_name : null,
    values: new Map(cols.map(c => {
      const v = r[`col_${Math.trunc(c.id)}`]
      return [c.id, v === null || v === undefined ? null : String(v)] as const
    })),
  }))
}
