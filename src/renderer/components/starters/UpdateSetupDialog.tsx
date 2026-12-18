import React, { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { CheckCircle } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { StarterRef } from '../../../shared/starters/schema'
import type { PairChoice, UpdateAction, UpdateKind, UpdatePlan, UpdateResult } from '../../../shared/starters/update'
import { IPC_READ_ONLY } from '../../../shared/constants'
import { safeInvoke, mustInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { reloadAfterApply } from '../../utils/reloadAfterApply'
import { useUndoStore } from '../../stores/undoStore'
import { useVocab } from '../../hooks/useVocab'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { Toggle } from '../ui/Toggle'
import { SetupReviewNotice } from './SetupReviewNotice'
import { ExplainOptions } from '../help/ExplainOptions'

interface Props {
  source: StarterRef
  /** The template's name, for the title while the plan loads */
  templateName: string
  variant?: string
  madeFor?: string | null
  terms?: string | null
  onClose: () => void
}

/** What happens to each item, said before anything changes */
const ACTION_LABEL: Record<UpdateAction, string> = {
  add: 'Will be added',
  change: 'Will be updated',
  kept: 'Yours is kept',
  copy: 'Yours is kept',
  removed: 'You removed it',
  gone: 'No longer in the template',
  unmatched: 'Left alone',
  cannot: 'Stays as it is',
}
const ACTION_TONE: Record<UpdateAction, string> = {
  add: 'text-green-800 dark:text-green-300',
  change: 'text-blue-800 dark:text-blue-300',
  kept: 'text-amber-800 dark:text-amber-300',
  copy: 'text-amber-800 dark:text-amber-300',
  removed: 'text-slate-600 dark:text-slate-300',
  gone: 'text-slate-600 dark:text-slate-300',
  unmatched: 'text-slate-600 dark:text-slate-300',
  cannot: 'text-slate-600 dark:text-slate-300',
}

/**
 * Update a setup from a newer version of the template file it came from
 * (6c): first the plan, grouped by list, then the update itself (a backup
 * first, then one step, which Undo puts back).
 *
 * What in the file found nothing here by name is listed first, beside what
 * here could be the same thing ("This is the same as…", 6c-2): a column
 * renamed "Rent Due Date" is the template's "Paid through". Pulse may say
 * which one it thinks it is, but pairs nothing without a yes; the plan is
 * read again with each pairing, so what it shows is what the update does.
 */
export function UpdateSetupDialog(props: Props): React.ReactElement {
  return <UpdateReview key={`${props.source.fileToken}:${props.variant ?? ''}`} {...props} />
}

function UpdateReview({ source, templateName, variant, madeFor, terms, onClose }: Props): React.ReactElement {
  const { t } = useVocab(null)
  const [plan, setPlan] = useState<UpdatePlan | null>(null)
  const [take, setTake] = useState<Set<string>>(new Set())
  // "This is the same as…": the file's item → the one here; the plan is read again for each change
  const [pairs, setPairs] = useState<Record<string, number>>({})
  const [reviewed, setReviewed] = useState<string>()
  const [checkedMatches, setCheckedMatches] = useState(false)
  const [replanning, setReplanning] = useState(false)
  const [working, setWorking] = useState(false)
  const [result, setResult] = useState<(UpdateResult & { undoId: string }) | null>(null)
  const [undone, setUndone] = useState(false)
  const undoing = useUndoStore(state => state.isUndoing)
  const canUndo = useUndoStore(state => !!result && state.undoStack.at(-1)?.id === result.undoId)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const KIND_LABEL: Record<UpdateKind, string> = {
    list: t('list', { cap: true }), column: 'Column', link: 'Link', rule: 'Deadline rule', stage: 'Stage', form: 'Form', letter: 'Letter',
    report: 'Report', checklist: 'Checklist', note_type: `Kind of ${t('activity')}`, requirement: 'Requirement',
    tip: 'Help tip',
  }

  // The plan is read once per file; closing on a bad file uses whichever onClose is current
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose }, [onClose])
  const { fileToken } = source
  useEffect(() => {
    let live = true
    void safeInvoke(IPC.STARTER_UPDATE_PLAN, { fileToken }, variant, pairs).then(r => {
      if (!live) return
      setReplanning(false)
      if (!r.ok) {
        toast.error(friendlyError(r.error, "We couldn't read that template file."))
        // The displayed plan no longer describes these pair selections.
        closeRef.current()
        return
      }
      setPlan(r.data)
    })
    return () => { live = false }
  }, [fileToken, variant, pairs])

  function pair(item: string, id: number | null) {
    // The same file item can now refer to a different existing column or rule.
    setReplanning(true)
    setReviewed(undefined)
    setCheckedMatches(false)
    setTake(new Set())
    setPairs(prev => {
      const next = { ...prev }
      if (id === null) delete next[item]
      else next[item] = id
      return next
    })
  }

  const ready = plan && !working && !undoing && !replanning && reviewed === plan.review?.token && (!plan.byName || checkedMatches)

  async function update() {
    if (!ready) return
    setWorking(true)
    try {
      const r = await safeInvoke(IPC.STARTER_UPDATE_APPLY, source, { take: [...take], ...(reviewed ? { reviewed } : {}), ...(variant ? { variant } : {}), ...(Object.keys(pairs).length ? { pairs } : {}) })
      if (!mounted.current) return
      if (!r.ok) { toast.error(r.error === IPC_READ_ONLY ? "Your setup can't be updated right now." : friendlyError(r.error, "We couldn't update your setup. Nothing was changed.")); return }
      await reloadAfterApply()
      if (!mounted.current) return
      const token = r.data.undoToken
      const undoId = crypto.randomUUID()
      useUndoStore.getState().pushWithToast({
        id: undoId,
        description: `Updated the setup from “${plan.templateName}”`,
        timestamp: Date.now(),
        category: 'structural',
        icon: 'refresh-cw',
        undo: async () => {
          await mustInvoke(IPC.STARTER_UPDATE_UNDO, token)
          await reloadAfterApply()
          setUndone(true)
        },
        redo: async () => {
          await mustInvoke(IPC.STARTER_UPDATE_REDO, token)
          await reloadAfterApply()
          setUndone(false)
        },
      }, { evenWhileUndoing: true })
      setResult({ ...r.data, undoId })
    } finally {
      setWorking(false)
    }
  }

  function undoNow() {
    // The toast and this button share one history item. Never undo a newer step.
    const history = useUndoStore.getState()
    if (result && !history.isUndoing && history.undoStack.at(-1)?.id === result.undoId) void history.undo()
  }

  const versions = plan
    ? plan.fromVersion !== null && plan.toVersion !== null ? `From version ${plan.fromVersion} to version ${plan.toVersion} of “${plan.templateName}”.`
      : plan.toVersion !== null ? `Version ${plan.toVersion} of “${plan.templateName}”.` : `“${plan.templateName}”.`
    : `Working out what “${templateName}” would change…`

  if (result) {
    return (
      <Dialog open onClose={onClose} dismissible={!undoing} title={undone ? 'Update undone' : 'Your setup is updated'} size="xl"
        footer={<>
          {!undone && <SecondaryButton onClick={undoNow} disabled={!canUndo || undoing}>Undo the update</SecondaryButton>}
          <PrimaryButton onClick={onClose} disabled={undoing}>Done</PrimaryButton>
        </>}>
        <div className="space-y-4" data-testid="update-done">
          {!undone && (
            <p className="flex items-start gap-2 text-base text-slate-800 dark:text-slate-100">
              <CheckCircle className="w-5 h-5 mt-1 flex-shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
              <span>
                {result.added} added, {result.changed} updated{result.copies > 0 ? `, ${result.copies} new ${result.copies === 1 ? 'version' : 'versions'} added beside yours` : ''}.
                {' '}No {t('record', { many: true })}, {t('activity', { many: true })} or files were changed.
              </span>
            </p>
          )}
          <div>
            <p className="text-base text-slate-700 dark:text-slate-200">A backup was made first. It's saved here:</p>
            <p className="mt-1 text-base font-mono break-all rounded-lg bg-slate-100 dark:bg-slate-700 px-3 py-2 text-slate-800 dark:text-slate-100" data-testid="update-backup-path">{result.backupPath}</p>
            <SecondaryButton size="compact" className="mt-2" onClick={() => void safeInvoke(IPC.APP_SHOW_IN_FOLDER, result.backupPath)}>Show the backup</SecondaryButton>
          </div>
          {result.warnings.length > 0 && (
            <ul className="list-disc pl-6 text-base text-amber-800 dark:text-amber-200">
              {result.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
          <p role="status" className="text-base text-slate-600 dark:text-slate-300">
            {undoing ? 'Updating your workspace…' : undone ? 'The update was undone. Your setup is as it was.'
              : canUndo ? 'Changed your mind? You can undo the update before making other changes.'
                : 'This update is no longer the latest change you can undo.'}
          </p>
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog open onClose={onClose} dismissible={!working} title="Update this setup" description={versions} size="xl" closeOnBackdrop={false}
      footer={<>
        <SecondaryButton onClick={onClose} disabled={working}>Cancel</SecondaryButton>
        <PrimaryButton onClick={() => void update()} busy={working} disabled={!ready}>{working ? 'Updating…' : 'Update'}</PrimaryButton>
      </>}>
      {(madeFor || terms) && (
        <div className="mb-3 space-y-1">
          {madeFor && <p className="text-base font-medium text-slate-700 dark:text-slate-200" data-testid="update-made-for">Made for {madeFor}</p>}
          {terms && (
            <details data-testid="update-terms">
              <summary className="cursor-pointer min-h-11 py-2 text-base text-blue-700 dark:text-blue-300 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">License terms for this setup</summary>
              <p tabIndex={0} className="mt-1 max-h-40 break-words focus-visible:outline-3 overflow-y-auto pr-2 whitespace-pre-line text-base text-slate-600 dark:text-slate-300">{terms}</p>
            </details>
          )}
        </div>
      )}
      <ExplainOptions topic="tpl-update" className="mb-3" />
      {(plan === null || replanning) && <p role="status" className="text-base text-slate-600 dark:text-slate-300">Loading…</p>}
      {plan && (
        <fieldset disabled={replanning || working} className="min-w-0 space-y-6" data-testid="update-plan">
          <p className="text-base text-slate-700 dark:text-slate-200">
            This only adds to your setup or adjusts it. Nothing you entered changes: no {t('record', { many: true })}, {t('activity', { many: true })}, files, links or dates.
            Nothing is deleted or renamed. Updated rules can change calculated deadlines. Pulse makes a backup first, and you can undo the whole update in one step.
          </p>
          {plan.review && (
            <SetupReviewNotice review={plan.review} madeFor={madeFor} terms={terms} reviewed={reviewed} onReview={setReviewed} />
          )}
          {plan.byName && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 px-4 py-3 text-base text-amber-900 dark:text-amber-100" data-testid="update-by-name">
              <p id="update-match-warning">Pulse couldn't confirm this file came from your setup. It matched your {t('list', { many: true })} and columns by their names. Names can match across different setups. If you're unsure, cancel and check the file.</p>
              <label className="mt-2 flex items-center min-h-11 gap-3 font-medium cursor-pointer">
                <input type="checkbox" aria-describedby="update-match-warning" checked={checkedMatches} onChange={e => setCheckedMatches(e.target.checked)}
                  className="w-5 h-5 shrink-0 rounded-sm focus-visible:outline-3 focus-visible:outline-offset-2" />
                I checked the matches below and want to update this setup.
              </label>
            </div>
          )}
          {plan.changes.length > 0 && (
            <section aria-labelledby="update-whats-new">
              <h3 id="update-whats-new" className="text-base font-semibold text-slate-800 dark:text-slate-100">What's new</h3>
              {plan.changes.map(c => (
                <div key={c.version} className="mt-1">
                  <p className="text-base font-medium text-slate-700 dark:text-slate-200">Version {c.version}</p>
                  <ul className="list-disc pl-6 text-base text-slate-700 dark:text-slate-200">{c.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                </div>
              ))}
            </section>
          )}
          {plan.pairs.length > 0 && (
            <section aria-labelledby="update-pairs-heading" className="rounded-lg border border-slate-300 dark:border-slate-600 px-4 py-3 space-y-3" data-testid="update-pairs">
              <h3 id="update-pairs-heading" className="text-base font-semibold text-slate-800 dark:text-slate-100">Not found by name</h3>
              <p className="text-base text-slate-700 dark:text-slate-200">
                These are in the template, but nothing here has the same name. If you renamed one, say which it is: it keeps your name and everything in it,
                takes the template&apos;s newer settings like the rest, and later updates will know it. Anything left as new is added beside what you have.
                {' '}Changing a match resets the choices below. Review them again before updating.
              </p>
              <ul className="space-y-4">
                {plan.pairs.map(p => <PairRow key={p.item} p={p} kindLabel={KIND_LABEL[p.kind]} chosen={pairs[p.item] ?? null} busy={replanning || working} onPair={id => pair(p.item, id)} />)}
              </ul>
            </section>
          )}
          {plan.nothingToDo && <p className="text-base text-slate-700 dark:text-slate-200">Your setup already has everything in this version.</p>}
          {plan.groups.map(g => (
            <section key={g.listKey ?? ''} aria-label={g.listName} className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-700">
              <h3 className="text-xl font-semibold text-slate-800 dark:text-slate-100">{g.listName}</h3>
              {g.matchedByName && <p className="text-base text-slate-600 dark:text-slate-300">Matched to your {t('list')} with this name.</p>}
              <ul className="space-y-2">
                {g.items.map(i => (
                  <li key={i.id} className="text-base" data-testid="update-item">
                    <p className="text-slate-800 dark:text-slate-100">
                      <span className="font-medium">{KIND_LABEL[i.kind]} “{i.name}”{i.hereName ? <> (yours: “{i.hereName}”)</> : null}</span>
                      {' · '}<span className={`font-medium ${ACTION_TONE[i.action]}`}>{ACTION_LABEL[i.action]}</span>
                    </p>
                    {i.detail && <p className="text-slate-600 dark:text-slate-300">{i.detail}</p>}
                    {i.canTake && (
                      <div className="flex items-center gap-3 mt-1" style={{ minHeight: 44 }}>
                        <Toggle checked={take.has(i.id)} label={`Use the template's version of “${i.name}” instead`}
                          onChange={on => setTake(prev => { const n = new Set(prev); if (on) n.add(i.id); else n.delete(i.id); return n })} />
                        <span className="text-base text-slate-700 dark:text-slate-200">Use the template's version instead</span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </fieldset>
      )}
    </Dialog>
  )
}

/** One thing from the file that found no match: "This is the same as…", and Pulse's guess with a yes */
function PairRow({ p, kindLabel, chosen, busy, onPair }: { p: PairChoice; kindLabel: string; chosen: number | null; busy: boolean; onPair: (id: number | null) => void }): React.ReactElement {
  const id = React.useId()
  const nameOf = (x: number) => p.candidates.find(c => c.id === x)?.name ?? ''
  const guess = p.suggested && chosen !== p.suggested.id ? p.suggested : null
  return (
    <li className="space-y-2" data-testid="update-pair">
      <p id={`${id}-item`} className="text-base font-medium text-slate-800 dark:text-slate-100">
        {kindLabel} “{p.name}”{p.listName ? ` in ${p.listName}` : ''}{p.stage ? ' (the board\'s stages)' : ''}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={id} className="text-base text-slate-700 dark:text-slate-200">This is the same as…</label>
        <select id={id} aria-describedby={`${id}-item`} className="input" style={{ minHeight: 44 }} value={chosen ?? ''} disabled={busy}
          onChange={e => onPair(e.target.value === '' ? null : Number(e.target.value))}>
          <option value="">Nothing here: add it as new</option>
          {p.candidates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {guess && (
        <div className="flex flex-wrap items-center gap-3" data-testid="update-pair-guess">
          <p className="text-base text-slate-700 dark:text-slate-200">Pulse thinks it may be “{nameOf(guess.id)}”: {guess.why.join(', ')}.</p>
          <SecondaryButton size="compact" disabled={busy} onClick={() => onPair(guess.id)}>Yes, it&apos;s “{nameOf(guess.id)}”</SecondaryButton>
        </div>
      )}
      {chosen !== null && (
        <p className="text-base text-green-800 dark:text-green-300" data-testid="update-pair-done">
          Paired: “{nameOf(chosen)}” keeps its name and everything in it.
          {p.kind === 'column' ? ` Rules, forms, letters and reports from the template that use “${p.name}” will use “${nameOf(chosen)}”.` : ''}
        </p>
      )}
    </li>
  )
}
