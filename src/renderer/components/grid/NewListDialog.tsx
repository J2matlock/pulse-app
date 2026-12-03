/**
 * "New list": name, what it holds, its words, and what to start with
 * (plans/generalization/W02-list-kinds.md §6). Replaces the name-only prompt.
 */
import React, { useMemo, useState } from 'react'
import { Grid3X3 } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { RecordKind } from '../../../shared/types'
import { guessArticle, resolveVocab, VOCAB_WORD_MAX } from '../../../shared/vocab'
import { wordsFromListName } from '../../../shared/listWords'
import { safeInvoke } from '../../utils/safeInvoke'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { useVocab } from '../../hooks/useVocab'
import { useGridStore } from '../../stores/gridStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { RECORD_KINDS, SUGGESTIONS } from '../../views/setup/GuidedBlankStart'
import { friendlyError } from '../../utils/friendlyError'
import { ExplainOptions } from '../help/ExplainOptions'
import { queueGridAction } from '../../events'

type StartWith = 'empty' | 'suggested' | 'spreadsheet' | 'file'

interface Props {
  onClose: () => void
  /** The new list was made; the caller opens it (and opens ImportWizard when openImport is true) */
  onCreated: (gridId: number, opts?: { openImport?: boolean }) => void
  /** "From a template file": the caller opens the file chooser */
  onOpenTemplateFile: () => void
}

const label = 'block text-base font-semibold text-slate-800 dark:text-slate-100 mb-1'

export function NewListDialog({ onClose, onCreated, onOpenTemplateFile }: Props): React.ReactElement {
  const { t } = useVocab(null)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<RecordKind>('person')
  // Words follow the name until the person types their own
  const [words, setWords] = useState<{ one: string; many: string } | null>(null)
  const [startWith, setStartWith] = useState<StartWith>('suggested')
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const guessed = useMemo(() => wordsFromListName(name), [name])
  const one = words?.one ?? (name.trim() ? guessed.one : '')
  const many = words?.many ?? (name.trim() ? guessed.many : '')
  const suggestions = SUGGESTIONS[kind]

  async function create() {
    const trimmed = name.trim()
    if (!trimmed) { setError(`Give the ${t('list')} a name.`); return }
    if (!one.trim() || !many.trim()) { setError('Fill in both words.'); return }
    setBusy(true)
    setError(null)
    try {
      let gridId: number
      if (startWith === 'suggested') {
        // The first suggestion always stays: it names each record
        const cols = suggestions.filter((s, i) => i === 0 || !unchecked.has(s.name))
        const res = await safeInvoke(IPC.ONBOARDING_SETUP_GRID, {
          gridName: trimmed,
          columns: cols.map((c, i) => ({
            name: c.name, type: c.type, isNameCol: i === 0,
            ...(c.type === 'dropdown' ? { config: JSON.stringify({ options: c.options ?? ['Yes', 'No'] }) } : {}),
          })),
        })
        if (!res.ok) { setError(`We couldn't create the ${t('list')} — try again`); return }
        gridId = res.data.gridId
      } else {
        const res = await safeInvoke(IPC.GRID_CREATE, trimmed)
        if (!res.ok) { setError(`We couldn't create the ${t('list')} — try again`); return }
        gridId = Number(res.data)
      }

      // A list only keeps its own words when they differ from the workspace's
      const ws = resolveVocab(useWorkspaceStore.getState().vocab).record
      const sameWords = one.trim().toLowerCase() === ws.one.toLowerCase() && many.trim().toLowerCase() === ws.many.toLowerCase()
      const settings = await safeInvoke(IPC.GRID_SETTINGS_UPDATE, gridId, {
        record_kind: kind,
        ...(sameWords ? {} : { vocab: { record: { one: one.trim(), many: many.trim(), article: guessArticle(one) } } }),
      })
      if (!settings.ok) toast.error(friendlyError(settings.error))

      await useGridStore.getState().loadGridList()
      await useWorkspaceStore.getState().load()
      if (startWith === 'spreadsheet') {
        queueGridAction({ kind: 'open-import', gridId, fresh: true })
        onCreated(gridId, { openImport: true })
      } else {
        onCreated(gridId)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    // Fits a 768px-high screen: the body scrolls, the title and Create stay in view (UX-B-16)
    <Dialog open onClose={onClose} size="xl"
      icon={<Grid3X3 className="w-6 h-6 mt-2 text-blue-600 dark:text-blue-400" aria-hidden="true" />}
      title={<>New {t('list')}</>}
      footer={<>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        {startWith === 'file' ? (
          <PrimaryButton onClick={onOpenTemplateFile}>Open a template file…</PrimaryButton>
        ) : (
          <PrimaryButton disabled={busy} onClick={() => void create()}>{busy ? 'Creating…' : `Create ${t('list')}`}</PrimaryButton>
        )}
      </>}>
      <ExplainOptions topic="list-new" className="mb-3" />
      <div className="space-y-6" data-testid="new-list-body">
        <div>
          <label htmlFor="new-list-name" className={label}>{t('list', { cap: true })} name</label>
          <input id="new-list-name" className="input w-full" maxLength={200} autoFocus placeholder="e.g. Vehicles"
            value={name} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && startWith !== 'file') { e.preventDefault(); void create() } }} />
        </div>

        <fieldset>
          <legend className={label}>What does it hold?</legend>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {RECORD_KINDS.map(k => (
              <label key={k.kind} className="flex items-start gap-2 p-3 rounded-lg border-2 border-slate-200 dark:border-slate-600 cursor-pointer has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50 dark:has-[:checked]:bg-blue-900/20" style={{ minHeight: 44 }}>
                <input type="radio" name="new-list-kind" className="w-5 h-5 mt-0.5" checked={kind === k.kind}
                  onChange={() => { setKind(k.kind); setUnchecked(new Set()) }} />
                <span>
                  <span className="block text-base font-semibold text-slate-900 dark:text-slate-100">{k.label}</span>
                  <span className="block text-sm text-slate-600 dark:text-slate-300">{k.example}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={label}>What do you call one of them? And more than one?</legend>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-list-one" className="block text-base text-slate-700 dark:text-slate-200 mb-1">One</label>
              <input id="new-list-one" className="input w-full" maxLength={VOCAB_WORD_MAX} value={one}
                onChange={e => setWords({ one: e.target.value, many })} />
            </div>
            <div>
              <label htmlFor="new-list-many" className="block text-base text-slate-700 dark:text-slate-200 mb-1">More than one</label>
              <input id="new-list-many" className="input w-full" maxLength={VOCAB_WORD_MAX} value={many}
                onChange={e => setWords({ one, many: e.target.value })} />
            </div>
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className={label}>Start with</legend>
          {([
            ['suggested', 'Suggested columns', 'A few columns that suit what it holds. You can change them any time.'],
            ['empty', 'Just a name column', 'Add your own columns afterwards.'],
            ['spreadsheet', 'A spreadsheet (Excel or CSV)', 'Bring in an existing spreadsheet and match its columns.'],
            ['file', 'A template file', `A setup someone made for you, with its ${t('list', { many: true })}, columns and deadline rules. The file ends in .pulse.`],
          ] as const).map(([value, title, desc]) => (
            <label key={value} className="flex items-start gap-2 cursor-pointer" style={{ minHeight: 44 }}>
              <input type="radio" name="new-list-start" className="w-5 h-5 mt-0.5" checked={startWith === value} onChange={() => setStartWith(value)} />
              <span>
                <span className="block text-base font-medium text-slate-900 dark:text-slate-100">{title}</span>
                <span className="block text-sm text-slate-600 dark:text-slate-300">{desc}</span>
              </span>
            </label>
          ))}
          {startWith === 'suggested' && (
            <div className="flex flex-wrap gap-x-5 gap-y-1 pl-7" aria-label="Suggested columns">
              {suggestions.map((s, i) => (
                <label key={s.name} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                  <input type="checkbox" className="w-5 h-5" disabled={i === 0} checked={i === 0 || !unchecked.has(s.name)}
                    onChange={e => setUnchecked(prev => {
                      const next = new Set(prev)
                      if (e.target.checked) next.delete(s.name); else next.add(s.name)
                      return next
                    })} />
                  {s.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        {error && <p role="alert" className="text-base text-red-700 dark:text-red-300">{error}</p>}
      </div>
    </Dialog>
  )
}
