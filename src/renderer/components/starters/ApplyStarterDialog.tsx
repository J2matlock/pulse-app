import React, { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { X, Sparkles, ArrowLeft } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { ApplyResult, StarterPreview } from '../../../shared/starters/schema'
import { safeInvoke } from '../../utils/safeInvoke'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { hasLayerAbove } from '../../components/ui/layerStack'
import { useVocab } from '../../hooks/useVocab'
import { useGridStore } from '../../stores/gridStore'
import { reloadAfterApply } from '../../utils/reloadAfterApply'
import { StarterIcon } from './StarterIcon'
import { pulseEvents } from '../../events'
import { friendlyError } from '../../utils/friendlyError'
import { IPC_READ_ONLY } from '../../../shared/constants'
import type { OpenedTemplate } from './openTemplateFile'
import { SetupReviewNotice } from './SetupReviewNotice'
import { UpdateSetupDialog } from './UpdateSetupDialog'
import { PrimaryButton } from '../ui/Button'
import { useSettingsStore } from '../../stores/settingsStore'
import { monthName } from '../../../shared/dates'

type Step = 'variant' | 'review' | 'done'

interface Props {
  /**
   * 'add' (Settings, existing workspace): words are off by default; turning on the
   * features it lists is on (main only ever turns features on here, never off).
   * 'setup' (first run): on by default, and after adding, setup takes over
   * (onApplied) instead of this dialog's own summary.
   */
  mode: 'add' | 'setup'
  onClose: () => void
  onApplied?: (result: ApplyResult) => void
  /** The template file that was opened (openTemplateFile.ts) */
  initial: OpenedTemplate
  /** Start with "Add sample data" ticked (the "try it" paths) */
  withSamples?: boolean
}

const KIND_LABEL = { person: 'People', thing: 'Things', job: 'Jobs' } as const

/**
 * An opened template file: choose its layout (variant) if it has several,
 * review what it adds, and apply it. Keep the review and its choices bound
 * to one file, even if another one opens in the same dialog.
 */
export function ApplyStarterDialog(props: Props): React.ReactElement {
  return <FileReview key={props.initial.source.fileToken} {...props} />
}

function FileReview({ mode, onClose, onApplied, initial, withSamples }: Props): React.ReactElement {
  const { t, f } = useVocab(null)
  const trapRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)

  const chosen = initial.summary
  const source = initial.source
  const [step, setStep] = useState<Step>(chosen.variants.length > 0 ? 'variant' : 'review')
  const [variant, setVariant] = useState<string | undefined>(chosen.variants[0]?.key)
  const [preview, setPreview] = useState<StarterPreview | null>(null)
  const [lists, setLists] = useState<Set<string>>(new Set())
  const [useWords, setUseWords] = useState(mode === 'setup')
  const [useFeatures, setUseFeatures] = useState(true)
  // Starts ticked wherever a file is opened, so a template demos straight away; removing them is one click
  const [sample, setSample] = useState(withSamples ?? true)
  const [working, setWorking] = useState(false)
  const [result, setResult] = useState<ApplyResult | null>(null)
  // A newer version of the template this setup came from: update it instead of adding its lists again (6c)
  const [updating, setUpdating] = useState(false)
  const [reviewed, setReviewed] = useState<string>()

  const z = useFocusTrap(trapRef, !updating, { onEscape: working ? undefined : onClose })

  // Focus goes to the heading on each step (audit F-17)
  useEffect(() => {
    const id = setTimeout(() => {
      if (!hasLayerAbove(trapRef.current)) titleRef.current?.focus()
    }, 60)
    return () => clearTimeout(id)
  }, [step])

  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose }, [onClose])
  const { fileToken } = source
  useEffect(() => {
    if (step !== 'review') return
    let live = true
    void safeInvoke(IPC.STARTER_PREVIEW, { fileToken }, variant).then(r => {
      if (!live) return
      if (!r.ok) { toast.error(friendlyError(r.error, "We couldn't read that template file.")); closeRef.current(); return }
      setPreview(r.data)
      setLists(new Set(r.data.lists.map(l => l.key)))
    })
    return () => { live = false }
  }, [fileToken, variant, step])

  async function apply() {
    if (working || !preview || !lists.size || reviewed !== preview.review?.token) return
    setWorking(true)
    try {
      const r = await safeInvoke(IPC.STARTER_APPLY, source, {
        ...(reviewed ? { reviewed } : {}),
        lists: [...lists], applyWords: useWords && preview.words.length > 0, applyFeatures: useFeatures && preview.features.length > 0,
        sampleData: sample && preview.hasSampleData, ...(variant ? { variant } : {}),
      })
      // A lock can unmount setup while main is saving the file.
      if (!trapRef.current) return
      if (!r.ok) { toast.error(r.error === IPC_READ_ONLY ? "Templates can't be added right now." : friendlyError(r.error, "We couldn't add that template — try again")); return }
      // Main saved the month the year starts in; the window's copy follows
      if (r.data.yearStart) useSettingsStore.setState({ yearStart: r.data.yearStart })
      if (mode === 'setup') { onApplied?.(r.data); return }
      // Its lists' own words and link types too, even when the workspace's words were left alone
      await reloadAfterApply()
      if (sample && preview.hasSampleData) pulseEvents.emit('sample-data:changed')
      setResult(r.data)
      setStep('done')
      onApplied?.(r.data)
    } finally {
      setWorking(false)
    }
  }

  function open(gridId: number) {
    void useGridStore.getState().loadGrid(gridId)
    // Not router-bound: this dialog also opens during setup, outside the router
    window.location.hash = '#/grid'
    onClose()
  }

  const title = step === 'done' ? 'Added' : chosen.name
  const offer = preview?.update
  const canUpdate = offer?.kind === 'update' || offer?.kind === 'byName'

  if (updating) return <UpdateSetupDialog source={source} templateName={chosen.name} variant={variant} madeFor={chosen.madeFor} terms={chosen.terms} onClose={onClose} />
  const box = 'w-5 h-5 mt-0.5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-3 focus:ring-blue-500 flex-shrink-0'

  return (
    // During setup a stray click outside doesn't throw away the choices (audit F-18); ✕ and Esc still close
    <div className="fixed inset-0 z-[200] flex items-center-safe justify-center bg-black/50 p-4 overflow-y-auto" style={{ zIndex: z }} data-dialog-backdrop="" onClick={() => { if (!working && mode !== 'setup' && !hasLayerAbove(trapRef.current)) onClose() }}>
      {/* The steps scroll inside the panel, so the buttons at the bottom never leave the screen (UX-A-06) */}
      <div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="starter-title" onClick={e => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[calc(100vh-2rem)] flex flex-col rounded-xl bg-white dark:bg-slate-800 shadow-xl border border-slate-200 dark:border-slate-700">
        <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-200 dark:border-slate-700">
          {step === 'review' && chosen.variants.length > 0 && (
            <button type="button" disabled={working} onClick={() => { setPreview(null); setReviewed(undefined); setStep('variant') }} aria-label="Back"
              className="hit-44 p-2 rounded-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <StarterIcon name={chosen.icon} className="w-6 h-6 text-blue-600 dark:text-blue-400" />
          <div className="flex-1 min-w-0">
            <h2 id="starter-title" ref={titleRef} tabIndex={-1} className="text-xl font-semibold text-slate-900 dark:text-slate-100 focus:outline-hidden">{title}</h2>
            {chosen.madeFor && <p className="text-base font-medium text-slate-700 dark:text-slate-200" data-testid="starter-made-for">Made for {chosen.madeFor}</p>}
            {chosen.terms && (
              <details className="mt-1" data-testid="starter-terms">
                <summary className="cursor-pointer min-h-11 py-2 text-base text-blue-700 dark:text-blue-300 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">License terms for this setup</summary>
                <p tabIndex={0} className="mt-1 max-h-40 break-words focus-visible:outline-3 overflow-y-auto pr-2 whitespace-pre-line text-base text-slate-600 dark:text-slate-300">{chosen.terms}</p>
              </details>
            )}
          </div>
          <button type="button" onClick={onClose} disabled={working} aria-label="Close" className="hit-44 p-2 rounded-sm text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
        {step === 'variant' && (
          <div className="px-6 py-5 space-y-3">
            <fieldset className="space-y-2">
              <legend className="text-base font-medium text-slate-800 dark:text-slate-100 mb-2">{chosen.variantQuestion ?? 'Which describes your work best?'}</legend>
              {chosen.variants.map(v => (
                <label key={v.key} className="flex items-start gap-3 p-3 rounded-lg border border-slate-200 dark:border-slate-600 cursor-pointer has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50 dark:has-[:checked]:bg-blue-900/20" style={{ minHeight: 44 }}>
                  <input type="radio" name="starter-variant" className="w-5 h-5 mt-0.5 flex-shrink-0" checked={variant === v.key} onChange={() => setVariant(v.key)} />
                  <span className="min-w-0">
                    <span className="block text-base font-medium text-slate-900 dark:text-slate-100">
                      {v.name}
                    </span>
                    <span className="block text-base text-slate-600 dark:text-slate-300">{v.description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </div>
        )}

        {step === 'review' && (
          <fieldset disabled={working} className="min-w-0 px-6 py-5 space-y-5">
            {preview === null ? <p role="status" className="text-base text-slate-500 dark:text-slate-400">Loading…</p> : (
              <>
                {canUpdate && offer && (
                  <div className="rounded-lg border-2 border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/20 px-4 py-3 space-y-2" data-testid="starter-update-offer">
                    <p className="text-base text-slate-800 dark:text-slate-100">
                      {offer.kind === 'update'
                        ? `This is version ${offer.fileVersion} of the template your setup came from${offer.installedVersion !== null ? ` (yours is version ${offer.installedVersion})` : ''}.`
                        : `Your setup looks like it came from this template: you have ${t('list', { many: true })} with the same names.`}
                      {' '}Updating adds what's new and keeps everything you entered.
                    </p>
                    <PrimaryButton onClick={() => setUpdating(true)}>Update this setup…</PrimaryButton>
                  </div>
                )}
                {(offer?.kind === 'same' || offer?.kind === 'older') && offer.installedVersion !== null && (
                  <p className="text-base text-slate-700 dark:text-slate-200" data-testid="starter-version-note">
                    Your setup is already at version {offer.installedVersion} of this template. Adding it again makes a second set of {t('list', { many: true })}.
                  </p>
                )}
                {canUpdate && <p className="text-base font-medium text-slate-800 dark:text-slate-100">Or add its {t('list', { many: true })} as new ones, next to the ones you have:</p>}
                <fieldset className="space-y-2">
                  <legend className="text-base font-medium text-slate-800 dark:text-slate-100 mb-1">{t('list', { many: true, cap: true })} to add</legend>
                  {preview.lists.map(l => (
                    <div key={l.key}>
                      <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
                        <input type="checkbox" className={box} checked={lists.has(l.key)}
                          onChange={e => setLists(prev => { const n = new Set(prev); if (e.target.checked) n.add(l.key); else n.delete(l.key); return n })} />
                        <span>
                          <span className="block text-base font-medium text-slate-900 dark:text-slate-100">{l.finalName}</span>
                          <span className="block text-sm text-slate-600 dark:text-slate-300">
                            {KIND_LABEL[l.kind]} · {l.columns} columns{l.rules.length > 0 ? ` · deadline rules: ${l.rules.join(', ')}` : ''}
                            {l.finalName !== l.name && ` · renamed because you already have “${l.name}”`}
                          </span>
                        </span>
                      </label>
                      {l.columnNames.length > 0 && (
                        <details className="ml-8">
                          <summary className="hit-44 cursor-pointer text-base text-blue-700 dark:text-blue-300 rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">Show its columns</summary>
                          <p className="text-base text-slate-700 dark:text-slate-200 pb-1">{l.columnNames.join(', ')}</p>
                        </details>
                      )}
                    </div>
                  ))}
                </fieldset>

                {/* Both lists are internal vocabulary and both boxes are ticked on first run, so each is
                    one line with the detail a click away (UX-A-06) */}
                {preview.words.length > 0 && (
                  <div className="space-y-1">
                    <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
                      <input type="checkbox" className={box} checked={useWords} onChange={e => setUseWords(e.target.checked)} />
                      <span>
                        <span className="block text-base font-medium text-slate-900 dark:text-slate-100">Use this template's words everywhere</span>
                        <span className="block text-base text-slate-600 dark:text-slate-300">
                          {preview.words.slice(0, 3).map(w => w.proposed).join(', ')}{preview.words.length > 3 ? ` and ${preview.words.length - 3} more` : ''}
                        </span>
                      </span>
                    </label>
                    <details className="ml-8">
                      <summary className="hit-44 cursor-pointer text-base text-blue-700 dark:text-blue-300 rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">Show the words</summary>
                      <table className="text-base text-slate-700 dark:text-slate-200 pb-1">
                        <caption className="sr-only">Words that would change</caption>
                        <tbody>
                          {preview.words.map(w => (
                            <tr key={w.key}><td className="pr-3 py-0.5">{w.current}</td><td className="pr-3" aria-label="becomes">→</td><td className="font-medium">{w.proposed}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  </div>
                )}

                {preview.features.length > 0 && (
                  <div className="space-y-1">
                    <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
                      <input type="checkbox" className={box} checked={useFeatures} onChange={e => setUseFeatures(e.target.checked)} />
                      <span>
                        <span className="block text-base font-medium text-slate-900 dark:text-slate-100">Turn on the features it uses</span>
                        <span className="block text-base text-slate-600 dark:text-slate-300">
                          {preview.features.length === 1 ? '1 feature' : `${preview.features.length} features`} you can switch off later
                        </span>
                      </span>
                    </label>
                    <details className="ml-8">
                      <summary className="hit-44 cursor-pointer text-base text-blue-700 dark:text-blue-300 rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">Show the features</summary>
                      <p className="text-base text-slate-700 dark:text-slate-200 pb-1">{preview.features.map(x => f(x.label)).join(', ')}</p>
                    </details>
                  </div>
                )}

                {preview.review && (
                  <SetupReviewNotice review={preview.review} madeFor={chosen.madeFor} terms={chosen.terms} reviewed={reviewed} onReview={setReviewed} />
                )}
                {preview.yearStart && (
                  <p className="text-base text-slate-700 dark:text-slate-200" data-testid="starter-year-start">
                    {preview.yearStart.willSet
                      ? `This template counts the year from ${monthName(preview.yearStart.file)} 1, so reports' years and quarters will start in ${monthName(preview.yearStart.file)}. You can change this under "Our year starts in" in Settings.`
                      : `This template counts the year from ${monthName(preview.yearStart.file)} 1. Yours starts in ${monthName(preview.yearStart.here)} and stays that way; you can change it under "Our year starts in" in Settings.`}
                  </p>
                )}

                {preview.hasSampleData && (
                  <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
                    <input type="checkbox" className={box} checked={sample} onChange={e => setSample(e.target.checked)} />
                    <span>
                      <span className="block text-base font-medium text-slate-900 dark:text-slate-100">Add sample data</span>
                      <span className="block text-base text-slate-600 dark:text-slate-300">Practice with made-up {t('record', { many: true })}. Clear this box to start empty. You can review and remove samples in Settings under Data.</span>
                    </span>
                  </label>
                )}

                <p className="text-base text-slate-600 dark:text-slate-300">
                  Adding {t('list', { many: true })} keeps your existing {t('record', { many: true })}. Changes to words and features apply across your workspace.
                  {' '}You can delete added {t('list', { many: true })} later from the {t('list')} menu.
                </p>
              </>
            )}
          </fieldset>
        )}

        {step === 'done' && result && preview && (
          <div className="px-6 py-5 space-y-4">
            <p className="flex items-center gap-2 text-base text-slate-800 dark:text-slate-100">
              <Sparkles className="w-5 h-5 text-green-600 dark:text-green-400" aria-hidden="true" />
              {Object.keys(result.gridIds).length === 1 ? `Added 1 ${t('list')}.` : `Added ${Object.keys(result.gridIds).length} ${t('list', { many: true })}.`}
            </p>
            <ul className="space-y-2">
              {preview.lists.filter(l => result.gridIds[l.key] !== undefined).map(l => (
                <li key={l.key} className="flex items-center gap-3">
                  <span className="flex-1 text-base text-slate-900 dark:text-slate-100">{result.renamed[l.name] ?? l.name}</span>
                  <button type="button" className="btn-compact-secondary" onClick={() => open(result.gridIds[l.key]!)}>Open</button>
                </li>
              ))}
            </ul>
            {result.warnings.length > 0 && (
              <ul className="list-disc pl-5 text-sm text-amber-800 dark:text-amber-200">
                {result.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
            <p className="text-sm text-slate-600 dark:text-slate-300">You can delete these {t('list', { many: true })} later from the {t('list')} menu.</p>
            <div className="flex justify-end">
              <button type="button" className="btn-primary" onClick={onClose}>Done</button>
            </div>
          </div>
        )}
        </div>

        {step === 'variant' && (
          <div className="flex justify-end gap-2 px-6 py-4 border-t border-slate-200 dark:border-slate-700">
            <button type="button" className="btn-primary" onClick={() => setStep('review')}>Next</button>
          </div>
        )}
        {step === 'review' && (
          <div className="flex justify-end gap-2 px-6 py-4 border-t border-slate-200 dark:border-slate-700">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={working}>Cancel</button>
            <button type="button" className={canUpdate ? 'btn-secondary' : 'btn-primary'} disabled={working || preview === null || lists.size === 0 || reviewed !== preview.review?.token} onClick={() => void apply()}>
              {working ? 'Adding…' : canUpdate ? `Add as new ${t('list', { many: true })}` : 'Add'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
