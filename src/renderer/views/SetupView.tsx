/**
 * SetupView — first-run setup (W01 §5, replaces the old onboarding wizard).
 *
 * Welcome → your name → how do you want to start?
 *   • open a template file (a .pulse setup someone made; Pulse ships none of its own),
 *   • bring in a spreadsheet (choose the file, then one summary: setup/SpreadsheetStart.tsx),
 *   • or start blank (a guided, step-by-step first list).
 * The template path adds the file's sample data by default (UX-A-17). Only
 * new workspaces see this; existing installs never do.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SecondPlacePanel } from '../components/settings/SecondPlacePanel'
import toast from 'react-hot-toast'
import { ArrowLeft, ArrowRight, CheckCircle2, FileSpreadsheet, FolderOpen, Pencil, User } from 'lucide-react'
import { IPC } from '../../shared/ipc-channels'
import { PRODUCT_NAME } from '../../shared/constants'
import type { SetupProgress } from '../../shared/ipc-contract'
import type { Column, RecordKind } from '../../shared/types'
import { guessArticle } from '../../shared/vocab'
import { ownWordsProblem } from '../../shared/listWords'

import { currentSession } from '../utils/workspaceSession'
import { safeInvoke } from '../utils/safeInvoke'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { SetupLibraryLink } from '../components/starters/SetupLibraryLink'
import { ApplyStarterDialog } from '../components/starters/ApplyStarterDialog'
import { pickTemplateFile, TEMPLATE_FILE_REFUSED, type OpenedTemplate } from '../components/starters/openTemplateFile'
import { DateRepeatPicker, dateRules, datesWithoutReminders, suggestRepeat, type DateAnswer } from './setup/DateRepeatPicker'
import { GuidedBlankStart } from './setup/GuidedBlankStart'
import { SpreadsheetStart } from './setup/SpreadsheetStart'
import { KINDS, ROW_CHOICES, guessRows, type RowsAnswer } from './setup/rowWords'
import { UpdateCheckChoice } from './setup/UpdateCheckChoice'
import { friendlyError } from '../utils/friendlyError'
import { useVocab } from '../hooks/useVocab'
import { usePlatform } from '../utils/platformText'
import { PrimaryButton, SecondaryButton } from '../components/ui/Button'
import { PulseMark } from '../components/ui/PulseMark'
import { PipMascot, type PipMood } from '../components/help/PipMascot'

type Step = 'welcome' | 'profile' | 'start' | 'sheet-name' | 'sheet-check' | 'sheet-saved' | 'sheet-import' | 'sheet-rows' | 'sheet-dates' | 'blank' | 'finishing' | 'done'

interface Props {
  /** Where to begin: the welcome screen (first run), or a starting point when shown again */
  start?: 'welcome' | 'start' | 'template-file' | 'sheet-name' | 'blank'
  /** Shown again from the app: a way back without choosing anything */
  onCancel?: () => void
  onComplete: () => void
}

// Moved to setup/rowWords.ts (shared with the spreadsheet start); tests import them from here
export { ROW_CHOICES, guessRows } from './setup/rowWords'

/** Where a template file opened or dropped during setup is taken at once; elsewhere it waits */
const TAKES_FILE: ReadonlySet<Step> = new Set<Step>(['welcome', 'start'])

function fileWaitingText(step: Step): string {
  return step === 'done'
    ? 'Your template file opens once you leave this screen.'
    : 'Your template file is ready. Finish setup and it opens next, or go Back to the start to use it now.'
}

/** Remember where setup is, so a lock or a closed window picks it up again */
function saveProgress(progress: SetupProgress | null): void {
  void safeInvoke(IPC.ONBOARDING_SAVE_PROGRESS, progress).catch(() => { /* resuming is a nicety */ })
}

const card = 'bg-white dark:bg-slate-800 rounded-2xl shadow-xl overflow-hidden'
const h2 = 'text-2xl font-bold text-slate-900 dark:text-slate-100'
const lead = 'text-base text-slate-600 dark:text-slate-300'
const field = 'w-full min-h-[44px] px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 text-base focus:outline-hidden focus:ring-3 focus:ring-blue-500'

function StartCard({ icon, title, description, onClick }: { icon: React.ReactNode; title: string; description: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="w-full text-left flex items-start gap-4 p-5 rounded-xl border-2 border-slate-200 dark:border-slate-600 hover:border-blue-500 dark:hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 transition-colors"
      style={{ minHeight: 44 }}>
      <span className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400">{icon}</span>
      <span className="flex-1">
        <span className="block text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</span>
        <span className="block text-base text-slate-600 dark:text-slate-300">{description}</span>
      </span>
      <ArrowRight className="w-5 h-5 mt-1 text-slate-500 dark:text-slate-400 flex-shrink-0" aria-hidden="true" />
    </button>
  )
}

function Back({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="hit-44 inline-flex items-center gap-2 text-base text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm">
      <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back
    </button>
  )
}

export default function SetupView({ start = 'welcome', onCancel, onComplete }: Props): React.ReactElement {
  // The list words a template file just brought (they reload when it's applied)
  const { t } = useVocab(null)
  const [step, setStep] = useState<Step>(start === 'template-file' ? 'start' : start)
  const [profile, setProfile] = useState({ name: '', title: '', org: '', phone: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Problems while adding a template file (e.g. sample data that couldn't load), shown on the done card
  const [templateWarnings, setTemplateWarnings] = useState<string[]>([])
  const [template, setTemplate] = useState<OpenedTemplate | null>(null)
  const [listName, setListName] = useState('')
  const [gridId, setGridId] = useState<number | null>(null)
  const [rows, setRows] = useState<RowsAnswer>({ choice: null, one: '', many: '', kind: 'person' })
  const [resumeBlank, setResumeBlank] = useState<{ gridId: number; name: string; kind: RecordKind; one: string; many: string } | null>(null)
  const [resumed, setResumed] = useState(false)
  const [savedRows, setSavedRows] = useState(0)
  const [sheetCheck, setSheetCheck] = useState(0)
  const [dateCols, setDateCols] = useState<Column[] | null>(null)
  const [dates, setDates] = useState<Record<number, DateAnswer>>({})
  const [shortcutCreated, setShortcutCreated] = useState(false)
  const platform = usePlatform()
  const updateWorkspace = useWorkspaceStore(s => s.update)

  const go = (s: Step) => { setError(null); setStep(s) }

  // Nothing from the password screens ("Recovery key copied") follows into setup (UX-A-31)
  useEffect(() => { toast.dismiss() }, [])

  // Setup that was interrupted after making a list carries on where it stopped
  useEffect(() => {
    if (start !== 'welcome') return
    let live = true
    void safeInvoke(IPC.ONBOARDING_CHECK).then(r => {
      const p = r.ok ? r.data.progress : null
      if (!live || !p) return
      setResumed(true)
      setGridId(p.gridId)
      if (p.listName) setListName(p.listName)
      if (p.step === 'sheet-import') setStep('sheet-check')
      else if (p.step === 'sheet-rows') { setRows(guessRows(p.listName ?? '')); setStep('sheet-rows') }
      else if (p.blank) { setResumeBlank({ gridId: p.gridId, ...p.blank }); setStep('blank') }
    }).catch(() => { /* start from the beginning */ })
    return () => { live = false }
  }, [start])

  // Import commits before the wizard closes. A lock in between must not open
  // another import into the same list, or let Cancel delete its saved rows.
  useEffect(() => {
    if (step !== 'sheet-check' || gridId === null) return
    let live = true
    void safeInvoke(IPC.GRID_GET, gridId, true).then(res => {
      if (!live) return
      if (!res.ok || !Array.isArray(res.data?.rows)) {
        setError("We couldn't check how much of the spreadsheet was saved.")
        return
      }
      if (!res.data.rows.length) { setStep('sheet-import'); return }
      setSavedRows(res.data.rows.length)
      setDateCols(datesWithoutReminders([...res.data.columns, ...res.data.hiddenColumns]))
      setStep('sheet-saved')
    })
    return () => { live = false }
  }, [step, gridId, sheetCheck])

  // The file chooser; cancelling it leaves the start step as it was, a refused file says why there
  const choosing = useRef(false)
  const showing = useRef(false)
  const openTemplate = useCallback(async () => {
    if (choosing.current || showing.current) return
    choosing.current = true
    setError(null)
    setBusy(true)
    try {
      const res = await pickTemplateFile()
      if (res && 'error' in res) setError(res.error)
      else if (res) {
        showing.current = true
        setTemplate(res.opened)
      }
    } finally { choosing.current = false; setBusy(false) }
  }, [])

  // Shown again from "Open a template file…" on the empty list screen: straight to the file chooser (once)
  const autoOpened = useRef(false)
  useEffect(() => {
    if (start !== 'template-file' || autoOpened.current) return
    autoOpened.current = true
    void openTemplate()
  }, [start, openTemplate])

  // A v2 workspace .pulse file double-clicked (or dropped) on first run opens straight into applying
  // that template, but only where setup chooses how to start. Mid-step it waits: jumping back would
  // throw away what was typed or leave a half-made list next to the template's. After the last step
  // it stays with main, and the main screen opens it once setup is done.
  const stepRef = useRef(step)
  useEffect(() => { stepRef.current = step }, [step])
  const [fileWaiting, setFileWaiting] = useState(false)
  const checkPendingRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    let live = true
    let request = 0
    function waitForReview() {
      setFileWaiting(true)
      toast('Finish with this template first. The last file you opened will be next.', { id: 'setup-file-waiting' })
    }
    const checkPending = async () => {
      const current = ++request
      try {
        const res = await safeInvoke(IPC.FILE_ASSOC_GET_PENDING)
        if (!live || current !== request) return
        const takesFile = TAKES_FILE.has(stepRef.current)
        if (choosing.current || showing.current) {
          if (!res.ok && res.error) toast.error(friendlyError(res.error, TEMPLATE_FILE_REFUSED))
          if (res.ok && res.data?.workspace) waitForReview()
          return
        }
        if (takesFile) setFileWaiting(false)
        if (!res.ok) {
          if (res.error) {
            const message = friendlyError(res.error, TEMPLATE_FILE_REFUSED)
            if (takesFile) { setError(message); setStep('start') } else toast.error(message)
          }
          return
        }
        if (res.data?.workspace) {
          if (!takesFile) {
            setFileWaiting(true)
            toast(fileWaitingText(stepRef.current), { id: 'setup-file-waiting' })
            return
          }
          autoOpened.current = true
          const opened = res.data.workspace
          showing.current = true
          void safeInvoke(IPC.FILE_ASSOC_CLEAR_PENDING, res.data.requestId)
          setError(null)
          setTemplate(opened)
          setStep('start')
        }
      } catch { /* ignore */ }
    }
    checkPendingRef.current = checkPending
    void checkPending()
    const unsub = window.api.on(IPC.FILE_ASSOC_PENDING_ARRIVED, () => {
      // Keep the pending file in main. Reading each arrival would issue
      // unnecessary file tokens and could expire the review already open.
      if (choosing.current || showing.current) {
        request++
        waitForReview()
        return
      }
      void checkPending()
    })
    return () => {
      live = false
      unsub()
    }
  }, [])
  // Back at the start (Continue, or Back from a step): the waiting file opens now
  useEffect(() => {
    if (fileWaiting && !busy && !template && TAKES_FILE.has(step)) void checkPendingRef.current()
  }, [fileWaiting, step, busy, template])

  const finish = useCallback(async () => {
    setStep('finishing')
    setError(null)
    const res = await safeInvoke(IPC.ONBOARDING_COMPLETE)
    if (!res.ok) {
      setError("Your work is still here. Pulse couldn't finish setup. Try again to finish without adding anything twice.")
      return
    }
    setResumed(false)
    setStep('done')
  }, [])

  async function saveProfile() {
    const fields: Array<[string, string]> = [
      ['profile_name', profile.name],
      ['profile_title', profile.title],
      ['profile_org', profile.org],
      ['profile_phone', profile.phone],
    ]
    const current = currentSession()
    setBusy(true)
    setError(null)
    try {
      for (const [key, value] of fields) {
        if (!value.trim()) continue
        const saved = await safeInvoke(IPC.SETTINGS_UPDATE, key, value.trim())
        if (!current()) return
        if (!saved.ok) {
          setError("We couldn't save your details. Try again, or leave them blank to fill in later in Settings.")
          return
        }
      }
      go('start')
    } finally { setBusy(false) }
  }


  // ── Spreadsheet path ──────────────────────────────────────────────────────

  async function saveRows() {
    if (gridId === null) return
    if (rows.choice === null) { setError('Pick what each row of your spreadsheet is, or choose "Something else".'); return }
    const chosen = rows.choice === 'other'
      ? { one: rows.one.trim(), many: rows.many.trim(), kind: rows.kind }
      : rows.choice === 'suggested'
        ? { one: (rows.suggested?.one ?? rows.one).trim(), many: (rows.suggested?.many ?? rows.many).trim(), kind: rows.kind }
        : ROW_CHOICES[rows.choice]!
    const current = currentSession()
    const problem = ownWordsProblem(chosen.one, chosen.many)
    if (problem) { setError(problem); return }
    setBusy(true)
    try {
      const term = { one: chosen.one, many: chosen.many, article: guessArticle(chosen.one) }
      // The list keeps its own words too (as the guided start does), so a later template's words don't rename it
      const listRes = await safeInvoke(IPC.GRID_SETTINGS_UPDATE, gridId, { record_kind: chosen.kind, vocab: { record: term } })
      if (!current()) return
      if (!listRes.ok) { setError(friendlyError(listRes.error, "We couldn't save that — try again")); return }
      await updateWorkspace({ vocab: { record: term } })
      if (!current()) return
      const grid = await safeInvoke(IPC.GRID_GET, gridId)
      if (!current()) return
      if (!grid.ok) { setError("We couldn't check the dates on your list. Try again."); return }
      const found = datesWithoutReminders([...grid.data.columns, ...grid.data.hiddenColumns])
      if (found.length === 0) { await finish(); return }
      setDateCols(found)
      setDates(prev => Object.fromEntries(found.map(c => [c.id, prev[c.id] ?? suggestRepeat(c.name)])))
      go('sheet-dates')
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : null, "We couldn't save that — try again"))
    } finally { setBusy(false) }
  }

  async function saveDates() {
    if (gridId === null) return
    const answers = dateRules(dates)
    const current = currentSession()
    setBusy(true)
    try {
      if (answers.length > 0) {
        const res = await safeInvoke(IPC.ONBOARDING_DATE_RULES, gridId, answers)
        if (!current()) return
        if (!res.ok) { setError(friendlyError(res.error, "We couldn't save those dates — try again")); return }
      }
      await finish()
    } finally { setBusy(false) }
  }

  // The file chooser, then the import summary (UX Q1a); a resumed setup reopens it on its list
  if (step === 'sheet-name' || step === 'sheet-import') {
    return <SpreadsheetStart resume={step === 'sheet-import' && gridId !== null ? { gridId, listName } : undefined}
      onCancel={() => go('start')} onFinished={finish} onProgress={saveProgress} />
  }

  return (
    <div data-bliss-welcome="" className="fixed inset-0 flex items-center-safe justify-center bg-slate-50 dark:bg-slate-900 z-40 overflow-y-auto py-8">
      <div className="w-full max-w-2xl mx-4">
        <div data-bliss-card="" className={card}>
          {step === 'welcome' && (
            <div className="p-10 text-center">
              <div className="flex items-center justify-center gap-3 mb-6">
                <PulseMark size={64} />
                <PipMascot mood={'welcome' as PipMood} compact />
              </div>
              <h1 className="text-3xl font-bold text-slate-900 dark:text-slate-100 mb-3">Welcome to {PRODUCT_NAME}</h1>
              <p className="text-lg text-slate-600 dark:text-slate-300 mb-8 max-w-md mx-auto">
                Pulse keeps track of the people and things you're responsible for, and what's due for each.
              </p>
              <button type="button" className="btn-primary inline-flex items-center gap-2 px-8" onClick={() => go('profile')}>
                Get started <ArrowRight className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          )}

          {step === 'profile' && (
            <fieldset disabled={busy} className="min-w-0 p-8 space-y-5">
              <div className="flex items-center gap-3">
                <User className="w-6 h-6 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <h2 className={h2}>Your name</h2>
              </div>
              <p className={lead}>Used on letters and reports you create. Everything here is optional.</p>
              {([['name', 'Full name', 'Sam Lee'], ['title', 'Title or role', 'Owner / Manager'], ['org', 'Business or organization name', 'Community Services'], ['phone', 'Phone number', '(555) 123-4567']] as const).map(([key, label, ph], i) => (
                <div key={key}>
                  <label htmlFor={`setup-${key}`} className="block text-base font-semibold text-slate-700 dark:text-slate-200 mb-1">{label}</label>
                  <input id={`setup-${key}`} className={field} placeholder={ph} value={profile[key]} autoFocus={i === 0}
                    onChange={e => setProfile(p => ({ ...p, [key]: e.target.value }))} />
                </div>
              ))}
              {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
              <div className="flex items-center justify-between pt-2">
                <Back onClick={() => go('welcome')} />
                <button type="button" className="btn-primary inline-flex items-center gap-2" onClick={() => void saveProfile()}>Continue <ArrowRight className="w-4 h-4" aria-hidden="true" /></button>
              </div>
            </fieldset>
          )}

          {step === 'start' && (
            <div className="p-8 space-y-4">
              <h2 className={h2}>How do you want to start?</h2>
              <StartCard icon={<FolderOpen className="w-6 h-6" aria-hidden="true" />} title="Open a template file…"
                description="Choose a .pulse setup saved on your computer, or drag the file onto this window." onClick={() => { if (!busy) void openTemplate() }} />
              <StartCard icon={<FileSpreadsheet className="w-6 h-6" aria-hidden="true" />} title="Bring in a spreadsheet"
                description="Excel or CSV. We'll help you match the columns." onClick={() => go('sheet-name')} />
              <StartCard icon={<Pencil className="w-6 h-6" aria-hidden="true" />} title="Start blank"
                description="Set up your first list step by step." onClick={() => go('blank')} />
              <SetupLibraryLink />
              {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
              {onCancel
                ? <button type="button" onClick={onCancel} className="hit-44 text-base text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100">Not now</button>
                : <Back onClick={() => go('profile')} />}
            </div>
          )}

          {fileWaiting && !TAKES_FILE.has(step) && (
            <p role="status" className="px-8 pt-6 -mb-4 text-base text-blue-800 dark:text-blue-200">{fileWaitingText(step)}</p>
          )}
          {resumed && step !== 'done' && (
            <p role="status" className="px-8 pt-6 -mb-4 text-base text-slate-600 dark:text-slate-300">Picking up where you left off.</p>
          )}
          {step === 'blank' && <GuidedBlankStart onBack={() => go('start')} onFinished={finish} resume={resumeBlank ?? undefined}
            onProgress={blank => saveProgress({ step: 'blank', gridId: blank.gridId, blank: { name: blank.name, kind: blank.kind, one: blank.one, many: blank.many } })} />}

          {step === 'sheet-rows' && (
            <fieldset disabled={busy} className="min-w-0 p-8 space-y-5">
              <h2 className={h2}>Each line of your spreadsheet is one…</h2>
              <p className={lead}>Pulse uses the word in its buttons and counts, like “Add customer” and “3 customers due this week”. You can change it later in Settings → Words & features.</p>
              <fieldset className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <legend className="sr-only">Each line of your spreadsheet is one…</legend>
                {ROW_CHOICES.map((c, i) => (
                  <label key={c.many} className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 dark:border-slate-600 cursor-pointer text-base text-slate-800 dark:text-slate-100 has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50 dark:has-[:checked]:bg-blue-900/20" style={{ minHeight: 44 }}>
                    <input type="radio" name="setup-rows" className="w-5 h-5 flex-shrink-0" checked={rows.choice === i} onChange={() => setRows(r => ({ ...r, choice: i }))} />
                    {c.many.charAt(0).toUpperCase() + c.many.slice(1)}
                  </label>
                ))}
                <label className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 dark:border-slate-600 cursor-pointer text-base text-slate-800 dark:text-slate-100 has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50 dark:has-[:checked]:bg-blue-900/20" style={{ minHeight: 44 }}>
                  <input type="radio" name="setup-rows" className="w-5 h-5 flex-shrink-0" checked={rows.choice === 'other'} onChange={() => setRows(r => ({ ...r, choice: 'other' }))} />
                  Something else
                </label>
              </fieldset>
              {rows.suggested && rows.choice === null && (
                <p className="text-base text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-2">
                  From the list's name, these look like {rows.suggested.many}.
                  <button type="button" className="btn-compact-secondary"
                    onClick={() => setRows(r => ({ ...r, choice: 'other', one: r.suggested?.one ?? '', many: r.suggested?.many ?? '' }))}>
                    Yes, they're {rows.suggested.many}
                  </button>
                </p>
              )}
              {rows.choice === 'other' && (
                <div className="space-y-3 pl-1">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="setup-one" className="block text-base font-semibold text-slate-700 dark:text-slate-200 mb-1">One of them</label>
                      <input id="setup-one" className={field} placeholder="e.g. member" maxLength={40} value={rows.one} onChange={e => setRows(r => ({ ...r, one: e.target.value }))} />
                    </div>
                    <div>
                      <label htmlFor="setup-many" className="block text-base font-semibold text-slate-700 dark:text-slate-200 mb-1">More than one</label>
                      <input id="setup-many" className={field} placeholder="e.g. members" maxLength={40} value={rows.many} onChange={e => setRows(r => ({ ...r, many: e.target.value }))} />
                    </div>
                  </div>
                  <fieldset className="flex flex-wrap gap-4">
                    <legend className="text-base font-semibold text-slate-700 dark:text-slate-200 mb-1">Are they…</legend>
                    {KINDS.map(k => (
                      <label key={k.kind} className="flex items-center gap-2 text-base text-slate-800 dark:text-slate-100 cursor-pointer" style={{ minHeight: 44 }}>
                        <input type="radio" name="setup-kind" className="w-5 h-5 flex-shrink-0" checked={rows.kind === k.kind} onChange={() => setRows(r => ({ ...r, kind: k.kind }))} />
                        {k.label} <span className="text-sm text-slate-500 dark:text-slate-400">({k.example})</span>
                      </label>
                    ))}
                  </fieldset>
                </div>
              )}
              {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
              <div className="flex justify-end">
                <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={busy} onClick={() => void saveRows()}>
                  {busy ? 'Saving…' : 'Continue'} {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                </button>
              </div>
            </fieldset>
          )}

          {(step === 'finishing' || step === 'sheet-check') && (
            <div className="p-8 space-y-4">
              {error ? <>
                <p role="alert" className={lead}>{error}</p>
                <PrimaryButton autoFocus onClick={() => {
                  setError(null)
                  if (step === 'sheet-check') setSheetCheck(n => n + 1)
                  else void finish()
                }}>Try again</PrimaryButton>
              </> : <p role="status" className={lead}>{step === 'sheet-check' ? 'Checking your spreadsheet…' : 'Finishing setup…'}</p>}
            </div>
          )}

          {step === 'sheet-saved' && dateCols && (
            <fieldset disabled={busy} className="min-w-0 p-8 space-y-4">
              <h2 className={h2}>Your spreadsheet is already here</h2>
              <p className={lead}>Pulse saved {savedRows} {savedRows === 1 ? 'row' : 'rows'} in “{listName}”. You don't need to import the file again.</p>
              {dateCols.length > 0 && <>
                <p className={lead}>Check which dates need reminders. Pulse has kept any reminders you already saved.</p>
                <DateRepeatPicker columns={dateCols} value={dates} onChange={setDates} />
              </>}
              {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
              <PrimaryButton onClick={() => void saveDates()} busy={busy}>Finish</PrimaryButton>
            </fieldset>
          )}

          {step === 'sheet-dates' && dateCols && (
            <fieldset disabled={busy} className="min-w-0 p-8 space-y-5">
              <h2 className={h2}>Which of these dates repeat?</h2>
              <p className={lead}>Dates that repeat get colors as they come due: green, then yellow, orange and red.</p>
              <DateRepeatPicker columns={dateCols} value={dates} onChange={setDates} />
              {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
              <div className="flex items-center justify-between">
                <Back onClick={() => go('sheet-rows')} />
                <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={busy} onClick={() => void saveDates()}>
                  {busy ? 'Saving…' : 'Finish'} {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                </button>
              </div>
            </fieldset>
          )}

          {step === 'done' && (
            <div className="p-10 text-center">
              <div className="flex items-center justify-center gap-3 mb-6">
                <div className="w-16 h-16 bg-green-100 dark:bg-green-900/40 rounded-full flex items-center justify-center">
                  <CheckCircle2 className="text-green-600 dark:text-green-400 w-9 h-9" aria-hidden="true" />
                </div>
                <PipMascot mood={'celebrate' as PipMood} compact />
              </div>
              <h2 className="text-3xl font-bold text-slate-900 dark:text-slate-100 mb-3">You're all set</h2>
              {templateWarnings.length > 0 && (
                <div role="alert" className="text-left rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 px-4 py-3 mb-6 max-w-md mx-auto">
                  <p className="text-base font-medium text-amber-900 dark:text-amber-100">Some of the template didn't come in:</p>
                  <ul className="list-disc pl-5 mt-1 space-y-1">
                    {templateWarnings.map(w => <li key={w} className="text-base text-amber-900 dark:text-amber-100">{w}</li>)}
                  </ul>
                </div>
              )}
              {/* One way on: the list itself, where the first look shows what red means (UX pass Q7) */}
              <PrimaryButton className="inline-flex px-8" onClick={onComplete}>
                Open my {t('list')} <ArrowRight className="w-5 h-5" aria-hidden="true" />
              </PrimaryButton>
              {platform === 'win32' && (
                <div className="mt-4">
                  <SecondaryButton
                    size="compact"
                    disabled={shortcutCreated}
                    onClick={async () => {
                      const res = await safeInvoke(IPC.APP_CREATE_DESKTOP_SHORTCUT)
                      if (res.ok) {
                        setShortcutCreated(true)
                        toast.success('Added a Pulse shortcut to your Desktop.')
                      } else {
                        toast.error(friendlyError(res.error))
                      }
                    }}
                  >
                    {shortcutCreated ? 'Desktop shortcut added' : 'Create desktop shortcut'}
                  </SecondaryButton>
                </div>
              )}
              {/* The first list exists now: offer a second place for backups (6d) */}
              <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-700 max-w-md mx-auto text-left">
                <SecondPlacePanel mode="setup" />
              </div>
              {/* The small print, after the choice that matters (UX-A-18) */}
              <div className="mt-8 pt-5 border-t border-slate-200 dark:border-slate-700 max-w-md mx-auto">
                <UpdateCheckChoice />
              </div>
            </div>
          )}
        </div>
      </div>
      {template && (
        <ApplyStarterDialog mode="setup" withSamples initial={template} onClose={() => { showing.current = false; setTemplate(null) }}
          onApplied={res => { showing.current = false; setTemplateWarnings(res?.warnings ?? []); setTemplate(null); void finish() }} />
      )}
    </div>
  )
}
