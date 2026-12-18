/**
 * Find a record by name, across lists: the "With" field of the appointment
 * dialog and the record picker of "Deadline for a record".
 */
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { IPC } from '../../../shared/ipc-channels'
import type { CrossGridSearchResult } from '../../../shared/ipc-contract'
import { safeInvoke } from '../../utils/safeInvoke'
import { useVocab } from '../../hooks/useVocab'

export interface PickedRecord { rowId: number; gridId: number; name: string; gridName?: string }

export interface RecordSearchFieldProps {
  value: PickedRecord | null
  onChange: (record: PickedRecord | null) => void
  /** Shown in the empty box */
  placeholder?: string
  autoFocus?: boolean
  /** The appointment form keeps unfinished searches with its other fields through a lock. */
  search?: { query: string; onChange: (query: string) => void; hint: string }
}

export function RecordSearchField({ value, onChange, placeholder, autoFocus, search }: RecordSearchFieldProps): React.ReactElement {
  const { t } = useVocab(null)
  const [localQuery, setLocalQuery] = useState('')
  const query = search?.query ?? localQuery
  const setQuery = search?.onChange ?? setLocalQuery
  const hintId = useId()
  const hint = query.trim() && search?.hint
  const [response, setResponse] = useState<{ query: string; rows: CrossGridSearchResult[] | null }>()
  const results = response?.query === query ? response.rows : undefined
  const changeRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const restoreFocus = useRef(false)

  useLayoutEffect(() => {
    if (!restoreFocus.current) return
    restoreFocus.current = false
    ;(changeRef.current ?? searchRef.current)?.focus()
  }, [value])

  useEffect(() => {
    if (!query.trim()) return
    let live = true
    const timer = setTimeout(() => {
      void safeInvoke(IPC.SEARCH_CLIENTS_CROSS_GRID, query.trim()).then(r => {
        if (live) setResponse({ query, rows: r.ok ? r.data.slice(0, 8) : null })
      })
    }, 150)
    return () => { live = false; clearTimeout(timer) }
  }, [query])

  function pick(record: PickedRecord | null) {
    restoreFocus.current = true
    setQuery('')
    setResponse(undefined)
    onChange(record)
  }

  if (value) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base [overflow-wrap:anywhere] text-slate-800 dark:text-slate-100">{value.name || '(unnamed)'}</span>
        <button ref={changeRef} type="button" className="btn-secondary" onClick={() => pick(null)}>Change</button>
      </div>
    )
  }
  return (
    <div>
      <input ref={searchRef} type="search" className="input w-full" aria-label={`Find ${t('record', { article: true })}`} value={query} autoFocus={autoFocus}
        aria-describedby={hint ? hintId : undefined}
        onChange={e => { setQuery(e.target.value); setResponse(undefined) }} placeholder={placeholder ?? `Search ${t('record', { many: true })}`} />
      {hint && <p id={hintId} className="text-base text-slate-600 dark:text-slate-300">{hint}</p>}
      {query.trim() && !results?.length && <p role="status" className="text-base text-slate-600 dark:text-slate-300">
        {results === undefined ? 'Searching…' : results === null ? 'Pulse couldn\'t search. Try again.' : 'Nothing matches that name.'}
      </p>}
      {!!results?.length && (
        <ul className="mt-1 rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-700" aria-label="Matches">
          {results.map(r => (
            <li key={r.rowId}>
              <button type="button" className="w-full text-left px-3 text-base text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500" style={{ minHeight: 44 }}
                onClick={() => pick({ rowId: r.rowId, gridId: r.gridId, name: r.clientName, gridName: r.gridName })}>
                {r.clientName} <span className="text-sm text-slate-500 dark:text-slate-400">{r.gridName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
