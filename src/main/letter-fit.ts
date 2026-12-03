/**
 * Which letter templates fit a record or a list. A template is written for a
 * list when every {{placeholder}} in it means something there; the placeholder
 * code decides that (placeholders.ts), so this can't disagree with what
 * filling the letter would say.
 */
import { getDb } from './database'
import { getLetterTemplates } from './templates'
import { placeholderScope, placeholderKeys, placeholderKnown, strayPlaceholders, type PlaceholderScope } from './placeholders'
import { liveGrid, notTrashedRow } from '../shared/liveRecords'
import type { LetterLinkTarget, LetterTemplateFit } from '../shared/letterFit'

interface ListInfo { id: number; name: string }

/**
 * The records this one is linked to in other lists (any link type, either
 * direction), trash and trashed lists left out, active before archived, then by name.
 */
function linkedRecords(rowId: number, gridId: number): LetterLinkTarget[] {
  return getDb().prepare(`
    SELECT DISTINCT t.id AS row_id, t.grid_id, COALESCE(t.display_name, '') AS display_name, t.is_active
    FROM record_links l
    JOIN rows t ON t.id = CASE WHEN l.from_row_id = ? THEN l.to_row_id ELSE l.from_row_id END
    JOIN grids g ON g.id = t.grid_id
    WHERE (l.from_row_id = ? OR l.to_row_id = ?) AND ${notTrashedRow('t')} AND ${liveGrid('g')} AND t.grid_id != ?
    ORDER BY t.is_active DESC, display_name COLLATE NOCASE, t.id`).all(rowId, rowId, rowId, gridId) as LetterLinkTarget[]
}

/**
 * Every letter template, in the library's order, with how it fits `gridId`
 * and, when a record is given, the lists that record is linked to.
 */
export function letterTemplateFits(gridId: number, rowId: number | null): LetterTemplateFit[] {
  const lists = getDb().prepare(`SELECT id, name FROM grids g WHERE ${liveGrid('g')} ORDER BY position, id`).all() as ListInfo[]
  const scopes = new Map<number, PlaceholderScope>()
  const scopeOf = (id: number): PlaceholderScope => {
    let s = scopes.get(id)
    if (!s) { s = placeholderScope(id); scopes.set(id, s) }
    return s
  }
  // Each template's placeholders are read once, and each placeholder is looked up once per list,
  // however many templates use it and however many lists are tried
  const known = new Map<number, Map<string, boolean>>()
  const knownIn = (key: string, id: number): boolean => {
    let byKey = known.get(id)
    if (!byKey) { byKey = new Map(); known.set(id, byKey) }
    let k = byKey.get(key)
    if (k === undefined) { k = placeholderKnown(key, scopeOf(id)); byKey.set(key, k) }
    return k
  }
  const keysOf = new Map<number, string[] | null>()
  const fits = (template: { id: number; content: string }, id: number): boolean => {
    let keys = keysOf.get(template.id)
    // A placeholder that can never be read (a brace in it) fits no list: null
    if (keys === undefined) { keys = strayPlaceholders(template.content).length ? null : placeholderKeys(template.content); keysOf.set(template.id, keys) }
    return keys !== null && keys.every(key => knownIn(key, id))
  }

  // The lists this record links into, in sidebar order, with their records
  const links = rowId === null ? [] : linkedRecords(rowId, gridId)
  const linkedLists = lists.filter(l => l.id !== gridId).flatMap(l => {
    const records = links.filter(r => r.grid_id === l.id)
    return records.length ? [{ list: l, records }] : []
  })

  return getLetterTemplates().map((template): LetterTemplateFit => {
    if (fits(template, gridId)) return { template, fit: 'here' }
    const through = linkedLists.find(l => fits(template, l.list.id))
    if (through) return { template, fit: 'linked', list_id: through.list.id, list_name: through.list.name, records: through.records }
    const other = lists.find(l => l.id !== gridId && fits(template, l.id))
    return { template, fit: 'other', list_id: other?.id ?? null, list_name: other?.name ?? null }
  })
}
