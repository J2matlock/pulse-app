/**
 * Starting a form for a new record from another record's page (linked forms,
 * A2): the link back to that record, and the other links that record
 * already has, are filled in ahead of time. They are ordinary answers; nothing
 * is saved until the form is.
 */
import type { Column } from '../../shared/types'
import type { Form } from '../../shared/forms'
import { holdsOne, type LinkChip, type LinkDirection, type LinkType } from '../../shared/links'
import { linkColumnInfo } from './linkColumns'

/** The record a form is started from, and what it is linked to */
export interface FormFrom {
  rowId: number
  name: string
  /** The Linked block the person started from: its link type, seen from this record */
  typeId: number
  direction: LinkDirection
  /** Everything this record is linked to: one entry per Linked block (a link type, seen from this record), with the list its records are in */
  links: Array<{ typeId: number; direction: LinkDirection; otherGridId: number; records: LinkChip[] }>
}

export interface FormPreset {
  /** Link column id → records to start with */
  links: Record<number, LinkChip[]>
  /** The link back to the starting record, made with the save because the form has no field for it */
  back: { typeId: number; direction: LinkDirection; rowId: number; name: string } | null
}

export function buildFormPreset(form: Form, columns: Column[], from: FormFrom, types: LinkType[]): FormPreset {
  const colById = new Map(columns.map(c => [c.id, c]))
  const links: Record<number, LinkChip[]> = {}
  let backField = false
  for (const f of form.fields) {
    if (f.kind !== 'column') continue
    const col = colById.get(f.columnId)
    const info = col ? linkColumnInfo(col, types) : null
    if (!info) continue
    if (info.type.id === from.typeId) {
      // The same link type seen from the other end is the way back to this record
      if (info.direction !== from.direction) {
        links[f.columnId] = [{ rowId: from.rowId, name: from.name }]
        backField = true
      }
      // The same way round (a list linked to itself) would be this record's own links of that kind: never guessed
      continue
    }
    // Another link takes this record's links into that list only when just one of its kinds of link goes there:
    // two (a member's books on loan and their emergency contact's) are not the same thing to fill in
    const into = from.links.filter(l => l.otherGridId === info.otherGridId)
    const only = into.length === 1 ? into[0]! : null
    if (!only || only.typeId === from.typeId) continue
    const found = only.records
    // A one-only link takes the record only when there is no choice to make
    if (found.length > 0 && (!holdsOne(info.type.cardinality, info.direction) || found.length === 1)) links[f.columnId] = found
  }
  return { links, back: backField ? null : { typeId: from.typeId, direction: from.direction, rowId: from.rowId, name: from.name } }
}
