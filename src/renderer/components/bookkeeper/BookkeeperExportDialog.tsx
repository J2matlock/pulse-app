/**
 * "Export for your bookkeeper…": a list's money records as a file the
 * bookkeeper imports into their own software and checks. The person picks
 * where it's going, the dates, and which column is which (Pulse guesses from
 * the columns' kinds and names), sees the first rows exactly as they'll be
 * written, and can keep the choices under a name so next month is two clicks.
 * Formats: src/shared/bookkeeper.ts and docs/bookkeeper-export-formats.md.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { BookOpenCheck, Trash2, Info } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { noteUnencryptedExport } from '../../utils/exportNotice'
import { useVocab } from '../../hooks/useVocab'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton, IconButton } from '../ui/Button'
import { DateField } from '../ui/DateField'
import {
  BOOKKEEPER_DESTINATIONS, BOOKKEEPER_RANGES, BANK_FEED_WARNING, DESTINATIONS, ROLE_WORDS, roleTakes,
  type BookkeeperDestination, type BookkeeperMatch, type BookkeeperOptions, type BookkeeperPreset, type BookkeeperPreview,
  type BookkeeperRange, type BookkeeperRole, type BookkeeperSpec,
} from '../../../shared/bookkeeper'
import { localDateString } from '../../../shared/dates'

const RANGE_WORDS: Record<typeof BOOKKEEPER_RANGES[number], string> = {
  this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter',
  this_year: 'This year', last_year: 'Last year', year_to_date: 'This year so far',
}
type RangeChoice = typeof BOOKKEEPER_RANGES[number] | 'custom' | 'all'

const LABEL = 'block text-base font-medium text-slate-700 dark:text-slate-200 mb-1'
const HELP = 'text-base text-slate-500 dark:text-slate-400 mt-1'

function rangeChoiceOf(r: BookkeeperRange | null | undefined): RangeChoice {
  if (!r) return 'last_month'
  if ('all' in r) return 'all'
  if ('from' in r) return 'custom'
  return (BOOKKEEPER_RANGES as readonly string[]).includes(r.preset) ? r.preset as RangeChoice : 'last_month'
}

interface Props { gridId: number; onClose: () => void }

export function BookkeeperExportDialog({ gridId, onClose }: Props): React.ReactElement {
  const { f } = useVocab(gridId)
  const [options, setOptions] = useState<BookkeeperOptions | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [destination, setDestination] = useState<BookkeeperDestination>('plain')
  const [match, setMatch] = useState<BookkeeperMatch>({})
  const [rangeChoice, setRangeChoice] = useState<RangeChoice>('last_month')
  const [from, setFrom] = useState<string | null>(null)
  const [to, setTo] = useState<string | null>(localDateString())
  const [includeSample, setIncludeSample] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [preview, setPreview] = useState<BookkeeperPreview | null>(null)
  const [saving, setSaving] = useState(false)

  const applyPreset = useCallback((p: BookkeeperPreset) => {
    setDestination(p.destination); setMatch(p.match); setRangeChoice(rangeChoiceOf(p.range)); setIncludeSample(!!p.includeSample); setPresetName(p.name)
    if (p.range && 'from' in p.range) { setFrom(p.range.from); setTo(p.range.to) }
  }, [])

  useEffect(() => {
    let cancelled = false
    void safeInvoke<BookkeeperOptions>(IPC.BOOKKEEPER_OPTIONS, gridId).then(r => {
      if (cancelled) return
      if (!r.ok) { setLoadError(r.error ?? "We couldn't read this list — try again"); return }
      setOptions(r.data)
      // Last month's choices, ready to use again
      if (r.data.presets[0]) applyPreset(r.data.presets[0])
      else setMatch(r.data.guesses.plain)
    })
    return () => { cancelled = true }
  }, [gridId, applyPreset])

  const d = DESTINATIONS[destination]
  const twoColumns = match.moneyIn != null || match.moneyOut != null
  const range: BookkeeperRange | null = rangeChoice === 'all' ? { all: true }
    : rangeChoice === 'custom' ? (from && to ? { from, to } : null)
      : { preset: rangeChoice }
  const spec: BookkeeperSpec | null = range ? { destination, match, range, ...(includeSample ? { includeSample } : {}) } : null
  const specKey = JSON.stringify(spec)

  // The preview follows the choices; specKey stands for spec, which is rebuilt every render
  const loaded = options !== null
  useEffect(() => {
    const current = JSON.parse(specKey) as BookkeeperSpec | null
    if (!loaded || !current) { setPreview(null); return }
    let cancelled = false
    const timer = setTimeout(() => {
      void safeInvoke<BookkeeperPreview>(IPC.BOOKKEEPER_PREVIEW, gridId, current).then(r => { if (!cancelled && r.ok) setPreview(r.data) })
    }, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [specKey, loaded, gridId])

  const columnsFor = (role: BookkeeperRole) => (options?.columns ?? []).filter(c => roleTakes(role, c.kind))
  const setRole = (role: BookkeeperRole, v: string) => setMatch(m => ({ ...m, [role]: v ? Number(v) : null }))

  const changeDestination = (next: BookkeeperDestination) => {
    setDestination(next)
    // Fill in what the new destination needs from Pulse's guesses, keeping what was chosen
    if (options) setMatch(m => {
      const out: BookkeeperMatch = { ...options.guesses[next] }
      for (const k of Object.keys(m) as Array<keyof BookkeeperMatch>) if (m[k] != null) (out as Record<string, unknown>)[k] = m[k]
      return out
    })
  }

  const roleSelect = (role: BookkeeperRole, required: boolean) => {
    const cols = columnsFor(role)
    const id = `bk-${role}`
    return (
      <div key={role}>
        <label htmlFor={id} className={LABEL}>{ROLE_WORDS[role].label}{required ? ' (needed)' : ''}</label>
        <select id={id} className="input w-full" value={match[role] != null ? String(match[role]) : ''} onChange={e => setRole(role, e.target.value)}>
          <option value="">{required ? 'Choose a column…' : '(none)'}</option>
          {cols.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <p className={HELP}>{f(ROLE_WORDS[role].help)}</p>
      </div>
    )
  }

  async function savePresetNow() {
    const name = presetName.trim()
    if (!name) { toast.error('Give these choices a name first.'); return }
    const res = await safeInvoke<BookkeeperPreset[]>(IPC.BOOKKEEPER_PRESET_SAVE, gridId, { name, destination, match, range, ...(includeSample ? { includeSample } : {}) })
    if (!res.ok) { toast.error(res.error ?? "We couldn't save those choices — try again"); return }
    setOptions(o => o ? { ...o, presets: res.data } : o)
    toast.success(`Saved as “${name}”. Next time it's ready when you open this.`)
  }

  async function removePreset(name: string) {
    const res = await safeInvoke<BookkeeperPreset[]>(IPC.BOOKKEEPER_PRESET_DELETE, gridId, name)
    if (res.ok) setOptions(o => o ? { ...o, presets: res.data } : o)
  }

  async function saveFile() {
    if (!spec) return
    setSaving(true)
    try {
      const res = await safeInvoke<{ filePath: string; count: number } | null>(IPC.BOOKKEEPER_EXPORT, gridId, spec)
      if (!res.ok) { toast.error(res.error ?? "We couldn't save the file — try again"); return }
      if (!res.data) return
      noteUnencryptedExport()
      toast.success(`Saved ${res.data.count} ${res.data.count === 1 ? 'line' : 'lines'} for your bookkeeper.`)
      onClose()
    } finally { setSaving(false) }
  }

  const skippedWords = useMemo(() => {
    if (!preview) return ''
    const s = preview.skipped
    const parts = [
      s.noDate ? `${s.noDate} with no date` : '', s.noAmount ? `${s.noAmount} with no amount` : '',
      s.negative ? `${s.negative} below zero (refunds and discounts can't go on an invoice)` : '',
      s.incomplete ? `${s.incomplete} missing the invoice number or customer` : '',
    ].filter(Boolean)
    return parts.length ? `Left out: ${parts.join(', ')}.` : ''
  }, [preview])

  const canSave = !!spec && !!preview && preview.refusals.length === 0 && preview.count > 0

  return (
    <Dialog open onClose={onClose} size="xl" title="Export for your bookkeeper"
      icon={<BookOpenCheck className="w-5 h-5 mt-3 text-blue-500" aria-hidden="true" />}
      footer={<>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={() => void saveFile()} disabled={!canSave} busy={saving}>Save the file…</PrimaryButton>
      </>}>
      {loadError ? <p role="alert" className="text-base text-red-700 dark:text-red-300">{loadError}</p> : !options ? <p className="text-base text-slate-500">Loading…</p> : (
        <div className="space-y-6">
          <p className="flex items-start gap-2 text-base text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-900/40 rounded-lg p-3">
            <Info className="w-4 h-4 mt-1 flex-shrink-0 text-blue-500" aria-hidden="true" />
            <span>{"This makes a file for your bookkeeper to import into their software and check. It isn't a tax return or a set of books. Nothing is sent anywhere: the file is saved where you choose."}</span>
          </p>

          {options.presets.length > 0 && (
            <div>
              <label htmlFor="bk-preset" className={LABEL}>Use choices you saved</label>
              <div className="flex flex-wrap items-center gap-2">
                <select id="bk-preset" className="input w-auto" value={options.presets.some(p => p.name === presetName) ? presetName : ''}
                  onChange={e => { const p = options.presets.find(x => x.name === e.target.value); if (p) applyPreset(p) }}>
                  <option value="">Choose…</option>
                  {options.presets.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
                </select>
                {options.presets.some(p => p.name === presetName) && (
                  <IconButton label={`Delete “${presetName}”`} icon={<Trash2 />} onClick={() => void removePreset(presetName)} />
                )}
              </div>
            </div>
          )}

          <div>
            <label htmlFor="bk-destination" className={LABEL}>{"Where it's going"}</label>
            <select id="bk-destination" className="input w-full" value={destination} onChange={e => changeDestination(e.target.value as BookkeeperDestination)}>
              {BOOKKEEPER_DESTINATIONS.map(x => <option key={x} value={x}>{DESTINATIONS[x].label}</option>)}
            </select>
            <p className={HELP}>{d.about}</p>
            {d.bankFeed && <p className="text-base text-amber-800 dark:text-amber-300 mt-1" data-testid="bookkeeper-bank-feed">{BANK_FEED_WARNING}</p>}
          </div>

          <div>
            <label htmlFor="bk-range" className={LABEL}>Which dates</label>
            <select id="bk-range" className="input w-auto" value={rangeChoice} onChange={e => setRangeChoice(e.target.value as RangeChoice)}>
              {BOOKKEEPER_RANGES.map(r => <option key={r} value={r}>{RANGE_WORDS[r]}</option>)}
              <option value="custom">Choose dates…</option>
              <option value="all">Every date</option>
            </select>
            {rangeChoice === 'custom' && (
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <DateField aria-label="From" value={from} onCommit={v => setFrom(v)} />
                <span className="text-base text-slate-700 dark:text-slate-200">to</span>
                <DateField aria-label="To" value={to} onCommit={v => setTo(v)} />
              </div>
            )}
            <p className={HELP}>By the date column below. This year and last year follow Settings → “Our year starts in”.</p>
          </div>

          <fieldset className="space-y-4">
            <legend className="text-xl font-semibold text-slate-800 dark:text-slate-100 mb-2">Match the columns</legend>
            {roleSelect('date', true)}
            <div>
              <p className={LABEL}>The money</p>
              <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                <input type="radio" name="bk-money" className="w-5 h-5" checked={!twoColumns}
                  onChange={() => setMatch(m => ({ ...m, moneyIn: null, moneyOut: null, amount: m.amount ?? options.guesses[destination].amount ?? null }))} />
                One amount column
              </label>
              <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                <input type="radio" name="bk-money" className="w-5 h-5" checked={twoColumns}
                  onChange={() => setMatch(m => ({ ...m, amount: null, amountIsOut: false, moneyIn: m.amount ?? columnsFor('moneyIn')[0]?.id ?? null }))} />
                Money in and money out in two columns
              </label>
            </div>
            {twoColumns ? <>{roleSelect('moneyIn', false)}{roleSelect('moneyOut', false)}</> : (
              <>
                {roleSelect('amount', true)}
                <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" className="w-5 h-5" checked={!!match.amountIsOut} onChange={e => setMatch(m => ({ ...m, amountIsOut: e.target.checked }))} />
                  These amounts are money paid out
                </label>
                <p className={HELP}>Tick this for a list of bills or expenses, so they're written as money out. A minus amount in the column (a refund) is turned around too.</p>
              </>
            )}
            {d.roles.filter(r => r !== 'date').map(r => roleSelect(r, d.required.includes(r)))}
          </fieldset>

          {options.hasSample && (
            <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
              <input type="checkbox" className="w-5 h-5" checked={includeSample} onChange={e => setIncludeSample(e.target.checked)} />
              {f('Include sample {record:many}')}
            </label>
          )}

          <section aria-labelledby="bk-preview-heading">
            <h3 id="bk-preview-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100 mb-2">The file</h3>
            {preview?.refusals.length ? (
              <ul role="status" className="space-y-1 text-base text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/20 rounded-lg p-3">
                {preview.refusals.map(r => <li key={r}>{r}</li>)}
              </ul>
            ) : preview ? (
              <>
                <p className="text-base text-slate-700 dark:text-slate-200 mb-2">
                  {preview.count} {preview.count === 1 ? 'line' : 'lines'}
                  {(() => {
                    const amtIdx = preview.headers.findIndex(h => /amount/i.test(h))
                    const creditIdx = preview.headers.findIndex(h => /^credit$/i.test(h))
                    const debitIdx = preview.headers.findIndex(h => /^debit$/i.test(h))
                    if (preview.count === preview.rows.length && preview.rows.length > 0 && (amtIdx >= 0 || creditIdx >= 0 || debitIdx >= 0)) {
                      let sum = 0
                      for (const r of preview.rows) {
                        if (amtIdx >= 0) sum += Number(String(r[amtIdx] ?? '').replace(/[^0-9.-]/g, '')) || 0
                        else {
                          sum += Number(String(r[creditIdx] ?? '').replace(/[^0-9.-]/g, '')) || 0
                          sum -= Number(String(r[debitIdx] ?? '').replace(/[^0-9.-]/g, '')) || 0
                        }
                      }
                      const formatted = sum.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
                      return ` · Total: ${formatted}`
                    }
                    return ''
                  })()}
                  {preview.count > preview.rows.length ? `; the first ${preview.rows.length} as they'll be written:` : ", as they'll be written:"} {skippedWords}
                </p>
                <div className="overflow-x-auto rounded-lg border border-slate-300 dark:border-slate-600">
                  <table data-testid="bookkeeper-preview" className="text-base font-mono whitespace-nowrap">
                    <thead><tr>{preview.headers.map(h => <th key={h} className="px-2 py-1 text-left border-b border-slate-300 dark:border-slate-600">{h}</th>)}</tr></thead>
                    <tbody>{preview.rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} className="px-2 py-1 border-b border-slate-200 dark:border-slate-700">{c}</td>)}</tr>)}</tbody>
                  </table>
                </div>
                {d.dates === 'workspace' && (
                  <p className={HELP}>Dates are written like {options.dateExample} (Settings → Appearance → Date format). Choose the same format in {d.vendor} when it asks.</p>
                )}
              </>
            ) : null}
          </section>

          <div>
            <label htmlFor="bk-preset-name" className={LABEL}>Keep these choices as</label>
            <div className="flex flex-wrap items-center gap-2">
              <input id="bk-preset-name" className="input w-auto" maxLength={80} placeholder="Monthly for the bookkeeper" value={presetName} onChange={e => setPresetName(e.target.value)} />
              <SecondaryButton onClick={() => void savePresetNow()}>Keep them</SecondaryButton>
            </div>
            <p className={HELP}>{f("Next time you open this for the {list}, they're filled in, so it's two clicks.")}</p>
          </div>
        </div>
      )}
    </Dialog>
  )
}
