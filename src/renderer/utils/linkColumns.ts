/**
 * Reading a link column's settings against the link types: which type and
 * direction it uses and which list sits at its other end.
 */
import type { Column } from '../../shared/types'
import type { LinkDirection, LinkType } from '../../shared/links'

export interface LinkColumnInfo {
  type: LinkType
  direction: LinkDirection
  /** The list at the other end of this column's link */
  otherGridId: number
  otherGridName: string
}

export function linkColumnInfo(column: Pick<Column, 'column_type' | 'config'>, types: LinkType[]): LinkColumnInfo | null {
  if (column.column_type !== 'link') return null
  let cfg: { link_type_id?: unknown; direction?: unknown } = {}
  try { cfg = JSON.parse(column.config || '{}') as typeof cfg } catch { return null }
  const type = types.find(t => t.id === cfg.link_type_id)
  if (!type) return null
  const direction: LinkDirection = cfg.direction === 'backward' ? 'backward' : 'forward'
  return direction === 'forward'
    ? { type, direction, otherGridId: type.to_grid_id, otherGridName: type.to_grid_name }
    : { type, direction, otherGridId: type.from_grid_id, otherGridName: type.from_grid_name }
}
