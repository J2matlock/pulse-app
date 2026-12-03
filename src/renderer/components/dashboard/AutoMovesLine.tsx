/**
 * The dashboard's line about records that moved along their board by
 * themselves (PLAN 6b-3): "3 units moved by themselves since you last
 * looked". It opens the list of them, each with why and an Undo, and one
 * Undo for the lot. Closing the list counts as having looked.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MoveRight } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { AutoMovedItem } from '../../../shared/autoMoves'
import { parseDbTimestamp, shortDate } from '../../../shared/dates'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { pulseEvents } from '../../events'
import { useVocab } from '../../hooks/useVocab'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'

export function AutoMovesLine(): React.ReactElement | null {
  const { t } = useVocab(null)
  const navigate = useNavigate()
  const [items, setItems] = useState<AutoMovedItem[]>([])
  const [total, setTotal] = useState(0)
  const [open, setOpen] = useState(false)
  // How many there were when the list was opened, so its title doesn't change as they're undone
  const [opened, setOpened] = useState(0)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await safeInvoke(IPC.AUTO_MOVES_RECENT)
    // Anything unexpected shows no line rather than breaking the dashboard
    if (res.ok && Array.isArray(res.data?.items)) { setItems(res.data.items); setTotal(typeof res.data.total === 'number' ? res.data.total : res.data.items.length) }
  }, [])
  useEffect(() => {
    void load()
    return pulseEvents.on('auto-moves:changed', () => { void load() })
  }, [load])

  if (total === 0 && !open) return null
  // One list's word when they're all from one list ("units"), the general one otherwise
  const lists = new Set(items.map(i => i.gridId))
  const many = lists.size === 1 && items[0] ? (total === 1 ? items[0].record : items[0].records) : t('record', { count: total })

  const close = async () => {
    setOpen(false)
    const newest = items[0]?.id
    if (newest) await safeInvoke(IPC.AUTO_MOVES_SEEN, newest)
    void load()
  }
  const undo = async (ids: number[]) => {
    setBusy(true)
    try {
      const res = await safeInvoke(IPC.AUTO_MOVES_UNDO, ids)
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      if (res.data.skipped.length) toast(res.data.skipped.map(s => `${s.name}: ${s.why}`).join('\n'))
      if (res.data.undone.length) toast.success(`Put back ${res.data.undone.length} ${t('record', { count: res.data.undone.length })}`)
      await load()
      pulseEvents.emit('auto-moves:changed')
    } finally { setBusy(false) }
  }

  return (
    <>
      <p className="flex flex-wrap items-center gap-2 mb-6 text-base text-slate-700 dark:text-slate-200" data-testid="auto-moves-line">
        <MoveRight className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
        <span>{total} {many} moved by {total === 1 ? 'itself' : 'themselves'} since you last looked.</span>
        <SecondaryButton size="compact" onClick={() => { setOpened(total); setOpen(true) }}>See what moved</SecondaryButton>
      </p>
      {open && (
        <Dialog open onClose={() => void close()} size="xl" title={`Moved by ${opened === 1 ? 'itself' : 'themselves'}`}
          description={`Pulse moved ${opened === 1 ? 'this' : 'these'} on the board because a date passed or a number changed. Undo puts ${opened === 1 ? 'it' : 'each one'} back as it was, and Pulse won't move it again for the same reason.`}
          footer={<>
            {items.length > 1 && <SecondaryButton busy={busy} onClick={() => void undo(items.map(i => i.id))}>Undo all {items.length}</SecondaryButton>}
            <PrimaryButton onClick={() => void close()}>Done</PrimaryButton>
          </>}>
          {items.length === 0 ? <p className="text-base text-slate-600 dark:text-slate-300">Nothing has moved by itself since you last looked.</p> : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label={`Moved by ${total === 1 ? 'itself' : 'themselves'}`}>
              {items.map(i => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 py-2">
                  <div className="flex-1 min-w-[14rem]">
                    <button type="button" className="hit-44 text-base font-medium text-blue-700 dark:text-blue-300 hover:underline focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-lg"
                      onClick={() => { void close(); navigate(`/profile/${i.rowId}?gridId=${i.gridId}`) }}>
                      {i.name}
                    </button>
                    <span className="text-base text-slate-600 dark:text-slate-300"> ({i.gridName}): {i.from ?? 'no stage'} → {i.to}</span>
                    <p className="text-base text-slate-600 dark:text-slate-300">{i.reason}. Moved {shortDate(parseDbTimestamp(i.at))}.</p>
                  </div>
                  <SecondaryButton size="compact" busy={busy} aria-label={`Undo the move of ${i.name}`} onClick={() => void undo([i.id])}>Undo</SecondaryButton>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
    </>
  )
}
