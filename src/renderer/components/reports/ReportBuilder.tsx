/**
 * Report builder (W10 §6.3): pick the list and what to count, narrow it
 * down, group it and choose the values. The steps scroll on the left; the
 * name, the actions and a live preview stay in view on the right.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { FileDown, Pin, PinOff, Plus, Printer, Save, Sparkles, Trash2 } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import {
  DATE_BUCKETS, DATE_PRESETS, FN_LABELS, FORWARD_PRESETS, RANGE_DAYS, forwardPresetFits, OPERATOR_LABELS, REPORT_LIMITS, SOURCE_LABELS, SOURCE_LABELS_ONE, chartableReport, defaultFilterField, defaultGroupField, defaultValueField,
  describeReport, explainReport, filterNeedsValue, followsYearStart, operatorsFor, ourBucketWord, rangeDays, reportListNames, suggestReportName, takesDays,
  type DateBucket, type DatePreset, type ReportConfig, type ReportField, type ReportLinkNote, type ReportResult, type ReportSource, type SavedReport, type ValueFn,
} from '../../../shared/reports'
import { safeInvoke } from '../../utils/safeInvoke'
import { useGridStore } from '../../stores/gridStore'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { useFeature } from '../../hooks/useFeature'
import { useVocab } from '../../hooks/useVocab'
import { loadPinnedReports, setReportPinned } from '../../utils/pinnedReports'
import { deleteWithUndo } from '../../utils/libraryUndo'
import { ReportTable } from './ReportTable'
import { SecondaryButton } from '../ui/Button'
import { printReportResult } from '../../utils/printReport'
import { ReportChart, chartValues } from './ReportChart'
import { friendlyError } from '../../utils/friendlyError'
import { useSettingsStore } from '../../stores/settingsStore'
import { monthName } from '../../../shared/dates'
import { ExplainOptions } from '../help/ExplainOptions'

export const EMPTY_CONFIG: ReportConfig = { source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }] }

const PRESET_LABELS = {
  this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter', this_year: 'This year', last_year: 'Last year',
  next_7_days: 'Next 7 days', next_30_days: 'Next 30 days', next_90_days: 'Next 90 days',
  next_n_days: 'Next … days (you choose)', last_n_days: 'Last … days (you choose)', year_to_date: 'Year to date',
  due_n_days: 'Overdue and the next … days (you choose)',
} satisfies Record<DatePreset, string>
/** How the year-based ranges read when the year starts in another month (Settings → "Our year starts in") */
function presetLabel(p: DatePreset, yearStart: number): string {
  if (yearStart === 1 || !followsYearStart(p)) return PRESET_LABELS[p]
  const month = monthName(yearStart)
  switch (p) {
    case 'this_quarter': return 'This quarter of your year'
    case 'this_year': return `This year (from ${month} 1)`
    case 'last_year': return `Last year (from ${month} 1)`
    case 'year_to_date': return `Year to date (since ${month} 1)`
    default: return PRESET_LABELS[p]
  }
}
/** The ranges in the order offered: "Year to date" with the other years */
const PRESET_ORDER: DatePreset[] = DATE_PRESETS.flatMap((p): DatePreset[] => p === 'year_to_date' ? [] : p === 'last_year' ? [p, 'year_to_date'] : [p])
const isForward = (p: DatePreset | undefined): boolean => (FORWARD_PRESETS as readonly string[]).includes(p ?? '')
/** The ranges a date field can take: looking ahead only on a due date (persona study R7) */
function presetsFor(fieldId: string, current: DatePreset | undefined, yearStart: number): Array<{ value: DatePreset; label: string }> {
  const all = PRESET_ORDER.map(value => ({ value, label: presetLabel(value, yearStart) }))
  return forwardPresetFits(fieldId) ? all : all.filter(p => !isForward(p.value) || p.value === current)
}
const BUCKET_LABELS: Record<DateBucket, string> = { day: 'by day', week: 'by week', month: 'by month', quarter: 'by quarter', year: 'by year' }
/** "by year, starting in July", "by quarter of your year" when the year starts in another month */
const bucketLabel = (b: DateBucket, yearStart: number): string => { const ours = ourBucketWord(b, yearStart); return ours ? `by ${ours}` : BUCKET_LABELS[b] }

function FieldSelect({ fields, value, onChange, label, allow, placeholder, className = '' }: {
  fields: ReportField[]; value: string | undefined; onChange: (id: string) => void; label: string
  allow?: (f: ReportField) => boolean; placeholder?: string; className?: string
}): React.ReactElement {
  const shown = allow ? fields.filter(allow) : fields
  const groups = [...new Set(shown.map(f => f.group))]
  return (
    <select className={`input min-w-0 ${className}`} aria-label={label} value={value ?? ''} onChange={e => onChange(e.target.value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {groups.map(g => (
        <optgroup key={g} label={g}>
          {shown.filter(f => f.group === g).map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <section aria-labelledby={`report-step-${n}`} className="space-y-2 pb-4 border-b border-slate-200 dark:border-slate-700">
      <h3 id={`report-step-${n}`} className="text-base font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
        <span className="w-7 h-7 rounded-full bg-blue-600 text-white text-sm flex items-center justify-center" aria-hidden="true">{n}</span>{title}
      </h3>
      {hint && <p className="text-sm text-slate-500 dark:text-slate-400">{hint}</p>}
      {children}
    </section>
  )
}

/** One filter, grouping or value: its controls on a line, the remove button at the end */
function Row({ children, onRemove, removeLabel }: { children: React.ReactNode; onRemove: () => void; removeLabel: string }): React.ReactElement {
  return (
    <div className="flex items-start gap-1 rounded-lg border border-slate-200 dark:border-slate-700 p-2">
      <div className="flex-1 min-w-0 flex flex-wrap gap-1 [&>*]:flex-1 [&>*]:min-w-[8rem]">{children}</div>
      <button type="button" aria-label={removeLabel} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 flex-shrink-0" onClick={onRemove}>
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  )
}

interface Preset { key: string; label: string; config: ReportConfig }

/**
 * Unsaved report changes, kept when someone leaves through the sidebar or the
 * command palette. The app's router can't block that navigation (useBlocker
 * needs a data router), so the changes wait here and come back when the
 * report is opened again.
 */
const drafts = new Map<string, { g: number | null; c: ReportConfig; n: string }>()
const forgotten = new Set<string>()
export function reportDraftKey(report: { id: number } | null): string { return report ? `r${report.id}` : 'new' }
/** The person chose "Leave without saving": don't keep these changes */
export function forgetReportDraft(key: string): void { drafts.delete(key); forgotten.add(key) }

/**
 * "Split into ranges at 30, 60, 90": a number grouping by ranges (30 or less,
 * 31 to 60, …) instead of one line per value. Blank: one line per value.
 */
function RangesInput({ label, ranges, onChange }: { label: string; ranges: number[] | undefined; onChange: (r: number[] | undefined) => void }): React.ReactElement {
  const [text, setText] = useState(ranges?.join(', ') ?? '')
  const read = (t: string): number[] | undefined => {
    const nums = [...new Set(t.split(/[,\s]+/).map(x => x.trim()).filter(Boolean).map(Number).filter(n => Number.isInteger(n) && Math.abs(n) <= 1_000_000))].sort((a, b) => a - b).slice(0, 10)
    return nums.length ? nums : undefined
  }
  return (
    <input className="input" aria-label={label} placeholder="Split at, e.g. 30, 60, 90" value={text} inputMode="numeric"
      title="Whole numbers, smallest first: 30, 60 gives 30 or less, 31 to 60 and 61 or more"
      onChange={e => { setText(e.target.value); onChange(read(e.target.value)) }} />
  )
}

/** One group of filters: the report's own ("filters"), or "and any of these" ("anyOf") */
function FilterRows({ group, config, fields, byId, patch, setFocusLabel }: {
  group: 'filters' | 'anyOf'
  config: ReportConfig
  fields: ReportField[]
  byId: Map<string, ReportField>
  patch: (p: Partial<ReportConfig>) => void
  setFocusLabel: (label: string) => void
}): React.ReactElement {
  const list = (group === 'filters' ? config.filters : config.anyOf) ?? []
  const word = group === 'filters' ? 'filter' : 'any-of filter'
  const Word = group === 'filters' ? 'Filter' : 'Any-of filter'
  return (
    <>
          {list.map((flt, i) => {
            const field = byId.get(flt.field)
            const kind = field?.kind ?? 'text'
            const options = field?.options
            const ops = operatorsFor(kind, !!options?.length)
            const set = (p: Partial<typeof flt>) => patch({ [group]: list.map((x, j) => j === i ? { ...x, ...p } : x) })
            const waiting = filterNeedsValue(flt.operator) && flt.value.trim() === ''
            return (
              <div key={i} className="space-y-1">
                <Row removeLabel={`Remove ${word} ${i + 1}`} onRemove={() => patch({ [group]: list.filter((_, j) => j !== i) })}>
                  <FieldSelect fields={fields} label={`${Word} ${i + 1} field`} value={flt.field} onChange={id => {
                    const nf = byId.get(id)
                    const nops = operatorsFor(nf?.kind ?? 'text', !!nf?.options?.length)
                    set({ field: id, operator: nops.includes(flt.operator) ? flt.operator : nops[0]!, value: '' })
                  }} />
                  <select className="input" aria-label={`${Word} ${i + 1} condition`} value={ops.includes(flt.operator) ? flt.operator : ops[0]} onChange={e => set({ operator: e.target.value as typeof flt.operator })}>
                    {ops.map(o => <option key={o} value={o}>{OPERATOR_LABELS[o]}</option>)}
                  </select>
                  {filterNeedsValue(flt.operator) && (options?.length ? (
                    <select className="input" aria-label={`${Word} ${i + 1} value`} value={flt.value} onChange={e => set({ value: e.target.value })}>
                      <option value="">Choose…</option>
                      {[...options, ...(flt.value && !options.includes(flt.value) ? [flt.value] : [])].map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (
                    <input className="input" aria-label={`${Word} ${i + 1} value`} type={kind === 'date' ? 'date' : kind === 'text' ? 'text' : 'number'}
                      value={flt.value} maxLength={500} onChange={e => set({ value: e.target.value })} />
                  ))}
                </Row>
                {waiting && <p className="text-sm text-slate-500 dark:text-slate-400 pl-2">Choose a value to use this filter.</p>}
              </div>
            )
          })}
          {list.length < REPORT_LIMITS.filters && fields.length > 0 && (
            <button type="button" className="btn-compact-secondary" onClick={() => {
              const fld = defaultFilterField(fields)!
              patch({ [group]: [...list, { field: fld.id, operator: operatorsFor(fld.kind, !!fld.options?.length)[0]!, value: '' }] })
              setFocusLabel(`${Word} ${list.length + 1} field`)
            }}><Plus className="w-4 h-4" />{group === 'filters' ? 'Add a filter' : 'Add another'}</button>
          )}
    </>
  )
}

export function ReportBuilder({ initial, onSaved, onDeleted, onDirtyChange }: {
  initial: SavedReport | null
  onSaved: (r: SavedReport) => void
  onDeleted: (id: number) => void
  /** Unsaved changes, so the page can ask before they're thrown away */
  onDirtyChange?: (dirty: boolean) => void
}): React.ReactElement {
  const grids = useGridStore(s => s.grids)
  const everydayMode = useEverydayMode()
  const activeGridId = useGridStore(s => s.activeGridId)
  const apptsOn = useFeature('appointments')
  const mileageOn = useFeature('mileage')
  const timeOn = useFeature('timeTracking')
  const draftKey = reportDraftKey(initial)
  const [restored] = useState(() => drafts.get(draftKey) ?? null)
  const [showRestored, setShowRestored] = useState(restored !== null)
  const [gridId, setGridId] = useState<number | null>(restored ? restored.g : initial?.grid_id ?? activeGridId ?? grids[0]?.id ?? null)
  const [config, setConfig] = useState<ReportConfig>(restored?.c ?? initial?.config ?? EMPTY_CONFIG)
  const [name, setName] = useState(restored?.n ?? initial?.name ?? '')
  const [fields, setFields] = useState<ReportField[]>([])
  // Print uses the displayed rows. Never put an earlier report under a new
  // heading while the latest preview is pending or after it failed.
  const [preview, setPreview] = useState<{ gridId: number; config: ReportConfig; rows: ReportResult; sortingTo?: ReportConfig } | null>(null)
  const result = preview && preview.gridId === gridId && preview.config === config ? preview.rows : null
  // A sort keeps the same columns. Keep the header buttons and their scroller
  // mounted, but hide the old order and leave Print disabled until it arrives.
  const displayed = result ?? (preview?.sortingTo === config && preview.gridId === gridId ? preview.rows : null)
  const sorting = !!displayed && !result
  const [fieldRetry, setFieldRetry] = useState(0)
  const [fieldsFailed, setFieldsFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pinned, setPinned] = useState(false)
  // Which number the bars show, when a report has more than one
  const [chartValue, setChartValue] = useState<string | undefined>(undefined)
  const { t, f } = useVocab(gridId)
  const fieldsKey = useRef('')
  const ids = { list: useId(), name: useId() }
  // What was last saved (or the blank start), to tell when there are unsaved changes
  const [baseline, setBaseline] = useState(() => JSON.stringify({ g: initial?.grid_id ?? activeGridId ?? grids[0]?.id ?? null, c: initial?.config ?? EMPTY_CONFIG, n: initial?.name ?? '' }))
  const dirty = JSON.stringify({ g: gridId, c: config, n: name }) !== baseline
  // A saved report can't be written over in Everyday mode (its settings are setup), so there is
  // nothing to ask "leave without saving?" about; a new report can still be saved
  const saveHidden = everydayMode && !!initial
  useEffect(() => { onDirtyChange?.(dirty && !saveHidden) }, [dirty, saveHidden, onDirtyChange])

  // Keep unsaved changes if this builder goes away without a save or a "Leave without saving"
  const latest = useRef({ dirty, g: gridId, c: config, n: name })
  useEffect(() => { latest.current = { dirty, g: gridId, c: config, n: name } })
  useEffect(() => {
    forgotten.delete(draftKey)
    return () => {
      const s = latest.current
      if (s.dirty && !forgotten.has(draftKey)) drafts.set(draftKey, { g: s.g, c: s.c, n: s.n })
      else drafts.delete(draftKey)
      forgotten.delete(draftKey)
    }
  }, [draftKey])
  function discardRestored() {
    const b = JSON.parse(baseline) as { g: number | null; c: ReportConfig; n: string }
    setGridId(b.g); setConfig(b.c); setName(b.n)
    drafts.delete(draftKey)
    setShowRestored(false)
  }

  useEffect(() => {
    if (gridId === null && grids[0]) {
      setGridId(grids[0].id)
      if (!initial) setBaseline(JSON.stringify({ g: grids[0].id, c: EMPTY_CONFIG, n: '' }))
    }
  }, [grids, gridId, initial])
  useEffect(() => { if (initial) void loadPinnedReports().then(ids => setPinned(ids.includes(initial.id))) }, [initial])

  // A deadlines report can cover other lists too (their ids, besides this one)
  const otherLists = config.source === 'deadlines' ? (config.lists ?? []).filter(id => id !== gridId) : []
  const listsKey = otherLists.join(',')
  // Fields for this list and source; settings that name fields it doesn't have are dropped
  useEffect(() => {
    if (gridId === null) return
    const key = `${gridId}:${config.source}:${listsKey}`
    let alive = true
    setFields([])
    setFieldsFailed(false)
    setError(null)
    setPreview(null)
    void safeInvoke(IPC.REPORT_FIELDS, gridId, config.source, ...(listsKey ? [listsKey.split(',').map(Number)] : [])).then(r => {
      if (!alive) return
      if (!r.ok) { setFieldsFailed(true); return }
      const have = new Set(r.data.map(x => x.id))
      const kind = new Map(r.data.map(x => [x.id, x.kind]))
      setFields(r.data)
      if (fieldsKey.current && fieldsKey.current !== key) {
        setConfig(c => ({
          ...c,
          filters: c.filters.filter(x => have.has(x.field)),
          ...(c.anyOf ? { anyOf: c.anyOf.filter(x => have.has(x.field)) } : {}),
          groupBy: c.groupBy.filter(x => have.has(x.field)),
          values: c.values.filter(v => v.fn === 'count' || (v.field && ['number', 'currency'].includes(kind.get(v.field) ?? ''))),
          columns: c.columns?.filter(x => have.has(x)),
          dateRange: c.dateRange && have.has(c.dateRange.field) ? c.dateRange : undefined,
          // Group and value columns (g0, v1) and listed fields that still exist keep their sort
          sort: c.sort && (have.has(c.sort.field) || /^[gv]\d+$/.test(c.sort.field)) ? c.sort : undefined,
        }))
      }
      fieldsKey.current = key
    })
    return () => { alive = false }
  }, [gridId, config.source, listsKey, fieldRetry])

  // Which links can lend their columns (one linked record per line), and why the others can't
  const [linkNotes, setLinkNotes] = useState<ReportLinkNote[]>([])
  useEffect(() => {
    if (gridId === null) return
    let alive = true
    void safeInvoke(IPC.REPORT_LINK_NOTES, gridId).then(r => { if (alive) setLinkNotes(r.ok && Array.isArray(r.data) ? r.data : []) })
    return () => { alive = false }
  }, [gridId])

  // Live preview
  useEffect(() => {
    if (gridId === null || fields.length === 0) return
    let alive = true
    const timer = setTimeout(() => {
      void safeInvoke(IPC.REPORT_RUN, gridId, config).then(r => {
        if (!alive) return
        if (r.ok) { setPreview({ gridId, config, rows: r.data }); setError(null) } else { setPreview(null); setError(friendlyError(r.error, "We couldn't show this report — try again")) }
      })
    }, 300)
    return () => { alive = false; clearTimeout(timer) }
  }, [gridId, config, fields])

  const byId = useMemo(() => new Map(fields.map(x => [x.id, x])), [fields])
  const dateFields = (x: ReportField) => x.kind === 'date'
  const numberFields = (x: ReportField) => x.kind === 'number' || x.kind === 'currency'
  // A ready-made report's one-line description fits only its own settings: any change
  // drops it, and the description is worked out from the settings instead (persona study R7)
  function updated(c: ReportConfig, p: Partial<ReportConfig>): ReportConfig {
    const { about: _about, ...rest } = c
    return { ...rest, ...p }
  }
  const patch = (p: Partial<ReportConfig>) => setConfig(c => updated(c, p))
  // "Add a filter" / "Add a value" put focus in the new row's first control
  const stepsRef = useRef<HTMLDivElement>(null)
  const [focusLabel, setFocusLabel] = useState<string | null>(null)
  useEffect(() => {
    if (!focusLabel) return
    const el = stepsRef.current?.querySelector<HTMLElement>(`[aria-label="${focusLabel}"]`)
    if (el) { el.focus(); setFocusLabel(null) }
  }, [focusLabel, config])
  const words = (s: ReportSource) => f(SOURCE_LABELS[s]).replace(/^./, c => c.toUpperCase())
  const yearStart = useSettingsStore(s => s.yearStart)
  const suggested = fields.length ? suggestReportName(config, fields, words(config.source), yearStart) : ''
  const nameField = fields.find(x => x.hint === 'name')

  const sources: ReportSource[] = ['records', 'activities', ...(apptsOn ? ['appointments' as const] : []), 'deadlines']

  function chooseSource(s: ReportSource) {
    // Listing deadlines or appointments one by one is the usual want: start with useful columns
    const listing = config.groupBy.length === 0 && !config.columns?.length
    const name = nameField ? [nameField.id] : []
    const columns = !listing ? undefined
      : s === 'deadlines' ? [...name, 'dl:rule', 'dl:state', 'dl:due']
      : s === 'appointments' ? ['appt:date', 'appt:title', ...name, 'appt:status'] : undefined
    patch({ source: s, ...(columns ? { columns } : {}) })
  }

  // Ready-made starting points, in this list's words
  const presets = useMemo((): Preset[] => {
    if (!fields.length || config.source !== 'records') return []
    const stage = fields.find(x => x.hint === 'stage') ?? fields.find(x => x.options?.length && x.id.startsWith('col:'))
    const money = fields.find(x => x.kind === 'currency')
    const rec = words('records'), act = words('activities'), appt = words('appointments')
    const out: Preset[] = []
    // A month's mileage and time in one click (persona study R7): per record, with the total under it
    if (mileageOn || timeOn) {
      const what = mileageOn && timeOn ? 'Miles and minutes' : mileageOn ? 'Miles' : 'Minutes'
      out.push({ key: 'miles-minutes', label: `${what} this month`, config: {
        source: 'activities', filters: [], groupBy: nameField ? [{ field: nameField.id }] : [{ field: 'act:date', bucket: 'month' }],
        values: [{ fn: 'count', label: act.slice(0, 60) }, ...(timeOn ? [{ fn: 'sum' as const, field: 'act:minutes', label: 'Minutes' }] : []), ...(mileageOn ? [{ fn: 'sum' as const, field: 'act:miles', label: 'Miles' }] : [])],
        dateRange: { field: 'act:date', preset: 'this_month' },
      } })
    }
    if (stage) out.push({ key: 'by-stage', label: `How many ${rec.toLowerCase()} by ${stage.label}`, config: { source: 'records', filters: [], groupBy: [{ field: stage.id }], values: [{ fn: 'count' }], about: `How many ${rec.toLowerCase()} are at each ${stage.label.toLowerCase()}.` } })
    if (stage && money) out.push({ key: 'money', label: `Total ${money.label} by ${stage.label}`, config: { source: 'records', filters: [], groupBy: [{ field: stage.id }], values: [{ fn: 'count' }, { fn: 'sum', field: money.id }], about: `What the ${rec.toLowerCase()} at each ${stage.label.toLowerCase()} are worth.` } })
    out.push({ key: 'added', label: `${rec} added per month`, config: { source: 'records', filters: [], groupBy: [{ field: 'rec:created', bucket: 'month' }], values: [{ fn: 'count' }], dateRange: { field: 'rec:created', preset: 'this_year' }, about: `How many new ${rec.toLowerCase()} came in each month this year.` } })
    out.push({ key: 'notes', label: `${act} per month`, config: { source: 'activities', filters: [], groupBy: [{ field: 'act:date', bucket: 'month' }], values: [{ fn: 'count' }], dateRange: { field: 'act:date', preset: 'this_year' }, about: `How busy each month was, by the ${act.toLowerCase()} written.` } })
    out.push({ key: 'notes-by-type', label: `${act} by kind`, config: { source: 'activities', filters: [], groupBy: [{ field: 'act:type' }], values: [{ fn: 'count' }], dateRange: { field: 'act:date', preset: 'this_year' }, about: `What kinds of ${act.toLowerCase()} you write most this year.` } })
    out.push({ key: 'overdue', label: 'Overdue deadlines', config: { source: 'deadlines', filters: [{ field: 'dl:state', operator: 'equals', value: 'Overdue' }], groupBy: [], values: [{ fn: 'count' }], columns: [...(nameField ? [nameField.id] : []), 'dl:rule', 'dl:due', 'dl:overdue'], sort: { field: 'dl:overdue', dir: 'desc' }, about: 'Everything past due, the longest overdue first.' } })
    out.push({ key: 'deadlines-by', label: 'Deadlines by kind and state', config: { source: 'deadlines', filters: [], groupBy: [{ field: 'dl:rule' }, { field: 'dl:state' }], values: [{ fn: 'count' }], about: 'For each kind of deadline, how many are in each state, the most urgent first.' } })
    if (apptsOn) out.push({ key: 'appts-ahead', label: `${appt} in the next 30 days`, config: { source: 'appointments', filters: [{ field: 'appt:status', operator: 'equals', value: 'Scheduled' }], groupBy: [], values: [{ fn: 'count' }], columns: ['appt:date', 'appt:title', ...(nameField ? [nameField.id] : [])], dateRange: { field: 'appt:date', preset: 'next_30_days' }, sort: { field: 'appt:date', dir: 'asc' } } })
    if (apptsOn) out.push({ key: 'appts', label: `${appt} this month by status`, config: { source: 'appointments', filters: [], groupBy: [{ field: 'appt:status' }], values: [{ fn: 'count' }], dateRange: { field: 'appt:date', preset: 'this_month' }, about: `How many ${appt.toLowerCase()} this month were kept, missed or cancelled.` } })
    return out
  // eslint-disable-next-line react-hooks/exhaustive-deps -- words() reads the same vocabulary as f
  }, [fields, config.source, apptsOn, mileageOn, timeOn, nameField, f])
  const untouched = !initial && JSON.stringify(config) === JSON.stringify(EMPTY_CONFIG)

  async function save(notify = true): Promise<SavedReport | null> {
    if (gridId === null) return null
    const finalName = name.trim() || suggested || 'Report'
    const r = await safeInvoke(IPC.REPORT_SAVE, { id: initial?.id, name: finalName, gridId, config })
    if (!r.ok) { toast.error(friendlyError(r.error)); return null }
    toast.success(`Saved "${r.data.name}"`)
    setName(r.data.name)
    setBaseline(JSON.stringify({ g: gridId, c: config, n: r.data.name }))
    if (notify) onSaved(r.data)
    return r.data
  }
  async function exportAs(format: 'csv' | 'pdf') {
    if (gridId === null) return
    const r = await safeInvoke(IPC.REPORT_EXPORT, gridId, config, format, name.trim() || suggested || 'Report')
    if (!r.ok) toast.error(friendlyError(r.error))
    else if (r.data) toast.success(format === 'csv' ? 'Saved the CSV' : 'Saved the PDF')
  }
  async function togglePin() {
    // Pinning needs a saved report; save it first (with the suggested name if it has none)
    const savedNow = !(initial && !dirty)
    const report = savedNow ? await save(false) : initial
    if (!report) return
    const ids = await setReportPinned(report.id, !pinned)
    if (!ids) { if (savedNow) onSaved(report); return }
    setPinned(ids.includes(report.id))
    toast.success(ids.includes(report.id) ? 'Pinned to the dashboard' : 'Removed from the dashboard')
    // Tell the page about the save only now, so the reopened report sees it pinned
    if (savedNow) onSaved(report)
  }
  // Deletes at once with the Undo toast; Undo brings it back under the same id, pinned where it was (Q4)
  async function remove() {
    if (!initial) return
    if (await deleteWithUndo('report', initial.id, `"${initial.name}"`)) onDeleted(initial.id)
  }
  function onSort(field: string) {
    const dir = config.sort?.field === field && config.sort.dir === 'asc' ? 'desc' : 'asc'
    const next = updated(config, { sort: { field, dir } })
    setPreview(previous => previous && { ...previous, sortingTo: next })
    setConfig(next)
  }

  const grouped = config.groupBy.length > 0
  const listedNumbers = grouped ? [] : (config.columns ?? []).flatMap(id => {
    const field = byId.get(id)
    return field && numberFields(field) ? [field] : []
  })

  return (
    <div className="h-full min-h-0 flex flex-col lg:flex-row overflow-auto lg:overflow-hidden">
      {/* ── Steps ── */}
      <div ref={stepsRef} className="lg:w-[430px] flex-shrink-0 lg:overflow-y-auto p-4 space-y-4 lg:border-r border-slate-200 dark:border-slate-700">
        {showRestored && dirty && (
          <div role="status" className="rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 p-3 space-y-2">
            <p className="text-base text-amber-900 dark:text-amber-100">Your unsaved changes to this report are back. Save them, or throw them away.</p>
            <button type="button" className="btn-compact-secondary" onClick={discardRestored}>Throw away changes</button>
          </div>
        )}
        <ExplainOptions topic="report-new" />
        {untouched && presets.length > 0 && (
          <section aria-labelledby="report-presets" className="rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-3 space-y-2">
            <h3 id="report-presets" className="text-base font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Sparkles className="w-4 h-4" aria-hidden="true" />Start from a common report</h3>
            <div className="flex flex-wrap gap-2">
              {presets.map(p => (
                <button key={p.key} type="button" className="btn-compact-secondary" onClick={() => { setConfig(p.config); setName(p.label) }}>{p.label}</button>
              ))}
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">Or build your own below. You can change anything afterwards.</p>
          </section>
        )}

        <Step n={1} title="Which list, and what to count">
          <div>
            <label htmlFor={ids.list} className="block text-base text-slate-700 dark:text-slate-200">{t('list', { cap: true })}</label>
            <select id={ids.list} className="input w-full mt-1" value={gridId ?? ''} onChange={e => setGridId(Number(e.target.value))}>
              {grids.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
          <fieldset>
            <legend className="text-base text-slate-700 dark:text-slate-200 mb-1">What do you want to count?</legend>
            <div className="grid grid-cols-2 gap-2">
              {sources.map(s => (
                <label key={s} className={`flex items-center gap-2 rounded-lg border-2 px-3 cursor-pointer text-base ${config.source === s ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30' : 'border-slate-200 dark:border-slate-700'}`} style={{ minHeight: 44 }}>
                  <input type="radio" name="report-source" className="w-5 h-5" checked={config.source === s} onChange={() => chooseSource(s)} />
                  {words(s)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
            <input type="checkbox" className="w-5 h-5" checked={config.includeArchived === true} onChange={e => patch({ includeArchived: e.target.checked || undefined })} />
            Include archived {t('record', { many: true })}
          </label>
          {config.source === 'deadlines' && grids.length > 1 && (
            <fieldset data-testid="report-other-lists">
              <legend className="text-base text-slate-700 dark:text-slate-200">Also count deadlines from</legend>
              <div className="flex flex-wrap gap-x-4">
                {grids.filter(g => g.id !== gridId).map(g => (
                  <label key={g.id} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                    <input type="checkbox" className="w-5 h-5" checked={otherLists.includes(g.id)}
                      onChange={e => {
                        const next = e.target.checked ? [...otherLists, g.id] : otherLists.filter(x => x !== g.id)
                        // A list of deadlines over several lists shows which list and which record each is
                        const columns = next.length && !otherLists.length && config.columns?.length
                          ? ['dl:list', 'dl:record', ...config.columns.filter(c => c.startsWith('dl:'))] : config.columns
                        patch({ lists: next.length ? next : undefined, ...(columns ? { columns } : {}) })
                      }} />
                    {g.name}
                  </label>
                ))}
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {otherLists.length
                  ? `The deadlines of every ${t('list')} ticked here are counted together, with the ${t('list')} as a column you can show, filter or split by. Their own columns aren't offered, because they differ from one ${t('list')} to the next.`
                  : `Tick another ${t('list')} to count its deadlines in the same report.`}
              </p>
            </fieldset>
          )}
          {linkNotes.length > 0 && otherLists.length === 0 && (
            <div className="space-y-1" data-testid="report-link-notes">
              {linkNotes.map(n => (
                <p key={n.linkColumnId} className="text-sm text-slate-500 dark:text-slate-400">
                  {n.offered
                    ? `Columns of the linked ${n.otherListName} are offered below, under "Linked ${n.linkName}".`
                    : `Columns of ${n.otherListName} (through "${n.linkName}") aren't offered. ${n.why ?? ''}`}
                </p>
              ))}
            </div>
          )}
        </Step>

        <Step n={2} title="Only some of them? (optional)" hint={config.filters.length === 0 ? 'Leave this alone to count all of them. Add a filter to narrow it down, for example to only Done.' : undefined}>
          {config.filters.length > 1 && (
            <fieldset data-testid="report-filter-match">
              <legend className="sr-only">How the filters combine</legend>
              <div className="flex flex-wrap gap-x-4">
                {([['all', 'Match all of these'], ['any', 'Match any of these']] as const).map(([m, text]) => (
                  <label key={m} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                    <input type="radio" name="report-filter-match" className="w-5 h-5" checked={(config.match ?? 'all') === m}
                      onChange={() => patch({ match: m === 'any' ? 'any' : undefined })} />
                    {text}
                  </label>
                ))}
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {config.match === 'any' ? 'A line is counted when at least one of the filters below is true.' : 'A line is counted only when every filter below is true.'}
              </p>
            </fieldset>
          )}
          <FilterRows group="filters" config={config} fields={fields} byId={byId} patch={patch} setFocusLabel={setFocusLabel} />
          {(config.anyOf?.length ?? 0) > 0 ? (
            <div className="space-y-2 rounded-lg border border-slate-300 dark:border-slate-600 p-3" data-testid="report-any-of">
              <p className="text-base font-medium text-slate-800 dark:text-slate-100">{config.filters.length ? 'And at least one of these' : 'At least one of these'}</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">A line is counted only when one or more of these is true as well, for example any of several papers missing.</p>
              <FilterRows group="anyOf" config={config} fields={fields} byId={byId} patch={patch} setFocusLabel={setFocusLabel} />
            </div>
          ) : config.filters.length > 0 && fields.length > 0 && (
            <SecondaryButton size="compact" icon={<Plus className="w-4 h-4" />} onClick={() => {
              const fld = defaultFilterField(fields)!
              patch({ anyOf: [{ field: fld.id, operator: operatorsFor(fld.kind, !!fld.options?.length)[0]!, value: '' }] })
              setFocusLabel('Any-of filter 1 field')
            }}>Also any of these</SecondaryButton>
          )}
          {fields.some(dateFields) && (
            <div className="space-y-1 pt-1">
              <p className="text-base text-slate-700 dark:text-slate-200">Dates</p>
              <div className="flex flex-wrap gap-1 [&>*]:flex-1 [&>*]:min-w-[8rem]">
                <FieldSelect fields={fields} label="Date range field" allow={dateFields} placeholder="Any time" value={config.dateRange?.field}
                  onChange={id => {
                    if (!id) { patch({ dateRange: undefined }); return }
                    // A due date starts on the next 30 days; a range that looks ahead doesn't fit a date that's past
                    const prev = config.dateRange
                    const preset: DatePreset | undefined = !prev ? (forwardPresetFits(id) ? 'next_30_days' : 'this_month')
                      : isForward(prev.preset) && !forwardPresetFits(id) ? 'this_month' : prev.preset
                    patch({ dateRange: { ...prev, field: id, ...(preset ? { preset } : {}) } })
                  }} />
                {config.dateRange && (
                  <select className="input" aria-label="Date range" value={config.dateRange.preset ?? 'custom'}
                    onChange={e => {
                      const field = config.dateRange!.field
                      if (e.target.value === 'custom') { patch({ dateRange: { field } }); return }
                      const preset = DATE_PRESETS.find(p => p === e.target.value) ?? 'this_month'
                      // A typed number of days starts from the last one used, or 30
                      patch({ dateRange: { field, preset, ...(takesDays(preset) ? { days: rangeDays(config.dateRange) } : {}) } })
                    }}>
                    {presetsFor(config.dateRange.field, config.dateRange.preset, yearStart).map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                    <option value="custom">Between dates…</option>
                  </select>
                )}
              </div>
              {config.dateRange && takesDays(config.dateRange.preset) && (
                <label className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-200">
                  {config.dateRange.preset === 'last_n_days' ? 'The last' : 'The next'}
                  <input type="number" className="input w-28" aria-label="How many days" min={RANGE_DAYS.min} max={RANGE_DAYS.max}
                    value={config.dateRange.days ?? RANGE_DAYS.default}
                    onChange={e => {
                      const n = Math.round(Number(e.target.value))
                      if (!Number.isFinite(n) || e.target.value === '') return
                      patch({ dateRange: { ...config.dateRange!, days: Math.min(RANGE_DAYS.max, Math.max(RANGE_DAYS.min, n)) } })
                    }} />
                  days, counting today ({RANGE_DAYS.min} to {RANGE_DAYS.max})
                </label>
              )}
              {config.dateRange && !config.dateRange.preset && (
                <div className="flex flex-wrap gap-1 [&>*]:flex-1 [&>*]:min-w-[8rem]">
                  <input type="date" className="input" aria-label="From" value={config.dateRange.from ?? ''} onChange={e => patch({ dateRange: { ...config.dateRange!, from: e.target.value || undefined } })} />
                  <input type="date" className="input" aria-label="To" value={config.dateRange.to ?? ''} onChange={e => patch({ dateRange: { ...config.dateRange!, to: e.target.value || undefined } })} />
                </div>
              )}
            </div>
          )}
        </Step>

        <Step n={3} title="Split into lines by… (optional)" hint={grouped || config.columns?.length ? undefined : 'Leave this blank for one total. Add a grouping for a line per stage, month or type, or pick columns to list each match.'}>
          {config.groupBy.map((g, i) => {
            const isDate = byId.get(g.field)?.kind === 'date'
            const isNumber = byId.get(g.field)?.kind === 'number' || byId.get(g.field)?.kind === 'currency'
            const set = (p: Partial<typeof g>) => patch({ groupBy: config.groupBy.map((x, j) => j === i ? { ...x, ...p } : x) })
            return (
              <Row key={i} removeLabel={`Remove grouping ${i + 1}`} onRemove={() => patch({ groupBy: config.groupBy.filter((_, j) => j !== i), sort: undefined })}>
                <FieldSelect fields={fields} label={`Grouping ${i + 1}`} value={g.field}
                  onChange={id => set({ field: id, bucket: byId.get(id)?.kind === 'date' ? 'month' : undefined, ranges: undefined })} />
                {isDate && (
                  <select className="input" aria-label={`Grouping ${i + 1} period`} value={g.bucket ?? 'day'} onChange={e => set({ bucket: e.target.value as typeof g.bucket })}>
                    {DATE_BUCKETS.map(b => <option key={b} value={b}>{bucketLabel(b, yearStart)}</option>)}
                  </select>
                )}
                {isNumber && <RangesInput label={`Grouping ${i + 1} ranges`} ranges={g.ranges} onChange={ranges => set({ ranges })} />}
              </Row>
            )
          })}
          {config.groupBy.length < REPORT_LIMITS.groupBy && fields.length > 0 && (
            <button type="button" className="btn-compact-secondary" onClick={() => {
              const fld = defaultGroupField(fields, config.source, config.groupBy.map(g => g.field))!
              patch({ groupBy: [...config.groupBy, { field: fld.id, ...(fld.kind === 'date' ? { bucket: 'month' as const } : {}) }], columns: undefined, sort: undefined })
            }}><Plus className="w-4 h-4" />Add a grouping</button>
          )}
          {!grouped && (
            <div className="space-y-1 pt-1">
              <p className="text-base text-slate-700 dark:text-slate-200">Or list each one with these columns:</p>
              <ul className="flex flex-wrap gap-1">
                {(config.columns ?? []).map(id => (
                  <li key={id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-700 pl-3 text-base">
                    {byId.get(id)?.label ?? id}
                    <button type="button" aria-label={`Remove column ${byId.get(id)?.label ?? id}`} className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500" onClick={() => patch({ columns: config.columns!.filter(x => x !== id), sort: undefined })}><Trash2 className="w-4 h-4" /></button>
                  </li>
                ))}
              </ul>
              {(config.columns?.length ?? 0) < REPORT_LIMITS.columns && (
                <FieldSelect fields={fields} label="Add a column" placeholder="Add a column…" value="" className="w-full"
                  allow={x => !(config.columns ?? []).includes(x.id)} onChange={id => { if (id) patch({ columns: [...(config.columns ?? []), id] }) }} />
              )}
            </div>
          )}
        </Step>

        {listedNumbers.length > 0 && (
          <Step n={4} title="Column totals (optional)" hint="Add up all matches in the preview, printout and PDF. The spreadsheet (CSV) keeps the individual lines without adding a total.">
            {listedNumbers.map(field => {
              const selected = (v: ReportConfig['values'][number]) => v.fn === 'sum' && v.field === field.id
              const checked = config.values.some(selected)
              const disabled = !checked && config.values.length >= REPORT_LIMITS.values
              return (
                <label key={field.id} className={`flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`} style={{ minHeight: 44 }}>
                  <input type="checkbox" className="w-5 h-5 shrink-0" checked={checked} disabled={disabled} onChange={e => patch({
                    values: e.target.checked ? [...config.values, { fn: 'sum', field: field.id }] : config.values.filter(v => !selected(v)),
                  })} />
                  Total {field.label}
                </label>
              )
            })}
            {config.values.length >= REPORT_LIMITS.values && (
              <p className="text-base text-slate-700 dark:text-slate-200">
                This report uses all {REPORT_LIMITS.values} calculations. Uncheck a total to add another. To see and change all calculations, remove the listed columns.
              </p>
            )}
          </Step>
        )}
        {(grouped || !(config.columns?.length)) && (
          <Step n={4} title="Show these numbers" hint="How many is a count. Add a total or average of a money or number column.">
            {config.values.map((v, i) => {
              const set = (p: Partial<typeof v>) => patch({ values: config.values.map((x, j) => j === i ? { ...x, ...p } : x) })
              return (
                <div key={i} className="space-y-1">
                  <Row removeLabel={`Remove value ${i + 1}`} onRemove={() => patch({ values: config.values.filter((_, j) => j !== i), sort: undefined })}>
                    <select className="input" aria-label={`Value ${i + 1}`} value={v.fn} onChange={e => {
                      const fn = e.target.value as ValueFn
                      set(fn === 'count' ? { fn, field: undefined } : { fn, field: v.field ?? defaultValueField(fields)?.id })
                    }}>
                      {(Object.keys(FN_LABELS) as ValueFn[]).filter(fn => fn === 'count' || fields.some(numberFields)).map(fn => <option key={fn} value={fn}>{FN_LABELS[fn]}</option>)}
                    </select>
                    {v.fn !== 'count' && <FieldSelect fields={fields} label={`Value ${i + 1} field`} allow={numberFields} value={v.field} onChange={id => set({ field: id })} />}
                  </Row>
                  <input className="input w-full" aria-label={`Value ${i + 1} heading`} placeholder="Column heading (optional)" maxLength={60} value={v.label ?? ''} onChange={e => set({ label: e.target.value || undefined })} />
                </div>
              )
            })}
            {config.values.length < REPORT_LIMITS.values && (
              <button type="button" className="btn-compact-secondary" onClick={() => {
                const num = defaultValueField(fields)
                patch({ values: [...config.values, num ? { fn: 'sum', field: num.id } : { fn: 'count' }] })
                setFocusLabel(`Value ${config.values.length + 1}`)
              }}><Plus className="w-4 h-4" />Add a value</button>
            )}
          </Step>
        )}
      </div>

      {/* ── Name, actions and preview ── */}
      <section aria-labelledby="report-preview" className="flex-1 min-w-0 lg:overflow-auto p-4 space-y-3">
        <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-700">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[14rem]">
              <label htmlFor={ids.name} className="block text-base text-slate-700 dark:text-slate-200">Report name</label>
              <input id={ids.name} className="input w-full mt-1" value={name} maxLength={100} placeholder={suggested || 'Name this report'} onChange={e => setName(e.target.value)} />
            </div>
            {!saveHidden && <button type="button" className="btn-primary" onClick={() => void save()}><Save className="w-4 h-4" />{initial ? 'Save changes' : 'Save'}</button>}
          </div>
          {dirty && initial && !saveHidden && <p className="text-sm text-amber-700 dark:text-amber-300" role="status">You have changes that aren't saved yet.</p>}
          {dirty && saveHidden && <p className="text-base text-slate-600 dark:text-slate-300" role="status" data-testid="report-everyday-unsaved">Changes to a saved report aren't kept while Everyday mode is on. You can still print or save what you see.</p>}
          <div className="flex flex-wrap gap-2">
            {/* Say what each makes, in the app's words (UX D-45) */}
            <SecondaryButton
              disabled={!result || result.rows.length === 0}
              icon={<Printer className="w-4 h-4" aria-hidden="true" />}
              onClick={() => {
                if (!result) return
                const opened = printReportResult(
                  name.trim() || suggested || 'Report',
                  config.about || null,
                  // What Save as PDF names: the list, the filters and the period
                  describeReport(config, fields, reportListNames([gridId, ...otherLists].map(id => grids.find(g => g.id === id)?.name ?? '')), words(config.source), yearStart),
                  result,
                )
                if (!opened) toast.error("We couldn't open the print window. Try again or save the report as a PDF.")
              }}
            >
              Print…
            </SecondaryButton>
            <button type="button" className="btn-secondary" onClick={() => void exportAs('pdf')}><FileDown className="w-4 h-4" aria-hidden="true" />Save as PDF…</button>
            <button type="button" className="btn-secondary" onClick={() => void exportAs('csv')}><FileDown className="w-4 h-4" aria-hidden="true" />Save as spreadsheet (CSV)…</button>
            {/* Everyone's dashboard and the saved reports are setup, which Everyday mode hides */}
            {!everydayMode && (
              <button type="button" className="btn-secondary" onClick={() => void togglePin()}>
                {pinned ? <><PinOff className="w-4 h-4" aria-hidden="true" />Take off the dashboard</> : <><Pin className="w-4 h-4" aria-hidden="true" />Show on dashboard</>}
              </button>
            )}
            {initial && !everydayMode && <button type="button" className="btn-danger" onClick={() => void remove()}><Trash2 className="w-4 h-4" />Delete</button>}
          </div>
        </div>
        <h3 id="report-preview" className="text-base font-semibold text-slate-800 dark:text-slate-100">
          Preview{result ? ` · ${result.matched.toLocaleString('en-US')} matched` : ''}
          {sorting && <span role="status"> · Sorting…</span>}
        </h3>
        {config.about && <p className="text-base text-slate-700 dark:text-slate-200">{config.about}</p>}
        {fields.length > 0 && (
          <p className="text-sm text-slate-500 dark:text-slate-400" aria-live="polite">
            {explainReport(config, fields, { one: f(SOURCE_LABELS_ONE[config.source]), many: words(config.source) },
              reportListNames([gridId, ...otherLists].map(id => grids.find(g => g.id === id)?.name ?? '')), result?.matched ?? null, yearStart)}
          </p>
        )}
        {fieldsFailed ? <div role="alert" className="text-base text-red-700 dark:text-red-300">
          We couldn't load the columns for this report. <SecondaryButton onClick={() => setFieldRetry(n => n + 1)}>Try again</SecondaryButton>
        </div> : error ? <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>
          : displayed ? (
            <div className="space-y-4" aria-busy={sorting || undefined}>
              {chartableReport(config, displayed) && (
                <div className={`rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2${sorting ? ' invisible' : ''}`}>
                  {chartValues(displayed).length > 1 && (
                    <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                      Bars show
                      <select className="input w-auto" value={chartValues(displayed).some(c => c.key === chartValue) ? chartValue : chartValues(displayed)[0]!.key} onChange={e => setChartValue(e.target.value)}>
                        {chartValues(displayed).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                      </select>
                    </label>
                  )}
                  <ReportChart result={displayed} valueKey={chartValue} />
                </div>
              )}
              <ReportTable result={displayed} sorting={sorting} sort={config.sort} onSort={onSort} caption={name || suggested || 'Report preview'} />
            </div>
          )
          : <p className="text-base text-slate-500 dark:text-slate-400">Working…</p>}
      </section>

    </div>
  )
}
