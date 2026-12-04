/**
 * Editing a status or dropdown column's choices (audit 1.15 / G-02, G-36).
 *
 * Renaming a choice can carry the records that use it along, and on the
 * stage column the stage settings follow the choices: existing ones keep
 * their settings (a renamed one too), new ones are added at the end of the
 * board, removed ones are dropped.
 */
import { getDb } from './database'
import { setCellWithHistory } from './cell-write'
import { keepSamplesUntouched } from './sample-marks'
import { columnAffectsDisplayName, refreshDisplayNames } from './display-names'
import { NOT_TRASHED_ROW } from '../shared/liveRecords'
import { autoMoveSchema, followStageChoices, type AutoMove } from '../shared/autoMoves'
import { MAX_STAGES, stageConfigOf } from '../shared/stages'

export class OptionsError extends Error {}

const STATUS_COLORS = ['#22c55e', '#3b82f6', '#eab308', '#f97316', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899']

export interface OptionsChange {
  /** The choices, in order */
  options: string[]
  /** Old label → new label, for choices that were renamed */
  renames?: Record<string, string>
  /** Change the records that use a renamed choice too */
  updateRecords?: boolean
}

/**
 * How many records hold each value of this column, those in the Trash included: a record
 * restored from the Trash brings its value back, so it still counts as using the choice.
 */
export function optionUsage(columnId: number): Record<string, number> {
  return usageWhere(columnId, '1')
}

/** Of those, how many are in the Trash */
export function optionUsageInTrash(columnId: number): Record<string, number> {
  return usageWhere(columnId, `NOT ${NOT_TRASHED_ROW}`)
}

function usageWhere(columnId: number, rowFilter: string): Record<string, number> {
  const rows = getDb().prepare(`SELECT c.value, COUNT(*) AS n FROM cells c JOIN rows r ON r.id = c.row_id
    WHERE c.column_id = ? AND (${rowFilter}) AND c.value IS NOT NULL AND c.value != '' GROUP BY c.value`).all(columnId) as Array<{ value: string; n: number }>
  return Object.fromEntries(rows.map(r => [r.value, r.n]))
}

/** Save the choices; returns how many records (those in the Trash too) were changed to a renamed choice. */
export function saveColumnOptions(columnId: number, change: OptionsChange): { updated: number } {
  const db = getDb()
  const col = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?').get(columnId) as
    { id: number; grid_id: number; name: string; column_type: string; config: string | null } | undefined
  if (!col) throw new OptionsError('That column no longer exists.')
  if (col.column_type !== 'status' && col.column_type !== 'dropdown') throw new OptionsError('Only a status or dropdown column has choices.')
  const options = change.options.map(o => typeof o === 'string' ? o.trim() : '').filter(Boolean)
  if (options.length > 200 || options.some(o => o.length > 200)) throw new OptionsError('There are too many choices, or one is too long.')
  if (new Set(options.map(o => o.toLowerCase())).size !== options.length) throw new OptionsError('Each choice can be listed only once.')
  const renames = Object.entries(change.renames ?? {}).filter(([from, to]) => typeof from === 'string' && typeof to === 'string' && from !== to && options.includes(to))
  const renamedFrom = new Map(renames.map(([from, to]) => [to, from]))

  let cfg: Record<string, unknown> = {}
  try { cfg = JSON.parse(col.config || '{}') as Record<string, unknown> } catch { cfg = {} }
  // On the stage column each choice is a Board lane, and more than the Board can hold would switch it off
  if (options.length > MAX_STAGES && stageConfigOf(col)) {
    throw new OptionsError(`This column is your board's stages, and a board can have up to ${MAX_STAGES}. Remove ${options.length - MAX_STAGES} ${options.length - MAX_STAGES === 1 ? 'choice' : 'choices'}, or stop using it for the board first.`)
  }

  // Renaming a choice "everywhere" isn't an edit to the list's sample entries
  return db.transaction(() => keepSamplesUntouched(db, col.grid_id, () => {
    if (col.column_type === 'status') {
      const old = (Array.isArray(cfg.options) ? cfg.options : []) as Array<{ label?: string; color?: string } | string>
      const colorOf = (label: string) => {
        const hit = old.find(o => typeof o === 'object' && o?.label === label)
        return typeof hit === 'object' ? hit?.color : undefined
      }
      // A renamed choice keeps its own colour, even when its new label was another choice's old one (a swap)
      cfg.options = options.map((label, i) => ({ label, color: (renamedFrom.has(label) ? colorOf(renamedFrom.get(label)!) : colorOf(label)) ?? STATUS_COLORS[i % STATUS_COLORS.length] }))
    } else {
      cfg.options = options
    }

    // The stage's settings follow the choices
    const stage = cfg.stage as { options?: Array<{ value: string }> } | undefined
    if (stage && Array.isArray(stage.options)) {
      const before = new Map(stage.options.map(o => [o.value, o]))
      stage.options = options.map(value => {
        const kept = renamedFrom.has(value) ? before.get(renamedFrom.get(value)!) : before.get(value)
        return kept ? { ...kept, value } : { value }
      })
      // Automatic moves follow a renamed stage; one to a removed stage goes with it
      const moves = (stage as { autoMoves?: unknown }).autoMoves
      if (Array.isArray(moves)) {
        const kept = followStageChoices(moves.filter((m): m is AutoMove => autoMoveSchema.safeParse(m).success), options, renamedFrom)
        if (kept.length) (stage as { autoMoves?: AutoMove[] }).autoMoves = kept
        else delete (stage as { autoMoves?: AutoMove[] }).autoMoves
      }
    }
    db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(cfg), col.id)

    let updated = 0
    if (change.updateRecords && renames.length) {
      // Records in the Trash are relabelled too, so they still hold a choice when restored.
      // Every set is read before anything is written: with a swap (High ↔ Low) or a
      // chain (A → B, B → C), renaming one at a time would merge them.
      // The count includes them, as the editor's "Also change N" does.
      const users = db.prepare('SELECT c.row_id FROM cells c WHERE c.column_id = ? AND c.value = ?')
      const plan = renames.map(([from, to]) => ({ to, rows: users.all(col.id, from) as Array<{ row_id: number }> }))
      const touched: number[] = []
      for (const { to, rows } of plan) {
        for (const { row_id } of rows) {
          setCellWithHistory(row_id, col.id, to)
          touched.push(row_id)
          updated++
        }
      }
      if (touched.length && columnAffectsDisplayName(col.grid_id, col.id)) refreshDisplayNames(col.grid_id, touched)
    }
    return { updated }
  }))()
}

