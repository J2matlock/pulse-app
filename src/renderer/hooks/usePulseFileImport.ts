import { useCallback, useEffect, useRef, useState } from 'react'
import { IPC } from '../../shared/ipc-channels'
import type { Grid } from '../../shared/types'
import { safeInvoke } from '../utils/safeInvoke'
import type { ImportedFile } from '../components/shared/ImportPreviewModal'
import type { StarterRef, StarterSummary } from '../../shared/starters/schema'
import toast from 'react-hot-toast'
import type { AuthState } from './useAuthGating'
import { friendlyError } from '../utils/friendlyError'

export interface PendingWorkspaceFile { source: StarterRef; summary: StarterSummary }

interface UsePulseFileImportReturn {
  pendingPulseFile: ImportedFile | null
  /** A workspace template (v2) opened by double-click: shown in the template dialog */
  pendingWorkspaceFile: PendingWorkspaceFile | null
  pulseFileGrids: Grid[]
  clearImport: () => Promise<void>
}

export function usePulseFileImport(authState: AuthState): UsePulseFileImportReturn {
  const [pendingPulseFile, setPendingPulseFile] = useState<ImportedFile | null>(null)
  const [pulseFileGrids, setPulseFileGrids] = useState<Grid[]>([])
  const [pendingWorkspaceFile, setPendingWorkspaceFile] = useState<PendingWorkspaceFile | null>(null)
  const request = useRef(0)
  const reviewing = useRef<PendingWorkspaceFile | ImportedFile | null>(null)
  const pendingId = useRef<string | null>(null)
  const waiting = useRef(false)

  const resetPreview = useCallback(() => {
    request.current++
    reviewing.current = null
    pendingId.current = null
    waiting.current = false
    setPendingPulseFile(null)
    setPendingWorkspaceFile(null)
    setPulseFileGrids([])
  }, [])

  const checkPendingPulseImport = useCallback(async () => {
    // The association belongs to main. Keep only the newest preview here,
    // even when a second file arrives while the first is loading its lists.
    resetPreview()
    const current = request.current
    try {
      const res = await safeInvoke(IPC.FILE_ASSOC_GET_PENDING)
      if (current !== request.current) return
      if (!res.ok) { if (res.error) toast.error(friendlyError(res.error)); return }
      if (res.data?.workspace) {
        pendingId.current = res.data.requestId
        reviewing.current = res.data.workspace
        setPendingWorkspaceFile(res.data.workspace)
        return
      }
      if (res.data) {
        const gridsRes = await safeInvoke(IPC.GRID_GET_ALL)
        if (current !== request.current) return
        setPulseFileGrids(gridsRes.ok ? gridsRes.data : [])
        pendingId.current = res.data.requestId
        reviewing.current = res.data as ImportedFile
        setPendingPulseFile(reviewing.current)
      }
    } catch { /* ignore */ }
  }, [resetPreview])

  // After unlock, check if a .pulse file was passed at launch
  useEffect(() => {
    if (authState !== 'ready') {
      resetPreview()
      return
    }
    const unsub = window.api.on(IPC.FILE_ASSOC_PENDING_ARRIVED, () => {
      // A replacement must never dismiss a review or an update still being saved.
      // Main keeps one pending file and reissues a fresh token on the next read.
      if (reviewing.current) {
        waiting.current = true
        toast('Finish with this template first. The last file you opened will be next.', { id: 'setup-file-waiting' })
      } else void checkPendingPulseImport()
    })
    void checkPendingPulseImport()
    return () => { request.current++; unsub() }
  }, [authState, checkPendingPulseImport, resetPreview])

  // Allow dragging and dropping a .pulse file anywhere onto the Pulse window
  // (works on password setup, lock screen, first-run onboarding, and unlocked workspace)
  useEffect(() => {
    const toasterId = authState === 'locked' ? 'locked' : undefined
    let active = true
    const onDragOver = (e: DragEvent) => {
      if (e.defaultPrevented) return
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault()
      }
    }
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented) return
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      const pulseFile = files.find(f => f.name.toLowerCase().endsWith('.pulse'))
      if (!pulseFile) return
      const filePath = typeof window.api?.pathForFile === 'function' ? window.api.pathForFile(pulseFile) : ''
      if (!filePath) {
        toast.error("We couldn't read that file path. Open it from inside Pulse instead.", { toasterId })
        return
      }
      void safeInvoke(IPC.FILE_ASSOC_OPEN_DROPPED, filePath).then(res => {
        if (!active) return
        if (!res.ok) {
          toast.error(friendlyError(res.error), { toasterId })
          return
        }
        if (!res.data.dbOpen) {
          toast.success('Ready to open your .pulse file right after you unlock Pulse.', { toasterId })
        }
      })
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      active = false
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [authState])

  const clearImport = useCallback(async () => {
    // A previous dialog may finish after a lock or after the queue advances.
    if ((pendingWorkspaceFile ?? pendingPulseFile) !== reviewing.current) return
    if (waiting.current) return checkPendingPulseImport()
    const id = pendingId.current
    resetPreview()
    if (id) await safeInvoke(IPC.FILE_ASSOC_CLEAR_PENDING, id)
  }, [pendingWorkspaceFile, pendingPulseFile, checkPendingPulseImport, resetPreview])

  return { pendingPulseFile, pendingWorkspaceFile, pulseFileGrids, clearImport }
}
