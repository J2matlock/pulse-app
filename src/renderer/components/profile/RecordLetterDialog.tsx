import React, { useRef, useState } from 'react'
import { Copy, Check, FileDown, Printer } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { LetterLinkTarget } from '../../../shared/letterFit'
import { safeInvoke } from '../../utils/safeInvoke'
import { printLetterText } from '../../utils/printLetter'
import { useCopyFeedback } from '../../hooks/useCopyFeedback'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { useVocab, useVocabByList } from '../../hooks/useVocab'
import { noteUnencryptedExport } from '../../utils/exportNotice'
import { UnknownPlaceholders, fillProfileHoles, type EmptyProfileField, type PlaceholderProblem } from '../shared/UnknownPlaceholders'
import type { LetterTable } from '../../../shared/letterTable'
import { useLetterReview } from '../documents/useLetterReview'
import { useLetterDraftLayout, LetterDraft } from '../documents/LetterDraft'
import { LetterTemplateSelect, defaultLetterId, linkedName, useLetterFits } from '../documents/LetterTemplateSelect'

/**
 * A letter for this record (3.6, R-24): pick a template, adjust the text,
 * then copy it or save it as a PDF. A template written for another list that
 * this record is linked to is filled in from the linked record (a book's
 * letter from a member's page). The window never calls that record who the
 * letter is "for": an overdue notice is for the member and about the book, and
 * asking "for" made people pick the member and get a letter full of holes.
 * With "Note it in the log" ticked, the first copy or save adds "Letter:
 * <template>" to the notes of the record the letter is about, and of this
 * record when that's another one.
 */

/** The linked record a letter is filled in from, or 'here' for "make it without one" (holes left as typed) */
type MadeForChoice = number | 'here'

const NOTICE = 'flex items-start gap-2 text-base text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2'

export function RecordLetterDialog({ rowId, gridId, clientName, onClose }: {
  rowId: number; gridId: number; clientName: string; onClose: () => void
}): React.ReactElement {
  const { t } = useVocab(gridId)
  const tFor = useVocabByList()
  const { fits, loading } = useLetterFits(gridId, rowId)
  const [picked, setPicked] = useState<number | null>(null)
  // Who a through-a-link letter is for (a linked record, or this one), by template
  const [subjectPick, setSubjectPick] = useState<{ templateId: number; pick: MadeForChoice } | null>(null)
  const [text, setText] = useState<string | null>(null)
  // The record the filled-in letter is about, when that isn't this one
  const [madeFor, setMadeFor] = useState<LetterLinkTarget | null>(null)
  const [unknown, setUnknown] = useState<string[]>([])
  const [empty, setEmpty] = useState<EmptyProfileField[]>([])
  // Tables of linked records in the letter: drawn as tables in the PDF, and why any couldn't be filled in
  const [tables, setTables] = useState<LetterTable[]>([])
  const [problems, setProblems] = useState<PlaceholderProblem[]>([])
  const [generating, setGenerating] = useState(false)
  const [logIt, setLogIt] = useState(true)
  // The letters already noted (template and record), so a second copy doesn't add a second note
  const loggedRef = useRef(new Set<string>())
  const { copied, copyToClipboard } = useCopyFeedback()

  const selectedId = picked !== null && fits.some(f => f.template.id === picked) ? picked : defaultLetterId(fits)
  const selected = fits.find(f => f.template.id === selectedId)
  const template = selected?.template
  const textRef = useRef<HTMLTextAreaElement>(null)
  const layout = useLetterDraftLayout(text, tables)
  const review = useLetterReview(template?.content ?? '', text, textRef, unknown, empty, problems)
  const through = selected?.fit === 'linked' ? selected : null
  const throughWord = through ? tFor(through.list_id) : null
  const pick = through && subjectPick?.templateId === through.template.id ? subjectPick.pick : null
  // Made without the linked record: what the letter takes from it stays as typed
  const makeHere = pick === 'here'
  const subject: LetterLinkTarget | null = through && !makeHere
    ? pick !== null ? through.records.find(r => r.row_id === pick) ?? null
      : through.records.length === 1 ? through.records[0] ?? null : null
    : null
  const needsChoice = through !== null && !makeHere && !subject
  // A letter written for a list this record has no link into (or for no list at all): said before
  // filling it in and again above the text, so the holes never come as a surprise
  const otherWord = selected?.fit === 'other' && selected.list_id !== null ? tFor(selected.list_id) : null
  const noWayIn = selected?.fit !== 'other' ? null
    : otherWord
      ? `This letter is written for ${otherWord('record', { many: true })}, and ${clientName || `this ${t('record')}`} isn't linked to one. What it takes from ${otherWord('record', { article: true })} will be left as placeholders.`
      : 'This letter has placeholders that don\'t match anything here, so they will be left as typed.'

  async function generate() {
    if (!selectedId || needsChoice) return
    const forRow = subject?.row_id ?? rowId
    const forGrid = subject?.grid_id ?? gridId
    setGenerating(true)
    try {
      const res = await safeInvoke(IPC.LETTER_TEMPLATE_GENERATE, selectedId, forRow, forGrid)
      if (res.ok) {
        setText(res.data.text.replace(/\r\n?/g, '\n')); setMadeFor(subject); setUnknown(res.data.unknown); setEmpty(res.data.empty ?? [])
        setTables(res.data.tables ?? []); setProblems(res.data.problems ?? [])
      }
      else toast.error('We couldn\'t fill in that letter. Check the template and try again.')
    } finally {
      setGenerating(false)
    }
  }

  /** Once per letter: Pulse's own entry in the notes log that it was copied or saved, on the record the letter is
   *  about and on this one when they differ. Not a user note, so it neither counts toward requirements
   *  nor moves date columns that follow notes. */
  async function noteIt() {
    if (!logIt || !template) return
    const key = `${template.id}:${madeFor?.row_id ?? rowId}`
    if (loggedRef.current.has(key)) return
    loggedRef.current.add(key)
    const content = `Letter: ${template.name}`
    const targets = madeFor ? [madeFor.row_id, rowId] : [rowId]
    const results = await Promise.all(targets.map(id => safeInvoke(IPC.CASE_LOG_CREATE, id, content, 'system', null)))
    if (results.some(r => !r.ok)) { loggedRef.current.delete(key); toast.error(`We couldn't note the letter on the ${t('activityLog')}.`) }
  }

  async function copy() {
    if (text === null || review.blocked) return
    if (await copyToClipboard(text)) await noteIt()
    else textRef.current?.select()
  }

  async function savePdf() {
    if (text === null || review.blocked) return
    const res = await safeInvoke(IPC.LETTER_TEMPLATE_EXPORT_PDF, { text, ...(tables.length ? { tables } : {}) })
    if (!res.ok) { toast.error('We couldn\'t save the letter as a PDF — try again'); return }
    if (res.data) { noteUnencryptedExport(); await noteIt() }
  }

  function printNow() {
    if (text === null || review.blocked) return
    // Closing the print dialog also fires afterprint on Cancel. As promised by
    // the checkbox, only confirmed copies and saves belong in the activity log.
    if (!printLetterText(template?.name ?? `Letter for ${clientName}`, text, tables)) {
      toast.error("We couldn't open the print dialog. Try saving as a PDF.")
    }
  }

  return (
    <Dialog open onClose={onClose} size="xl" style={{ maxWidth: layout.maxWidth }} title={<>Letter for {clientName}</>}
      footer={<>
        <SecondaryButton onClick={onClose}>Close</SecondaryButton>
        {text === null ? (
          <PrimaryButton onClick={() => void generate()} disabled={!selectedId || needsChoice || generating}>
            {generating ? 'Filling in…' : 'Fill in letter'}
          </PrimaryButton>
        ) : (
          <>
            <SecondaryButton disabled={review.blocked} onClick={printNow} icon={<Printer className="w-4 h-4" />}>Print…</SecondaryButton>
            <SecondaryButton disabled={review.blocked} onClick={() => void savePdf()} icon={<FileDown className="w-4 h-4" />}>Save as PDF…</SecondaryButton>
            <PrimaryButton disabled={review.blocked} onClick={() => void copy()} icon={copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}>
              {copied ? 'Copied' : 'Copy'}
            </PrimaryButton>
          </>
        )}
      </>}>
      <div className="space-y-4">
        {loading ? (
          <p className="text-base text-slate-500">Loading templates…</p>
        ) : fits.length === 0 ? (
          <p className="text-base text-slate-600 dark:text-slate-300">There are no letter templates yet. Add one under Letters.</p>
        ) : text === null ? (
          <>
            <div>
              <label htmlFor="record-letter-template" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">Template</label>
              <LetterTemplateSelect id="record-letter-template" gridId={gridId} fits={fits} value={selectedId} onChange={setPicked} />
              {template?.description && <p className="mt-2 text-base text-slate-500 dark:text-slate-400">{template.description}</p>}
            </div>
            {through && throughWord && (
              <div>
                <label htmlFor="record-letter-subject" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">
                  Which {throughWord('record')} is it about?
                </label>
                <select id="record-letter-subject" className="input w-full" required aria-required="true" disabled={makeHere}
                  value={subject?.row_id ?? ''}
                  onChange={e => {
                    const v = e.target.value
                    setSubjectPick(v === '' ? null : { templateId: through.template.id, pick: Number(v) })
                  }}>
                  {(through.records.length > 1 || makeHere) && <option value="">Choose one…</option>}
                  {through.records.map(r => (
                    <option key={r.row_id} value={r.row_id}>{linkedName(r, throughWord('record'))}{r.is_active ? '' : ' (archived)'}</option>
                  ))}
                </select>
                {makeHere ? (
                  <p role="status" className={`mt-2 ${NOTICE}`}>
                    What this letter takes from {throughWord('record', { article: true })} will be left as placeholders for you to fill in by hand.
                  </p>
                ) : through.records.length === 1 && subject ? (
                  <p role="status" className="mt-2 text-base text-slate-700 dark:text-slate-200">
                    This letter is written for {throughWord('record', { many: true })}, so it is filled in from {linkedName(subject, throughWord('record'))}{subject.is_active ? '' : ' (archived)'}.
                  </p>
                ) : (
                  <p className="mt-2 text-base text-slate-500 dark:text-slate-400">
                    This letter is written for {throughWord('record', { many: true })}, so pick the one to fill it in from.
                  </p>
                )}
                <label className="mt-1 flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" className="w-5 h-5" checked={makeHere}
                    onChange={e => setSubjectPick(e.target.checked ? { templateId: through.template.id, pick: 'here' } : null)} />
                  Make it without {throughWord('record', { article: true })}
                </label>
              </div>
            )}
            {noWayIn && <p role="status" className={NOTICE}>{noWayIn}</p>}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <label htmlFor="record-letter-text" className="text-base font-medium text-slate-700 dark:text-slate-200">The letter (you can change it here)</label>
              <button onClick={() => setText(null)} className="hit-44 text-base text-blue-600 dark:text-blue-400 hover:underline">Change template</button>
            </div>
            {madeFor && (
              <p role="status" className="text-base text-slate-700 dark:text-slate-200">
                Filled in from {tFor(madeFor.grid_id)('record')} {linkedName(madeFor, tFor(madeFor.grid_id)('record'))}{madeFor.is_active ? '' : ' (archived)'}.
              </p>
            )}
            {noWayIn && review.pending.unknown.length > 0 && <p role="status" className={NOTICE}>{noWayIn}</p>}
            <UnknownPlaceholders {...review.pending} onProfileSaved={saved => {
              setText(s => s === null ? s : fillProfileHoles(s, saved))
              setEmpty(e => e.filter(field => !saved[field]))
            }} />
            {through && throughWord && !madeFor && review.pending.unknown.length > 0 && (
              <div>
                <SecondaryButton onClick={() => { setSubjectPick(null); setText(null) }}>
                  Fill it in from {throughWord('record', { article: true })} instead
                </SecondaryButton>
              </div>
            )}
            {review.notice}
            <LetterDraft layout={layout} ref={textRef} id="record-letter-text" value={text} onChange={e => setText(e.target.value)} rows={16}
              className={`w-full text-base bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-lg p-4 resize-y focus:outline-hidden focus:ring-3 focus:ring-blue-500${tables.length ? ' font-mono' : ''}`}
              style={{ fontSize: 15 }} />
            <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
              <input type="checkbox" className="w-5 h-5" checked={logIt} onChange={e => setLogIt(e.target.checked)} />
              Note it on the {t('activityLog')} when I copy or save it
            </label>
          </>
        )}
      </div>
    </Dialog>
  )
}
