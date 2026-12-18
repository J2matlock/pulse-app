/**
 * "Insert a table…" in the letter editor: a table of the records linked to
 * the letter's record (charges, payments, visits…), with the columns, which
 * ones, the order, totals and lines under it chosen in plain words, and a
 * live preview filled in for a real record. It writes the {{table: … }}
 * placeholder (src/shared/letterTable.ts), which a person can also read or type.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { Table2, Plus, X } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { useVocab } from '../../hooks/useVocab'
import { Dialog } from '../../components/ui/Dialog'
import { PrimaryButton, SecondaryButton, IconButton } from '../../components/ui/Button'
import {
  writeTableBlock, isNumeric, opNeedsValue, cleanTableText, farName, hasPeriodStart, TABLE_LIMITS, CARRIED_LABEL,
  type TableScope, type TableColumnInfo, type TableOp, type TablePeriod, type TablePreview, type TableBlock,
} from '../../../shared/letterTable'

const OP_LABEL: Record<TableOp, string> = {
  is: 'is', is_not: 'is not', ticked: 'is ticked', not_ticked: 'is not ticked',
  more: 'is more than', less: 'is less than', at_least: 'is at least', at_most: 'is at most',
}

/** The conditions a column of this kind can have */
function opsFor(c: TableColumnInfo | undefined): TableOp[] {
  if (!c) return []
  if (c.kind === 'yesno') return ['ticked', 'not_ticked']
  if (isNumeric(c.kind)) return ['is', 'more', 'less', 'at_least', 'at_most']
  return ['is', 'is_not']
}

type When = '' | TablePeriod

const FIELD = 'input w-full'
const LABEL = 'block text-base font-medium text-slate-700 dark:text-slate-200 mb-1'
const HELP = 'text-base text-slate-500 dark:text-slate-400 mt-1'

interface Props {
  gridId: number
  onInsert: (placeholder: string) => void
  onClose: () => void
}

export function InsertTableDialog({ gridId, onInsert, onClose }: Props): React.ReactElement {
  const { t, f } = useVocab(gridId)
  const [scope, setScope] = useState<TableScope | null>(null)
  const [linkLabel, setLinkLabel] = useState('')
  const [show, setShow] = useState<string[]>([])
  const [only, setOnly] = useState<Array<{ column: string; op: TableOp; value: string }>>([])
  const [when, setWhen] = useState<When>('')
  const [periodCol, setPeriodCol] = useState('')
  const [days, setDays] = useState('30')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [sortCol, setSortCol] = useState('')
  const [newest, setNewest] = useState(false)
  const [totals, setTotals] = useState<string[]>([])
  const [running, setRunning] = useState<{ on: boolean; column: string; minus: string; label: string }>({ on: false, column: '', minus: '', label: '' })
  // "Balance carried forward": a first line with the running total of everything before the period
  const [carried, setCarried] = useState<{ on: boolean; label: string }>({ on: false, label: '' })
  const [then, setThen] = useState<Array<{ column: string; label: string }>>([])
  const [empty, setEmpty] = useState('')
  const [preview, setPreview] = useState<TablePreview | null>(null)

  useEffect(() => {
    let cancelled = false
    void safeInvoke(IPC.LETTER_TABLE_OPTIONS, gridId).then(r => {
      if (cancelled || !r.ok) return
      setScope(r.data)
      if (r.data.links[0]) setLinkLabel(r.data.links[0].label)
    })
    return () => { cancelled = true }
  }, [gridId])

  const link = scope?.links.find(l => l.label === linkLabel)
  const cols = useMemo(() => (link?.columns ?? []).filter(c => c.kind !== null), [link])
  const dates = cols.filter(c => c.kind === 'date')
  const numbers = cols.filter(c => isNumeric(c.kind))
  const ownDates = (scope?.own ?? []).filter(c => c.kind === 'date')
  const ownShown = (scope?.own ?? []).filter(c => c.kind !== null)
  const byName = (name: string) => cols.find(c => c.name === name)

  // A new link starts the choices over, with a date column first if it has one
  useEffect(() => {
    if (!link) return
    const usable = link.columns.filter(c => c.kind !== null)
    const firstDate = usable.find(c => c.kind === 'date')
    const firstMoney = usable.find(c => isNumeric(c.kind))
    setShow(usable.slice(0, 3).map(c => c.name))
    setOnly([]); setWhen(''); setPeriodCol(firstDate?.name ?? ''); setSortCol(firstDate?.name ?? ''); setNewest(false)
    setTotals(firstMoney && usable.slice(0, 3).includes(firstMoney) ? [firstMoney.name] : [])
    setRunning({ on: false, column: firstMoney?.name ?? '', minus: '', label: '' })
    setCarried({ on: false, label: '' })
  }, [link])

  const period: TableBlock['period'] = when && periodCol && (when !== 'between' || (from && to))
    ? { column: periodCol, when, ...(when === 'last_days' ? { days: Math.min(TABLE_LIMITS.days, Math.max(1, Number(days) || 30)) } : {}), ...(when === 'between' ? { from, to } : {}) }
    : null
  const canCarry = running.on && !!running.column && hasPeriodStart(period?.when)
  const block: TableBlock | null = link && show.length && (!when || period) ? {
    link: link.label,
    show,
    only: only.filter(o => o.column && (!opNeedsValue(o.op) || o.value.trim())).map(o => ({ column: o.column, op: o.op, value: opNeedsValue(o.op) ? o.value.trim() : null })),
    period,
    sort: sortCol ? { column: sortCol, newest } : null,
    totals: totals.filter(n => show.includes(n)),
    running: running.on && running.column ? { column: running.column, minus: running.minus || null, label: cleanTableText(running.label) || null } : null,
    ...(carried.on && canCarry ? { carried: { label: cleanTableText(carried.label) || null } } : {}),
    then: then.filter(x => x.column).map(x => ({ column: x.column, label: cleanTableText(x.label) || null })),
    empty: cleanTableText(empty) || null,
  } : null
  const placeholder = block ? writeTableBlock(block) : null

  // The preview follows the choices, a moment after the last change
  useEffect(() => {
    if (!placeholder) { setPreview(null); return }
    let cancelled = false
    const timer = setTimeout(() => {
      void safeInvoke(IPC.LETTER_TABLE_PREVIEW, gridId, placeholder, null).then(r => { if (!cancelled && r.ok) setPreview(r.data) })
    }, 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [placeholder, gridId])

  const toggle = (list: string[], name: string, max = 99) => list.includes(name) ? list.filter(n => n !== name) : list.length < max ? [...list, name] : list
  const records = t('record', { many: true })

  return (
    <Dialog open onClose={onClose} size="xl" title="Insert a table"
      icon={<Table2 className="w-5 h-5 mt-3 text-blue-500" aria-hidden="true" />}
      description={f('A table of the {record:many} linked to each one the letter is for, like charges and payments on a statement.')}
      footer={<>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton disabled={!placeholder || !!preview?.problem} onClick={() => { if (placeholder) { onInsert(placeholder); onClose() } }}>Insert table</PrimaryButton>
      </>}>
      {!scope ? <p className="text-base text-slate-500">Loading…</p> : scope.links.length === 0 ? (
        <p className="text-base text-slate-700 dark:text-slate-200">
          {f('This {list} has no links to another {list} yet. Link it to the {list} that holds the charges or payments first, then a letter can list them.')}
        </p>
      ) : (
        <div className="space-y-6">
          <div>
            <label htmlFor="table-link" className={LABEL}>{f('List the {record:many} linked through')}</label>
            <select id="table-link" className={FIELD} value={linkLabel} onChange={e => setLinkLabel(e.target.value)}>
              {scope.links.map(l => <option key={l.label} value={l.label}>{l.label} ({l.listName})</option>)}
            </select>
          </div>

          <fieldset>
            <legend className={LABEL}>Columns to show</legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
              {cols.map(c => (
                <label key={c.name} className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" className="w-5 h-5" checked={show.includes(c.name)} onChange={() => setShow(s => toggle(s, c.name, TABLE_LIMITS.show))} />
                  {c.name}
                </label>
              ))}
            </div>
            {(link?.far ?? []).map(g => (
              <fieldset key={g.link} className="mt-2">
                <legend className="text-base text-slate-700 dark:text-slate-200">From each one&apos;s {g.link} ({g.listName})</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
                  {g.columns.filter(c => c.kind !== null).map(c => {
                    const n = farName(g.link, c.name)
                    return (
                      <label key={n} className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input type="checkbox" className="w-5 h-5" checked={show.includes(n)} onChange={() => setShow(s => toggle(s, n, TABLE_LIMITS.show))} />
                        {c.name}
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            ))}
            <p className={HELP}>In the order you tick them, up to {TABLE_LIMITS.show}, so the table fits the page.{link?.far?.length ? ' A column from each one\'s own link shows what that one record holds, like the address of the job\'s property.' : ''}</p>
          </fieldset>

          <fieldset>
            <legend className={LABEL}>Only include those where</legend>
            {only.map((o, i) => {
              const ops = opsFor(byName(o.column))
              return (
                <div key={i} className="flex flex-wrap items-center gap-2 mb-2">
                  <select aria-label="Column" className="input w-auto" value={o.column}
                    onChange={e => { const c = byName(e.target.value); setOnly(xs => xs.map((x, k) => k === i ? { column: e.target.value, op: opsFor(c)[0] ?? 'is', value: '' } : x)) }}>
                    {cols.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                  <select aria-label="Condition" className="input w-auto" value={o.op} onChange={e => setOnly(xs => xs.map((x, k) => k === i ? { ...x, op: e.target.value as TableOp } : x))}>
                    {ops.map(op => <option key={op} value={op}>{OP_LABEL[op]}</option>)}
                  </select>
                  {opNeedsValue(o.op) && (
                    <input aria-label="Value" className="input w-auto" value={o.value} inputMode={isNumeric(byName(o.column)?.kind) && o.op !== 'is' ? 'decimal' : undefined}
                      onChange={e => setOnly(xs => xs.map((x, k) => k === i ? { ...x, value: e.target.value } : x))} />
                  )}
                  <IconButton label="Remove this condition" icon={<X />} onClick={() => setOnly(xs => xs.filter((_, k) => k !== i))} />
                </div>
              )
            })}
            {only.length < TABLE_LIMITS.only && cols.length > 0 && (
              <SecondaryButton icon={<Plus className="w-4 h-4" />} onClick={() => { const c = cols[0]!; setOnly(xs => [...xs, { column: c.name, op: opsFor(c)[0] ?? 'is', value: '' }]) }}>
                Add a condition
              </SecondaryButton>
            )}
            <p className={HELP}>{f('Leave this empty to list every linked {record}. Those in the Trash are never listed. Archived ones are left out too, unless the table keeps a running total: then they still count toward the balance.')}</p>
          </fieldset>

          {dates.length > 0 && (
            <fieldset>
              <legend className={LABEL}>Which dates</legend>
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Which dates" className="input w-auto" value={when} onChange={e => setWhen(e.target.value as When)}>
                  <option value="">Any date</option>
                  <option value="through_today">Through today</option>
                  <option value="month_to_date">Month to date</option>
                  <option value="this_month">This month</option>
                  <option value="last_month">Last month</option>
                  <option value="this_year">This year</option>
                  <option value="last_days">The last … days</option>
                  {ownDates.length >= 2 && <option value="between">{f('Between two dates of the {record}')}</option>}
                </select>
                {when && (
                  <>
                    <span className="text-base text-slate-700 dark:text-slate-200">by</span>
                    <select aria-label="Date column" className="input w-auto" value={periodCol} onChange={e => setPeriodCol(e.target.value)}>
                      {dates.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </select>
                  </>
                )}
                {when === 'last_days' && <input aria-label="Days" className="input w-24" inputMode="numeric" value={days} onChange={e => setDays(e.target.value.replace(/\D/g, '').slice(0, 4))} />}
                {when === 'between' && (
                  <>
                    <select aria-label="From" className="input w-auto" value={from} onChange={e => setFrom(e.target.value)}>
                      <option value="">From…</option>
                      {ownDates.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </select>
                    <select aria-label="To" className="input w-auto" value={to} onChange={e => setTo(e.target.value)}>
                      <option value="">To…</option>
                      {ownDates.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </select>
                  </>
                )}
              </div>
              <p className={HELP}>
                {when === 'between' ? 'Choose the start and end dates for each letter.'
                  : when === 'this_year' ? 'This year follows Settings → “Our year starts in”.'
                  : when === 'through_today' ? 'Includes every dated entry up to and including today. Entries with no date are left out.'
                  : when === 'month_to_date' ? 'Includes entries dated from the first of this month through today.'
                  : when === 'this_month' ? 'Includes the whole calendar month. Choose "Month to date" to stop at today.'
                  : when ? 'Entries with no date are left out.'
                  : '"Any date" includes entries with no date. Choose "Through today" for dated entries up to today.'}
              </p>
            </fieldset>
          )}

          {dates.length > 0 && (
            <div>
              <label htmlFor="table-sort" className={LABEL}>Order</label>
              <div className="flex flex-wrap items-center gap-2">
                <select id="table-sort" className="input w-auto" value={sortCol} onChange={e => setSortCol(e.target.value)}>
                  <option value="">{f('As in the {list}')}</option>
                  {dates.map(c => <option key={c.name} value={c.name}>By {c.name}</option>)}
                </select>
                {sortCol && (
                  <select aria-label="Oldest or newest first" className="input w-auto" value={newest ? 'newest' : 'oldest'} onChange={e => setNewest(e.target.value === 'newest')}>
                    <option value="oldest">Oldest first</option>
                    <option value="newest">Newest first</option>
                  </select>
                )}
              </div>
            </div>
          )}

          {numbers.length > 0 && (
            <fieldset>
              <legend className={LABEL}>Totals</legend>
              {numbers.filter(c => show.includes(c.name)).map(c => (
                <label key={c.name} className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" className="w-5 h-5" checked={totals.includes(c.name)} onChange={() => setTotals(s => toggle(s, c.name))} />
                  Add up {c.name}
                </label>
              ))}
              <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                <input type="checkbox" className="w-5 h-5" checked={running.on} onChange={() => setRunning(r => ({ ...r, on: !r.on }))} />
                Add a running total column
              </label>
              {running.on && (
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="Running total of" className="input w-auto" value={running.column} onChange={e => setRunning(r => ({ ...r, column: e.target.value }))}>
                    {numbers.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                  <select aria-label="Minus" className="input w-auto" value={running.minus} onChange={e => setRunning(r => ({ ...r, minus: e.target.value }))}>
                    <option value="">(nothing taken off)</option>
                    {numbers.filter(c => c.name !== running.column).map(c => <option key={c.name} value={c.name}>minus {c.name}</option>)}
                  </select>
                  <input aria-label="Running total heading" className="input w-auto" placeholder="Running total" value={running.label} onChange={e => setRunning(r => ({ ...r, label: e.target.value }))} />
                </div>
              )}
              {canCarry && (
                <>
                  <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input type="checkbox" className="w-5 h-5" checked={carried.on} onChange={() => setCarried(c => ({ ...c, on: !c.on }))} />
                    Start with the balance carried forward
                  </label>
                  {carried.on && (
                    <input aria-label="Balance carried forward label" className="input w-auto" placeholder={CARRIED_LABEL} value={carried.label} onChange={e => setCarried(c => ({ ...c, label: e.target.value }))} />
                  )}
                  <p className={HELP}>A first line with the running total of everything before the period, so a statement for one month opens with what was owed before it.</p>
                </>
              )}
              <p className={HELP}>{f('A running total adds each row to the ones before it, in the order above, like a balance on a ledger. Use “minus” when charges and payments are in two columns. Archived {record:many} still count toward it.')}</p>
            </fieldset>
          )}

          <fieldset>
            <legend className={LABEL}>{f('Lines under the table, from the {record}')}</legend>
            {then.map((x, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 mb-2">
                <select aria-label="Column" className="input w-auto" value={x.column} onChange={e => setThen(xs => xs.map((y, k) => k === i ? { ...y, column: e.target.value } : y))}>
                  {ownShown.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                </select>
                <input aria-label="Shown as" className="input w-auto" placeholder={x.column || 'Label'} value={x.label} onChange={e => setThen(xs => xs.map((y, k) => k === i ? { ...y, label: e.target.value } : y))} />
                <IconButton label="Remove this line" icon={<X />} onClick={() => setThen(xs => xs.filter((_, k) => k !== i))} />
              </div>
            ))}
            {then.length < TABLE_LIMITS.then && ownShown.length > 0 && (
              <SecondaryButton icon={<Plus className="w-4 h-4" />} onClick={() => setThen(xs => [...xs, { column: (ownShown.find(c => isNumeric(c.kind)) ?? ownShown[0]!).name, label: '' }])}>
                Add a line
              </SecondaryButton>
            )}
            <p className={HELP}>{f('For example “Balance carried forward” or “Amount due”, taken from a column of the {record} the letter is for.')}</p>
          </fieldset>

          <div>
            <label htmlFor="table-empty" className={LABEL}>{"When there's nothing to list, say"}</label>
            <input id="table-empty" className={FIELD} value={empty} maxLength={TABLE_LIMITS.text} placeholder={`No ${records} to list.`} onChange={e => setEmpty(e.target.value)} />
            <p className={HELP}>This sentence is printed instead of an empty table.</p>
          </div>

          <section aria-labelledby="table-preview-heading" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-3">
            <h3 id="table-preview-heading" className="text-base font-medium text-slate-700 dark:text-slate-200 mb-2">
              {preview?.recordName ? `Preview for ${preview.recordName}` : 'Preview'}
            </h3>
            {preview?.problem
              ? <p role="status" className="text-base text-amber-800 dark:text-amber-300">{preview.problem}</p>
              : preview?.table
                ? <pre data-testid="table-preview" className="text-base font-mono whitespace-pre overflow-x-auto text-slate-800 dark:text-slate-100">{preview.table.text}</pre>
                : <p className="text-base text-slate-500 dark:text-slate-400">{when === 'between' && !period ? 'Choose both dates to see the preview.' : show.length ? f('There are no {record:many} in this {list} to show it for yet.') : 'Tick at least one column.'}</p>}
            {placeholder && <p className={HELP}>It goes into the letter as <code className="font-mono break-all">{placeholder}</code></p>}
            <p className={HELP}>{f('To give a column its own heading, put charges and payments from two links in one statement, or start the balance from a number of the {record}, change that text in the letter. "Details you can insert", under the letter on the Letters page, shows how.')}</p>
          </section>
        </div>
      )}
    </Dialog>
  )
}
