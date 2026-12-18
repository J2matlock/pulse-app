/**
 * Filling in a form (W08 §4): large fields with the right input for each
 * column, required ones marked and checked, errors listed at the top. Adds
 * a record, or updates one (prefilled). One undo step puts it back.
 */
import { workedOutText } from '../../../shared/workedOut'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ClipboardPen, Plus, Printer, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { Column, GridRow } from '../../../shared/types'
import { alsoList, alsoPhrase, movePhrase, clearPhrase, startPhrase, formNumberOk, NOT_FILLABLE, formShowsOnly, type Form, type FormField, type FormBackLink } from '../../../shared/forms'
import { startingValue } from '../../../shared/columnDefault'
import { cellText } from '../../../shared/cellText'
import { localDateString } from '../../../shared/dates'
import { whenQuestions, whenText } from './FormWhenSettings'
import { parseLinkValue, type LinkChip, type LinkedRecord } from '../../../shared/links'
import { safeInvoke, mustInvoke } from '../../utils/safeInvoke'
import { noteUnencryptedExport } from '../../utils/exportNotice'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { hasLayerAbove } from '../../components/ui/layerStack'
import { useVocab, useVocabByList } from '../../hooks/useVocab'
import { useUndoStore } from '../../stores/undoStore'
import { useLinkStore } from '../../stores/linkStore'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { SecondaryButton } from '../ui/Button'
import { friendlyError } from '../../utils/friendlyError'
import { motionReduced } from '../../utils/reducedMotion'
import { linkColumnInfo } from '../../utils/linkColumns'
import { currentSession } from '../../utils/workspaceSession'
import { refreshAfterForm } from '../../utils/formRefresh'
import type { FormPreset } from '../../utils/formPreset'
import { tagText } from '../../../shared/tagValue'
import { isRequiredColumn } from '../../../shared/requiredFields'
import { useSnippetBox } from '../../hooks/useSnippetBox'

type Value = string | number[]
type AnswerProps = { id: string; 'aria-describedby'?: string; 'aria-required'?: boolean }

const optionsOf = (c: Column): string[] => {
  try {
    const opts = (JSON.parse(c.config || '{}') as { options?: Array<string | { label?: string }> }).options ?? []
    return opts.map(o => (typeof o === 'string' ? o : o.label ?? '')).filter(Boolean)
  } catch { return [] }
}
const requiredByColumn = (c: Column) => isRequiredColumn(c)

/** A record typed into a link field as new: made when the form is saved, under a stand-in id below 0 */
interface NewLinkedRecord { gridId: number; name: string }

/** Picking linked records on a form; nothing is saved until the form is */
function LinkField({ control, column, value, onChange, onPendingTextChange, onNew, fullAmount }: {
  control: AnswerProps
  column: Column
  value: LinkChip[]
  fullAmount: boolean
  onChange: (v: LinkChip[]) => void
  onPendingTextChange?: (text: string) => void
  /** Keeps a new record to make on save; answers its chip */
  onNew: (record: NewLinkedRecord) => LinkChip
}): React.ReactElement {
  const cfg = (() => { try { return JSON.parse(column.config || '{}') as { link_type_id?: number; direction?: 'forward' | 'backward' } } catch { return {} } })()
  const type = useLinkStore(s => s.types.find(t => t.id === cfg.link_type_id))
  const loaded = useLinkStore(s => s.isLoaded)
  useEffect(() => { if (!loaded) void useLinkStore.getState().load() }, [loaded])
  const targetGridId = type ? (cfg.direction === 'backward' ? type.from_grid_id : type.to_grid_id) : null
  const { t } = useVocab(targetGridId)
  const [q, setQ] = useState('')
  const [focused, setFocused] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const chipRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const single = fullAmount || !type || (cfg.direction === 'backward' ? type.cardinality === 'one_to_one' : type.cardinality !== 'many_to_many')

  // A different query must retire the old buttons in the same render, before
  // the debounce or a slow response can leave the wrong choice on screen.
  const search = useMemo(() => focused && cfg.link_type_id
    ? { linkTypeId: cfg.link_type_id, direction: cfg.direction ?? 'forward', q }
    : null, [focused, cfg.link_type_id, cfg.direction, q])
  const [response, setResponse] = useState<{ search: typeof search; rows: LinkedRecord[] | null }>()
  useEffect(() => {
    if (!search) return
    let cancelled = false
    const timer = setTimeout(() => {
      void safeInvoke(IPC.RECORD_LINK_SEARCH, search.linkTypeId, search.direction, search.q).then(r => {
        if (!cancelled) setResponse({ search, rows: r.ok ? r.data.slice(0, 8) : null })
      })
    }, search.q === '' ? 0 : 150)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [search])

  const trimmed = q.trim()
  const results = response?.search === search ? response.rows : undefined
  const filtered = (results ?? []).filter(r => (!fullAmount || r.is_active) && !value.some(v => v.rowId === r.row_id))
  const canCreate = !fullAmount && Boolean(results && type && trimmed && !results.some(r => r.display_name.trim().toLowerCase() === trimmed.toLowerCase()))

  // Selection replaces the search box for a single link. Keep Tab at this
  // question without taking focus when the form opens with a preset.
  useLayoutEffect(() => {
    if (!restoreFocus.current) return
    restoreFocus.current = false
    ;(searchRef.current ?? chipRef.current)?.focus()
  }, [value])

  function select(chip: LinkChip) {
    restoreFocus.current = true
    onChange(single ? [chip] : [...value, chip])
    setQ('')
    onPendingTextChange?.('')
    if (single) setFocused(false)
  }

  // Made when the form is saved (and taken away by its Undo), so Cancel leaves no stray record behind
  function createRecord() {
    if (!canCreate || targetGridId === null) return
    select(onNew({ gridId: targetGridId, name: trimmed }))
  }

  const showDropdown = search && (filtered.length > 0 || trimmed.length > 0 || results === null)

  return (
    <div ref={boxRef} onBlur={e => { if (!boxRef.current?.contains(e.relatedTarget as Node)) setFocused(false) }}>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1 mb-1">
          {value.map(c => (
            <li key={c.rowId} className="flex min-w-0 max-w-full items-center pl-2.5 rounded-full bg-blue-50 dark:bg-blue-900/30 text-base text-blue-800 dark:text-blue-200">
              {c.name}
              <button type="button" ref={single ? chipRef : undefined} aria-label={`Remove ${c.name}`} aria-describedby={control['aria-describedby']}
                onClick={() => {
                  restoreFocus.current = true
                  onChange(value.filter(x => x.rowId !== c.rowId))
                }}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full"><X className="w-4 h-4" /></button>
            </li>
          ))}
        </ul>
      )}
      {(!single || value.length === 0) && (
        <input {...control} ref={searchRef} type="search" className="input min-w-0 w-full" value={q}
          onFocus={() => setFocused(true)}
          onChange={e => {
            const next = e.target.value
            setQ(next)
            setFocused(true)
            onPendingTextChange?.(next)
          }}
          placeholder="Search…" />
      )}
      {showDropdown && (
        <ul onMouseDown={e => e.preventDefault()} className="mt-1 rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-700">
          {filtered.map(r => (
            <li key={r.row_id}>
              <button type="button" className="w-full text-left px-3 text-base hover:bg-slate-50 dark:hover:bg-slate-700" style={{ minHeight: 44 }}
                onClick={() => select({ rowId: r.row_id, name: r.display_name })}>
                {r.display_name || '(unnamed)'}
              </button>
            </li>
          ))}
          {filtered.length === 0 && (
            <li className="text-base text-slate-600 dark:text-slate-300 px-3 py-2">
              <span role="status">{results === undefined ? 'Searching…' : results === null ? 'Pulse couldn\'t search. Try typing the name again.' : 'Nothing matches that name.'}</span>
            </li>
          )}
          {canCreate && (
            <li className="p-2">
              <SecondaryButton className="w-full min-w-0 justify-start text-left" icon={<Plus className="w-4 h-4" />}
                onClick={createRecord}>
                New {t('record')}: “{trimmed}”
              </SecondaryButton>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

/**
 * What the form will also do, in words: under each question, where its answer
 * also goes (and where it starts from); and for the whole form, the records it
 * moves and the columns it empties. The other lists' columns are read once so
 * the phrases can name the real columns. Moves and emptying that only happen
 * when the form adds a record aren't mentioned when it changes one.
 */
function useAlsoPhrases(form: Form, colById: Map<number, Column>, adding: boolean) {
  const tFor = useVocabByList()
  const types = useLinkStore(s => s.types)
  const loaded = useLinkStore(s => s.isLoaded)
  const wanted = form.fields.some(f => f.kind === 'column' && (f.also || f.start)) || !!form.moves?.length || !!form.clears?.length
  useEffect(() => { if (wanted && !loaded) void useLinkStore.getState().load() }, [wanted, loaded])
  const [otherColumns, setOtherColumns] = useState<Record<number, Column[]>>({})
  const infoOf = (linkColumnId: number | undefined) => {
    const link = linkColumnId === undefined ? undefined : colById.get(linkColumnId)
    return link ? linkColumnInfo(link, types) : null
  }
  const otherGrids = useMemo(() => {
    const ids = new Set<number>()
    const add = (linkColumnId: number | undefined) => {
      const link = linkColumnId === undefined ? undefined : colById.get(linkColumnId)
      const info = link ? linkColumnInfo(link, types) : null
      if (info) ids.add(info.otherGridId)
    }
    for (const f of form.fields) {
      if (f.kind !== 'column') continue
      for (const a of alsoList(f)) add(a.linkColumnId)
      add(f.start?.linkColumnId)
    }
    for (const c of form.clears ?? []) add(c.linkColumnId)
    return [...ids]
  }, [form.fields, form.clears, colById, types])
  useEffect(() => {
    let live = true
    for (const gridId of otherGrids) {
      void safeInvoke(IPC.GRID_GET, gridId, false).then(r => {
        if (live && r.ok && r.data) setOtherColumns(s => ({ ...s, [gridId]: [...r.data!.columns, ...r.data!.hiddenColumns] }))
      })
    }
    return () => { live = false }
  }, [otherGrids])
  const questions = whenQuestions(form.fields, colById)
  const ownWord = tFor(form.grid_id)('record')
  const field = (i: number): string[] => {
    const f = form.fields[i]
    if (!f || f.kind !== 'column') return []
    const out = alsoList(f).flatMap(a => {
      const when = whenText(a.when, questions)
      if (a.linkColumnId === undefined) {
        const target = colById.get(a.columnId)
        return target ? [alsoPhrase(a.how, target.name, ownWord, { self: true, when })] : []
      }
      const info = infoOf(a.linkColumnId)
      const target = info ? otherColumns[info.otherGridId]?.find(c => c.id === a.columnId) : undefined
      return info && target ? [alsoPhrase(a.how, target.name, tFor(info.otherGridId)('record'), { when })] : []
    })
    const info = infoOf(f.start?.linkColumnId)
    const source = info ? otherColumns[info.otherGridId]?.find(c => c.id === f.start!.columnId) : undefined
    if (info && source) out.push(startPhrase(source.name, tFor(info.otherGridId)('record'), adding && f.start?.fullAmount))
    return out
  }
  const whole: string[] = []
  for (const m of form.moves ?? []) {
    const on = m.on ?? 'add'
    if (!adding && on === 'add') continue
    const when = whenText(m.when, questions)
    const first = !adding && on === 'first' ? ' (only the first time this form is saved on it)' : ''
    if (m.linkColumnId === undefined) whole.push(`${movePhrase(m, ownWord, { self: true, when })}${first}`)
    else {
      const info = infoOf(m.linkColumnId)
      if (info) whole.push(`${movePhrase(m, tFor(info.otherGridId)('record'), { when })}${first}`)
    }
  }
  for (const c of form.clears ?? []) {
    if (!adding && (c.on ?? 'add') === 'add') continue
    const when = whenText(c.when, questions)
    const first = !adding && c.on === 'first' ? ' (only the first time this form is saved on it)' : ''
    if (c.linkColumnId === undefined) {
      const names = c.columnIds.flatMap(id => { const col = colById.get(id); return col ? [col.name] : [] })
      if (names.length) whole.push(`${clearPhrase(names, ownWord, { self: true, when })}${first}`)
      continue
    }
    const info = infoOf(c.linkColumnId)
    const cols = info ? otherColumns[info.otherGridId] : undefined
    const names = (cols ?? []).filter(x => c.columnIds.includes(x.id)).map(x => x.name)
    if (info && names.length) whole.push(`${clearPhrase(names, tFor(info.otherGridId)('record'), { when })}${first}`)
  }
  // Keep the limits on this save visible. Only background on later changes
  // belongs in the disclosure (form-carry.ts and carryAnswers in main).
  const updates = form.fields.flatMap(f => (f.kind === 'column' ? alsoList(f) : []))
  const hows = updates.map(a => a.how)
  const amounts = updates.filter(a => a.how === 'add' || a.how === 'subtract')
  if (hows.includes('subtract')) whole.push("The balance stops at zero. Extra money won't cover later charges")
  if (amounts.some(a => a.when)) whole.push('Changing an “Only when” answer later can apply or reverse a new amount')
  const later: string[] = []
  if (amounts.length) {
    const link = amounts.some(a => a.linkColumnId !== undefined) ? ', change the link' : ''
    later.push(`Pulse adjusts the totals for new amounts if you edit the amount${link} or move this ${ownWord} to the Trash.`)
  }
  if (hows.includes('later')) later.push(`If this ${ownWord} moved a date forward, moving it to the Trash puts the old date back unless it has changed since. Restoring it can move the date forward again.`)
  if (hows.includes('copy')) later.push(`Moving this ${ownWord} to the Trash leaves copied answers in place. Saving a changed answer through this form can replace the copy.`)
  return { field, form: whole, later }
}

/**
 * What a new record's question starts with: the column's own "Start new …
 * with" value ("Kind: Fee", today's date, ticked), only while it is still a
 * good answer for the column as it is now (an option since removed, or a
 * number default that isn't a number, starts blank instead). Tags and links
 * have no default (shared/columnDefault.ts).
 */
function formDefault(c: Column): string | null {
  if (NOT_FILLABLE.has(c.column_type)) return null
  const v = startingValue(c, localDateString())
  if (v === null) return null
  return (c.column_type === 'number' || c.column_type === 'currency') && !formNumberOk(v) ? null : v
}

/** A written answer with the "/" snippet menu, as in a note */
function SnippetAnswer({ control, value, onChange, name, multiline = false }: {
  control: AnswerProps; value: string; onChange: (v: string) => void; name?: string; multiline?: boolean
}): React.ReactElement {
  const snippet = useSnippetBox({ value, setValue: onChange, name })
  const box = {
    ...control, value, ...snippet.boxProps,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => { onChange(e.target.value); snippet.onChange(e) },
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => { snippet.onKeyDown(e) },
  }
  return (
    <>
      {multiline ? <textarea className="input w-full" rows={3} {...box} /> : <input type="text" className="input w-full" {...box} />}
      {snippet.menu}
    </>
  )
}

export function FillFormDialog({ form, columns, row, preset, onClose, onDone }: {
  form: Form
  /** The list's columns (visible and hidden) */
  columns: Column[]
  /** Updating this record; otherwise adding one */
  row?: GridRow
  /** Adding one from another record's page: links filled in ahead of time (ordinary answers) */
  preset?: FormPreset
  onClose: () => void
  onDone?: (rowId: number) => void
}): React.ReactElement {
  const trapRef = useRef<HTMLDivElement>(null)
  // On the layer stack: its own Escape below acts only with nothing open above it, and the stack
  // hands it Escape (onEscape) when focus is outside it (layerStack.ts)
  const escapeRef = useRef<() => void>(() => {})
  const z = useFocusTrap(trapRef, true, { onEscape: () => escapeRef.current(), ownEscape: true })
  const { t } = useVocab(form.grid_id)
  const colById = useMemo(() => new Map(columns.map(c => [c.id, c])), [columns])
  const phrases = useAlsoPhrases(form, colById, !row)
  const [values, setValues] = useState<Record<number, string>>(() => {
    const out: Record<number, string> = {}
    for (const f of form.fields) {
      if (f.kind !== 'column') continue
      const col = colById.get(f.columnId)
      if (!row) {
        if (f.start?.fullAmount) continue
        const start = col ? formDefault(col) : null
        if (start !== null) out[f.columnId] = start
        continue
      }
      // A summary or calculation is shown, not answered
      if (col && formShowsOnly(col.column_type)) continue
      const raw = (row[`col_${f.columnId}`] as string | null) ?? ''
      // Tags are stored as a JSON array; the box shows "urgent, spanish"
      out[f.columnId] = colById.get(f.columnId)?.column_type === 'tag' ? tagText(raw) : raw
    }
    return out
  })
  const [links, setLinks] = useState<Record<number, LinkChip[]>>(() => {
    const out: Record<number, LinkChip[]> = {}
    for (const f of form.fields) if (f.kind === 'column' && colById.get(f.columnId)?.column_type === 'link') out[f.columnId] = row ? parseLinkValue(row[`col_${f.columnId}`]) : preset?.links[f.columnId] ?? []
    return out
  })
  // Questions that start from a linked record: filled in while still empty (or still what was filled in), never over what was typed
  const startable = form.fields.some(f => f.kind === 'column' && f.start)
  const fullLinks = new Set(form.fields.flatMap(f => !row && f.kind === 'column' && f.start?.fullAmount ? [f.start.linkColumnId] : []))
  // Never display or submit the preceding choice's amount during a lookup.
  const [fullAmounts, setFullAmounts] = useState<{ key: string; values: Record<number, string> }>()
  const startedRef = useRef<Record<number, string>>({})
  const linkKey = JSON.stringify(Object.fromEntries(Object.entries(links).map(([k, v]) => [k, v.filter(x => x.rowId > 0).map(x => x.rowId)])))
  useEffect(() => {
    if (!startable) return
    let live = true
    const picked = JSON.parse(linkKey) as Record<string, number[]>
    const back: FormBackLink | null = !row && preset?.back ? { typeId: preset.back.typeId, direction: preset.back.direction, rowId: preset.back.rowId } : null
    void safeInvoke(IPC.FORM_START_VALUES, form.id, row?.row_id ?? null, picked, back).then(r => {
      if (!live) return
      if (!r.ok) { setFullAmounts(undefined); return }
      const before = startedRef.current
      startedRef.current = r.data
      if (!row && form.fields.some(f => f.kind === 'column' && f.start?.fullAmount)) setFullAmounts({ key: linkKey, values: r.data })
      const fill = (s: Record<number, string>) => {
        const next = { ...s }
        for (const f of form.fields) {
          if (f.kind !== 'column' || !f.start || (!row && f.start.fullAmount)) continue
          const now = s[f.columnId] ?? ''
          if (now !== '' && now !== before[f.columnId]) continue
          const v = r.data[f.columnId]
          const c = colById.get(f.columnId)
          if (v !== undefined) next[f.columnId] = c?.column_type === 'tag' ? tagText(v) : v
          else if (now !== '') delete next[f.columnId]
        }
        return next
      }
      setValues(fill)
      // A starting value isn't something the person typed: closing without changing it asks nothing
      setInitialAnswers(init => { const [v, l] = JSON.parse(init) as [Record<number, string>, unknown]; return JSON.stringify([fill(v), l]) })
    })
    return () => { live = false }
  }, [startable, linkKey, form.id, form.fields, row, preset, colById])
  const fullValue = (id: number) => fullAmounts?.key === linkKey ? fullAmounts.values[id] : undefined
  // Confirm the same value we submit next to Add, even on a short screen.
  // A new link invalidates both displays together until its lookup finishes.
  const amounts = row || form.fullAmountProblem ? [] : form.fields.flatMap(f => {
    if (f.kind !== 'column' || !f.start?.fullAmount) return []
    const column = colById.get(f.columnId)
    const value = fullValue(f.columnId)
    if (!column || !value) return []
    const picked = links[f.start.linkColumnId]
    const name = picked ? picked[0]?.name : preset?.back?.name
    return [{ id: column.id, label: f.label || column.name, name, amount: cellText('currency', value) }]
  })
  const saveDescription = [
    amounts.length && 'form-amounts',
    phrases.form.length && 'form-save-effects',
  ].filter(Boolean).join(' ') || undefined
  function fullHint(linkId: number): string {
    if (form.fullAmountProblem) return form.fullAmountProblem
    const name = colById.get(linkId)?.name
    if (!name) return 'Open the form again to check the full amount.'
    if (!links[linkId] && !preset?.back) return `Open this form from the linked "${name}" page to use the full amount.`
    if (links[linkId]?.length === 1 || (!links[linkId] && preset?.back)) {
      return fullAmounts?.key === linkKey
        ? `Check that "${name}" is active and has an amount greater than zero with at most two decimal places.`
        : 'Pulse needs to check the full amount. Try again in a moment.'
    }
    return `Choose one active "${name}" with an amount greater than zero.`
  }
  const [notes, setNotes] = useState<Record<number, string>>({})
  // Fills {name} in a snippet typed into an answer
  const recordName = row?.display_name ?? undefined
  const newRecords = useRef(new Map<number, NewLinkedRecord>())
  const addNewRecord = (record: NewLinkedRecord): LinkChip => {
    const rowId = -(newRecords.current.size + 1)
    newRecords.current.set(rowId, record)
    return { rowId, name: record.name }
  }
  const [pendingLinkText, setPendingLinkText] = useState<Record<number, string>>({})
  const [errors, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const errorRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const alert = errorRef.current
    if (!alert || hasLayerAbove(trapRef.current)) return
    alert.focus({ preventScroll: true })
    alert.scrollIntoView?.({ behavior: motionReduced() ? 'instant' : 'smooth', block: 'start' })
  }, [errors])

  // A stray click outside or Escape must not throw away a filled-in form (1.37)
  const [initialAnswers, setInitialAnswers] = useState(() => JSON.stringify([values, links]))
  const changed = JSON.stringify([values, links]) !== initialAnswers || Object.values(notes).some(v => v.trim() !== '') || Object.values(pendingLinkText).some(v => v.trim() !== '')
  const [askDiscard, setAskDiscard] = useState(false)
  const requestClose = () => { if (saving) return; if (changed) setAskDiscard(true); else onClose() }
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose
  const askDiscardRef = useRef(askDiscard)
  askDiscardRef.current = askDiscard

  escapeRef.current = () => { if (!askDiscardRef.current) requestCloseRef.current() }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hasLayerAbove(trapRef.current)) return
      e.preventDefault()
      // The discard question handles its own Escape ("keep filling in")
      if (!askDiscardRef.current) requestCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The read-only amount is kept separate so changing the link invalidates
  // it immediately. Required-field checks and the save must see the same value.
  function answer(f: Extract<FormField, { kind: 'column' }>): string {
    return (!row && f.start?.fullAmount ? fullValue(f.columnId) : values[f.columnId]) ?? ''
  }

  function missing(skipCols?: Set<number>): string[] {
    const out: string[] = []
    form.fields.forEach((f, i) => {
      if (f.kind === 'section') return
      if (f.kind === 'note') { if (f.required && !(notes[i] ?? '').trim()) out.push(f.label); return }
      const c = colById.get(f.columnId)
      // A fixed answer is always saved, so it's never missing
      if (!c || skipCols?.has(c.id) || formShowsOnly(c.column_type) || f.fixed !== undefined || !(f.required ?? requiredByColumn(c))) return
      const value = answer(f)
      const empty = c.column_type === 'link' ? (links[f.columnId] ?? []).length === 0
        : c.column_type === 'checkbox' ? value !== 'true' && value !== '1' : !value.trim()
      if (empty) out.push(f.label || c.name)
    })
    return out
  }

  async function submit() {
    if (await save()) onClose()
  }

  /** Saves the answers; true when they were saved (the dialog stays open). */
  async function save(): Promise<boolean> {
    const pendingErrors: string[] = []
    if (!row && form.fullAmountProblem) pendingErrors.push(form.fullAmountProblem)
    const pendingCols = new Set<number>()
    for (const f of form.fields) {
      if (f.kind !== 'column') continue
      const c = colById.get(f.columnId)
      if (!row && f.start?.fullAmount && !fullValue(f.columnId)) {
        pendingCols.add(f.columnId)
        if (!form.fullAmountProblem) pendingErrors.push(fullHint(f.start.linkColumnId))
      }
      if (!c || c.column_type !== 'link' || formShowsOnly(c.column_type) || f.fixed !== undefined) continue
      if ((pendingLinkText[c.id] ?? '').trim() !== '') {
        pendingCols.add(c.id)
        pendingErrors.push(fullLinks.has(c.id) ? `Pick ${f.label || c.name} from the list.` : `Pick ${f.label || c.name} from the list, or add it as new.`)
      }
    }
    const m = missing(pendingCols)
    if (m.length || pendingErrors.length) {
      setErrors([...pendingErrors, ...(m.length ? [`Please fill in: ${m.join(', ')}.`] : [])])
      return false
    }
    const noteAnswers = Object.fromEntries(Object.entries(notes).filter(([, v]) => v.trim()))
    // A form with no question for the link back to the starting record still links the new record to
    // it, in the same save, so an answer it passes on reaches that record too
    const back: FormBackLink | null = !row && preset?.back ? { typeId: preset.back.typeId, direction: preset.back.direction, rowId: preset.back.rowId } : null
    const current = currentSession()
    setSaving(true)
    try {
      // Only chips still on the form are created, in the same transaction as the answers.
      const wanted = new Set(Object.values(links).flat().map(x => x.rowId).filter(id => id < 0))
      const newLinks = [...wanted].map(tempId => ({ tempId, ...newRecords.current.get(tempId)! }))
      const payload: Record<string, Value | null> = {}
      for (const f of form.fields) {
        if (f.kind !== 'column') continue
        const c = colById.get(f.columnId)
        // A fixed answer isn't asked: main saves it whatever is sent
        if (!c || formShowsOnly(c.column_type) || f.fixed !== undefined) continue
        if (c.column_type === 'link') payload[f.columnId] = (links[f.columnId] ?? []).map(x => x.rowId)
        else {
          const value = answer(f)
          if (row || value !== '') payload[f.columnId] = value
        }
      }
      const res = newLinks.length
        ? await safeInvoke(IPC.FORM_SUBMIT, form.id, row?.row_id ?? null, payload, noteAnswers, back, newLinks)
        : await safeInvoke(IPC.FORM_SUBMIT, form.id, row?.row_id ?? null, payload, noteAnswers, back)
      if (!current()) return false
      if (!res.ok) { setErrors([friendlyError(res.error, "We couldn't save this form — try again")]); return false }
      let change = res.data
      const refresh = () => current() ? refreshAfterForm(form.grid_id, change) : Promise.resolve()
      useUndoStore.getState().pushWithToast({
        id: crypto.randomUUID(), timestamp: Date.now(), category: 'logged', icon: 'clipboard',
        description: change.created ? `Added with "${form.name}"` : `Updated with "${form.name}"`,
        // The link back, and any link it replaced, are part of the change: FORM_UNDO and FORM_REDO put them back.
        // So are records typed in as new: they go to the Trash with it and come back with it
        undo: async () => {
          await mustInvoke(IPC.FORM_UNDO, change)
          await refresh()
        },
        redo: async () => {
          // A record this form made comes back from the Trash, with anything added to it since
          // An update that emptied a carried cell must restore the same reset for later Redo steps.
          if (change.created || change.linkedToken || change.carryResetToken) {
            const restored = await mustInvoke(IPC.FORM_REDO, change)
            // The redone change: a linked record moved again, so the next undo takes that move back
            if (!current()) return
            if (restored.data) { if (typeof restored.data === 'object') change = restored.data; await refresh(); return }
          }
          const again = await mustInvoke(IPC.FORM_SUBMIT, form.id, row?.row_id ?? null, payload, noteAnswers, back)
          if (again.ok) change = again.data
          await refresh()
        },
      })
      await refresh()
      if (!current()) return false
      toast.success(change.created ? `Added ${t('record', { article: true })}` : 'Saved')
      onDone?.(change.rowId)
      return true
    } finally { setSaving(false) }
  }

  async function print() {
    // "Print filled" prints the saved answers, so save what's on screen first
    if (row && changed) {
      if (!await save()) return
      onClose()
    }
    const res = await safeInvoke(IPC.FORM_PRINT, form.id, row?.row_id ?? null)
    if (!res.ok) { toast.error(friendlyError(res.error)); return }
    if (res.data) { toast.success('Saved the PDF'); noteUnencryptedExport() }
  }

  const input = (control: AnswerProps, c: Column, offer?: string[]) => {
    const v = values[c.id] ?? ''
    const set = (nv: string) => setValues(s => ({ ...s, [c.id]: nv }))
    switch (c.column_type) {
      // A Deadline column's answer is the day it was done
      case 'date': case 'deadline': return <input {...control} type="date" className="input w-auto max-w-full" value={v} onChange={e => set(e.target.value)} />
      case 'number': case 'currency': return <input {...control} type="text" inputMode="decimal" className="input w-48 max-w-full" value={v} onChange={e => set(e.target.value)} />
      case 'checkbox': return <input {...control} type="checkbox" className="w-6 h-6 shrink-0" checked={v === 'true' || v === '1'} onChange={e => set(e.target.checked ? 'true' : 'false')} />
      case 'dropdown': case 'status': return (
        <select {...control} className="input w-full" value={v} onChange={e => set(e.target.value)}>
          <option value="">—</option>
          {/* Only what the form offers, and what the record already has */}
          {optionsOf(c).filter(o => !offer || offer.includes(o) || o === v).map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      )
      case 'notes': return <SnippetAnswer control={control} multiline value={v} name={recordName} onChange={set} />
      case 'address': return <textarea {...control} className="input w-full" rows={3} value={v} onChange={e => set(e.target.value)} />
      case 'phone': return <input {...control} type="tel" className="input w-full" value={v} onChange={e => set(e.target.value)} />
      case 'email': return <input {...control} type="email" className="input w-full" value={v} onChange={e => set(e.target.value)} />
      case 'url': return <input {...control} type="url" className="input w-full" value={v} onChange={e => set(e.target.value)} />
      case 'tag': return <input {...control} type="text" className="input w-full" value={v} onChange={e => set(e.target.value)} placeholder="Separate tags with commas" />
      case 'link': return <LinkField control={control} column={c} value={links[c.id] ?? []} onNew={addNewRecord} fullAmount={fullLinks.has(c.id)}
        onChange={nv => setLinks(s => ({ ...s, [c.id]: nv }))}
        onPendingTextChange={text => setPendingLinkText(s => ({ ...s, [c.id]: text }))} />
      case 'text': return <SnippetAnswer control={control} value={v} name={recordName} onChange={set} />
      default: return <input {...control} type="text" className="input w-full" value={v} onChange={e => set(e.target.value)} />
    }
  }

  return (
    <>
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4" style={{ zIndex: z }} data-dialog-backdrop="" onClick={() => { if (!hasLayerAbove(trapRef.current)) requestClose() }}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="fill-form-title" onClick={e => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto [overflow-wrap:anywhere] rounded-xl bg-white dark:bg-slate-800 shadow-xl border border-slate-200 dark:border-slate-700 p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="fill-form-title" className="text-xl font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ClipboardPen className="w-5 h-5" aria-hidden="true" />{form.name}
          </h2>
          <div className="flex items-center gap-1 ml-auto">
            <button type="button" className="btn-secondary" disabled={saving} onClick={() => void print()} aria-describedby={row && changed ? saveDescription : undefined} title={row ? (changed ? 'Save your answers, then print them for signing' : 'Print with the saved answers, for signing') : 'A blank to fill on paper'}>
              <Printer className="w-4 h-4" />{row ? (changed ? 'Save and print' : 'Print filled') : 'Print blank'}
            </button>
            <button type="button" aria-label="Close" disabled={saving} onClick={requestClose}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm hover:bg-slate-100 dark:hover:bg-slate-700 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"><X className="w-5 h-5 text-slate-600 dark:text-slate-300" /></button>
          </div>
        </div>
        {form.intro && <p className="text-base text-slate-600 dark:text-slate-300 whitespace-pre-wrap">{form.intro}</p>}
        {errors.length > 0 && (
          <div ref={errorRef} tabIndex={-1} role="alert" className="scroll-mt-3 rounded-lg border-2 border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-base text-red-800 dark:text-red-200 focus:outline-hidden focus:ring-3 focus:ring-red-400">
            {errors.map(e => <p key={e}>{e}</p>)}
          </div>
        )}
        <fieldset disabled={saving} className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-4">
          {form.fields.map((f, i) => {
            if (f.kind === 'section') return (
              <div key={i} className="col-span-2 pt-2 border-t-2 border-slate-200 dark:border-slate-700">
                <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">{f.title}</h3>
                {f.text && <p className="text-base text-slate-600 dark:text-slate-300">{f.text}</p>}
              </div>
            )
            const id = `form-field-${i}`
            if (f.kind === 'note') return (
              <div key={i} className="col-span-2">
                <label htmlFor={id} className="block text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">{f.label}{f.required && <span className="text-red-600 dark:text-red-400" aria-label="required"> *</span>}</label>
                {f.help && <p id={`${id}-help`} className="text-base text-slate-600 dark:text-slate-300 mb-1">{f.help}</p>}
                <SnippetAnswer control={{ id, 'aria-required': f.required, 'aria-describedby': f.help ? `${id}-help` : undefined }} multiline value={notes[i] ?? ''} name={recordName} onChange={v => setNotes(s => ({ ...s, [i]: v }))} />
              </div>
            )
            const c = colById.get(f.columnId)
            // A fixed answer isn't shown: the form always saves it
            if (!c || f.fixed !== undefined) return null
            // Worked out by Pulse: shown as it stands now, never typed into
            if (formShowsOnly(c.column_type)) return (
              <div key={i} className={f.width === 'half' ? 'col-span-2 sm:col-span-1' : 'col-span-2'} data-testid="form-worked-out" data-help-column={c.name} data-help-grid={form.grid_id}>
                <p id={id} className="block text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">{f.label || c.name}</p>
                <p aria-labelledby={id} className="text-base tabular-nums text-slate-800 dark:text-slate-100">{(row ? workedOutText(c, row[`col_${c.id}`] as string | null) : '') || '—'}</p>
                <p className="text-base text-slate-600 dark:text-slate-300">{f.help || (row ? 'Worked out by Pulse.' : 'Worked out by Pulse once this is saved.')}</p>
              </div>
            )
            const full = !row && f.start?.fullAmount ? f.start : undefined
            const required = !!full || fullLinks.has(c.id) || (f.required ?? requiredByColumn(c))
            const help = f.help || c.description?.trim()
            const effects = phrases.field(i)
            const control: AnswerProps = {
              id, 'aria-required': required,
              'aria-describedby': [help && `${id}-help`, full && `${id}-start`, effects.length && `${id}-effects`].filter(Boolean).join(' ') || undefined,
            }
            const checkbox = c.column_type === 'checkbox'
            return (
              <div key={i} className={f.width === 'half' ? 'col-span-2 sm:col-span-1' : 'col-span-2'} data-help-column={c.name} data-help-grid={form.grid_id}>
                <label htmlFor={id} className={`text-base font-semibold text-slate-800 dark:text-slate-100 ${checkbox ? 'flex items-center gap-2 min-h-[44px] cursor-pointer' : 'block mb-1'}`}>
                  {checkbox && input(control, c)}
                  {f.label || c.name}{required && <span className="text-red-600 dark:text-red-400" aria-label="required"> *</span>}
                </label>
                {/* The question's own help, or else what the column is for */}
                {help && <p id={`${id}-help`} className="text-base text-slate-600 dark:text-slate-300 mb-1" data-testid="form-field-help">{help}</p>}
                {full ? <input {...control} className="input w-48 max-w-full" readOnly value={cellText('currency', fullValue(c.id) ?? null)} /> : !checkbox && input(control, c, f.offer)}
                {full && <p id={`${id}-start`} role="status" className="text-base text-slate-600 dark:text-slate-300 mt-1">
                  {fullValue(c.id) ? 'Pulse checks this amount again before saving.' : fullHint(full.linkColumnId)}
                </p>}
                {effects.length > 0 && <div id={`${id}-effects`} className="text-base text-slate-600 dark:text-slate-300 mt-1 space-y-1">
                  {effects.map(text => <p key={text}>{text}</p>)}
                </div>}
              </div>
            )
          })}
        </fieldset>
        {/* What saving also does to this record and the linked ones (a move that happens only when adding isn't mentioned when changing one) */}
        {phrases.form.length > 0 && (
          <div id="form-save-effects" data-testid="form-move-text" className="space-y-1 border-l-4 border-blue-500 pl-3 text-base text-slate-800 dark:text-slate-100">
            {phrases.form.map(text => <p key={text}>{text}{/[.!?]$/.test(text) ? '' : '.'}</p>)}
          </div>
        )}
        {phrases.later.length > 0 && (
          <details className="text-base text-slate-700 dark:text-slate-200">
            <summary className="min-h-[44px] py-3 cursor-pointer font-semibold text-blue-700 dark:text-blue-300">How later edits and the Trash work</summary>
            {phrases.later.map(text => <p key={text} className="mb-1">{text}</p>)}
          </details>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {fullLinks.size > 0 && (
            <div id="form-amounts" className="mr-auto min-w-0 text-base text-slate-900 dark:text-slate-100" role="status" aria-atomic="true">
              {amounts.map(a => <p key={a.id} data-testid="form-full-amount">{a.label}{a.name && ` · ${a.name}`} <strong className="text-xl tabular-nums">{a.amount}</strong></p>)}
            </div>
          )}
          <button type="button" className="btn-secondary" disabled={saving} onClick={requestClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={saving} aria-describedby={saveDescription} onClick={() => void submit()}>{row ? 'Save' : `Add ${t('record')}`}</button>
        </div>
      </div>
    </div>
    <ConfirmDialog
      open={askDiscard}
      title="Discard your changes?"
      message="What you've filled in on this form hasn't been saved."
      confirmLabel="Discard changes"
      onConfirm={() => { setAskDiscard(false); onClose() }}
      onCancel={() => setAskDiscard(false)}
    />
    </>
  )
}
