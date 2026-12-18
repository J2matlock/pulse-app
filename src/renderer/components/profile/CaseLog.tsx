import toast from 'react-hot-toast'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { MessageSquare, Search, Plus, X, ArrowUpDown, Pencil, Check } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { CaseLogEntry as CaseLogEntryType, Snippet } from '../../../shared/types'
import { guessArticle } from '../../../shared/vocab'
import { useActivityTypes } from '../../hooks/useActivityTypes'
import { useMeasures } from '../../hooks/useMeasures'
import { MeasureInput } from './MeasureInput'
import type { NoteMeasureValues } from './CaseLogEntry'
import { useGridStore } from '../../stores/gridStore'
import { pulseEvents } from '../../events'
import { composeNote, parseCustomFormats, type NoteFormat } from '../../../shared/noteFormats'
import { NoteFormatsDialog } from './NoteFormatsDialog'
import { useNoteTracking } from '../../hooks/useNoteTracking'
import { CaseLogEntry } from './CaseLogEntry'
import { expandVariables, detectTrigger } from '../../utils/snippetExpander'
import { SnippetMenu, caretRectInTextarea, handleSnippetMenuKey, menuFor, snippetStatusText, type CaretRect, type SnippetMenuState } from './SnippetMenu'
import { useSettingsStore } from '../../stores/settingsStore'
import { useUndoStore } from '../../stores/undoStore'
import { safeInvoke, mustInvoke } from '../../utils/safeInvoke'
import { isMod, modHelp } from '../../utils/keys'
import { useVocab } from '../../hooks/useVocab'
import { featureNow, useFeature } from '../../hooks/useFeature'
import type { FeatureKey } from '../../../shared/features'
import { suggestFeature, suggestionMessage } from '../../../shared/featureSuggestions'
import { FeatureOffer } from '../shared/FeatureOffer'
import { MenuButton } from '../ui/RowMenu'
import { NoteFiles } from './NoteFiles'
import type { Attachment } from '../../../shared/attachments'
import { currentSession } from '../../utils/workspaceSession'
import { discardNoteDraft, flushNoteDrafts, getNoteDraft, loadNoteDraft, setNoteDraft, type NoteDraft } from '../../utils/noteDrafts'
import type { NoteDateUpdate, NoteDateRevert } from '../../../shared/types'
import { localDateString, parseDbTimestamp, ymdLocalDate } from '../../../shared/dates'
import { friendlyError } from '../../utils/friendlyError'
import { daysOverdueLabel } from '../../../shared/deadlineTiles'
import type { NoteSuggestion } from '../../utils/suggestedNote'
import type { IPCResult } from '../../../shared/types'
import type { CaseLogCounts } from '../../../shared/ipc-contract'
import { EmptyState } from '../shared/EmptyState'
import { LOG_FILTER_CHANGES, LOG_FILTER_CHECKLIST } from '../../../shared/checklistLog'
import { ROW_FLASH_MS } from '../../utils/reducedMotion'
import { DateField, DATE_FIELD_TEXT } from '../ui/DateField'

/** How long "Case note saved" stays beside Add */
const SAVED_MESSAGE_MS = 5000

/** What the notes filter hides, from a CASE_LOG_COUNTS answer (none when it failed) */
function hiddenFrom(res: IPCResult<CaseLogCounts | null>): { changes: number; checklist: number; voided: number } {
  return { changes: (res.ok && res.data?.changes) || 0, checklist: (res.ok && res.data?.checklist) || 0, voided: (res.ok && res.data?.voided) || 0 }
}

/** "3 changes are hidden", "1 checklist item is hidden", "2 changes and 1 checklist item are hidden" */
function hiddenLine(changes: number, checklist: number): string {
  const other = Math.max(changes - checklist, 0)
  const parts = [
    ...(other > 0 ? [`${other} ${other === 1 ? 'change' : 'changes'}`] : []),
    ...(checklist > 0 ? [`${checklist} checklist ${checklist === 1 ? 'item' : 'items'}`] : []),
  ]
  return `${parts.join(' and ')} ${changes === 1 ? 'is' : 'are'} hidden`
}

/** Show dates the main process changed (notes that update deadline columns) without a reload. */
function applyDatesLocally(rowId: number, values: Array<[columnId: number, value: string | null]>): void {
  if (values.length === 0) return
  const { rows } = useGridStore.getState()
  const patch = Object.fromEntries(values.map(([id, v]) => [`col_${id}`, v]))
  useGridStore.setState({ rows: rows.map(r => r.row_id === rowId ? { ...r, ...patch } : r) })
  pulseEvents.emit('deadline:changed')
}

/** When a note happened (older entries without occurred_at happened when written) */
export function happenedAt(e: CaseLogEntryType): string {
  return e.occurred_at ?? e.created_at
}

/** Newest first by when it happened, then by when it was written */
function byHappened(a: CaseLogEntryType, b: CaseLogEntryType): number {
  return happenedAt(b).localeCompare(happenedAt(a)) || b.created_at.localeCompare(a.created_at) || b.id - a.id
}

/** "Oct 31" for a YYYY-MM-DD day */
function shortDay(day: string): string {
  return ymdLocalDate(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** "Last Visit to Oct 31" for the toast after dates follow a note */
function datesText(updates: NoteDateUpdate[]): string {
  const day = updates[0]!.new_value
  return `${updates.map(u => u.column_name).join(', ')} to ${day === localDateString() ? 'today' : shortDay(day)}`
}

/** "Also set Last Visit back to Sep 2" after a note is voided or deleted (audit 1.23) */
function revertedText(reverted: NoteDateRevert[]): string {
  return `Also set ${reverted.map(r => `${r.column_name} back to ${r.new_value ? shortDay(r.new_value.slice(0, 10)) : 'blank'}`).join(', ')}`
}

/** Dates main put back or moved again, shown without a reload */
function showDateChanges(rowId: number, data: { reverted_dates?: NoteDateRevert[]; updated_dates?: NoteDateUpdate[] }): void {
  const reverted = data?.reverted_dates ?? []
  const updated = data?.updated_dates ?? []
  if (reverted.length) applyDatesLocally(rowId, reverted.map(r => [r.column_id, r.new_value]))
  if (updated.length) applyDatesLocally(rowId, updated.map(u => [u.column_id, u.new_value]))
  if (reverted.length) toast.success(revertedText(reverted), { id: 'note-dates' })
}

// Each removal checks the write time in main. A note deleted on one Undo may
// have passed its delete window by the next, so remember the latest result.
function noteReplay(entry: CaseLogEntryType) {
  let voided = false
  const current = currentSession()
  return {
    async remove() {
      const res = await mustInvoke(IPC.CASE_LOG_DELETE, entry.id, true)
      voided = res.data.voided === true
      if (current()) showDateChanges(entry.row_id, res.data)
    },
    async restore() {
      const res = voided
        ? await mustInvoke(IPC.CASE_LOG_UNVOID, entry.id, { undoOnly: true })
        : await mustInvoke(IPC.CASE_LOG_RESTORE, entry)
      if (current()) showDateChanges(entry.row_id, res.data)
    },
  }
}

interface Props {
  rowId: number
  clientName?: string
  /** Pre-loaded snippets from parent (avoids duplicate fetch when ScratchPad also needs them) */
  snippets?: Snippet[]
  /** Set to a function that opens the note box and puts the cursor in it ("+ Note") */
  focusRef?: React.MutableRefObject<(() => void) | null>
  /** Shown between the note box and the list of past notes (the record page puts deadlines and details there) */
  between?: React.ReactNode
  /** A late contact-like deadline: open the box with this kind picked, and say why (Q2) */
  suggestion?: NoteSuggestion | null
}

/** Type chips shown before the rest go into "More…" */
const VISIBLE_TYPES = 6

const NO_SNIPPETS: Snippet[] = []

const NO_FILES: Attachment[] = []

export function CaseLog({ rowId, clientName, snippets: externalSnippets, focusRef, between, suggestion }: Props) {
  const [offer, setOffer] = useState<FeatureKey | null>(null)
  const snippetsOn = useFeature('snippets')
  const { t, f } = useVocab()
  // {today} and {now} follow Settings → Date format and Clock (A21a-09)
  const snippetFormats = { dateFormat: useSettingsStore(s => s.dateFormat), clockFormat: useSettingsStore(s => s.clockFormat) }
  const [entries, setEntries] = useState<CaseLogEntryType[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const PAGE_SIZE = 50
  const [search, setSearch] = useState('')
  const [oldestFirst, setOldestFirst] = useState(false)
  const activity = useActivityTypes()
  // Files on notes (W09)
  const filesOn = useFeature('attachments')
  const [noteFiles, setNoteFiles] = useState<Attachment[]>([])
  useEffect(() => {
    if (!filesOn) return
    const load = () => void safeInvoke(IPC.ATTACHMENT_LIST, rowId).then(r => { if (r.ok) setNoteFiles(r.data.filter(f => f.case_log_id !== null)) })
    load()
    return window.api.on(IPC.ATTACHMENTS_CHANGED, (changed: unknown) => { if (changed === null || changed === rowId) load() })
  }, [filesOn, rowId])
  const filesByNote = useMemo(() => {
    const m = new Map<number, Attachment[]>()
    for (const f of noteFiles) m.set(f.case_log_id!, [...(m.get(f.case_log_id!) ?? []), f])
    return m
  }, [noteFiles])
  const [newType, setNewType] = useState<string>('note')
  // A remembered or chosen type that was archived since falls back to the first one
  const chosenType = activity.active.some(t => t.key === newType) ? newType : activity.active[0]?.key ?? 'note'
  // The chosen type always shows as a chip, even when it lives under "More…"
  const firstFew = activity.active.slice(0, VISIBLE_TYPES)
  const visibleTypes = firstFew.some(t => t.key === chosenType)
    ? firstFew
    : [...firstFew, ...activity.active.filter(t => t.key === chosenType)]
  const moreTypes = activity.active.filter(t => !visibleTypes.includes(t))

  // A suggested kind (below) wins over the remembered one, whichever arrives first
  const suggestedTypeRef = useRef<string | null>(null)
  // Start with the type used last time
  useEffect(() => {
    void safeInvoke(IPC.SETTINGS_GET, 'note_type_last').then(r => {
      if (r.ok && typeof r.data === 'string' && r.data && !suggestedTypeRef.current) setNewType(r.data)
    })
  }, [])

  function pickType(key: string) {
    setNewType(key)
    void safeInvoke(IPC.SETTINGS_UPDATE, 'note_type_last', key)
  }
  // An unsaved draft for this record comes back when the record opens again (1.2)
  const [draft0] = useState(() => getNoteDraft(rowId))
  const [newContent, setNewContent] = useState(draft0?.content ?? '')
  const [newFollowUp, setNewFollowUp] = useState(draft0?.followUp ?? '')
  // The day it happened; empty means today
  const [newDay, setNewDay] = useState(draft0?.day ?? '')
  // A half-typed When or follow-up date keeps the note from saving, rather than dropping the date (R1/R2)
  const [halfTyped, setHalfTyped] = useState<{ day: boolean; followUp: boolean }>({ day: false, followUp: false })
  const [showFollowUp, setShowFollowUp] = useState(!!draft0?.followUp)
  const [adding, setAdding] = useState(false)
  // After a save: "Case note saved", and the new entry lit up for a moment
  const [savedMessage, setSavedMessage] = useState('')
  const [flashId, setFlashId] = useState<number | null>(null)
  const kindChipsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (flashId === null) return
    document.querySelector(`[data-note-id="${flashId}"]`)?.scrollIntoView?.({ block: 'nearest' })
    const id = setTimeout(() => setFlashId(null), ROW_FLASH_MS)
    return () => clearTimeout(id)
  }, [flashId])
  useEffect(() => {
    if (!savedMessage) return
    const id = setTimeout(() => setSavedMessage(''), SAVED_MESSAGE_MS)
    return () => clearTimeout(id)
  }, [savedMessage])
  const tracking = useNoteTracking()
  const [newMinutes, setNewMinutes] = useState(draft0?.minutes ?? '')
  const [newMiles, setNewMiles] = useState(draft0?.miles ?? '')
  const measures = useMeasures()
  const [newExtra, setNewExtra] = useState<Record<string, string>>(draft0?.extra ?? {})
  // Structured formats (DAP, SOAP…): one box per section, saved as one note
  const [customFormats, setCustomFormats] = useState<NoteFormat[]>([])
  // Free text each time (C-06): a DAP picked once for one note shouldn't turn every
  // record's box into three empty sections; an unsaved draft keeps its own format
  const [formatId, setFormatId] = useState(draft0?.format ?? '')
  const [fieldValues, setFieldValues] = useState<string[]>(draft0?.fieldValues ?? [])
  // When and Format live under "More options", open when a draft uses them (C-12)
  const [moreOpen, setMoreOpen] = useState(!!(draft0?.day || draft0?.format))
  // The note box starts as one line, "Add a note…", and opens when used (3.4)
  const [composerOpen, setComposerOpen] = useState(!!draft0)
  const openComposer = useCallback(() => {
    setComposerOpen(true)
    setTimeout(() => contentRef.current?.focus(), 0)
  }, [])
  // A late contact-like deadline opens the box with its kind picked (Q2): once per record, never
  // over a draft, and without moving focus (the page shouldn't jump on load). The kind isn't saved
  // as the remembered one: it's a guess, not a choice. A chip picked by hand works as always.
  const suggestionFor = useRef<number | null>(null)
  const [suggestionShown, setSuggestionShown] = useState(false)
  useEffect(() => {
    if (!suggestion || suggestionFor.current === rowId) return
    suggestionFor.current = rowId
    if (draft0) return
    setComposerOpen(true)
    if (suggestion.typeKey) { suggestedTypeRef.current = suggestion.typeKey; setNewType(suggestion.typeKey) }
    setSuggestionShown(true)
  }, [suggestion, rowId, draft0])
  useEffect(() => {
    if (!focusRef) return
    focusRef.current = openComposer
    return () => { focusRef.current = null }
  }, [focusRef, openComposer])
  useEffect(() => {
    setNoteDraft(rowId, { content: newContent, fieldValues, followUp: newFollowUp, minutes: newMinutes, miles: newMiles, extra: newExtra, day: newDay, format: formatId })
  }, [rowId, newContent, fieldValues, newFollowUp, newMinutes, newMiles, newExtra, newDay, formatId])
  // Not in memory (after a lock, a quit or a crash): the stored draft comes back when it
  // arrives, unless typing has started (loadNoteDraft answers nothing then)
  useEffect(() => {
    if (draft0) return
    let live = true
    const restore = (d: NoteDraft) => {
      setNewContent(d.content)
      setFieldValues(d.fieldValues)
      setNewFollowUp(d.followUp)
      setShowFollowUp(!!d.followUp)
      setNewMinutes(d.minutes)
      setNewMiles(d.miles)
      setNewExtra(d.extra)
      setNewDay(d.day ?? '')
      setFormatId(d.format ?? '')
      if (d.day || d.format) setMoreOpen(true)
      setComposerOpen(true)
    }
    void loadNoteDraft(rowId).then(d => { if (live && d) restore(d) })
    return () => { live = false }
  }, [rowId, draft0])
  const [editingFormats, setEditingFormats] = useState(false)
  const allFormats = customFormats
  const format = allFormats.find(f => f.id === formatId)
  // A workspace can remove a format (or a heading) while this draft is in
  // storage. Keep any extra answers visible and editable in the text box.
  const [keepTextBox, setKeepTextBox] = useState(false)
  const extraAnswers = fieldValues.slice(format?.fields.length ?? 0).filter(v => v.trim())
  const freeText = [newContent, ...extraAnswers].filter(Boolean).join('\n\n')
  const composedContent = [freeText.trim(), format && composeNote(format, fieldValues)].filter(Boolean).join('\n\n')
  const [internalSnippets, setInternalSnippets] = useState<Snippet[]>([])
  // With snippets switched off the "/" menu finds nothing to offer
  const snippets = snippetsOn ? (externalSnippets ?? internalSnippets) : NO_SNIPPETS
  const [snippetMenu, setSnippetMenu] = useState<SnippetMenuState | null>(null)
  const [snippetCaret, setSnippetCaret] = useState<CaretRect | null>(null)
  // The first match is highlighted as the menu opens, so Enter inserts it (R2)
  const [selectedIndex, setSelectedIndex] = useState(0)
  // The "/" menu is a listbox the text box points at (audit A06-32)
  const snippetMenuId = useId()
  const contentRef = useRef<HTMLTextAreaElement>(null)
  const snippetMenuRef = useRef(snippetMenu)
  const selectedIndexRef = useRef(selectedIndex)
  useEffect(() => { snippetMenuRef.current = snippetMenu }, [snippetMenu])
  useEffect(() => { selectedIndexRef.current = selectedIndex }, [selectedIndex])
  // Back to the first match when the matches change
  useEffect(() => { setSelectedIndex(0) }, [snippetMenu?.items.length])

  useEffect(() => {
    void safeInvoke(IPC.SETTINGS_GET, 'note_formats')
      .then(formatsRes => { setCustomFormats(formatsRes.ok ? parseCustomFormats(formatsRes.data) : []) })
  }, [])

  function chooseFormat(id: string) {
    // Keep the old headings with their answers. They may mean something
    // entirely different from the headings in the newly chosen format.
    setNewContent(composedContent)
    setKeepTextBox(!!composedContent)
    setFormatId(id)
    setFieldValues([])
    setSnippetMenu(null)
  }

  // Search and sort run in the database so they cover every note, not just the
  // loaded page (1.31). The box is debounced so each keystroke isn't a query.
  const [query, setQuery] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setQuery(search.trim()), 250)
    return () => clearTimeout(id)
  }, [search])
  const [total, setTotal] = useState<number | null>(null)
  // One log (3.4): notes by default; changes the app recorded, one kind, or voided notes on request
  const [show, setShow] = useState<string>('notes')
  const [showVoided, setShowVoided] = useState(false)
  // "Column changes only" leaves out checklist ticks, which have their own choice; both are lines Pulse wrote
  const includeSystem = show === 'everything' || show === 'changes' || show === LOG_FILTER_CHECKLIST
  const kindFilter = show === 'changes' ? LOG_FILTER_CHANGES : show === 'notes' || show === 'everything' ? undefined : show
  // What the current filter hides: change entries (C-01) and voided notes (C-26), so the
  // page can say "3 changes are hidden" and offer "Show voided" only when there's one
  const [hidden, setHidden] = useState<{ changes: number; checklist: number; voided: number }>({ changes: 0, checklist: 0, voided: 0 })
  // Checklist lines get their own choice while Checklists is on, or while this record has some (older ticks stay findable)
  const checklistsOn = useFeature('checklists')
  const offerChecklist = checklistsOn || hidden.checklist > 0 || show === LOG_FILTER_CHECKLIST
  // One call answers the filter's count and what it hides (CASE_LOG_COUNTS)
  const refreshHidden = useCallback(async () => {
    setHidden(hiddenFrom(await safeInvoke(IPC.CASE_LOG_COUNTS, rowId)))
  }, [rowId])
  const load = useCallback(async () => {
    setLoading(true)
    const opts = { query, oldestFirst, ...(kindFilter ? { logType: kindFilter } : {}) }
    const [res, counts] = await Promise.all([
      safeInvoke(IPC.CASE_LOG_GET, rowId, includeSystem, showVoided, PAGE_SIZE + 1, 0, opts),
      safeInvoke(IPC.CASE_LOG_COUNTS, rowId, includeSystem, showVoided, opts),
    ])
    if (res.ok) {
      const data = res.data
      setHasMore(data.length > PAGE_SIZE)
      setEntries(data.slice(0, PAGE_SIZE))
    }
    setTotal(counts.ok && typeof counts.data?.total === 'number' ? counts.data.total : null)
    setHidden(hiddenFrom(counts))
    setLoading(false)
  }, [rowId, PAGE_SIZE, query, oldestFirst, includeSystem, showVoided, kindFilter])

  // One page at a time: a second click before the first page arrives would ask for the same page again (AUDIT-136)
  const loadingMoreRef = useRef(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    try {
      const res = await safeInvoke(IPC.CASE_LOG_GET, rowId, includeSystem, showVoided, PAGE_SIZE + 1, entries.length, { query, oldestFirst, ...(kindFilter ? { logType: kindFilter } : {}) })
      if (res.ok) {
        const data = res.data
        setHasMore(data.length > PAGE_SIZE)
        setEntries(prev => [...prev, ...data.slice(0, PAGE_SIZE)])
      }
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }, [rowId, entries.length, PAGE_SIZE, query, oldestFirst, includeSystem, showVoided, kindFilter])

  useEffect(() => { load() }, [load])

  // Re-fetch when system entries are written by main process (cell updates, checklist, etc.)
  useEffect(() => {
    return window.api.on(IPC.CASE_LOG_CHANGED, (changedRowId: unknown) => {
      if (changedRowId === rowId) load()
    })
  }, [rowId, load])

  useEffect(() => {
    if (externalSnippets) return // Skip fetch when parent provides snippets
    safeInvoke(IPC.SNIPPET_GET_ALL).then(res => {
      if (res.ok) setInternalSnippets(res.data)
    })
  }, [externalSnippets])

  // Which box the "/" menu is for: the note box, or one of a note format's headed fields
  const snippetTargetRef = useRef<'content' | number>('content')

  function changeText(value: string) {
    if (extraAnswers.length) setFieldValues(prev => prev.slice(0, format?.fields.length ?? 0))
    if (format) setKeepTextBox(true)
    setNewContent(value)
  }

  function handleContentInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value
    changeText(value)
    detectSnippet('content', e.target, value)
  }

  function handleFieldInput(i: number, e: React.ChangeEvent<HTMLTextAreaElement>) {
    const v = e.target.value
    setFieldAt(i, v)
    detectSnippet(i, e.target, v)
  }

  // Every heading before this one gets '' too: typing under a later heading first left gaps,
  // and the draft check read them as undefined and threw
  function setFieldAt(i: number, v: string) {
    setFieldValues(prev => Array.from({ length: Math.max(prev.length, i + 1) }, (_, k) => k === i ? v : (prev[k] ?? '')))
  }

  function detectSnippet(target: 'content' | number, el: HTMLTextAreaElement, value: string) {
    snippetTargetRef.current = target
    const cursor = el.selectionStart
    const before = value.slice(0, cursor)
    const match = detectTrigger(before)
    const menu = match ? menuFor(snippetsOn ? snippets : NO_SNIPPETS, match.query, snippetMenuRef.current) : null
    // With snippets switched off, "/" is just a slash
    setSnippetMenu(snippetsOn ? menu : null)
    if (menu) setSnippetCaret(caretRectInTextarea(el, cursor))
  }

  function handleTextareaKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (handleSnippetMenuKey(e, snippetMenuRef.current, selectedIndexRef.current, {
      select: setSelectedIndex, pick: applySnippet, close: () => setSnippetMenu(null),
    })) return
  }

  function applySnippet(snippet: Snippet) {
    const target = snippetTargetRef.current
    const el = target === 'content' ? contentRef.current : document.getElementById(`note-field-${rowId}-${target}`) as HTMLTextAreaElement | null
    if (!el) return
    const text = target === 'content' ? freeText : (fieldValues[target] ?? '')
    const cursor = el.selectionStart
    const before = text.slice(0, cursor)
    const after = text.slice(cursor)
    const match = detectTrigger(before)
    if (!match) return

    const expanded = expandVariables(snippet.expansion, clientName, snippetFormats)
    const newVal = before.slice(0, -match.trigger.length) + expanded + after
    if (target === 'content') changeText(newVal)
    else setFieldAt(target, newVal)
    setSnippetMenu(null)
    // restore cursor after expanded text
    const newCursor = before.length - match.trigger.length + expanded.length
    requestAnimationFrame(() => {
      el.setSelectionRange(newCursor, newCursor)
      el.focus()
    })
  }

  async function handleAdd({ byKeyboard = false }: { byKeyboard?: boolean } = {}) {
    if (!composedContent || adding) return
    if (halfTyped.day || (showFollowUp && halfTyped.followUp)) { toast.error(DATE_FIELD_TEXT.partial, { id: 'note-date-partial' }); return }
    setAdding(true)
    const current = currentSession()
    const sentDraft = getNoteDraft(rowId)
    // Send the last pending version before the transaction that consumes it.
    flushNoteDrafts()
    const res = await safeInvoke(
      IPC.CASE_LOG_CREATE,
      rowId,
      composedContent,
      chosenType,
      showFollowUp && newFollowUp ? newFollowUp : null,
      {
        minutes: tracking.trackTime && newMinutes.trim() ? Math.round(Number(newMinutes)) : null,
        miles: tracking.trackMileage && newMiles.trim() ? Number(newMiles) : null,
        extra: Object.fromEntries(measures.active.filter(d => newExtra[d.key]?.trim()).map(d => [d.key, Number(newExtra[d.key])])),
      },
      newDay && newDay !== localDateString() ? newDay : null,
      true
    )
    if (!current()) return
    if (res.ok) {
      const unchanged = getNoteDraft(rowId) === sentDraft
      if (unchanged) discardNoteDraft(rowId, true)
      // Time, miles or an appointment written into the text, while that feature is off: offer it
      setOffer(suggestFeature({ trigger: 'noteText', text: composedContent }, k => !featureNow(k)))
      const { updated_dates: updatedDates = [], ...created } = res.data
      setEntries(prev => [created, ...prev].sort(byHappened))
      // Unmistakable (R2, Candy #23): said, lit up in the list, and the place kept for the next one
      const savedWord = `${t('activity', { cap: true })} saved`
      setSavedMessage(savedWord)
      setFlashId(created.id)
      if (byKeyboard) toast.success(clientName ? `${savedWord} for ${clientName}` : savedWord, { id: 'note-saved', duration: 3000 })
      if (unchanged) requestAnimationFrame(() => kindChipsRef.current?.querySelector<HTMLElement>('button')?.focus())
      if (updatedDates.length > 0) {
        applyDatesLocally(rowId, updatedDates.map(u => [u.column_id, u.new_value]))
        toast.success(`Also updated ${datesText(updatedDates)}`, { id: 'note-dates' })
      }
      if (unchanged) {
        setNewDay('')
        setNewContent('')
        setKeepTextBox(false)
        setFieldValues([])
        setNewMinutes('')
        setNewMiles('')
        setNewExtra({})
        setNewFollowUp('')
        setShowFollowUp(false)
        setSnippetMenu(null)
      }
      const replay = noteReplay(created)
      useUndoStore.getState().push({
        id: crypto.randomUUID(),
        description: `Added ${t('activity')}`,
        timestamp: Date.now(),
        category: 'logged',
        icon: 'plus',
        undo: replay.remove,
        redo: replay.restore,
      }, { evenWhileUndoing: true })
    } else {
      // e.g. minutes or miles out of range; the note text is kept so nothing is lost
      toast.error(friendlyError(res.error))
    }
    setAdding(false)
  }

  async function handleSetMeasures(id: number, values: NoteMeasureValues) {
    const res = await safeInvoke(IPC.CASE_LOG_SET_MEASURES, id, values)
    if (!res.ok) { toast.error(friendlyError(res.error)); return }
    const { extra, ...builtIn } = values
    const kept = Object.entries(extra ?? {}).filter(([, v]) => v != null)
    setEntries(prev => prev.map(e => e.id === id
      ? { ...e, ...builtIn, ...(extra !== undefined ? { extra_measures: kept.length ? JSON.stringify(Object.fromEntries(kept)) : null } : {}) }
      : e))
  }

  /** Correct the day a note happened; the day before is kept in its edit history */
  async function handleSetDay(id: number, day: string) {
    const entry = entries.find(e => e.id === id)
    if (!entry) return
    const prevDay = localDateString(parseDbTimestamp(happenedAt(entry)))
    const setDay = async (to: string): Promise<boolean> => {
      const res = await safeInvoke(IPC.CASE_LOG_SET_OCCURRED, id, to)
      if (!res.ok) { toast.error(friendlyError(res.error)); return false }
      setEntries(prev => prev.map(e => e.id === id ? { ...e, occurred_at: res.data.occurred_at } : e).sort(byHappened))
      showDateChanges(rowId, res.data)
      if (res.data.updated_dates.length > 0) toast.success(`Also updated ${datesText(res.data.updated_dates)}`, { id: 'note-dates' })
      return true
    }
    if (!await setDay(day)) return
    useUndoStore.getState().push({
      id: crypto.randomUUID(),
      description: `Changed the day of ${t('activity', { article: true })}`,
      timestamp: Date.now(),
      category: 'logged',
      icon: 'edit',
      undo: async () => { await setDay(prevDay) },
      redo: async () => { await setDay(day) },
    })
  }

  async function handlePin(id: number, pinned: boolean) {
    const res = await safeInvoke(IPC.CASE_LOG_TOGGLE_PIN, id, pinned)
    if (!res.ok) { toast.error(`We couldn't ${pinned ? 'pin' : 'unpin'} that ${t('activity')} — try again`); return }
    setEntries(prev => prev.map(e => e.id === id ? { ...e, is_pinned: pinned ? 1 : 0 } : e))
    useUndoStore.getState().push({
      id: crypto.randomUUID(),
      description: `${pinned ? 'Pinned' : 'Unpinned'} ${t('activity')}`,
      timestamp: Date.now(),
      category: 'logged',
      icon: 'pin',
      undo: async () => {
        await mustInvoke(IPC.CASE_LOG_TOGGLE_PIN, id, !pinned)
      },
      redo: async () => {
        await mustInvoke(IPC.CASE_LOG_TOGGLE_PIN, id, pinned)
      },
    })
  }

  /** Returns false when the change wasn't saved, so the editor stays open with it. */
  async function handleEdit(id: number, content: string): Promise<boolean> {
    const entry = entries.find(e => e.id === id)
    const prevContent = entry?.content ?? ''
    const res = await safeInvoke(IPC.CASE_LOG_UPDATE, id, content)
    if (!res.ok) { toast.error(`We couldn't save your changes to that ${t('activity')} — try again`); return false }
    {
      const now = new Date().toISOString()
      setEntries(prev => prev.map(e => e.id === id ? { ...e, content, updated_at: now } : e))
      useUndoStore.getState().push({
        id: crypto.randomUUID(),
        description: `Edited ${t('activity')}`,
        timestamp: Date.now(),
        category: 'logged',
        icon: 'edit',
        undo: async () => {
          await mustInvoke(IPC.CASE_LOG_UPDATE, id, prevContent)
        },
        redo: async () => {
          await mustInvoke(IPC.CASE_LOG_UPDATE, id, content)
        },
      })
    }
    return true
  }

  async function handleDelete(id: number) {
    const entry = entries.find(e => e.id === id)
    const current = currentSession()
    const res = await safeInvoke(IPC.CASE_LOG_DELETE, id)
    if (!current()) return
    if (!res.ok) { toast.error(friendlyError(res.error)); return }
    setEntries(prev => prev.filter(e => e.id !== id))
    showDateChanges(rowId, res.data)
    if (entry) {
      const replay = noteReplay(entry)
      useUndoStore.getState().push({
        id: crypto.randomUUID(),
        description: `Deleted ${t('activity')}`,
        timestamp: Date.now(),
        category: 'logged',
        icon: 'trash',
        undo: replay.restore,
        redo: replay.remove,
      }, { evenWhileUndoing: true })
    }
  }

  async function handleVoid(id: number, reason: string) {
    const res = await safeInvoke(IPC.CASE_LOG_VOID, id, reason)
    if (!res.ok) { toast.error(`We couldn't void that ${t('activity')} — try again`); return }
    setEntries(prev => prev.filter(e => e.id !== id))
    showDateChanges(rowId, res.data)
    void refreshHidden()
    useUndoStore.getState().pushWithToast({
      id: crypto.randomUUID(),
      description: `Voided ${t('activity')}`,
      timestamp: Date.now(),
      category: 'logged',
      icon: 'trash',
      undo: async () => { const r = await mustInvoke(IPC.CASE_LOG_UNVOID, id); showDateChanges(rowId, r.data) },
      redo: async () => { const r = await mustInvoke(IPC.CASE_LOG_VOID, id, reason); showDateChanges(rowId, r.data) },
    })
  }

  async function handleRestore(id: number) {
    const entry = entries.find(e => e.id === id)
    const res = await safeInvoke(IPC.CASE_LOG_UNVOID, id, { logRestore: true })
    if (!res.ok) { toast.error(`We couldn't restore that ${t('activity')} — try again`); return }
    setEntries(prev => prev.map(e => e.id === id ? { ...e, voided_at: null, voided_reason: null } : e))
    // Counting again, it moves its dates again (Track B)
    showDateChanges(rowId, res.data)
    void refreshHidden()
    const reason = entry?.voided_reason ?? 'Voided'
    useUndoStore.getState().pushWithToast({
      id: crypto.randomUUID(),
      description: `Restored ${t('activity')}`,
      timestamp: Date.now(),
      category: 'logged',
      icon: 'undo',
      undo: async () => { const r = await mustInvoke(IPC.CASE_LOG_VOID, id, reason); showDateChanges(rowId, r.data) },
      redo: async () => { const r = await mustInvoke(IPC.CASE_LOG_UNVOID, id); showDateChanges(rowId, r.data) },
    })
  }

  async function handleCompleteFollowUp(id: number) {
    const res = await safeInvoke(IPC.CASE_LOG_COMPLETE_FOLLOWUP, id)
    if (!res.ok) { toast.error('We couldn\'t mark that follow-up done — try again'); return }
    setEntries(prev => prev.map(e => e.id === id ? { ...e, follow_up_completed: 1 } : e))
    {
      const { sysLogId } = res.data
      const sideEffects = sysLogId ? [{ type: 'void_case_log' as const, caseLogId: sysLogId }] : undefined
      useUndoStore.getState().push({
        id: crypto.randomUUID(),
        description: 'Completed follow-up',
        timestamp: Date.now(),
        category: 'logged',
        icon: 'check',
        sideEffects,
        undo: async () => {
          await mustInvoke(IPC.CASE_LOG_UNCOMPLETE_FOLLOWUP, id)
          // CASE_LOG_CHANGED push from main will trigger CaseLog to reload
        },
        redo: async () => {
          await mustInvoke(IPC.CASE_LOG_COMPLETE_FOLLOWUP, id)
        },
      })
    }
  }

  // Already searched and sorted by the database
  const filtered = entries
  const pinned = filtered.filter(e => e.is_pinned === 1)
  // Sorted by the database, by the day each happened (a visit written up later sits on its own day)
  const sortedUnpinned = filtered.filter(e => e.is_pinned !== 1)
  const shownTotal = total ?? entries.length

  return (
    <>
    {/* The note box comes first on the record page (3.4); past notes follow further down.
        With a header button to open it (focusRef), the box stays out of the way until then (C-34) */}
    <section aria-label={`New ${t('activity')}`} hidden={!composerOpen && !!focusRef}
      className="bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden wrap-anywhere">
      {!composerOpen && !focusRef && (
        <button type="button" onClick={openComposer}
          className="w-full text-left px-4 text-base text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          style={{ minHeight: 52 }}>
          <Plus className="inline w-4 h-4 mr-2" aria-hidden="true" />Add {t('activity', { article: true })}…
        </button>
      )}
      {/* Quick-add form. Ctrl+Enter saves from any box in it (Minutes, Miles, When…), as the hint says */}
      <div className={`px-4 py-3 space-y-2${composerOpen ? '' : ' hidden'}`} data-testid="note-composer"
        onKeyDownCapture={e => { if (e.key === 'Enter' && isMod(e)) { e.preventDefault(); e.stopPropagation(); void handleAdd({ byKeyboard: true }) } }}>
        {/* Why the box is open with this kind; gone once the deadline is met or another kind is picked */}
        {suggestionShown && suggestion && (suggestion.typeKey === null || chosenType === suggestion.typeKey) && (
          <p className="text-base text-slate-600 dark:text-slate-300" data-testid="note-suggestion">
            {suggestion.columnName} is {daysOverdueLabel(suggestion.daysLate)}{suggestion.typeKey ? `, so ${activity.label(suggestion.typeKey)} is picked` : ''}.
          </p>
        )}
        {/* Type selector: the first few as chips, the rest under "More…" */}
        <div ref={kindChipsRef} className="flex gap-1 flex-wrap" role="group" aria-label={`Kind of ${t('activity')}`}>
          {visibleTypes.map(type => (
            <button
              key={type.key}
              type="button"
              onClick={() => pickType(type.key)}
              aria-pressed={chosenType === type.key}
              className={`hit-44 flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-base transition-colors
                focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500
                ${chosenType === type.key
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600'
                }
              `}
            >
              {type.icon && <span aria-hidden>{type.icon}</span>}
              {type.label}
            </button>
          ))}
          {moreTypes.length > 0 && (
            <MenuButton label="More…" variant="pill" size="compact" chevron={false}
              items={moreTypes.map(type => ({ label: type.label, icon: type.icon ?? undefined, onSelect: () => pickType(type.key) }))} />
          )}
        </div>

        {/* Content textarea with snippet dropdown */}
        {(!format || freeText || keepTextBox) && <>
        {format && <label htmlFor={`note-text-${rowId}`} className="block text-base font-medium text-slate-700 dark:text-slate-200">Text before the headings</label>}
        <div className="relative">
          <textarea
            ref={contentRef}
            id={`note-text-${rowId}`}
            value={freeText}
            onChange={handleContentInput}
            onKeyDown={handleTextareaKeyDown}
            aria-controls={snippetTargetRef.current === 'content' && snippetMenu && snippetMenu.items.length > 0 ? snippetMenuId : undefined}
            aria-activedescendant={snippetTargetRef.current === 'content' && snippetMenu && snippetMenu.items.length > 0 ? `${snippetMenuId}-opt-${Math.min(selectedIndex, snippetMenu.items.length - 1)}` : undefined}
            placeholder={`Add ${guessArticle(activity.label(chosenType))} ${activity.label(chosenType).toLowerCase()} entry…`}
            rows={3}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-600
                       bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100
                       px-3 py-2 resize-none focus:outline-hidden focus:ring-3 focus:ring-blue-500"
            style={{ fontSize: 15 }}
          />

          <span role="status" className="sr-only">{snippetStatusText(snippetMenu)}</span>

          {/* Snippet autocomplete: on the popover layer under the caret, so the card can't clip it */}
          {snippetMenu && snippetTargetRef.current === 'content' && (
            <SnippetMenu id={snippetMenuId} menu={snippetMenu} selected={selectedIndex} caret={snippetCaret}
              onPick={applySnippet} onClose={() => setSnippetMenu(null)} />
          )}
        </div>
        {/* Static help, not in the placeholder, so it's still there once typing starts (C-12) */}
        {!format && <p className="text-base text-slate-500 dark:text-slate-400">{modHelp('Ctrl+Enter')} saves{snippetsOn ? ' · Type / to insert a snippet' : ''}</p>}
        </>}

        {format && (
          <div className="space-y-2">
            {format.fields.map((label, i) => (
              <div key={`${format.id}-${label}-${i}`}>
                <label htmlFor={`note-field-${rowId}-${i}`} className="block text-base font-medium text-slate-700 dark:text-slate-200">{label}</label>
                <textarea id={`note-field-${rowId}-${i}`} rows={2}
                  value={fieldValues[i] ?? ''}
                  onChange={e => handleFieldInput(i, e)}
                  onKeyDown={handleTextareaKeyDown}
                  aria-controls={snippetMenu && snippetMenu.items.length > 0 && snippetTargetRef.current === i ? snippetMenuId : undefined}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-3 py-2 resize-y focus:outline-hidden focus:ring-3 focus:ring-blue-500"
                  style={{ fontSize: 15 }} />
              </div>
            ))}
            <p className="text-base text-slate-500 dark:text-slate-400">Saved as one {t('activity')} with these headings; empty ones are left out. {modHelp('Ctrl+Enter')} saves{snippetsOn ? ' · Type / to insert a snippet' : ''}.</p>
            <span role="status" className="sr-only">{snippetStatusText(snippetMenu)}</span>
            {snippetMenu && snippetTargetRef.current !== 'content' && (
              <SnippetMenu id={snippetMenuId} menu={snippetMenu} selected={selectedIndex} caret={snippetCaret}
                onPick={applySnippet} onClose={() => setSnippetMenu(null)} />
            )}
          </div>
        )}

        {(tracking.trackTime || tracking.trackMileage || measures.active.length > 0) && (
          <div className="flex flex-wrap items-center gap-4">
            {tracking.trackTime && (
              <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200">Minutes
                <input type="number" min={0} max={1440} className="input w-24" value={newMinutes} onChange={e => setNewMinutes(e.target.value)} />
              </label>
            )}
            {tracking.trackMileage && (
              <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200">Miles
                <input type="number" min={0} max={2000} step="0.1" className="input w-24" value={newMiles} onChange={e => setNewMiles(e.target.value)} />
              </label>
            )}
            {measures.active.map(d => (
              <MeasureInput key={d.key} def={d} value={newExtra[d.key] ?? ''} onChange={v => setNewExtra(x => ({ ...x, [d.key]: v }))} />
            ))}
          </div>
        )}

        {/* When it happened and the format, out of the way until wanted (C-12) */}
        {moreOpen && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`note-day-${rowId}`} className="text-base text-slate-600 dark:text-slate-300">When</label>
            <DateField id={`note-day-${rowId}`} max={localDateString()} allowClear={false} className="w-auto"
              value={newDay || localDateString()}
              onChange={(value, partial) => { setHalfTyped(h => ({ ...h, day: partial })); if (!partial && value) setNewDay(value) }} />
            {newDay && newDay !== localDateString() && (
              <button type="button" onClick={() => setNewDay('')}
                className="hit-44 text-base text-blue-700 dark:text-blue-300 hover:underline rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                Today
              </button>
            )}
            {/* Format only when the workspace has one; the pencil edits them (C-33) */}
            {allFormats.length > 0 && (<>
              <span className="w-2" aria-hidden />
              <label htmlFor={`note-format-${rowId}`} className="text-base text-slate-600 dark:text-slate-300">Format</label>
              <select id={`note-format-${rowId}`} className="input w-auto max-w-full" value={formatId} onChange={e => chooseFormat(e.target.value)}>
                <option value="">Free text</option>
                {allFormats.map(f => <option key={f.id} value={f.id}>{f.name} — {f.fields.join(', ')}</option>)}
              </select>
              <button type="button" onClick={() => setEditingFormats(true)} aria-label="Edit formats" title="Add or change formats"
                className="hit-44 p-2 rounded-sm text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                <Pencil className="w-4 h-4" aria-hidden="true" />
              </button>
            </>)}
          </div>
        )}

        {/* Follow-up date, more options, Add */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFollowUp(p => !p)}
            className="hit-44 text-base text-slate-500 hover:text-slate-700 dark:hover:text-slate-300
                       focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm"
          >
            {showFollowUp ? <><X className="w-3.5 h-3.5 inline mr-1" />Remove follow-up</> : '+ Follow-up date'}
          </button>
          {showFollowUp && (
            <DateField aria-label="Follow-up date" className="w-auto"
              value={newFollowUp || null}
              onChange={(value, partial) => { setHalfTyped(h => ({ ...h, followUp: partial })); if (!partial) setNewFollowUp(value ?? '') }} />
          )}
          <button type="button" onClick={() => setMoreOpen(o => !o)} aria-expanded={moreOpen}
            className="hit-44 text-base text-slate-500 hover:text-slate-700 dark:hover:text-slate-300
                       focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm">
            {moreOpen ? 'Fewer options' : `More options (when${allFormats.length > 0 ? ', format' : ''})`}
          </button>
          <p role="status" className="flex-1 text-right text-base font-medium text-green-700 dark:text-green-400" data-testid="note-saved-status">
            {savedMessage && <><Check className="inline w-4 h-4 mr-1" aria-hidden="true" />{savedMessage}</>}
          </p>
          <button
            type="button"
            onClick={() => void handleAdd()}
            disabled={!composedContent || adding}
            title={`Add ${t('activity', { article: true })}`}
            className="hit-44 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-base
                       hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors
                       focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          >
            <Plus className="w-4 h-4" />
            Add
          </button>

        </div>
        {offer && (
          <div className="mt-2">
            <FeatureOffer feature={offer} onDone={() => setOffer(null)} message={f(suggestionMessage(offer, 'noteText'))} />
          </div>
        )}
      </div>

    </section>

    {between}

    {/* On the page, not in a card (Q8); the line under the heading row ends the section above */}
    <section>
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3 border-b border-slate-200 dark:border-slate-700">
        <MessageSquare className="w-5 h-5 text-slate-500 dark:text-slate-400 flex-shrink-0" aria-hidden="true" />
        <h2 className="text-xl font-semibold text-slate-800 dark:text-slate-100 flex-1">
          {t('activityLog', { cap: true })}
          {(shownTotal > 0 || query) && (
            <span className="ml-2 text-base font-normal text-slate-500 dark:text-slate-400">({query ? `${shownTotal} found` : shownTotal})</span>
          )}
        </h2>

        {/* Sort toggle */}
        <button
          onClick={() => setOldestFirst(p => !p)}
          title={oldestFirst ? 'Showing oldest first' : 'Showing newest first'}
          className="hit-44 flex items-center gap-1 px-2 py-1 rounded-sm text-base text-slate-500
                     hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors
                     focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
        >
          <ArrowUpDown className="w-3.5 h-3.5" />
          {oldestFirst ? 'Oldest first' : 'Newest first'}
        </button>
      </div>

      {/* What the log shows: a view, or one kind of note (C-23) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 border-b border-slate-100 dark:border-slate-700/50">
        <label className="flex min-w-0 items-center gap-2 text-base text-slate-700 dark:text-slate-200">
          Show:
          <select className="input w-auto min-w-0" value={show} onChange={e => setShow(e.target.value)} aria-label="What to show">
            <optgroup label="Show">
              <option value="notes">{t('activity', { many: true, cap: true })} only</option>
              {offerChecklist
                ? <option value="everything">{t('activity', { many: true, cap: true })}, column changes and checklist items</option>
                : <option value="everything">{t('activity', { many: true, cap: true })} and column changes</option>}
              <option value="changes">Column changes only</option>
              {offerChecklist && <option value={LOG_FILTER_CHECKLIST}>Checklist items only</option>}
            </optgroup>
            <optgroup label="Only one kind">
              {activity.all.map(k => <option key={k.key} value={k.key}>{k.label}{k.is_archived ? ' (archived)' : ''}</option>)}
            </optgroup>
          </select>
        </label>
        {/* Only when there is a voided note to show (C-26) */}
        {(hidden.voided > 0 || showVoided) && (
          <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
            <input type="checkbox" className="w-5 h-5" checked={showVoided} onChange={e => setShowVoided(e.target.checked)} />
            Show {hidden.voided} voided {t('activity', { many: hidden.voided !== 1 })}
          </label>
        )}
      </div>
      {/* Changes a column keeps a history of are findable even when the filter hides them (C-01) */}
      {show === 'notes' && hidden.changes > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 px-4 py-1 border-b border-slate-100 dark:border-slate-700/50 text-base text-slate-600 dark:text-slate-300" role="status">
          <span>{hiddenLine(hidden.changes, hidden.checklist)} —</span>
          <button type="button" onClick={() => setShow('everything')}
            className="hit-44 text-blue-700 dark:text-blue-300 hover:underline rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
            Show {hidden.changes === 1 ? 'it' : 'them'}
          </button>
        </div>
      )}

      {/* Search */}
      <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-700/50">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-slate-400 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={`Search ${t('activityLog')}…`}
            title={`Search ${t('activityLog')}`}
            aria-label={`Search ${t('activityLog')}`}
            className="w-full pl-8 pr-3 py-1.5 rounded-sm border border-slate-200 dark:border-slate-600
                       bg-slate-50 dark:bg-slate-900 text-base text-slate-900 dark:text-slate-100
                       focus:outline-hidden focus:ring-3 focus:ring-blue-500 focus:border-transparent"
          />
        </div>
      </div>

      {/* Entry list */}
      <div className="divide-y divide-slate-100 dark:divide-slate-700/50 max-h-[600px] overflow-y-auto">
        {loading && (
          <p className="text-base text-slate-500 dark:text-slate-400 text-center py-8">Loading…</p>
        )}

        {/* An empty log gets the designed empty state; a search or a filter that finds nothing gets words (Q8) */}
        {!loading && filtered.length === 0 && !search && (show === 'notes' || show === 'everything') ? (
          <EmptyState size="panel" icon={<MessageSquare />} title={`No ${t('activity', { many: true })} yet`}
            description={`What happened with this ${t('record')}, written down as you go.`}
            action={{ label: `Add ${t('activity', { article: true })}`, onClick: openComposer }} />
        ) : !loading && filtered.length === 0 && (
          <p className="text-base text-slate-600 dark:text-slate-300 text-center py-8">
            {search ? 'No entries match your search.'
              // "Changes only" or one note type: the record may have plenty of other entries
              : `Nothing of this kind yet. Choose "${t('activity', { many: true, cap: true })} only" under Show to see the rest.`}
          </p>
        )}

        {/* Pinned section */}
        {pinned.length > 0 && (
          <div>
            <div className="px-4 py-1.5 bg-amber-50 dark:bg-amber-900/10 border-b border-amber-100 dark:border-amber-800/30">
              <span className="text-sm font-medium text-amber-700 dark:text-amber-400">
                📌 Pinned ({pinned.length})
              </span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {pinned.map(entry => (
                <div key={entry.id} data-note-id={entry.id} className={`p-3${flashId === entry.id ? ' motion-flash' : ''}`}>
                  <CaseLogEntry
                    entry={entry}
                    onPin={handlePin}
                    onEdit={handleEdit}
                    onDelete={handleDelete}
                    onVoid={handleVoid}
                    onCompleteFollowUp={handleCompleteFollowUp}
                onRestore={handleRestore}
                    tracking={tracking}
                    onSetMeasures={handleSetMeasures}
                    onSetDay={handleSetDay}
                    recordName={clientName}
                  />
                  {filesOn && <NoteFiles rowId={rowId} noteId={entry.id} files={filesByNote.get(entry.id) ?? NO_FILES} canAttach={entry.log_type !== 'system' && !entry.voided_at} />}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Main entries */}
        <div className="divide-y divide-slate-100 dark:divide-slate-700/50">
          {sortedUnpinned.map(entry => (
            <div key={entry.id} data-note-id={entry.id} className={`p-3${flashId === entry.id ? ' motion-flash' : ''}`}>
              <CaseLogEntry
                entry={entry}
                onPin={handlePin}
                onEdit={handleEdit}
                onDelete={handleDelete}
                onVoid={handleVoid}
                onCompleteFollowUp={handleCompleteFollowUp}
                onRestore={handleRestore}
                tracking={tracking}
                onSetMeasures={handleSetMeasures}
                onSetDay={handleSetDay}
                recordName={clientName}
              />
              {filesOn && <NoteFiles rowId={rowId} noteId={entry.id} files={filesByNote.get(entry.id) ?? NO_FILES} canAttach={entry.log_type !== 'system' && !entry.voided_at} />}
            </div>
          ))}
        </div>
        {hasMore && (
          <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-700 flex flex-wrap items-center gap-3">
            {total != null && <span className="text-base text-slate-600 dark:text-slate-300">Showing {entries.length} of {total}</span>}
            <button
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="hit-44 text-base text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-60"
            >
              Load more entries…
            </button>
          </div>
        )}
      </div>
      {editingFormats && (
        <NoteFormatsDialog formats={customFormats} onClose={saved => {
          setEditingFormats(false)
          if (saved) {
            const updated = saved.find(f => f.id === formatId)
            if (format && JSON.stringify(format.fields) !== JSON.stringify(updated?.fields)) {
              chooseFormat(updated?.id ?? '')
            }
            setCustomFormats(saved)
          }
        }} />
      )}
    </section>
    </>
  )
}
