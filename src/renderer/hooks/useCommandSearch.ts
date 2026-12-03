import { useEffect, useMemo, useRef, useState } from 'react'
import type { Column, GridRow } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'
import { getClientName } from '../utils/clientName'
import { SEARCHABLE_TYPES } from '../utils/searchMatch'
import { linkValueText } from '../../shared/links'
import { cellText } from '../../shared/cellText'

// The command palette's record search: the open list by name, and other lists through main

export interface CrossListResult { rowId: number; gridId: number; gridName: string; clientName: string }

/** Fuzzy match: walk query chars through text. Returns score > 0 for match, 0 for no match. */
export function fuzzyMatch(query: string, text: string): number {
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  let qi = 0
  let score = 0
  let consecutive = 0
  if (q.length === 0) return 1

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      score += 1 + consecutive * 2
      if (qi === 0 && ti === 0) score += 5 // prefix bonus
      consecutive++
      qi++
    } else {
      consecutive = 0
    }
  }
  return qi === q.length ? score : 0
}

/** The open list's records matching by name or any visible text/address/phone/number field, best first (at most 8) */
export function useMatchedRecords(query: string, rows: GridRow[], columns: Column[]): GridRow[] {
  // The columns the list's own search looks in, read as shown: a link by its records' names, never their ids
  const searchableCols = useMemo(
    () => columns.filter(c => c.is_name_column !== 1 && SEARCHABLE_TYPES.has(c.column_type)),
    [columns],
  )
  // Names are worked out once per list change, not for every record on every keystroke
  const named = useMemo(() => rows.map(row => ({
    row,
    name: getClientName(row, columns, ''),
    otherText: searchableCols
      .map(c => {
        const raw = row[`col_${c.id}` as keyof GridRow]
        if (typeof raw !== 'string' || raw === '') return ''
        return c.column_type === 'link' ? linkValueText(raw) : cellText(c.column_type, raw)
      })
      .filter(v => v.length > 0),
  })), [rows, columns, searchableCols])
  return useMemo(() => {
    const q = query.trim()
    if (!q) return []
    const qLower = q.toLowerCase()
    return named
      .map(({ row, name, otherText }) => {
        const nameScore = name ? fuzzyMatch(q, name) : 0
        if (nameScore > 0) return { row, score: nameScore + 100 }
        // Direct substring match on address, phone, unit #, notes, etc.
        const fieldHit = otherText.some(v => v.toLowerCase().includes(qLower))
        return { row, score: fieldHit ? 50 : 0 }
      })
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(r => r.row)
  }, [query, named])
}

/**
 * Records in the other lists matching the query, asked of main 200ms after typing stops.
 * The open list's are left out there (`excludeGridId`), or with a big open list they took
 * every one of the 20 places and other lists never showed. The palette mounts this only
 * while it's open, so closing it clears the results.
 */
export function useCrossListSearch(query: string, excludeGridId: number | null): CrossListResult[] {
  const [crossGridResults, setCrossGridResults] = useState<CrossListResult[]>([])
  const crossGridDebounceRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    if (crossGridDebounceRef.current) clearTimeout(crossGridDebounceRef.current)
    if (query.trim().length < 2) { setCrossGridResults([]); return }
    crossGridDebounceRef.current = setTimeout(async () => {
      try {
        const res = await safeInvoke<CrossListResult[]>(IPC.SEARCH_CLIENTS_CROSS_GRID, query.trim(), 0, excludeGridId ?? undefined)
        if (res.ok) setCrossGridResults(res.data)
      } catch { /* ignore */ }
    }, 200)
    return () => { if (crossGridDebounceRef.current) clearTimeout(crossGridDebounceRef.current) }
  }, [query, excludeGridId])

  return crossGridResults
}
