/**
 * Guided blank start (W01 §5.2): six short questions that set up a first
 * list from nothing. Continuing without answering keeps what's on screen,
 * so clicking straight through still makes a usable list.
 *
 *   1. What's it called?   2. People, things or jobs?   3. The words
 *   4. Details to keep     5. Which dates repeat?      6. A few quick questions
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { ColumnType, RecordKind } from '../../../shared/types'
import { guessArticle } from '../../../shared/vocab'
import { NEUTRAL_WORDS, ownWordsProblem, wordsFromListName } from '../../../shared/listWords'
import { safeInvoke } from '../../utils/safeInvoke'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { DateRepeatPicker, dateRules, datesWithoutReminders, suggestRepeat, type DateAnswer } from './DateRepeatPicker'
import { currentSession } from '../../utils/workspaceSession'
import { PrimaryButton } from '../../components/ui/Button'
import { friendlyError } from '../../utils/friendlyError'
import { PipMascot, type PipMood } from '../../components/help/PipMascot'

type Step = 1 | 2 | 3 | 4 | 5 | 6

interface Suggestion { name: string; type: ColumnType; options?: string[]; checked: boolean }

const NAME_CHIPS = ['My clients', 'Customers', 'Students', 'Staff', 'Vehicles', 'Equipment', 'Jobs']

export const RECORD_KINDS: Array<{ kind: RecordKind; label: string; example: string }> = [
  { kind: 'person', label: 'People', example: 'Clients, students, customers, staff' },
  { kind: 'thing', label: 'Things', example: 'Vehicles, equipment, buildings, documents' },
  { kind: 'job', label: 'Jobs or tasks', example: 'Work orders, cases, projects, requests' },
]

/** The first column is always kept: it names each record */
export const SUGGESTIONS: Record<RecordKind, Suggestion[]> = {
  person: [
    { name: 'Name', type: 'text', checked: true },
    { name: 'Phone', type: 'phone', checked: true },
    { name: 'Email', type: 'email', checked: true },
    { name: 'Address', type: 'address', checked: false },
    { name: 'Date of birth', type: 'date', checked: false },
    { name: 'Status', type: 'dropdown', options: ['Active', 'Inactive'], checked: true },
    { name: 'Notes', type: 'notes', checked: false },
    { name: 'Start date', type: 'date', checked: false },
    { name: 'Due date', type: 'date', checked: false },
  ],
  thing: [
    { name: 'Name', type: 'text', checked: true },
    { name: 'ID or serial', type: 'text', checked: true },
    { name: 'Location', type: 'text', checked: true },
    { name: 'Status', type: 'dropdown', options: ['In use', 'In storage', 'Out of service'], checked: true },
    { name: 'Purchased', type: 'date', checked: false },
    { name: 'Warranty ends', type: 'date', checked: false },
    { name: 'Last service', type: 'date', checked: true },
    { name: 'Due date', type: 'date', checked: false },
  ],
  job: [
    { name: 'Title', type: 'text', checked: true },
    { name: 'Number', type: 'auto_number', checked: true },
    { name: 'Status', type: 'dropdown', options: ['New', 'In progress', 'Waiting', 'Done'], checked: true },
    { name: 'Due date', type: 'date', checked: true },
    { name: 'Assigned to', type: 'text', checked: false },
    { name: 'Amount', type: 'currency', checked: false },
  ],
}

/** With no list name to go on, the kind chosen one step earlier says more than "record" (UX-A-19) */
const KIND_WORDS: Record<RecordKind, { one: string; many: string }> = {
  person: { one: 'person', many: 'people' },
  thing: { one: 'item', many: 'items' },
  job: { one: 'job', many: 'jobs' },
}

const OWN_TYPES: Array<{ type: ColumnType; label: string }> = [
  { type: 'text', label: 'Text' }, { type: 'date', label: 'Date' }, { type: 'number', label: 'Number' },
  { type: 'phone', label: 'Phone' }, { type: 'email', label: 'Email' }, { type: 'checkbox', label: 'Checkbox' },
  { type: 'currency', label: 'Money' }, { type: 'dropdown', label: 'Pick from a list' },
]

const h2 = 'text-2xl font-bold text-slate-900 dark:text-slate-100'
const lead = 'text-base text-slate-600 dark:text-slate-300'
const field = 'w-full min-h-[44px] px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 text-base focus:outline-hidden focus:ring-3 focus:ring-blue-500'
const box = 'w-5 h-5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-3 focus:ring-blue-500 flex-shrink-0'

export interface GuidedProgress { gridId: number; name: string; kind: RecordKind; one: string; many: string }

interface Props {
  onBack: () => void
  /** Called once everything is saved; setup then shows its last screen */
  onFinished: () => Promise<void>
  /** Carry on after an interruption: the list already exists */
  resume?: GuidedProgress
  /** The list was made (setup saves its place) */
  onProgress?: (p: GuidedProgress) => void
}

export function GuidedBlankStart({ onBack, onFinished, resume, onProgress }: Props): React.ReactElement {
  const [step, setStep] = useState<Step>(resume ? 6 : 1)
  const [name, setName] = useState(resume?.name ?? '')
  const [kind, setKind] = useState<RecordKind>(resume?.kind ?? 'person')
  const [words, setWords] = useState({ one: resume?.one ?? '', many: resume?.many ?? '' })
  // Typed words stay; guessed ones follow a renamed list
  const [wordsTyped, setWordsTyped] = useState(!!resume)
  const [picks, setPicks] = useState<Suggestion[]>(SUGGESTIONS[resume?.kind ?? 'person'])
  const [own, setOwn] = useState<Array<{ name: string; type: ColumnType }>>([])
  const [gridId, setGridId] = useState<number | null>(resume?.gridId ?? null)
  const [dateCols, setDateCols] = useState<Array<{ id: number; name: string }>>([])
  const [dates, setDates] = useState<Record<number, DateAnswer>>({})
  const [answers, setAnswers] = useState({ checklists: true, tasks: true, timeTracking: false, mileage: false })
  const [busy, setBusy] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const [checking, setChecking] = useState(!!resume)
  const [retry, setRetry] = useState(0)
  const [invalidColumn, setInvalidColumn] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const updateWorkspace = useWorkspaceStore(s => s.update)

  const listName = name.trim() || 'My list'
  // No name typed, or a name that says nothing about its rows ("My caseload"): the kind's words
  const fromName = wordsFromListName(name)
  const guessed = name.trim() && fromName.one !== NEUTRAL_WORDS.one ? fromName : KIND_WORDS[kind]
  const one = words.one.trim() || guessed.one
  const many = words.many.trim() || guessed.many

  const columns = useMemo(() => {
    const chosen = picks.filter((p, i) => i === 0 || p.checked)
    const extra = own.filter(o => o.name.trim()).map(o => ({ name: o.name.trim(), type: o.type, checked: true }))
    return [...chosen, ...extra]
  }, [picks, own])

  const go = (s: Step) => { setError(null); setInvalidColumn(null); setStep(s) }

  // A removed Continue button can leave the keyboard on the page body.
  // Start each new question at its heading so the next Tab reaches its first answer.
  useEffect(() => {
    if (!checking && step !== 1) heading.current?.focus()
  }, [checking, step])

  // The questions can't be skipped when a saved list takes a while to open.
  useEffect(() => {
    if (!resume) return
    let live = true
    void safeInvoke(IPC.GRID_GET, resume.gridId).then(r => {
      if (!live) return
      if (!r.ok) { setError("We couldn't check the dates on your list."); return }
      const found = datesWithoutReminders([...r.data.columns, ...r.data.hiddenColumns])
      setDateCols(found)
      setDates(Object.fromEntries(found.map(c => [c.id, suggestRepeat(c.name)])))
      setStep(found.length ? 5 : 6)
      setChecking(false)
    })
    return () => { live = false }
  }, [resume, retry])

  if (checking) {
    return <div className="p-8 space-y-4">
      {error ? <>
        <p role="alert" className={lead}>{error}</p>
        <PrimaryButton onClick={() => { setError(null); setRetry(n => n + 1) }}>Try again</PrimaryButton>
      </> : <p role="status" className={lead}>Checking your list…</p>}
    </div>
  }

  function chooseKind(k: RecordKind) {
    setKind(k)
    setPicks(SUGGESTIONS[k])
  }

  function toWords() {
    if (!wordsTyped) setWords(guessed)
    go(3)
  }

  async function createList(nameOnly = false) {
    const cols: Suggestion[] = nameOnly ? [picks[0]!] : columns
    if (!nameOnly) {
      const seen = new Set(picks.filter(p => p.checked).map(p => p.name.toLowerCase()))
      for (const [i, column] of own.entries()) {
        const key = column.name.trim().toLowerCase()
        if (!key) continue
        if (seen.has(key)) {
          setError(`“${column.name.trim()}” is already a column. Give this one a different name or remove it.`)
          setInvalidColumn(i)
          document.getElementById(`guided-own-${i}`)?.focus()
          return
        }
        seen.add(key)
      }
    }
    const current = currentSession()
    setBusy(true)
    setError(null)
    try {
      const res = await safeInvoke(IPC.ONBOARDING_SETUP_GRID, {
        gridName: listName,
        columns: cols.map((c, i) => ({
          name: c.name, type: c.type, isNameCol: i === 0,
          ...(c.type === 'dropdown' ? { config: JSON.stringify({ options: c.options ?? ['Yes', 'No'] }) } : {}),
        })),
      })
      if (!current()) return
      if (!res.ok) { setError("We couldn't create the list — try again"); return }
      const newId = res.data.gridId
      setGridId(newId)
      // Words are saved now, not at the end, so an interruption doesn't lose them
      const term = { one: one.slice(0, 40), many: many.slice(0, 40), article: guessArticle(one) }
      onProgress?.({ gridId: newId, name: listName, kind, one: term.one, many: term.many })
      const found = cols.filter(c => c.type === 'date').flatMap(c => {
        const id = res.data.colIdByName[c.name.toLowerCase()]
        return id ? [{ id, name: c.name }] : []
      })
      setDateCols(found)
      setDates(Object.fromEntries(found.map(c => [c.id, suggestRepeat(c.name)])))
      go(found.length > 0 ? 5 : 6)
      // Finish repeats these settings. Never offer Create again once the list exists.
      const saved = await safeInvoke(IPC.GRID_SETTINGS_UPDATE, newId, { record_kind: kind, vocab: { record: term } })
      if (!current()) return
      if (!saved.ok) { setError("Your list is ready. Pulse will try saving your words again when you finish."); return }
      await updateWorkspace({ vocab: { record: term } })
    } catch {
      setError("Your list is ready. Pulse will try saving your words again when you finish.")
    } finally { setBusy(false) }
  }

  async function finish() {
    if (gridId === null) return
    const current = currentSession()
    setBusy(true)
    setError(null)
    try {
      const term = { one: one.slice(0, 40), many: many.slice(0, 40), article: guessArticle(one) }
      // The list keeps its own words too, so a later list with other words doesn't change it
      const listRes = await safeInvoke(IPC.GRID_SETTINGS_UPDATE, gridId, { record_kind: kind, vocab: { record: term } })
      if (!current()) return
      if (!listRes.ok) { setError(friendlyError(listRes.error, "We couldn't save that — try again")); return }
      await updateWorkspace({ vocab: { record: term }, features: answers })
      if (!current()) return
      // Back from step six can still change a reminder to "No reminder".
      const rules = dateRules(dates)
      if (rules.length) {
        const res = await safeInvoke(IPC.ONBOARDING_DATE_RULES, gridId, rules)
        if (!current()) return
        if (!res.ok) { go(5); setError(friendlyError(res.error, "We couldn't save those dates — try again")); return }
      }
      await onFinished()
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : null, "We couldn't save that — try again"))
    } finally { setBusy(false) }
  }

  const nav = (opts: { back?: () => void; skip?: () => void; skipLabel?: string; next: () => void; nextLabel?: string; nextDisabled?: boolean }) => (
    <div className="flex flex-wrap items-center gap-3 pt-2">
      {opts.back && (
        <button type="button" disabled={busy} onClick={opts.back} className="hit-44 inline-flex items-center gap-2 text-base text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back
        </button>
      )}
      <span className="flex-1" />
      {opts.skip && <button type="button" className="btn-secondary" disabled={busy} onClick={opts.skip}>{opts.skipLabel ?? 'Skip'}</button>}
      <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={busy || opts.nextDisabled} onClick={opts.next}>
        {busy ? 'Working…' : opts.nextLabel ?? 'Continue'} {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
      </button>
    </div>
  )

  return (
    <fieldset disabled={busy} className="min-w-0 p-8 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400" aria-live="polite">Step {step} of 6</p>
        <PipMascot mood={'welcome' as PipMood} compact />
      </div>

      {step === 1 && (
        <>
          <h2 ref={heading} tabIndex={-1} className={h2}>What's your first list called?</h2>
          <div>
            <label htmlFor="guided-name" className="sr-only">List name</label>
            <input id="guided-name" className={field} value={name} maxLength={200} autoFocus placeholder="e.g. Customers" onChange={e => setName(e.target.value)} />
          </div>
          <p id="guided-name-chips" className={lead}>Pick one or type your own:</p>
          <div className="flex flex-wrap gap-2" aria-labelledby="guided-name-chips">
            {NAME_CHIPS.map(c => (
              <button key={c} type="button" onClick={() => setName(c)}
                className="hit-44 px-3 py-1.5 rounded-full border border-slate-300 dark:border-slate-600 text-base text-slate-700 dark:text-slate-200 hover:border-blue-500 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                {c}
              </button>
            ))}
          </div>
          {nav({ back: onBack, next: () => go(2) })}
        </>
      )}

      {step === 2 && (
        <>
          <h2 ref={heading} tabIndex={-1} className={h2}>What does it hold?</h2>
          <fieldset className="space-y-2">
            <legend className="sr-only">What does it hold?</legend>
            {RECORD_KINDS.map(k => (
              <label key={k.kind} className="flex items-start gap-3 p-4 rounded-lg border-2 border-slate-200 dark:border-slate-600 cursor-pointer has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50 dark:has-[:checked]:bg-blue-900/20" style={{ minHeight: 44 }}>
                <input type="radio" name="guided-kind" className="w-5 h-5 mt-0.5" checked={kind === k.kind} onChange={() => chooseKind(k.kind)} />
                <span>
                  <span className="block text-lg font-semibold text-slate-900 dark:text-slate-100">{k.label}</span>
                  <span className="block text-base text-slate-600 dark:text-slate-300">{k.example}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {nav({ back: () => go(1), next: toWords })}
        </>
      )}

      {step === 3 && (
        <>
          <h2 ref={heading} tabIndex={-1} className={h2}>What do you call one of them? And more than one?</h2>
          <p className={lead}>These words are used everywhere, like “Add {words.one.trim() ? guessArticle(one) : 'a'} {one}” and “3 {many} due this week”.</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="guided-one" className="block text-base font-semibold text-slate-700 dark:text-slate-200 mb-1">One</label>
              <input id="guided-one" className={field} maxLength={40} value={words.one} onChange={e => { setWordsTyped(true); setWords(w => ({ ...w, one: e.target.value })) }} />
            </div>
            <div>
              <label htmlFor="guided-many" className="block text-base font-semibold text-slate-700 dark:text-slate-200 mb-1">More than one</label>
              <input id="guided-many" className={field} maxLength={40} value={words.many} onChange={e => { setWordsTyped(true); setWords(w => ({ ...w, many: e.target.value })) }} />
            </div>
          </div>
          {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
          {nav({ back: () => go(2), next: () => { const problem = ownWordsProblem(one, many); if (problem) setError(problem); else go(4) } })}
        </>
      )}

      {step === 4 && (
        <>
          <h2 ref={heading} tabIndex={-1} className={h2}>Pick the details you want to keep</h2>
          <p className={lead}>Each detail gets its own column. For a deadline, tick Due date or add your own Date column. You can set a reminder next.</p>
          <ul className="space-y-1">
            {picks.map((p, i) => (
              <li key={p.name}>
                <label className="flex items-center gap-3 cursor-pointer select-none text-base text-slate-800 dark:text-slate-100" style={{ minHeight: 44 }}>
                  <input type="checkbox" className={box} checked={i === 0 || p.checked} disabled={i === 0}
                    onChange={e => {
                      setError(null)
                      setInvalidColumn(null)
                      setPicks(ps => ps.map((x, j) => (j === i ? { ...x, checked: e.target.checked } : x)))
                    }} />
                  {p.name}{i === 0 && <span className="text-sm text-slate-500 dark:text-slate-400">(always)</span>}
                </label>
              </li>
            ))}
          </ul>
          <div className="space-y-2">
            <p className="text-base font-semibold text-slate-700 dark:text-slate-200">Add your own</p>
            {own.map((o, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor={`guided-own-${i}`}>Column name</label>
                <input id={`guided-own-${i}`} autoFocus={i === own.length - 1}
                  aria-invalid={invalidColumn === i || undefined} aria-describedby={invalidColumn === i ? 'guided-columns-error' : undefined}
                  className="input flex-1 min-w-[12rem]" placeholder="Column name" maxLength={100} value={o.name}
                  onChange={e => { setInvalidColumn(null); setError(null); setOwn(list => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x))) }} />
                <label className="sr-only" htmlFor={`guided-own-type-${i}`}>Kind of column</label>
                <select id={`guided-own-type-${i}`} className="input w-auto" value={o.type}
                  onChange={e => setOwn(list => list.map((x, j) => (j === i ? { ...x, type: e.target.value as ColumnType } : x)))}>
                  {OWN_TYPES.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
                </select>
                <button type="button" aria-label={`Remove ${o.name || 'this column'}`} onClick={() => { setInvalidColumn(null); setError(null); setOwn(list => list.filter((_, j) => j !== i)) }}
                  className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            ))}
            {own.length < 20 && (
              <button type="button" className="btn-compact-secondary inline-flex items-center gap-2" onClick={() => setOwn(list => [...list, { name: '', type: 'text' }])}>
                <Plus className="w-4 h-4" aria-hidden="true" /> Add a column
              </button>
            )}
          </div>
          {error && <p id="guided-columns-error" role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
          {nav({
            back: () => go(3),
            skip: () => void createList(true), skipLabel: 'Just the name column',
            next: () => void createList(), nextLabel: 'Create list',
          })}
        </>
      )}

      {step === 5 && (
        <>
          <h2 ref={heading} tabIndex={-1} className={h2}>Do any of these dates repeat or need reminders?</h2>
          <p className={lead}>Dates with a reminder change color as they come due: green, then yellow, orange and red.</p>
          <DateRepeatPicker columns={dateCols} value={dates} onChange={setDates} />
          {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
          {/* No Back: the list exists now. Said plainly so the missing button isn't a trap (UX-A-20) */}
          <p className="text-base text-slate-500 dark:text-slate-400">Your list is made. You can add or change columns from the list itself later.</p>
          {nav({ next: () => go(6) })}
        </>
      )}

      {step === 6 && (
        <>
          <h2 ref={heading} tabIndex={-1} className={h2}>A few quick questions</h2>
          <p className={lead}>This turns on only what you'll use. You can change it later in Settings → Words & features.</p>
          {([
            ['checklists', `Do you follow step-by-step checklists for each ${one}?`],
            ['tasks', 'Do you keep a to-do list of your own?'],
            ['timeTracking', 'Do you track the time you spend?'],
            ['mileage', 'Do you claim mileage?'],
          ] as const).map(([key, label]) => (
            <label key={key} className="flex items-center gap-3 cursor-pointer select-none text-base text-slate-800 dark:text-slate-100" style={{ minHeight: 44 }}>
              <input type="checkbox" className={box} checked={answers[key]} onChange={e => setAnswers(a => ({ ...a, [key]: e.target.checked }))} />
              {label}
            </label>
          ))}
          {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
          {nav({ back: dateCols.length > 0 ? () => go(5) : undefined, next: () => void finish(), nextLabel: 'Finish' })}
        </>
      )}
    </fieldset>
  )
}
