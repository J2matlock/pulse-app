import { useEffect, useMemo, useRef, useState } from 'react'
import type { Column, GridRow } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'
import { getClientName } from '../utils/clientName'
import { SEARCHABLE_TYPES, cellMatchesSearch, shownCellText } from '../utils/searchMatch'
import { searchTerms } from '../../shared/searchTerms'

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

/** How many of the open list's matches the palette lists before "N more" */
export const PALETTE_RECORDS = 8

/**
 * The open list's records matching by name or any visible text/address/phone/number field, best
 * first: the first PALETTE_RECORDS, and how many match in all (so the palette can say there are more)
 */
export function useMatchedRecords(query: string, rows: GridRow[], columns: Column[]): { rows: GridRow[]; total: number } {
  // The columns the list's own search looks in, read as shown: a link by its records' names, never their ids
  const searchableCols = useMemo(
    () => columns.filter(c => c.is_name_column !== 1 && SEARCHABLE_TYPES.has(c.column_type)),
    [columns],
  )
  // Names and shown text are worked out once per list change, not for every record on every keystroke
  const named = useMemo(() => rows.map(row => ({
    row,
    name: getClientName(row, columns, ''),
    cells: searchableCols.flatMap(c => {
      const raw = row[`col_${c.id}` as keyof GridRow]
      return typeof raw === 'string' && raw !== '' ? [{ col: c, raw, shown: shownCellText(c, raw) }] : []
    }),
  })), [rows, columns, searchableCols])
  return useMemo(() => {
    const q = query.trim()
    if (!q) return { rows: [], total: 0 }
    const terms = searchTerms(q)
    const matched = named
      .map(({ row, name, cells }) => {
        const nameScore = name ? fuzzyMatch(q, name) : 0
        if (nameScore > 0) return { row, score: nameScore + 100 }
        // Address, unit #, notes…, a phone number by its digits and an amount however written, as the list's search
        const fieldHit = cells.some(c => cellMatchesSearch(c.col, c.raw, c.shown, terms))
        return { row, score: fieldHit ? 50 : 0 }
      })
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
    return { rows: matched.slice(0, PALETTE_RECORDS).map(r => r.row), total: matched.length }
  }, [query, named])
}

/** Main sends at most this many of the other lists' matches */
export const OTHER_LIST_RECORDS = 20

/** A match nowhere live: archived, or in the Trash, in one list */
export interface ElsewhereHint { gridId: number; gridName: string; where: 'archived' | 'trashed'; count: number; firstName: string | null }

/**
 * When the palette finds no record anywhere: which lists hold a match archived or in the Trash,
 * asked of main (ROW_SEARCH_ELSEWHERE, as the list's own "No … found" does) 300ms after typing stops
 */
export function useElsewhereHints(query: string, grids: Array<{ id: number; name: string }>, enabled: boolean): ElsewhereHint[] {
  const [hints, setHints] = useState<ElsewhereHint[]>([])
  // Asked again when the lists themselves change, not for every new array holding the same ones
  const gridsRef = useRef(grids)
  gridsRef.current = grids
  const gridsKey = grids.map(g => `${g.id}:${g.name}`).join('\n')
  useEffect(() => {
    setHints(prev => prev.length > 0 ? [] : prev)
    const q = query.trim().slice(0, 200)
    const lists = gridsRef.current
    if (!enabled || q.length < 2 || lists.length === 0) return
    let current = true
    const timer = setTimeout(() => {
      void Promise.all(lists.map(async (g): Promise<ElsewhereHint[]> => {
        try {
          const r = await safeInvoke(IPC.ROW_SEARCH_ELSEWHERE, g.id, q)
          if (!r.ok) return []
          const found: ElsewhereHint[] = []
          if (r.data.archived.count > 0) found.push({ gridId: g.id, gridName: g.name, where: 'archived', count: r.data.archived.count, firstName: r.data.archived.firstName })
          if (r.data.trashed.count > 0) found.push({ gridId: g.id, gridName: g.name, where: 'trashed', count: r.data.trashed.count, firstName: r.data.trashed.firstName })
          return found
        } catch { return [] }
      })).then(all => { if (current) setHints(all.flat()) })
    }, 300)
    return () => { current = false; clearTimeout(timer) }
  }, [query, gridsKey, enabled])
  return hints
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
        const res = await safeInvoke(IPC.SEARCH_CLIENTS_CROSS_GRID, query.trim(), 0, excludeGridId ?? undefined)
        if (res.ok) setCrossGridResults(res.data)
      } catch { /* ignore */ }
    }, 200)
    return () => { if (crossGridDebounceRef.current) clearTimeout(crossGridDebounceRef.current) }
  }, [query, excludeGridId])

  return crossGridResults
}
