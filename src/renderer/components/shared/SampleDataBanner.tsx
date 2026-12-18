import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { IPCContract } from '../../../shared/ipc-contract'
import { useBusyAction } from '../../hooks/useBusyAction'
import { currentSession } from '../../utils/workspaceSession'
import { friendlyError } from '../../utils/friendlyError'
import { safeInvoke } from '../../utils/safeInvoke'
import { pulseEvents } from '../../events'
import { useGridStore } from '../../stores/gridStore'
import { useUndoStore } from '../../stores/undoStore'
import { useAlertStore } from '../../stores/alertStore'
import { useTaskStore } from '../../stores/taskStore'
import { ConfirmDialog } from './ConfirmDialog'
import { Tooltip } from './Tooltip'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { useVocab, type UseVocab } from '../../hooks/useVocab'
import { wordNow } from '../../utils/vocab'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { hasLayerAbove } from '../../components/ui/layerStack'

/** The small "Sample" mark on made-up entries (list rows and the record page) */
/**
 * Marks a made-up sample entry. In the list it's a small sparkle so the name
 * keeps its room ("Sample" is read out and shown on hover); on the record
 * page, where there's space, it's spelled out.
 */
export function SamplePill({ compact = false }: { compact?: boolean }): React.ReactElement {
  if (compact) {
    return (
      <span className="ml-1.5 flex-shrink-0 inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-100"
        title="Made-up sample entry">
        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
        <span className="sr-only">Sample</span>
      </span>
    )
  }
  return (
    <span className="ml-2 flex-shrink-0 inline-flex items-center gap-1 px-2 rounded-full text-base leading-6 font-medium bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100"
      title="Made-up sample entry">
      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />Sample
    </span>
  )
}

/**
 * "Keep this as a real entry?" — asked once, the first time a sample entry is
 * changed. Keep makes it real (no pill, never removed with the samples).
 */
export function SampleKeepPrompt(): React.ReactElement | null {
  const { t } = useVocab()
  const rowId = useGridStore(s => s.sampleKeepPrompt)
  const saveAnswer = useGridStore(s => s.answerSampleRow)
  const [answer, { busy }] = useBusyAction(saveAnswer)
  const ref = useRef<HTMLDivElement>(null)
  // On the layer stack: its own Escape below acts only with nothing open above it, and the stack
  // hands it Escape (onEscape) when focus is outside it (layerStack.ts)
  const escapeRef = useRef<() => void>(() => {})
  escapeRef.current = () => { if (rowId !== null) void answer(rowId, 'later') }
  const z = useFocusTrap(ref, rowId !== null, { onEscape: () => escapeRef.current(), ownEscape: true })
  useEffect(() => {
    if (rowId === null) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !hasLayerAbove(ref.current)) { e.preventDefault(); void answer(rowId, 'later') } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rowId, answer])
  if (rowId === null) return null
  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center bg-black/40 p-4" style={{ zIndex: z }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="sample-keep-title" aria-describedby="sample-keep-text"
        className="w-full max-w-md rounded-xl bg-white dark:bg-slate-800 shadow-xl border border-slate-200 dark:border-slate-700 p-6 space-y-4">
        <h2 id="sample-keep-title" className="text-xl font-semibold text-slate-900 dark:text-slate-100">Keep this as a real {t('record')}?</h2>
        <p id="sample-keep-text" className="text-base text-slate-700 dark:text-slate-200">
          You changed a made-up sample {t('record')}. Choose "Yes, keep it" to remove the Sample mark. If you keep it as a sample, removing samples can move it to the Trash even after you edit it.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={busy} aria-busy={busy} onClick={() => void answer(rowId, 'sample')}>No, it's just a sample</button>
          <button type="button" className="btn-primary" disabled={busy} aria-busy={busy} onClick={() => void answer(rowId, 'keep')}>Yes, keep it</button>
        </div>
      </div>
    </div>
  )
}

/**
 * Sample data came or went. Its deadline rules and tasks came or went with it, so the
 * rule pickers, deadline colors and the Tasks badge reload along with the banner.
 */
export function sampleDataChanged(): void {
  void useAlertStore.getState().loadRules()
  void useTaskStore.getState().loadTasks()
  pulseEvents.emit('sample-data:changed')
}

/** Remove sample data (keeping anything the user made their own) and point the grid at real data again. */
export async function removeSampleData({ token, gridId: sampleGridId }: Preview): Promise<boolean> {
  const stillHere = currentSession()
  const res = await safeInvoke(IPC.SAMPLE_DATA_REMOVE, token)
  if (!stillHere()) return false
  if (!res.ok) { toast.error(friendlyError(res.error, "We couldn't remove the sample data. Check what will be removed and try again.")); return false }
  // Undo steps may point at sample entries that are gone now (L-16)
  useUndoStore.getState().clear()
  const activeGridId = useGridStore.getState().activeGridId
  const listGone = sampleGridId !== null && res.data.keptListName === null
  if (listGone && activeGridId === sampleGridId) {
    useGridStore.setState({ activeGridId: null, rows: [], columns: [] })
  } else if (activeGridId !== null) {
    // Sample rows from a template file may have been in the open list
    void useGridStore.getState().loadGrid(activeGridId)
  }
  await useGridStore.getState().loadGridList()
  if (!stillHere()) return false
  sampleDataChanged()
  // Nothing left after the samples: offer setup again, so the next step is clear (audit 5.9)
  if (useGridStore.getState().grids.length === 0) pulseEvents.emit('setup:open', { step: 'start' })
  const records = (n: number) => wordNow('record', { count: n }, null)
  const parts = [`Sample data removed: ${res.data.removed} made-up ${records(res.data.removed)} moved to the Trash.`]
  if (res.data.kept > 0) parts.push(`We kept ${res.data.kept} you changed or added to.`)
  if (res.data.keptListName) parts.push(`Your own ${wordNow('record', { many: true }, null)} are in "${res.data.keptListName}".`)
  toast.success(parts.join(' '), { duration: 8000 })
  return true
}

type Preview = IPCContract['sample-data:preview']['return']

/**
 * "Remove sample data?" — says exactly what goes (to the Trash) and what stays,
 * so nobody loses an entry they turned into a real one. Used by the banner and
 * by Settings → Data.
 */
export function RemoveSampleDataDialog({ open, onClose }: { open: boolean; onClose: () => void }): React.ReactElement | null {
  const { t } = useVocab(null)
  const [preview, setPreview] = useState<Preview | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!open) { setPreview(null); return }
    let live = true
    const stillHere = currentSession()
    void safeInvoke(IPC.SAMPLE_DATA_PREVIEW).then(r => {
      if (live && stillHere()) setPreview(r.ok && r.data?.token ? r.data : 'failed')
    })
    return () => { live = false }
  }, [open, attempt])
  if (!open || !preview) return null
  const failed = preview === 'failed'
  return (
    <ConfirmDialog
      open
      key={failed ? 'retry' : preview.token}
      title={failed ? "We couldn't check the sample data" : 'Remove sample data?'}
      message={failed ? 'Nothing was removed. Try again to see what would move to the Trash.' : removalSummary(preview, t)}
      confirmLabel={failed ? 'Try again' : 'Remove sample data'}
      destructive={!failed}
      onConfirm={async () => {
        if (failed) {
          setPreview(null)
          setAttempt(n => n + 1)
          return
        }
        onClose()
        await removeSampleData(preview)
      }}
      onCancel={onClose}
    />
  )
}

function removalSummary(preview: Preview, t: UseVocab['t']): string {
  const records = (n: number) => t('record', { count: n })
  const lines = [
    preview.remove > 0
      ? `${preview.remove} sample ${records(preview.remove)} will move to the Trash. This can include edited samples if you chose "No, it's just a sample". You can restore them for up to 30 days.`
      : `There are no sample ${t('record', { many: true })} left to remove.`,
  ]
  if (preview.keep > 0) lines.push(`${preview.keep} sample ${records(preview.keep)} you changed, added to or moved will stay and lose the Sample mark.`)
  if (preview.ownInSampleList > 0) lines.push(`The ${preview.ownInSampleList} ${records(preview.ownInSampleList)} you added to the sample ${t('list')} will stay, and the ${t('list')} gets a plain name.`)
  lines.push('Removing sample data also clears your Undo history.')
  return lines.join(' ')
}

export interface SampleDataStatus { gridId: number | null; sampleRows: number }

/** Where the sample-data reminder goes on this page: the full banner, a small chip in the status bar, or nowhere. */
export type SamplePlacement = 'banner' | 'chip' | null

/**
 * The banner goes where the samples are: the dashboard (which shows every list) and the page of a
 * list that holds sample entries. Anywhere else, including a new list of the user's own, a chip in
 * the status bar is enough; a full bar on Settings or on an empty "Volunteers" list read as noise
 * and, with the wrong word, as wrong (UX-D-38, UX-B-32).
 */
export function samplePlacement(
  pathname: string, status: SampleDataStatus | null, activeGridId: number | null, activeListSamples: number,
): SamplePlacement {
  if (!status || (status.gridId === null && status.sampleRows === 0)) return null
  if (pathname === '/dashboard') return 'banner'
  const onList = pathname === '/' || pathname === '/grid' || pathname.startsWith('/grid/')
  if (onList && activeGridId !== null && (activeGridId === status.gridId || activeListSamples > 0)) return 'banner'
  return 'chip'
}

/** Whether any sample data exists, checked again whenever lists, shown entries or the samples change. */
export function useSampleDataStatus(): SampleDataStatus | null {
  const [status, setStatus] = useState<SampleDataStatus | null>(null)
  // A list or entries going to the Trash (or coming back) can take the samples with them
  const grids = useGridStore(s => s.grids)
  const shownRows = useGridStore(s => s.rows.length)

  const request = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++request.current
    const stillHere = currentSession()
    const res = await safeInvoke(IPC.SAMPLE_DATA_STATUS)
    if (id === request.current && stillHere() && res.ok) setStatus(res.data)
  }, [])

  useEffect(() => pulseEvents.on('sample-data:changed', () => { void refresh() }), [refresh])
  useEffect(() => { void refresh() }, [refresh, grids, shownRows])
  return status
}

/** This page's placement, from the route and the open list's own sample entries. */
export function useSamplePlacement(): { status: SampleDataStatus | null; placement: SamplePlacement; onDashboard: boolean } {
  const status = useSampleDataStatus()
  const { pathname } = useLocation()
  const activeGridId = useGridStore(s => s.activeGridId)
  const activeListSamples = useGridStore(s => Object.keys(s.sampleRows ?? {}).length)
  return { status, placement: samplePlacement(pathname, status, activeGridId, activeListSamples), onDashboard: pathname === '/dashboard' }
}

/** The status bar's reminder on pages without the banner — clickable so samples can be cleared from anywhere. */
export function SampleDataChip(): React.ReactElement {
  const { t } = useVocab(null)
  const everydayMode = useEverydayMode()
  const [confirming, setConfirming] = useState(false)
  if (everydayMode) {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 rounded-full text-sm leading-6 font-medium bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100"
        title={`Some ${t('record', { many: true })} are made-up samples`}
      >
        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />Sample data
      </span>
    )
  }
  return (
    <>
      <Tooltip content={`Some ${t('record', { many: true })} are made-up samples. Click to remove sample data.`} placement="top">
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="inline-flex items-center gap-1 px-2 rounded-full text-sm leading-6 font-medium bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-100 dark:hover:bg-amber-900/80 transition-colors cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />Sample data
        </button>
      </Tooltip>
      <RemoveSampleDataDialog open={confirming} onClose={() => setConfirming(false)} />
    </>
  )
}

/** Shown while sample data exists (the sample list, or sample entries a template file added), so nobody mistakes it for real data. */
export function SampleDataBanner(): React.ReactElement | null {
  const { status, placement, onDashboard } = useSamplePlacement()
  // On a list page, that list's words; the dashboard spans lists
  const { t } = useVocab(onDashboard ? null : undefined)
  const everydayMode = useEverydayMode()
  const activeGridId = useGridStore(s => s.activeGridId)
  const [confirming, setConfirming] = useState(false)

  if (!status || placement !== 'banner') return <SampleKeepPrompt />
  // The open list is the sample list, or (on the dashboard) a sample list exists at all
  const sampleList = status.gridId !== null && (onDashboard || status.gridId === activeGridId)
  return (
    <>
    <SampleKeepPrompt />
    <div role="status" className="flex shrink-0 items-center gap-3 px-4 py-2 @max-[630px]/work:px-2 @max-[630px]/work:gap-2 border-b border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/30 text-amber-900 dark:text-amber-100">
      <Sparkles className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
      {/* One line on a laptop screen: every wrapped line takes room from the list below */}
      <span className="hidden @max-[630px]/work:inline text-base flex-1" aria-hidden="true">
        {sampleList ? <>Sample {t('list')}</> : 'Made-up samples'}
      </span>
      <span className="text-base flex-1 min-w-0 @max-[630px]/work:sr-only"
        title={sampleList
          ? `Your real ${t('record', { many: true })} go in their own ${t('list')}.`
          : `Add your own ${t('record', { many: true })} any time; remove the samples when you're done exploring.`}>
        {sampleList
          ? <>A <strong>sample {t('list')}</strong> of made-up {t('record', { many: true })}, to try things out.</>
          : <>{t('record', { many: true, cap: true })} with a <Sparkles className="inline w-4 h-4 -mt-0.5" aria-label="sparkle" /> are made-up samples.{everydayMode ? '' : " Remove them when you're done."}</>}
      </span>
      {!everydayMode && (
        <button type="button" className="btn-compact-secondary flex-shrink-0 whitespace-nowrap" onClick={() => setConfirming(true)}>
          Remove sample data
        </button>
      )}
      <RemoveSampleDataDialog open={confirming} onClose={() => setConfirming(false)} />
    </div>
    </>
  )
}
