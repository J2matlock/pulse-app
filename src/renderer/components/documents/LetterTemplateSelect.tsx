/**
 * The letter picker shared by the record page and batch letters: letters that
 * fit, letters made through a link, and letters written for another list, in
 * groups (main decides the fit: src/main/letter-fit.ts).
 */
import React, { useEffect, useState } from 'react'
import { IPC } from '../../../shared/ipc-channels'
import type { LetterTemplateFit } from '../../../shared/letterFit'
import { safeInvoke } from '../../utils/safeInvoke'
import { useVocab, useVocabByList } from '../../hooks/useVocab'

type Fit<K extends LetterTemplateFit['fit']> = Extract<LetterTemplateFit, { fit: K }>

export interface LetterGroups {
  here: Array<Fit<'here'>>
  linked: Array<Fit<'linked'>>
  other: Array<Fit<'other'>>
}

/** The groups, each in the library's order */
export function letterGroups(fits: LetterTemplateFit[]): LetterGroups {
  return {
    here: fits.filter((f): f is Fit<'here'> => f.fit === 'here'),
    linked: fits.filter((f): f is Fit<'linked'> => f.fit === 'linked'),
    other: fits.filter((f): f is Fit<'other'> => f.fit === 'other'),
  }
}

/** What the picker opens on: the first letter that fits here, else the first through a link, else the first */
export function defaultLetterId(fits: LetterTemplateFit[]): number | null {
  const g = letterGroups(fits)
  return (g.here[0] ?? g.linked[0] ?? g.other[0])?.template.id ?? null
}

/**
 * How every letter fits a record (`rowId`) or a list (no `rowId`, for letters
 * made for many records). Reloads when the list changes.
 */
export function useLetterFits(gridId: number, rowId?: number): { fits: LetterTemplateFit[]; loading: boolean } {
  const [state, setState] = useState<{ key: string; fits: LetterTemplateFit[] } | null>(null)
  const key = `${gridId}:${rowId ?? ''}`
  useEffect(() => {
    let alive = true
    const asked = rowId === undefined ? safeInvoke(IPC.LETTER_TEMPLATE_FOR_LIST, gridId) : safeInvoke(IPC.LETTER_TEMPLATE_FOR_RECORD, rowId, gridId)
    void asked.then(r => { if (alive) setState({ key, fits: r.ok ? r.data : [] }) })
    return () => { alive = false }
  }, [key, gridId, rowId])
  return { fits: state?.key === key ? state.fits : [], loading: state?.key !== key }
}

/** The name a linked record goes by in a label */
export function linkedName(r: { display_name: string; row_id: number }, recordWord: string): string {
  return r.display_name && r.display_name !== '(unnamed)' ? r.display_name : `${recordWord} #${r.row_id}`
}

export function LetterTemplateSelect({ id, gridId, fits, value, onChange, forRecord = true }: {
  id: string
  /** The list the letters are for (the open record's, or the batch's) */
  gridId: number
  fits: LetterTemplateFit[]
  value: number | null
  onChange: (templateId: number) => void
  /** One record (with the through-a-link group) or many records of one list (no such group) */
  forRecord?: boolean
}): React.ReactElement {
  const { t } = useVocab(gridId)
  const tFor = useVocabByList()
  const groups = letterGroups(fits)
  const base = (f: LetterTemplateFit) => f.template.name + (f.template.is_system ? ' (built-in)' : '')

  const throughText = (f: Fit<'linked'>): string => {
    const word = tFor(f.list_id)
    const [only] = f.records
    if (f.records.length === 1 && only) {
      return `${base(f)} — for ${word('record')} ${linkedName(only, word('record'))}${only.is_active ? '' : ' (archived)'}`
    }
    return `${base(f)} — for one of ${f.records.length} ${word('record', { many: true })}`
  }
  const otherText = (f: Fit<'other'>): string => (f.list_name ? `${base(f)} — written for ${f.list_name}` : base(f))

  return (
    <select id={id} className="input w-full"
      value={value ?? ''} onChange={e => onChange(Number(e.target.value))}>
      {groups.here.length > 0 && (
        <optgroup label={forRecord ? `Letters for this ${t('record')}` : `Letters that fit this ${t('list')}`}>
          {groups.here.map(f => <option key={f.template.id} value={f.template.id}>{base(f)}</option>)}
        </optgroup>
      )}
      {forRecord && groups.linked.length > 0 && (
        <optgroup label={`Made for something linked to this ${t('record')}`}>
          {groups.linked.map(f => <option key={f.template.id} value={f.template.id}>{throughText(f)}</option>)}
        </optgroup>
      )}
      {groups.other.length > 0 && (
        <optgroup label={`Written for another ${t('list')}`}>
          {groups.other.map(f => <option key={f.template.id} value={f.template.id}>{otherText(f)}</option>)}
        </optgroup>
      )}
    </select>
  )
}
