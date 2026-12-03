import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import type { GridTableRow } from '../components/grid/gridTable'
import type { Column, AcuityLevel, CustomGroupDef } from '../../shared/types'
import { ACUITY_GROUP_KEY } from '../../shared/types'
import { linkValueText } from '../../shared/links'
import { columnOptionLabels } from '../../shared/stages'

/** A tag cell's tags as words: ["urgent","new"] → "urgent, new" */
function tagText(raw: string): string {
  if (!raw) return ''
  try {
    const tags = JSON.parse(raw) as unknown
    if (Array.isArray(tags)) return tags.map(String).filter(Boolean).join(', ')
  } catch { /* stored as plain text */ }
  return raw.split(',').map(t => t.trim()).filter(Boolean).join(', ')
}

/**
 * The value a record groups under: a checkbox as "true"/"false", a link by its names, tags as "urgent, new".
 * Custom groups use it too, so their values match what plain grouping shows. A Files column is a number (a COUNT).
 */
export function groupValue(col: Pick<Column, 'column_type'> | undefined, stored: unknown): string {
  const raw = stored == null ? '' : String(stored)
  switch (col?.column_type) {
    case 'checkbox': return raw === 'true' || raw === '1' ? 'true' : 'false'
    case 'link': return linkValueText(raw)
    case 'tag': return tagText(raw)
    default: return raw
  }
}

/** A single item in the flat display list: either a group header or a row reference. */
export type DisplayItem =
  | { kind: 'group-header'; value: string; count: number; groupKey: string; isCollapsed: boolean }
  | { kind: 'row'; tableRowIndex: number }

export interface UseGridGroupingParams {
  tableRows: GridTableRow[]
  columns: Column[]
  groupByColumnId: number | string | null
  acuityLevels: AcuityLevel[]
  customGroups: CustomGroupDef[]
  activeCustomGroupId: string | null
}

export interface UseGridGroupingResult {
  /** Flat list of group headers and row indices for rendering. */
  displayItems: DisplayItem[]
  /** Row IDs in visual order (respecting grouping and collapse state). */
  visualRowIds: number[]
  /** Set of all group keys (for collapse-all). */
  allGroupKeys: Set<string>
  /** Whether any grouping is active. */
  isGrouped: boolean
  /** The resolved active custom group definition, or null. */
  activeCustomGroup: CustomGroupDef | null
  /** Collapse all groups. */
  collapseAll: () => void
  /** Expand all groups. */
  expandAll: () => void
  /** Toggle a single group's collapsed state. */
  toggleGroup: (groupKey: string) => void
}

export function useGridGrouping({
  tableRows,
  columns,
  groupByColumnId,
  acuityLevels,
  customGroups,
  activeCustomGroupId,
}: UseGridGroupingParams): UseGridGroupingResult {
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  // Reset collapsed groups when grouping config changes
  useEffect(() => {
    setCollapsedGroups(new Set())
  }, [groupByColumnId, activeCustomGroupId])

  const activeCustomGroup = activeCustomGroupId
    ? customGroups.find(g => g.id === activeCustomGroupId) ?? null
    : null

  const isGrouped = !!(groupByColumnId || activeCustomGroup)

  const displayItems = useMemo((): DisplayItem[] => {
    if (!groupByColumnId && !activeCustomGroup) {
      return tableRows.map((_, i) => ({ kind: 'row' as const, tableRowIndex: i }))
    }

    // Custom group bucketing
    if (activeCustomGroup) {
      const bucketMap = new Map<string, { label: string; rowIndices: number[] }>()
      for (const bucket of activeCustomGroup.buckets) {
        bucketMap.set(bucket.label, { label: bucket.label, rowIndices: [] })
      }
      bucketMap.set('__other__', { label: 'Other', rowIndices: [] })

      const customCol = columns.find(c => c.id === activeCustomGroup.columnId)
      tableRows.forEach((tr, i) => {
        const colId = activeCustomGroup.columnId
        let raw: string
        // Groups saved before values were shown as words hold the stored text (["urgent","new"], "1")
        let stored = ''
        if (colId === '__acuity__') {
          raw = String(tr.original.acuity_level_id ?? '')
        } else {
          const v = tr.original[`col_${colId}` as keyof typeof tr.original]
          raw = groupValue(customCol, v)
          stored = v == null ? '' : String(v)
        }

        let matched = false
        for (const bucket of activeCustomGroup.buckets) {
          if (bucket.values.includes(raw) || (stored !== raw && bucket.values.includes(stored))) {
            bucketMap.get(bucket.label)!.rowIndices.push(i)
            matched = true
            break
          }
        }
        if (!matched) bucketMap.get('__other__')!.rowIndices.push(i)
      })

      const items: DisplayItem[] = []
      for (const [key, { label, rowIndices }] of bucketMap) {
        if (rowIndices.length === 0) continue
        const isCollapsed = collapsedGroups.has(key)
        items.push({ kind: 'group-header', value: label, count: rowIndices.length, groupKey: key, isCollapsed })
        if (!isCollapsed) {
          for (const idx of rowIndices) items.push({ kind: 'row', tableRowIndex: idx })
        }
      }
      return items
    }

    // Acuity grouping
    if (groupByColumnId === ACUITY_GROUP_KEY) {
      const levelMap = new Map(acuityLevels.map(l => [l.id, l]))
      const groups = new Map<string, number[]>()
      tableRows.forEach((tr, i) => {
        const levelId = tr.original.acuity_level_id
        const key = levelId != null ? String(levelId) : ''
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key)!.push(i)
      })
      const sortedKeys = [...groups.keys()].sort((a, b) => {
        if (!a && b) return 1
        if (a && !b) return -1
        if (!a && !b) return 0
        const la = levelMap.get(Number(a))
        const lb = levelMap.get(Number(b))
        return (la?.position ?? 999) - (lb?.position ?? 999)
      })
      const items: DisplayItem[] = []
      for (const key of sortedKeys) {
        const indices = groups.get(key)!
        const isCollapsed = collapsedGroups.has(key)
        const level = key ? levelMap.get(Number(key)) : null
        const label = level ? `${level.name} (${level.points} pts)` : 'Unassigned'
        items.push({ kind: 'group-header', value: label, count: indices.length, groupKey: key, isCollapsed })
        if (!isCollapsed) {
          for (const idx of indices) items.push({ kind: 'row', tableRowIndex: idx })
        }
      }
      return items
    }

    // Standard column grouping
    const groupCol = columns.find(c => c.id === groupByColumnId)
    const isCheckbox = groupCol?.column_type === 'checkbox'
    // Status and dropdown groups come in the column's own order (Intake, Active, Closed), not A–Z
    const optionOrder = groupCol && (groupCol.column_type === 'status' || groupCol.column_type === 'dropdown')
      ? new Map(columnOptionLabels(groupCol).map((label, i) => [label, i]))
      : null
    const groups = new Map<string, number[]>()
    tableRows.forEach((tr, i) => {
      // Link columns (W04) group by the linked names: "Owner: Jane Smith"; tags by "urgent, new", not the stored ["urgent","new"]
      const val = groupValue(groupCol, tr.original[`col_${groupByColumnId}` as keyof typeof tr.original])
      if (!groups.has(val)) groups.set(val, [])
      groups.get(val)!.push(i)
    })
    const sortedKeys = [...groups.keys()].sort((a, b) => {
      if (isCheckbox) return a === 'true' ? -1 : 1
      if (!a && b) return 1
      if (a && !b) return -1
      if (optionOrder) {
        const ia = optionOrder.get(a) ?? Infinity, ib = optionOrder.get(b) ?? Infinity
        if (ia !== ib) return ia - ib
      }
      return a.localeCompare(b)
    })
    const items: DisplayItem[] = []
    for (const key of sortedKeys) {
      const indices = groups.get(key)!
      const isCollapsed = collapsedGroups.has(key)
      const label = isCheckbox ? (key === 'true' ? 'Checked' : 'Unchecked') : key
      items.push({ kind: 'group-header', value: label, count: indices.length, groupKey: key, isCollapsed })
      if (!isCollapsed) {
        for (const idx of indices) items.push({ kind: 'row', tableRowIndex: idx })
      }
    }
    return items
  }, [tableRows, groupByColumnId, collapsedGroups, columns, acuityLevels, activeCustomGroup])

  // Row IDs in visual order — keep reference stable across cell edits when order is unchanged
  const prevVisualIdsRef = useRef<number[]>([])
  const visualRowIds = useMemo(() => {
    const next = isGrouped
      ? displayItems
          .filter((item): item is { kind: 'row'; tableRowIndex: number } => item.kind === 'row')
          .map(item => tableRows[item.tableRowIndex]?.original.row_id)
          .filter((id): id is number => id != null)
      : tableRows.map(r => r.original.row_id)
    const prev = prevVisualIdsRef.current
    if (prev.length === next.length && prev.every((id, idx) => id === next[idx])) {
      return prev
    }
    prevVisualIdsRef.current = next
    return next
  }, [isGrouped, displayItems, tableRows])

  // All group keys for collapse-all / expand-all
  const allGroupKeys = useMemo(() => {
    if (!isGrouped) return new Set<string>()
    return new Set(
      displayItems
        .filter(d => d.kind === 'group-header')
        .map(d => (d as { groupKey: string }).groupKey)
    )
  }, [displayItems, isGrouped])

  const collapseAll = useCallback(() => setCollapsedGroups(new Set(allGroupKeys)), [allGroupKeys])
  const expandAll = useCallback(() => setCollapsedGroups(new Set()), [])
  const toggleGroup = useCallback((groupKey: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  return {
    displayItems,
    visualRowIds,
    allGroupKeys,
    isGrouped,
    activeCustomGroup,
    collapseAll,
    expandAll,
    toggleGroup,
  }
}
