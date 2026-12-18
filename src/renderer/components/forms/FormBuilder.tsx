/**
 * The form builder (W08 §3): add columns, headings and questions for the
 * note; order them; set labels, help, required and width; name the form
 * and choose whether it logs a note.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Eye, Heading, MessageSquarePlus, Pencil, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { Column } from '../../../shared/types'
import { NOT_FILLABLE, formShowsOnly, formInputSchema, MAX_FORM_FIELDS, ALSO_HOWS, alsoFits, alsoList, alsoTargetColumn, alsoValue, choosable, type Form, type FormAlso, type FormClear, type FormField, type FormMove, type FormStart } from '../../../shared/forms'
import { stageColumnOf } from '../../../shared/stages'
import { safeInvoke } from '../../utils/safeInvoke'
import { useActivityTypes } from '../../hooks/useActivityTypes'
import { useVocab, useVocabByList } from '../../hooks/useVocab'
import { useLinkStore } from '../../stores/linkStore'
import { linkColumnInfo } from '../../utils/linkColumns'
import { FormAlsoSettings, type AlsoLinkChoice } from './FormAlsoSettings'
import { FormMoveSettings } from './FormMoveSettings'
import { FormStartSettings } from './FormStartSettings'
import { FormChoiceSettings } from './FormChoiceSettings'
import { FormClearSettings } from './FormClearSettings'
import { whenQuestions } from './FormWhenSettings'
import { friendlyError } from '../../utils/friendlyError'
import { FieldError, fieldErrorProps } from '../shared/FieldError'
import { isRequiredColumn } from '../../../shared/requiredFields'
import { ExplainOptions } from '../help/ExplainOptions'
import { SecondaryButton } from '../ui/Button'

const label = 'block text-base font-semibold text-slate-800 dark:text-slate-100 mb-1'
const small = 'block text-sm text-slate-600 dark:text-slate-300'

/** Each field on the builder gets its own key, so moving one keeps its inputs and focus with it (AUDIT-138) */
let nextFieldKey = 0
type KeyedField = { key: number; f: FormField }
const keyed = (f: FormField): KeyedField => ({ key: ++nextFieldKey, f })

const requiredByColumn = (c: Column) => isRequiredColumn(c)

export function FormBuilder({ gridId, form, onSwitchGrid, onSaved, onCancel }: {
  gridId: number
  form?: Form
  onSwitchGrid?: (gridId: number, gridName: string) => void
  onSaved: (f: Form) => void
  onCancel: () => void
}): React.ReactElement {
  const { t } = useVocab(gridId)
  const tFor = useVocabByList()
  const { active: noteTypes } = useActivityTypes()
  const [columns, setColumns] = useState<Column[]>([])
  const [name, setName] = useState(form?.name ?? '')
  const [intro, setIntro] = useState(form?.intro ?? '')
  const [logType, setLogType] = useState(form?.log_activity_type ?? '')
  const [previewMode, setPreviewMode] = useState(false)
  // The form's moves: the linked one and this record's are set below; any others (from a template file) are kept as they are
  const [moves, setMoves] = useState<FormMove[]>(form?.moves ?? [])
  // The form's emptyings: the linked one and this record's are set below; any others (from a template file) are kept as they are
  const [clears, setClears] = useState<FormClear[]>(form?.clears ?? [])
  const [items, setItems] = useState<KeyedField[]>(() => (form?.fields ?? []).map(keyed))
  const fields = useMemo(() => items.map(x => x.f), [items])
  const addField = (f: FormField) => setItems(xs => [...xs, keyed(f)])
  // After Move up/down, focus follows the field that moved, not the slot it left
  const pendingFocus = useRef<{ key: number; dir: 'up' | 'down' } | null>(null)
  const [saving, setSaving] = useState(false)
  // A check that failed on save, shown under the box it's about (audit A06-14)
  const [problem, setProblem] = useState<{ key: number | null; text: string } | null>(null)

  useEffect(() => {
    void safeInvoke(IPC.GRID_GET, gridId, false).then(r => {
      if (r.ok && r.data) setColumns([...r.data.columns, ...r.data.hiddenColumns].sort((a, b) => a.position - b.position))
    })
  }, [gridId])

  // "Also update a linked record": the list's link columns, and the other lists' columns once asked for
  const linkTypes = useLinkStore(s => s.types)
  const linksLoaded = useLinkStore(s => s.isLoaded)
  useEffect(() => { if (!linksLoaded) void useLinkStore.getState().load() }, [linksLoaded])
  const [others, setOthers] = useState<Record<number, Column[]>>({})
  const asked = useRef(new Set<number>())
  const ensureOther = useCallback((otherGridId: number) => {
    if (asked.current.has(otherGridId)) return
    asked.current.add(otherGridId)
    void safeInvoke(IPC.GRID_GET, otherGridId, false).then(r => {
      if (r.ok && r.data) setOthers(s => ({ ...s, [otherGridId]: [...r.data!.columns, ...r.data!.hiddenColumns].sort((a, b) => a.position - b.position) }))
    })
  }, [])
  const alsoLinks: AlsoLinkChoice[] = useMemo(() => columns.flatMap(c => {
    const info = linkColumnInfo(c, linkTypes)
    return info ? [{ column: c, info }] : []
  }), [columns, linkTypes])
  const otherWords = new Set(alsoLinks.map(l => l.info.otherGridId))
  const distinctOtherWords = [...new Set([...otherWords].map(id => tFor(id)('record')))]
  const alsoWord = distinctOtherWords.length === 1
    ? distinctOtherWords[0]!
    : distinctOtherWords.length > 1
      ? distinctOtherWords.slice(0, 2).join(' or ')
      : tFor(null)('record')

  // Child lists that link into this list (e.g. Payments -> Units) so someone starting on the parent
  // list can jump straight to building a child-item form with one click
  const childLists = useMemo(() => {
    if (form || !onSwitchGrid) return []
    const seen = new Set<number>()
    const out: Array<{ gridId: number; gridName: string }> = []
    for (const lt of linkTypes) {
      if (lt.to_grid_id === gridId && lt.from_grid_id !== gridId && lt.cardinality === 'many_to_one' && !seen.has(lt.from_grid_id)) {
        seen.add(lt.from_grid_id)
        out.push({ gridId: lt.from_grid_id, gridName: lt.from_grid_name || lt.label_backward })
      }
    }
    return out
  }, [form, onSwitchGrid, linkTypes, gridId])

  const saveSummaryLines = useMemo(() => {
    const lines: string[] = []
    const visibleCount = fields.filter(f => f.kind !== 'section' && !(f.kind === 'column' && f.fixed !== undefined)).length
    lines.push(`Asks ${visibleCount} question${visibleCount === 1 ? '' : 's'} and saves to this ${t('record')}.`)
    if (logType) {
      const nt = noteTypes.find(x => x.key === logType)?.label ?? logType
      lines.push(`Logs a "${nt}" ${t('activity')}.`)
    }
    const alsoCount = fields.reduce((n, f) => n + (f.kind === 'column' ? alsoList(f).length : 0), 0)
    if (alsoCount > 0) lines.push(`Also updates ${alsoCount} other column${alsoCount === 1 ? '' : 's'} automatically.`)
    if (moves.length > 0) lines.push(`Moves to stage: ${moves.map(m => m.stage).join(', ')}.`)
    if (clears.length > 0) {
      const count = clears.reduce((n, c) => n + c.columnIds.length, 0)
      if (count > 0) lines.push(`Empties ${count} column${count === 1 ? '' : 's'} automatically.`)
    }
    return lines
  }, [fields, logType, noteTypes, moves, clears, t])

  const colById = useMemo(() => new Map(columns.map(c => [c.id, c])), [columns])
  const onForm = new Set(fields.flatMap(f => (f.kind === 'column' ? [f.columnId] : [])))
  const addable = columns.filter(c => !onForm.has(c.id) && (!NOT_FILLABLE.has(c.column_type) || formShowsOnly(c.column_type)))
  const full = fields.length >= MAX_FORM_FIELDS

  const patch = (i: number, p: Partial<FormField>) => {
    setProblem(null)
    setItems(xs => xs.map((x, j) => (j === i ? { ...x, f: { ...x.f, ...p } as FormField } : x)))
  }
  /** A question's "also" entries of one kind (linked, or this record's), the other kind kept */
  const setAlso = (i: number, self: boolean, entries: FormAlso[]) => {
    setProblem(null)
    setItems(xs => xs.map((x, j) => {
      if (j !== i || x.f.kind !== 'column') return x
      const { also: _old, ...rest } = x.f
      const kept = alsoList(x.f).filter(a => (a.linkColumnId === undefined) !== self)
      const also = alsoValue(self ? [...kept, ...entries] : [...entries, ...kept])
      return { ...x, f: also ? { ...rest, also } : rest }
    }))
  }
  /** A question's starting value, or its fixed or limited answer */
  const setColumnExtra = (i: number, next: { start?: FormStart | undefined } | { fixed?: string; offer?: string[] }) => {
    setProblem(null)
    setItems(xs => xs.map((x, j) => {
      if (j !== i || x.f.kind !== 'column') return x
      if ('start' in next) {
        const { start: _s, ...rest } = x.f
        return { ...x, f: next.start ? { ...rest, start: next.start } : rest }
      }
      const { fixed: _f, offer: _o, ...rest } = x.f
      return { ...x, f: { ...rest, ...next } }
    }))
  }
  /** The linked move or this record's move, the others kept */
  const setMove = (self: boolean, m: FormMove | undefined) => {
    setProblem(null)
    setMoves(ms => {
      const at = ms.findIndex(x => (x.linkColumnId === undefined) === self)
      if (at < 0) return m ? (self ? [m, ...ms] : [...ms, m]) : ms
      return m ? ms.map((x, j) => (j === at ? m : x)) : ms.filter((_, j) => j !== at)
    })
  }
  /** The linked emptying or this record's, the others kept */
  const setClear = (self: boolean, c: FormClear | undefined) => {
    setProblem(null)
    setClears(cs => {
      const at = cs.findIndex(x => (x.linkColumnId === undefined) === self)
      if (at < 0) return c ? (self ? [c, ...cs] : [...cs, c]) : cs
      return c ? cs.map((x, j) => (j === at ? c : x)) : cs.filter((_, j) => j !== at)
    })
  }
  const linkedClear = clears.find(c => c.linkColumnId !== undefined)
  const selfClear = clears.find(c => c.linkColumnId === undefined)
  const linkedMove = moves.find(m => m.linkColumnId !== undefined)
  const selfMove = moves.find(m => m.linkColumnId === undefined)
  const conditionQuestions = whenQuestions(fields, colById)
  // Date questions: a move can fill in its stage's date with one of their answers
  const dateQuestions = fields.flatMap(f => {
    const c = f.kind === 'column' ? colById.get(f.columnId) : undefined
    return c && c.column_type === 'date' && f.kind === 'column' ? [{ column: c, label: f.label || c.name }] : []
  })
  // This list's own board: a move of the record itself, unless the stage is asked on the form
  const ownStage = stageColumnOf(columns)
  const selfMovable = !!ownStage && !onForm.has(ownStage.id)
  /** Other columns of this record an answer can go to: not asked on the form, not the stage, holding what people enter */
  const selfTargets = (c: Column) => columns.filter(o => o.id !== c.id && !onForm.has(o.id) && alsoTargetColumn(o) && ALSO_HOWS.some(h => alsoFits(h, c.column_type, o.column_type)))
  const move = (i: number, by: -1 | 1) => {
    const j = i + by
    if (j < 0 || j >= items.length) return
    pendingFocus.current = { key: items[i]!.key, dir: by < 0 ? 'up' : 'down' }
    setItems(xs => {
      const next = [...xs]
      ;[next[i], next[j]] = [next[j]!, next[i]!]
      return next
    })
  }
  useEffect(() => {
    const p = pendingFocus.current
    if (!p) return
    pendingFocus.current = null
    const li = document.querySelector(`[data-field-key="${p.key}"]`)
    const same = li?.querySelector<HTMLButtonElement>(`[data-move="${p.dir}"]`)
    // At the top or bottom now: the other arrow, which still works
    const target = same && !same.disabled ? same : li?.querySelector<HTMLButtonElement>(`[data-move="${p.dir === 'up' ? 'down' : 'up'}"]`)
    target?.focus()
  }, [items])

  async function save() {
    // A move's date question taken off the form since: the stage fills in today's date again
    const kept = moves.map(m => m.dateFromColumnId === undefined || dateQuestions.some(q => q.column.id === m.dateFromColumnId) ? m : (({ dateFromColumnId: _gone, ...rest }) => rest)(m))
    const input = { ...(form ? { id: form.id } : {}), grid_id: gridId, name, intro: intro || null, fields, log_activity_type: logType || null, ...(kept.length ? { moves: kept } : {}), ...(clears.length ? { clears } : {}) }
    const check = formInputSchema.safeParse(input)
    if (!check.success) {
      const path = check.error.issues[0]?.path ?? []
      const item = path[0] === 'fields' && typeof path[1] === 'number' ? items[path[1]] : undefined
      if (item && item.f.kind !== 'column') {
        const text = item.f.kind === 'section' ? 'Give this heading a title, or remove it.' : 'Type the question, or remove it.'
        setProblem({ key: item.key, text })
        document.getElementById(`form-field-${item.key}-main`)?.focus()
      } else {
        setProblem({ key: null, text: check.error.issues[0]?.message ?? 'Some settings are missing.' })
      }
      return
    }
    setProblem(null)
    setSaving(true)
    try {
      const res = await safeInvoke(IPC.FORM_SAVE, input)
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      onSaved(res.data)
    } finally { setSaving(false) }
  }

  return (
    <div className="space-y-4">
      {form?.fullAmountProblem && <p role="alert" className="text-base text-red-700 dark:text-red-400">{form.fullAmountProblem}</p>}
      {childLists.length > 0 && onSwitchGrid && (
        <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-2 flex flex-wrap items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <span>Want a form that logs a new linked item from each {t('record')}'s page? Build it on:</span>
          {childLists.map(ch => (
            <SecondaryButton key={ch.gridId} size="compact" onClick={() => onSwitchGrid(ch.gridId, ch.gridName)}>
              {ch.gridName} →
            </SecondaryButton>
          ))}
        </div>
      )}
    <div className="grid grid-cols-1 lg:grid-cols-[14rem_1fr_17rem] gap-4">
      {/* Add */}
      <div className="space-y-2" aria-label="Add to the form" role="group">
        <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100">Add</h3>
        {addable.map(c => (
          <button key={c.id} type="button" disabled={full} className="w-full text-left flex items-center gap-2 px-2 rounded-lg border border-slate-200 dark:border-slate-600 text-base hover:border-blue-400 disabled:opacity-50"
            style={{ minHeight: 44 }} onClick={() => addField({ kind: 'column', columnId: c.id, ...(requiredByColumn(c) ? { required: true } : {}) })}>
            <Plus className="w-4 h-4 flex-shrink-0" />{c.name}
          </button>
        ))}
        {addable.length === 0 && <p className={small}>Every column is on the form.</p>}
        <button type="button" disabled={full} className="btn-compact-secondary w-full" onClick={() => addField({ kind: 'section', title: 'Section' })}>
          <Heading className="w-4 h-4" />Section heading
        </button>
        <button type="button" disabled={full} className="btn-compact-secondary w-full" onClick={() => addField({ kind: 'note', label: 'Question' })}>
          <MessageSquarePlus className="w-4 h-4" />Question for the {t('activity')}
        </button>
      </div>

      {/* The form */}
      <div className="min-w-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100">
            {previewMode ? 'Live preview' : 'Questions on the form'}
          </h3>
          <SecondaryButton
            size="compact"
            data-testid="form-preview-toggle"
            icon={previewMode ? <Pencil className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
            onClick={() => setPreviewMode(v => !v)}
          >
            {previewMode ? 'Edit questions' : 'Preview form'}
          </SecondaryButton>
        </div>
        {previewMode ? (
          <div data-testid="form-live-preview" className="rounded-lg border-2 border-blue-200 dark:border-blue-800 bg-slate-50/70 dark:bg-slate-900/50 p-4 space-y-4">
            <div>
              <h4 className="text-xl font-semibold text-slate-900 dark:text-slate-100">{name.trim() || 'Untitled form'}</h4>
              {intro.trim() && <p className="text-base text-slate-600 dark:text-slate-300 mt-1">{intro}</p>}
            </div>
            {fields.length === 0 ? (
              <p className="text-base text-slate-500 dark:text-slate-400">No questions added yet — pick columns from the left to see them here.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {items.map(({ key, f }) => {
                  if (f.kind === 'section') {
                    return (
                      <div key={key} className="sm:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                        <p className="text-base font-semibold text-slate-800 dark:text-slate-100">{f.title}</p>
                        {f.text && <p className="text-sm text-slate-500 dark:text-slate-400">{f.text}</p>}
                      </div>
                    )
                  }
                  const c = f.kind === 'column' ? colById.get(f.columnId) : undefined
                  if (f.kind === 'column' && f.fixed !== undefined) {
                    return (
                      <div key={key} className="sm:col-span-2 rounded-lg bg-slate-100 dark:bg-slate-800 px-3 py-1 text-sm text-slate-600 dark:text-slate-300">
                        {c?.name}: automatically saved as <strong>{f.fixed}</strong> (hidden when filling in)
                      </div>
                    )
                  }
                  const fieldLabel = f.kind === 'column' ? (f.label || c?.name || 'Column') : f.label
                  const isReq = f.kind === 'column' ? f.start?.fullAmount || (f.required ?? (c ? requiredByColumn(c) : false)) : !!f.required
                  return (
                    <div key={key} className={f.kind === 'column' && f.width === 'half' ? '' : 'sm:col-span-2'}>
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">
                        {fieldLabel}{isReq ? ' *' : ''}
                      </p>
                      {f.help && <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">{f.help}</p>}
                      <div className="h-10 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 flex items-center text-sm text-slate-500 dark:text-slate-400">
                        {c?.column_type === 'checkbox' ? '☐ Yes / No' : c?.column_type === 'date' || c?.column_type === 'deadline' ? 'YYYY-MM-DD' : `Answer for ${fieldLabel}`}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
      <ol className="space-y-2 min-w-0" aria-label="Fields on the form">
        {fields.length === 0 && <li className="text-base text-slate-500 dark:text-slate-400">Add columns, headings or questions from the left.</li>}
        {items.map(({ key, f }, i) => {
          const c = f.kind === 'column' ? colById.get(f.columnId) : undefined
          const title = f.kind === 'column' ? (c?.name ?? 'Column') : f.kind === 'section' ? 'Section heading' : `Question for the ${t('activity')}`
          return (
            <li key={key} data-field-key={key} className={`rounded-lg border-2 p-2 space-y-2 ${f.kind === 'section' ? 'border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900/40' : 'border-slate-200 dark:border-slate-700'}`}>
              <div className="flex items-center gap-1">
                <span className="flex-1 text-sm font-semibold text-slate-600 dark:text-slate-300">{title}</span>
                <button type="button" data-move="up" data-allow-repeat="" aria-label={`Move ${title} up`} disabled={i === 0} onClick={() => move(i, -1)} className="hit-44 p-1.5 rounded-sm text-slate-500 disabled:opacity-30"><ArrowUp className="w-4 h-4" /></button>
                <button type="button" data-move="down" data-allow-repeat="" aria-label={`Move ${title} down`} disabled={i === fields.length - 1} onClick={() => move(i, 1)} className="hit-44 p-1.5 rounded-sm text-slate-500 disabled:opacity-30"><ArrowDown className="w-4 h-4" /></button>
                <button type="button" aria-label={`Remove ${title}`} onClick={() => setItems(xs => xs.filter((_, j) => j !== i))} className="hit-44 p-1.5 rounded-sm text-slate-500 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
              </div>
              {f.kind === 'section' ? (
                <>
                  <input id={`form-field-${key}-main`} className="input w-full" aria-label="Heading" value={f.title} onChange={e => patch(i, { title: e.target.value })}
                    {...fieldErrorProps(`form-field-${key}-main`, problem?.key === key && problem.text)} />
                  <FieldError fieldId={`form-field-${key}-main`} error={problem?.key === key && problem.text} />
                  <input className="input w-full" aria-label="Text under the heading" placeholder="Text under the heading (optional)" value={f.text ?? ''} onChange={e => patch(i, { text: e.target.value || undefined })} />
                </>
              ) : (
                <>
                  <input id={`form-field-${key}-main`} className="input w-full" aria-label={`Label for ${title}`} placeholder={c?.name ?? 'Question'} value={f.kind === 'column' ? f.label ?? '' : f.label}
                    onChange={e => patch(i, { label: f.kind === 'note' ? e.target.value : e.target.value || undefined })}
                    {...fieldErrorProps(`form-field-${key}-main`, problem?.key === key && problem.text)} />
                  <FieldError fieldId={`form-field-${key}-main`} error={problem?.key === key && problem.text} />
                  <input className="input w-full" aria-label={`Help for ${title}`} placeholder="Help text (optional)" value={f.help ?? ''} onChange={e => patch(i, { help: e.target.value || undefined })} />
                  {c && formShowsOnly(c.column_type) && (
                    <p className="text-base text-slate-600 dark:text-slate-300">Shown on the form as Pulse works it out; nobody fills it in.</p>
                  )}
                  <div className="flex flex-wrap items-center gap-4">
                    {!(c && formShowsOnly(c.column_type)) && <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                      {/* A column the list marks required counts as required unless unticked here,
                          so unticking stores an explicit false (undefined would fall back to the column) */}
                      <input type="checkbox" className="w-5 h-5"
                        checked={f.kind === 'column' ? (f.required ?? (c ? requiredByColumn(c) : false)) : !!f.required}
                        onChange={e => patch(i, { required: f.kind === 'column' ? e.target.checked : e.target.checked || undefined })} />
                      {f.kind === 'column' && f.start?.fullAmount ? 'Also required when editing' : 'Required'}
                    </label>}
                    {f.kind === 'column' && (
                      <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                        <input type="checkbox" className="w-5 h-5" checked={f.width === 'half'} onChange={e => patch(i, { width: e.target.checked ? 'half' : undefined })} />
                        Half width
                      </label>
                    )}
                  </div>
                  {f.kind === 'column' && c && ((c.column_type !== 'link' && !formShowsOnly(c.column_type) && alsoLinks.length > 0) || f.start?.fullAmount) && (
                    <FormAlsoSettings label={`Also update a linked ${alsoWord}`} title={title} entries={alsoList(f).filter(a => a.linkColumnId !== undefined)} column={c} links={alsoLinks}
                      otherColumns={id => others[id]} ensureOther={ensureOther} questions={conditionQuestions.filter(q => q.column.id !== c.id)} onChange={entries => setAlso(i, false, entries)} />
                  )}
                  {f.kind === 'column' && c && c.column_type !== 'link' && !formShowsOnly(c.column_type) && selfTargets(c).length > 0 && (
                    <FormAlsoSettings label={`Also update this ${t('record')}`} title={title} entries={alsoList(f).filter(a => a.linkColumnId === undefined)} column={c} links={[]}
                      self={{ columns: selfTargets(c), recordWord: t('record') }} otherColumns={id => others[id]} ensureOther={ensureOther}
                      questions={conditionQuestions.filter(q => q.column.id !== c.id)} onChange={entries => setAlso(i, true, entries)} />
                  )}
                  {f.kind === 'column' && c && c.column_type !== 'link' && !formShowsOnly(c.column_type) && alsoLinks.length > 0 && (
                    <FormStartSettings label={`Start this from a linked ${alsoWord}`} title={title} start={f.start} column={c} links={alsoLinks}
                      otherColumns={id => others[id]} ensureOther={ensureOther} onChange={start => setColumnExtra(i, { start })} />
                  )}
                  {f.kind === 'column' && c && choosable(c.column_type) && (
                    <FormChoiceSettings title={title} column={c} fixed={f.fixed} offer={f.offer} onChange={next => setColumnExtra(i, next)} />
                  )}
                </>
              )}
            </li>
          )
        })}
      </ol>
        )}
      </div>

      {/* Settings */}
      <div className="space-y-3">
        <ExplainOptions topic="form-make" />
        <label className="block">
          <span className={label}>Form name</span>
          <input className="input w-full" maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Intake" />
        </label>
        <label className="block">
          <span className={label}>Introduction <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span></span>
          <textarea className="input w-full" rows={3} maxLength={2000} value={intro} onChange={e => setIntro(e.target.value)} placeholder="Shown at the top, and printed" />
        </label>
        <label className="block">
          <span className={label}>Also log {t('activity', { article: true })}</span>
          <select className="input w-full" value={logType} onChange={e => setLogType(e.target.value)}>
            <option value="">No</option>
            {noteTypes.map(nt => <option key={nt.key} value={nt.key}>{nt.label}</option>)}
          </select>
          <span className={small}>With the answers to the questions, and what changed.</span>
        </label>
        {selfMovable && (
          <FormMoveSettings label={`Also move this ${t('record')}`} gridId={gridId} move={selfMove} links={[]} self={{ columns }}
            otherColumns={id => others[id]} ensureOther={ensureOther} questions={conditionQuestions} dateQuestions={dateQuestions} onChange={m => setMove(true, m)} />
        )}
        {alsoLinks.length > 0 && (
          <FormMoveSettings label={`Also move a linked ${alsoWord}`} gridId={gridId} move={linkedMove} links={alsoLinks}
            otherColumns={id => others[id]} ensureOther={ensureOther} questions={conditionQuestions} dateQuestions={dateQuestions} onChange={m => setMove(false, m)} />
        )}
        <FormClearSettings label={`Also empty columns on this ${t('record')}`} gridId={gridId} clear={selfClear} links={[]} self={{ columns: columns.filter(c => !onForm.has(c.id)) }}
          otherColumns={id => others[id]} ensureOther={ensureOther} questions={conditionQuestions} onChange={c => setClear(true, c)} />
        {alsoLinks.length > 0 && (
          <FormClearSettings label={`Also empty columns on a linked ${alsoWord}`} gridId={gridId} clear={linkedClear} links={alsoLinks}
            otherColumns={id => others[id]} ensureOther={ensureOther} questions={conditionQuestions} onChange={c => setClear(false, c)} />
        )}
        {problem && problem.key === null && <p role="alert" className="text-base text-red-700 dark:text-red-400">{problem.text}</p>}
        <div
          data-testid="form-save-summary"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-3 space-y-1"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            What happens when saved
          </p>
          <ul className="space-y-1 text-sm text-slate-700 dark:text-slate-200">
            {saveSummaryLines.map(line => <li key={line}>• {line}</li>)}
          </ul>
        </div>
        <div className="sticky bottom-0 bg-white dark:bg-slate-800 pt-2 pb-1 border-t border-slate-100 dark:border-slate-700 flex gap-2">
          <button type="button" className="btn-primary" disabled={saving || !name.trim() || fields.length === 0} onClick={() => void save()}>Save form</button>
          <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
    </div>
  )
}
