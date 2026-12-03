/**
 * template-tips.ts — a template file's help tips (`helpTips`), kept when the
 * file is applied (migration 053) so the help box can search them, and help
 * notes written in the app (migration 055).
 *
 * Kept per template, in the file's order. Applying a file adds the tips it
 * doesn't already have here; what came from it is remembered with the rest
 * of its setup (template_items, kind "tip"), so an update adds new tips and
 * gives changed ones the new wording (starter-update.ts). A template whose
 * lists are all gone (removed, or in the Trash) has its tips left out.
 *
 * A full tip's parts beyond title and body (ways of asking, steps with named
 * targets, when, sections, covers) are in the `guide` column as JSON, NULL
 * for a plain tip. A note written in the app has template_id '' and
 * written_here = 1; it belongs to the workspace, whatever templates it has.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import type { Starter } from '../shared/starters/schema'
import type { TemplateTip } from '../shared/starters/update'
import type { DeletedHelpNote } from '../shared/ipc-contract'
import { helpTipSchema, readTipParts, tipParts, type PortableTip } from '../shared/starters/helpTips'
import { getDb } from './database'
import { dbShape, sameFingerprint, templateSources, tracksTemplate } from './template-items'

type HelpTip = NonNullable<Starter['helpTips']>[number]

/** template_id of notes written in the app */
export const OWN_NOTES = ''

export class HelpNoteError extends Error {}

/** A tip's parts as stored: JSON, or NULL for a plain tip */
export function storedParts(tip: HelpTip): string | null {
  const parts = tipParts(tip)
  return parts ? JSON.stringify(parts) : null
}

/** Add one tip after the template's others; its id */
export function addTemplateTip(db: Database, templateId: string, tip: HelpTip, written = false): number {
  const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM template_tips WHERE template_id = ?').get(templateId) as { p: number }).p
  return Number(db.prepare('INSERT INTO template_tips (template_id, title, body, position, guide, written_here) VALUES (?, ?, ?, ?, ?, ?)')
    .run(templateId, tip.title, tip.body, pos, storedParts(tip), written ? 1 : 0).lastInsertRowid)
}

/** Give a stored tip a file's (or the editor's) new wording and parts */
export function rewordTemplateTip(db: Database, id: number, tip: HelpTip): void {
  db.prepare('UPDATE template_tips SET title = ?, body = ?, guide = ? WHERE id = ?').run(tip.title, tip.body, storedParts(tip), id)
}

/** A file's tips that aren't here yet (by title, within its template) */
export function addTemplateTips(db: Database, s: Starter): void {
  if (!tracksTemplate(s.id)) return
  const have = db.prepare('SELECT 1 FROM template_tips WHERE template_id = ? AND LOWER(TRIM(title)) = LOWER(TRIM(?))')
  for (const t of s.helpTips ?? []) if (!have.get(s.id, t.title)) addTemplateTip(db, s.id, t)
}

interface TipRow { id: number; title: string; body: string; guide: string | null; written_here: number; position: number }

function asTip(r: TipRow, changed = false): TemplateTip {
  return { title: r.title, body: r.body, ...readTipParts(r.guide), id: r.id, ...(r.written_here ? { own: true } : {}), ...(changed ? { changed: true } : {}) }
}

/**
 * Whether a template's tip was changed here since the file brought it: it
 * no longer looks as it did when installed (its remembered fingerprint).
 * Unknown (set up before Pulse kept track) counts as not changed.
 */
function changedHere(db: Database, r: TipRow): boolean {
  if (r.written_here) return false
  const remembered = (db.prepare("SELECT fingerprint FROM template_items WHERE kind = 'tip' AND item_id = ?").get(r.id) as { fingerprint: string | null } | undefined)?.fingerprint
  return !!remembered && !sameFingerprint('tip', dbShape(db, 'tip', r.id), remembered)
}

const TIP_COLUMNS = 'id, title, body, guide, written_here, position'
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The tips of the templates this workspace was set up from, in the order
 * they were applied, then the notes written here. A note wins over a
 * template's tip of the same title (someone wrote it for this workspace).
 */
export function listTemplateTips(db: Database = getDb()): TemplateTip[] {
  const own = (db.prepare(`SELECT ${TIP_COLUMNS} FROM template_tips WHERE written_here = 1 ORDER BY position, id`).all() as TipRow[]).map(r => asTip(r))
  const out: TemplateTip[] = []
  for (const src of templateSources(db)) {
    const rows = db.prepare(`SELECT ${TIP_COLUMNS} FROM template_tips WHERE template_id = ? AND written_here = 0 ORDER BY position, id`).all(src.id) as TipRow[]
    for (const r of rows) if (!own.some(o => same(o.title, r.title))) out.push(asTip(r, changedHere(db, r)))
  }
  return [...out, ...own]
}

/** A stored tip as a file writes it: without its row id and where it came from */
export function portableTip(tip: TemplateTip): PortableTip {
  const { id: _id, own: _own, changed: _changed, ...rest } = tip
  return rest
}

/** A note checked: the editor's shape, trimmed, or a plain message */
function checked(note: unknown): PortableTip {
  const r = helpTipSchema.safeParse(note)
  if (!r.success) {
    const where = r.error.issues[0]?.path[0]
    throw new HelpNoteError(where === 'title' ? 'A help note needs a title of up to 100 characters.'
      : where === 'body' ? 'A help note needs a sentence or two on what it is (up to 2,000 characters).'
      : 'Part of this help note is too long or left blank. Fill in or remove the empty boxes and try again.')
  }
  return r.data
}

/**
 * Write a help note ("Write a help note for this setup…"), or change one
 * already shown in This setup: a note written here, or a template's tip
 * ("Change this tip"), which then no longer matches what the file brought,
 * so an update keeps it and adds the template's new version beside it
 * (starter-update.ts, like a changed letter). The note as now stored.
 */
export function saveHelpNote(id: number | null, note: unknown, db: Database = getDb()): TemplateTip {
  const tip = checked(note)
  const clash = (db.prepare('SELECT id FROM template_tips WHERE written_here = 1 AND LOWER(TRIM(title)) = LOWER(TRIM(?))').all(tip.title) as Array<{ id: number }>)
    .some(r => r.id !== id)
  if (clash) throw new HelpNoteError(`There's already a help note called "${tip.title}". Give this one another title.`)
  const saved = db.transaction(() => {
    if (id === null) return addTemplateTip(db, OWN_NOTES, tip, true)
    if (!db.prepare('SELECT 1 FROM template_tips WHERE id = ?').get(id)) throw new HelpNoteError('That help note is no longer here. It may have been deleted.')
    rewordTemplateTip(db, id, tip)
    return id
  })()
  const row = db.prepare(`SELECT ${TIP_COLUMNS} FROM template_tips WHERE id = ?`).get(saved) as TipRow
  return asTip(row, changedHere(db, row))
}

/** What a deleted note was, so Undo can put it back where it was */
export type DeletedNote = DeletedHelpNote

export function deleteHelpNote(id: number, db: Database = getDb()): DeletedNote {
  const row = db.prepare(`SELECT ${TIP_COLUMNS}, template_id FROM template_tips WHERE id = ?`).get(id) as (TipRow & { template_id: string }) | undefined
  if (!row) throw new HelpNoteError('That help note is no longer here. It may have been deleted already.')
  db.prepare('DELETE FROM template_tips WHERE id = ?').run(id)
  return { tip: asTip(row), templateId: row.template_id, position: row.position }
}

/** Undo of a delete: the note back under its own id, in its place */
export function restoreHelpNote(deleted: DeletedNote, db: Database = getDb()): TemplateTip {
  const tip = checked(portableTip(deleted.tip))
  const id = deleted.tip.id
  const free = id !== undefined && !db.prepare('SELECT 1 FROM template_tips WHERE id = ?').get(id)
  const newId = Number(db.prepare('INSERT INTO template_tips (id, template_id, title, body, position, guide, written_here) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(free ? id : null, deleted.templateId, tip.title, tip.body, deleted.position, storedParts(tip), deleted.tip.own ? 1 : 0).lastInsertRowid)
  return asTip(db.prepare(`SELECT ${TIP_COLUMNS} FROM template_tips WHERE id = ?`).get(newId) as TipRow)
}
