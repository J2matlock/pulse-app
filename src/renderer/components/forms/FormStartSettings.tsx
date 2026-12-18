/**
 * A form question's "Start this from a linked record" setting (forms, second
 * round): the question starts with a column's value from the record linked
 * through one of the list's links (a summary or calculated column too), and
 * the person filling in the form can usually change it.
 */
import React, { useEffect } from 'react'
import { startFits, startPhrase, type FormStart } from '../../../shared/forms'
import { actsAs } from '../../../shared/workedOut'
import type { Column } from '../../../shared/types'
import { MoreSettings } from '../settings/MoreSettings'
import { SecondaryButton } from '../ui/Button'
import { useVocabByList } from '../../hooks/useVocab'
import type { AlsoLinkChoice } from './FormAlsoSettings'

const small = 'block text-base font-medium text-slate-700 dark:text-slate-200'

export function FormStartSettings({ label, title, start, column, links, otherColumns, ensureOther, onChange }: {
  label: string
  title: string
  start: FormStart | undefined
  column: Column
  links: AlsoLinkChoice[]
  otherColumns: (gridId: number) => Column[] | undefined
  ensureOther: (gridId: number) => void
  onChange: (start: FormStart | undefined) => void
}): React.ReactElement {
  const tFor = useVocabByList()
  const [linkColumnId, setLinkColumnId] = React.useState(start?.linkColumnId ?? 0)
  const link = links.find(l => l.column.id === linkColumnId)
  const sources = link ? otherColumns(link.info.otherGridId) : undefined
  const needsOther = link && !sources ? link.info.otherGridId : null
  useEffect(() => { if (needsOther !== null) ensureOther(needsOther) }, [needsOther, ensureOther])
  const choices = (sources ?? []).filter(c => startFits(actsAs(c), column.column_type))
  const source = choices.find(c => c.id === start?.columnId)
  return (
    <MoreSettings label={label} changed={!!start} data-testid="form-start">
      <div className="space-y-3">
        <label className="block">
          <span className={small}>Link to start {title} from</span>
          <select className="input w-full" value={linkColumnId || ''} onChange={e => { setLinkColumnId(Number(e.target.value) || 0); onChange(undefined) }}>
            <option value="">Choose a link…</option>
            {links.map(l => <option key={l.column.id} value={l.column.id}>{l.column.name}</option>)}
          </select>
        </label>
        {link && sources && (
          <label className="block">
            <span className={small}>Start from this column on {link.info.otherGridName}</span>
            <select className="input w-full" value={start?.columnId ?? ''} onChange={e => { const id = Number(e.target.value) || 0; onChange(id ? { linkColumnId, columnId: id } : undefined) }}>
              <option value="">Choose a column…</option>
              {choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        {link && sources && choices.length === 0 && <p className="text-base text-slate-600 dark:text-slate-300">Nothing on {link.info.otherGridName} holds this kind of answer.</p>}
        {link && start && source?.column_type === 'currency' && column.column_type === 'currency' && (
          <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
            <input type="checkbox" className="w-5 h-5" checked={!!start.fullAmount}
              onChange={e => onChange(e.target.checked ? { ...start, fullAmount: true } : { linkColumnId, columnId: source.id })} />
            Require the full amount when adding
          </label>
        )}
        {link && source && (
          <p className="text-base text-slate-600 dark:text-slate-300" data-testid="form-start-sentence">
            {startPhrase(source.name, tFor(link.info.otherGridId)('record'), start?.fullAmount)}
            {start?.fullAmount ? ' Pulse fills it in and checks it again before saving. You can still edit an existing entry.' :
              `. It fills in when the form is opened from that ${tFor(link.info.otherGridId)('record')} or when one is picked, and only while the box is empty.`}
          </p>
        )}
        {(start || linkColumnId !== 0) && <SecondaryButton size="compact" onClick={() => { setLinkColumnId(0); onChange(undefined) }}>Remove this setting</SecondaryButton>}
      </div>
    </MoreSettings>
  )
}
