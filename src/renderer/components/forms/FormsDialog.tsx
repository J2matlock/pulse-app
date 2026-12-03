/** A list's forms (W08 §3): make, edit and delete them. */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ClipboardList, Pencil, Plus, Printer, Trash2, X, ClipboardPen, Play } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { Form } from '../../../shared/forms'
import { safeInvoke } from '../../utils/safeInvoke'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { hasLayerAbove } from '../../components/ui/layerStack'
import { useFormStore } from '../../stores/formStore'
import { deleteWithUndo, onLibraryChanged } from '../../utils/libraryUndo'
import { FormBuilder } from './FormBuilder'
import { friendlyError } from '../../utils/friendlyError'
import { EmptyState } from '../shared/EmptyState'
import { SecondaryButton } from '../ui/Button'
import { pulseEvents } from '../../events'

export function FormsDialog({ gridId, gridName, initialNew = false, onClose }: { gridId: number; gridName: string; initialNew?: boolean; onClose: () => void }): React.ReactElement {
  const trapRef = useRef<HTMLDivElement>(null)
  // On the layer stack: its own Escape below acts only with nothing open above it, and the stack
  // hands it Escape (onEscape) when focus is outside it (layerStack.ts)
  const escapeRef = useRef<() => void>(() => {})
  const z = useFocusTrap(trapRef, true, { onEscape: () => escapeRef.current(), ownEscape: true })
  const [target, setTarget] = useState({ gridId, gridName })
  useEffect(() => { setTarget({ gridId, gridName }) }, [gridId, gridName])
  const [forms, setForms] = useState<Form[]>([])
  const [editing, setEditing] = useState<Form | 'new' | null>(initialNew ? 'new' : null)

  useEffect(() => {
    if (initialNew) setEditing('new')
  }, [initialNew])

  const load = useCallback(async () => {
    const r = await safeInvoke<Form[]>(IPC.FORM_LIST, target.gridId)
    if (r.ok) setForms(r.data)
    void useFormStore.getState().load(target.gridId)
  }, [target.gridId])
  useEffect(() => { void load() }, [load])
  // An undo or redo of a delete, from the toast or anywhere else
  useEffect(() => onLibraryChanged('form', () => { void load() }), [load])

  escapeRef.current = () => { if (!editing) onClose() }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !editing && !hasLayerAbove(trapRef.current)) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, editing])

  async function printBlank(f: Form) {
    const r = await safeInvoke<string | null>(IPC.FORM_PRINT, f.id, null)
    if (!r.ok) toast.error(friendlyError(r.error))
    else if (r.data) toast.success('Saved the blank form')
  }

  // Deletes at once with the Undo toast; Undo brings it back under the same id, filled copies untouched (Q4)
  async function remove(f: Form) {
    if (await deleteWithUndo('form', f.id, `"${f.name}"`)) void load()
  }

  return (
    // A stray click outside must not throw away a form being built (its Cancel button is the way out)
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4" style={{ zIndex: z }} data-dialog-backdrop="" onClick={e => { if (e.target === e.currentTarget && !editing && !hasLayerAbove(trapRef.current)) onClose() }}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="forms-title" onClick={e => e.stopPropagation()}
        className={`w-full ${editing ? 'max-w-6xl' : 'max-w-xl'} max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-slate-800 shadow-xl border border-slate-200 dark:border-slate-700 p-6 space-y-4`}>
        <div className="flex items-center justify-between">
          <h2 id="forms-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ClipboardList className="w-5 h-5" aria-hidden="true" />{editing === 'new' ? `New form for ${target.gridName}` : editing ? `Edit form: ${editing.name}` : `Forms for ${target.gridName}`}
          </h2>
          <button type="button" aria-label="Close" onClick={onClose}
            className="hit-44 p-1.5 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-700 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"><X className="w-5 h-5 text-slate-500" /></button>
        </div>
        {editing ? (
          <FormBuilder
            key={`${target.gridId}-${editing === 'new' ? 'new' : editing.id}`}
            gridId={target.gridId}
            form={editing === 'new' ? undefined : editing}
            onSwitchGrid={editing === 'new' ? (nextId, nextName) => setTarget({ gridId: nextId, gridName: nextName }) : undefined}
            onSaved={() => { setEditing(null); void load() }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <>
            {forms.length === 0 && <EmptyState size="panel" icon={<ClipboardPen />} title="No forms yet"
              description="A form is a clean way to add or update one, or a blank to print." />}
            <ul className="divide-y divide-slate-100 dark:divide-slate-700" aria-label="Forms">
              {forms.map(f => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 py-2" style={{ minHeight: 44 }}>
                  <span className="flex-1 min-w-[10rem]">
                    <span className="block text-base font-medium text-slate-800 dark:text-slate-100 truncate">{f.name}</span>
                    <span className="block text-sm text-slate-500 dark:text-slate-400">
                      {f.fields.filter(x => x.kind !== 'section').length} questions{f.dropped ? ` · ${f.dropped} removed because their column was deleted` : ''}
                    </span>
                  </span>
                  <SecondaryButton
                    size="compact"
                    icon={<Play className="w-4 h-4" aria-hidden="true" />}
                    onClick={() => { onClose(); pulseEvents.emit('form:fill', { formId: f.id, gridId: target.gridId }) }}
                  >
                    Fill in
                  </SecondaryButton>
                  <button type="button" className="btn-compact-secondary" onClick={() => void printBlank(f)}><Printer className="w-4 h-4" />Print blank</button>
                  <button type="button" className="btn-compact-secondary" onClick={() => setEditing(f)}><Pencil className="w-4 h-4" />Edit</button>
                  <button type="button" aria-label={`Delete ${f.name}`} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600" onClick={() => void remove(f)}><Trash2 className="w-4 h-4" /></button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn-primary" onClick={() => setEditing('new')}><Plus className="w-4 h-4" />New form</button>
          </>
        )}
      </div>
    </div>
  )
}
