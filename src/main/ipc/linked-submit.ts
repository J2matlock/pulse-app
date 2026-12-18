import { z } from 'zod'
import type { Form, FormBackLink, FormChange } from '../../shared/forms'
import { holdsOne, linkColumnSpecs, type LinkDirection } from '../../shared/links'
import { liveGrid } from '../../shared/liveRecords'
import { getDb } from '../database'
import { FormError, submitForm, undoFormSubmit, redoFormSubmit, redoClearUpdate, type FormValues } from '../forms'
import { createNamedRecord, getLinkType, otherGridOf } from '../links'
import { restoreRecord, trashRecord } from '../record-trash'
import { idArg, textArg } from './ipc-define'
import { replayStore } from './replay'

export const newLinksSchema = z.array(z.object({
  tempId: z.number().int().negative(),
  gridId: idArg(),
  name: textArg('Type a name first.', { max: 500, notBlank: true }),
})).max(1000)

type Children = Map<number, { gridId: number; typeId: number; direction: LinkDirection }>
interface LinkedSubmit {
  children: Children
  gridId: number
  change: FormChange
  // An update is redone by submitting the same answers with the saved ids.
  update?: () => FormChange
}

const submits = replayStore<LinkedSubmit>()
const stale = 'A link on this form has changed. Open the form again and check your answers.'

// Another question, a link back, or a later edit must not displace a child.
function checkLinks(rowId: number, children: Children): void {
  const linked = getDb().prepare('SELECT 1 FROM record_links WHERE link_type_id = ? AND from_row_id = ? AND to_row_id = ?')
  for (const [child, { typeId, direction }] of children) {
    const [from, to] = direction === 'forward' ? [rowId, child] : [child, rowId]
    if (!linked.get(typeId, from, to)) throw new FormError(stale)
  }
}

export function submitWithLinks(form: Form, rowId: number | null, values: FormValues, notes: Record<string, string>,
  back: FormBackLink | null, links: z.infer<typeof newLinksSchema>): FormChange {
  const db = getDb()
  const pending = new Map(links.map(x => [x.tempId, x]))
  if (pending.size !== links.length) throw new FormError(stale)
  const children: Children = new Map()
  const resolved = { ...values }
  const submit = () => submitForm(form.id, rowId, resolved, notes, back)
  const change = db.transaction(() => {
    const cols = db.prepare("SELECT id, column_type, config FROM columns WHERE grid_id = ? AND column_type = 'link'").all(form.grid_id) as
      Array<{ id: number; column_type: string; config: string }>
    const asked = new Set(form.fields.flatMap(f => f.kind === 'column' ? [f.columnId] : []))
    for (const spec of linkColumnSpecs(cols)) {
      if (!asked.has(spec.columnId)) continue
      const ids = values[spec.columnId]
      if (!Array.isArray(ids)) continue
      if (!ids.every(Number.isSafeInteger)) throw new FormError(stale)
      if (!ids.some(id => id < 0)) continue
      if (rowId === null && form.fields.some(f => f.kind === 'column' && f.start?.fullAmount && f.start.linkColumnId === spec.columnId)) {
        throw new FormError('Pick an existing name so Pulse can check the full amount.')
      }
      const type = getLinkType(spec.typeId)
      if (!type || ids.length > 200 || (holdsOne(type.cardinality, spec.direction) && ids.length > 1)) throw new FormError(stale)
      const gridId = otherGridOf(type, spec.direction)
      resolved[spec.columnId] = ids.map(id => {
        if (id > 0) return id
        const entry = pending.get(id)
        if (!entry || entry.gridId !== gridId || entry.name.includes('\0')) throw new FormError(stale)
        pending.delete(id)
        const made = createNamedRecord(gridId, entry.name.trim())
        children.set(made, { gridId, typeId: spec.typeId, direction: spec.direction })
        return made
      })
    }
    if (pending.size) throw new FormError(stale)
    const saved = submit()
    checkLinks(saved.rowId, children)
    return saved
  })()
  change.linkedGridIds = [...new Set(Array.from(children.values(), c => c.gridId))]
  change.linkedToken = submits.keep({ gridId: form.grid_id, children, change, update: rowId === null ? undefined : submit })
  return change
}

export function replayLinkedSubmit(token: string, direction: 'undo' | 'redo'): FormChange {
  const result = submits.run(token, direction, step => {
    const { children, change, gridId } = step
    const check = getDb().prepare(`SELECT r.deleted_at FROM rows r JOIN grids g ON g.id = r.grid_id
      WHERE r.id = ? AND r.grid_id = ? AND ${liveGrid('g')}`)
    const matches = (id: number, grid: number, trashed: boolean) => {
      const row = check.get(id, grid) as { deleted_at: string | null } | undefined
      return row && (row.deleted_at !== null) === trashed
    }
    const redo = direction === 'redo'
    if (!matches(change.rowId, gridId, redo && change.created)) throw new FormError(stale)
    for (const [id, child] of children) if (!matches(id, child.gridId, redo)) throw new FormError(stale)
    if (!redo) {
      checkLinks(change.rowId, children)
      undoFormSubmit(change)
      for (const id of children.keys()) if (!trashRecord(id)) throw new FormError(stale)
      return { step, next: change }
    }
    for (const id of children.keys()) if (!restoreRecord(id)) throw new FormError(stale)
    const next = !step.update ? structuredClone(change) : change.carryResetToken ? redoClearUpdate(change) : step.update()
    if (!step.update && !redoFormSubmit(next)) throw new FormError(stale)
    checkLinks(next.rowId, children)
    return { step, next: { ...next, linkedToken: token, linkedGridIds: change.linkedGridIds } }
  })
  if (!result) throw new FormError("That change can't be replayed any more.")
  result.step.change = result.next
  return result.next
}
