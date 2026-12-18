import React from 'react'
import { Archive, ChevronRight, RotateCcw } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { IPC } from '../../../shared/ipc-channels'
import toast from 'react-hot-toast'
import { safeInvoke, mustInvoke } from '../../utils/safeInvoke'
import { useUndoStore } from '../../stores/undoStore'
import { pulseEvents } from '../../events'
import { LoadingOverlay } from '../../components/shared/LoadingSpinner'
import type { ArchivedRow } from './types'
import { parseDbTimestamp, shortDate } from '../../../shared/dates'
import { useVocab, useVocabByList } from '../../hooks/useVocab'

export function RecentlyArchivedTab({
  rows, isLoading, search, onSearchChange, onReactivated,
}: {
  rows: ArchivedRow[]
  isLoading: boolean
  search: string
  onSearchChange: (v: string) => void
  onReactivated: (id: number) => void
}): React.ReactElement {
  const navigate = useNavigate()
  const { t } = useVocab(null)
  const tFor = useVocabByList()

  async function handleUnarchive(row: ArchivedRow) {
    const word = tFor(row.grid_id)('record')
    const result = await safeInvoke(IPC.ROW_UNARCHIVE, row.id)
    if (!result.ok) {
      toast.error(`We couldn't unarchive the ${word} — try again`)
      return
    }
    onReactivated(row.id)
    // The dashboard and its cards reload: its deadlines and the counts come back
    pulseEvents.emit('records:archive-changed')
    const name = row.client_name ?? `Unnamed ${word}`
    // The same step the list makes for its own Unarchive, so Undo works from here too
    useUndoStore.getState().pushWithToast({
      id: crypto.randomUUID(),
      description: `"${name}" unarchived`,
      timestamp: Date.now(),
      category: 'structural',
      icon: 'user-plus',
      contextLabel: name,
      contextId: row.id,
      undo: async () => {
        await mustInvoke(IPC.ROW_ARCHIVE, row.id, row.archived_reason ?? undefined)
        pulseEvents.emit('records:archive-changed')
      },
      redo: async () => {
        await mustInvoke(IPC.ROW_UNARCHIVE, row.id)
        pulseEvents.emit('records:archive-changed')
      },
    })
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-700">
        <span className="text-base font-medium text-slate-600 dark:text-slate-300">
          {rows.length} archived {t('record', { count: rows.length })}
        </span>
        <input
          type="search"
          placeholder="Search archived…"
          aria-label="Search archived"
          value={search}
          onChange={e => onSearchChange(e.target.value)}
          className="input w-52 max-w-full py-1.5 text-base"
          style={{ minHeight: 44 }}
        />
      </div>
      {isLoading ? (
        <LoadingOverlay label={`Loading archived ${t('record', { many: true })}…`} />
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 gap-2 text-slate-500 dark:text-slate-400">
          <Archive className="w-10 h-10 opacity-40" />
          <p className="text-base">{search ? `No archived ${t('record', { many: true })} match.` : `No archived ${t('record', { many: true })}.`}</p>
        </div>
      ) : (
        <div role="list">
          {rows.map(row => {
            const archivedLabel = row.archived_at
              ? (() => {
                  try {
                    const d = parseDbTimestamp(row.archived_at)
                    return shortDate(d)
                  } catch { return row.archived_at }
                })()
              : 'Unknown date'

            return (
              <div
                key={row.id}
                role="listitem"
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1 border-b border-slate-100 dark:border-slate-700/50 last:border-0 hover:bg-slate-50 dark:hover:bg-slate-700/30"
                style={{ minHeight: 56 }}
              >
                <Archive className="w-4 h-4 text-slate-500 dark:text-slate-400 flex-shrink-0" />
                <div className="flex-[1_1_12rem] min-w-0">
                  <button
                    onClick={() => navigate(`/profile/${row.id}?gridId=${row.grid_id}`)}
                    className="hit-44 font-medium text-slate-800 dark:text-slate-100 max-w-full hover:underline text-left focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm"
                  >
                    {row.client_name ?? `Unnamed ${tFor(row.grid_id)('record')}`}
                  </button>
                  <div className="text-sm text-slate-500 dark:text-slate-400">
                    {row.grid_name}
                    {row.archived_reason && (
                      <span className="ml-2 text-slate-500 dark:text-slate-400">· {row.archived_reason}</span>
                    )}
                  </div>
                </div>
                <span className="text-sm text-slate-500 dark:text-slate-400 flex-shrink-0 tabular-nums">{archivedLabel}</span>
                <button
                  onClick={() => void handleUnarchive(row)}
                  className="hit-44 flex items-center gap-1.5 text-base text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-200 flex-shrink-0 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm px-2 py-1"
                  style={{ minHeight: 44 }}
                  title={`Unarchive this ${tFor(row.grid_id)('record')}`}
                  aria-label={`Unarchive this ${tFor(row.grid_id)('record')}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Unarchive
                </button>
                <button
                  onClick={() => navigate(`/profile/${row.id}?gridId=${row.grid_id}`)}
                  className="size-[44px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 flex-shrink-0 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm"
                  title={`Open ${tFor(row.grid_id)('record')}'s page`}
                  aria-label={`Open ${tFor(row.grid_id)('record')}'s page`}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
