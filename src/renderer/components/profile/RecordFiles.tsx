/**
 * Profile "Files" (W09 §7): what's attached to this record, stored inside
 * Pulse. Drop files here or use "Add files…"; open, save a copy, describe
 * or remove them. Pictures show a thumbnail.
 */
import toast from 'react-hot-toast'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { FileText, ImageIcon, Paperclip, Pencil, Trash2, ExternalLink, Download, Check, X } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import { formatBytes, isImage, PREVIEW_MAX_BYTES, type Attachment } from '../../../shared/attachments'
import { parseDbTimestamp, shortDate } from '../../../shared/dates'
import { safeInvoke } from '../../utils/safeInvoke'
import { loadThumbnail } from '../../utils/thumbnails'
import { addDroppedFiles, addFilesWithDialog, deleteAttachment, saveAttachmentCopy } from '../../utils/attachmentActions'
import { friendlyError } from '../../utils/friendlyError'
import { useVocab } from '../../hooks/useVocab'
import { EmptyState } from '../shared/EmptyState'
import { SecondaryButton } from '../ui/Button'

const day = (ts: string) => shortDate(parseDbTimestamp(ts))

function Thumb({ a }: { a: Attachment }): React.ReactElement {
  const [url, setUrl] = useState<string | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!isImage(a.mime_type) || a.size_bytes > PREVIEW_MAX_BYTES) return
    let alive = true
    const load = () => { void loadThumbnail(a.id, a.mime_type).then(u => { if (alive && u) setUrl(u) }) }
    // Only once it is on screen: not for a closed Files section, nor for the 200th file before it is scrolled to
    if (typeof IntersectionObserver === 'undefined' || !ref.current) { load(); return () => { alive = false } }
    const seen = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { seen.disconnect(); load() }
    }, { rootMargin: '200px' })
    seen.observe(ref.current)
    return () => { alive = false; seen.disconnect() }
  }, [a.id, a.mime_type, a.size_bytes])
  if (url) return <img src={url} alt="" className="w-12 h-12 object-cover rounded-md border border-slate-200 dark:border-slate-600 flex-shrink-0" />
  const Icon = a.mime_type.startsWith('image/') ? ImageIcon : FileText
  return <span ref={ref} className="w-12 h-12 flex items-center justify-center rounded-md bg-slate-100 dark:bg-slate-700 flex-shrink-0"><Icon className="w-6 h-6 text-slate-500" aria-hidden="true" /></span>
}

export function RecordFiles({ rowId, onCount }: { rowId: number; onCount?: (n: number) => void }): React.ReactElement {
  const { t } = useVocab()
  const [files, setFiles] = useState<Attachment[]>([])
  const [over, setOver] = useState(false)
  const [editing, setEditing] = useState<{ id: number; name: string; description: string } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Where the keyboard goes once the list has redrawn: a file's button, or "Add files…" */
  const [focusAfter, setFocusAfter] = useState<{ id: number; button: 'open' | 'rename' } | 'add' | null>(null)

  const load = useCallback(async () => {
    const r = await safeInvoke(IPC.ATTACHMENT_LIST, rowId)
    if (r.ok) setFiles(r.data)
  }, [rowId])
  useEffect(() => { void load() }, [load])
  useEffect(() => { onCount?.(files.length) }, [files.length, onCount])
  useEffect(() => window.api.on(IPC.ATTACHMENTS_CHANGED, (changed: unknown) => { if (changed === null || changed === rowId) void load() }), [load, rowId])
  useEffect(() => {
    if (!focusAfter || !listRef.current) return
    const target = focusAfter === 'add'
      // With no files left, the empty state's own button is the only one
      ? listRef.current.querySelector<HTMLButtonElement>('[data-files-add]') ?? listRef.current.querySelector<HTMLButtonElement>('button')
      : listRef.current.querySelector<HTMLButtonElement>(`[data-file-${focusAfter.button}="${focusAfter.id}"]`)
    if (!target) return  // not drawn yet: tried again when the list changes
    target.focus()
    setFocusAfter(null)
  }, [focusAfter, files, editing])

  /** Opening says where the copy went, when it matters, instead of a standing line under the list (C-36) */
  async function openHere(a: Attachment) {
    const res = await safeInvoke(IPC.ATTACHMENT_OPEN, a.id)
    if (!res.ok) toast.error(friendlyError(res.error))
    else toast('Opened a copy outside Pulse. Close it when you\'re done; Pulse removes the copy after about 10 minutes.', { id: 'attachment-opened' })
  }

  async function saveEdit() {
    if (!editing) return
    if (!editing.name.trim()) { toast.error('A file needs a name'); return }
    const r = await safeInvoke(IPC.ATTACHMENT_DESCRIBE, editing.id, { fileName: editing.name, description: editing.description })
    if (r.ok) { setFocusAfter({ id: editing.id, button: 'rename' }); setEditing(null) }
    else toast.error(friendlyError(r.error))
  }

  function cancelEdit() {
    if (editing) setFocusAfter({ id: editing.id, button: 'rename' })
    setEditing(null)
  }

  function editKeys(e: React.KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); void saveEdit() }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit() }
  }

  /** The next file takes the keyboard (or the one before, or "Add files…" when it was the last) */
  async function remove(a: Attachment) {
    const at = files.findIndex(f => f.id === a.id)
    const next = files[at + 1] ?? files[at - 1]
    if (await deleteAttachment(a)) setFocusAfter(next ? { id: next.id, button: 'open' } : 'add')
  }

  return (
    <div
      ref={listRef}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void addDroppedFiles(rowId, e.dataTransfer.files) }}
      className={`space-y-2 rounded-lg ${over ? 'ring-3 ring-blue-400 bg-blue-50/50 dark:bg-blue-900/20' : ''}`}>
      {files.length === 0 ? (
        // Still a drop target, so it keeps its dashed outline, with the empty-state layout inside (Q8)
        <div className="rounded-lg border-2 border-dashed border-slate-300 dark:border-slate-600">
          <EmptyState size="panel" icon={<Paperclip />} title="No files yet"
            description="Drop files here or click Add files… They're stored encrypted inside Pulse."
            action={{ label: 'Add files…', onClick: () => void addFilesWithDialog(rowId) }} />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-base text-slate-600 dark:text-slate-300">
            Drop files here or click Add files… They're stored encrypted inside Pulse.
          </p>
          <SecondaryButton size="compact" data-files-add="" icon={<Paperclip className="w-4 h-4" />} onClick={() => void addFilesWithDialog(rowId)}>Add files…</SecondaryButton>
        </div>
      )}
      {files.length === 0 ? null : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-700" aria-label="Files">
          {files.map(a => (
            <li key={a.id} className="flex items-center gap-3 py-2">
              <Thumb a={a} />
              {editing?.id === a.id ? (
                <div className="flex-1 min-w-0 space-y-1">
                  <input className="input w-full" aria-label="File name" autoFocus value={editing.name} onKeyDown={editKeys} onChange={e => setEditing({ ...editing, name: e.target.value })} />
                  <input className="input w-full" aria-label="Description" placeholder="Description (optional)" value={editing.description} onKeyDown={editKeys} onChange={e => setEditing({ ...editing, description: e.target.value })} />
                  <div className="flex gap-1">
                    <button type="button" className="btn-compact-primary" onClick={() => void saveEdit()}><Check className="w-4 h-4" />Save</button>
                    <button type="button" className="btn-compact-secondary" onClick={cancelEdit}><X className="w-4 h-4" />Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <button type="button" data-file-open={a.id} className="flex-1 min-w-0 text-left focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm" onClick={() => void openHere(a)} title="Open">
                    <span className="block text-base font-medium text-slate-800 dark:text-slate-100 truncate">{a.file_name}</span>
                    <span className="block text-sm text-slate-500 dark:text-slate-400">
                      {formatBytes(a.size_bytes)} · {day(a.created_at)}{a.case_log_id !== null ? ` · with ${t('activity', { article: true })}` : ''}{a.description ? ` · ${a.description}` : ''}
                    </span>
                  </button>
                  <button type="button" aria-label={`Open ${a.file_name}`} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-blue-700" onClick={() => void openHere(a)}><ExternalLink className="w-4 h-4" /></button>
                  <button type="button" aria-label={`Save a copy of ${a.file_name}`} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-blue-700" onClick={() => void saveAttachmentCopy(a)}><Download className="w-4 h-4" /></button>
                  <button type="button" data-file-rename={a.id} aria-label={`Rename or describe ${a.file_name}`} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-blue-700" onClick={() => setEditing({ id: a.id, name: a.file_name, description: a.description ?? '' })}><Pencil className="w-4 h-4" /></button>
                  <button type="button" aria-label={`Remove ${a.file_name}`} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600" onClick={() => void remove(a)}><Trash2 className="w-4 h-4" /></button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
