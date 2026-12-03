/**
 * A help note as the editor holds it ("Write a help note for this setup…"):
 * plain boxes, one question or paragraph per line, and a step's target
 * chosen from the setup's own lists, columns, forms, stages and reports.
 * noteFromDraft() turns it into the template-file shape (PortableTip) or
 * says plainly what is missing; draftFromNote() goes the other way.
 */
import type { PortableTip, TipTarget } from '../starters/helpTips'
import type { SetupSummary } from './setup'
import type { TipWhen } from './types'

export interface DraftStep { do: string; why: string; next: string; /** targetKey() of what it points at, '' for nothing */ target: string }

export interface NoteDraft {
  /** The note being changed, or null for a new one */
  id: number | null
  title: string
  /** What it is, in a sentence or two */
  body: string
  /** The questions people would ask, one per line */
  asks: string
  steps: DraftStep[]
  when: TipWhen | ''
  /** Optional sections, one paragraph per line */
  why: string
  fits: string
  mistakes: string
  not: string
  /** More questions to ask, one per line */
  related: string
  /** What the editor doesn't show, carried over as it was (a file's list, covers, options and examples) */
  kept?: Pick<PortableTip, 'list' | 'covers'> & Pick<NonNullable<PortableTip['sections']>, 'options' | 'examples'>
}

export const EMPTY_STEP: DraftStep = { do: '', why: '', next: '', target: '' }

export function emptyDraft(): NoteDraft {
  return { id: null, title: '', body: '', asks: '', steps: [{ ...EMPTY_STEP }], when: '', why: '', fits: '', mistakes: '', not: '', related: '' }
}

/** A target as a select's value */
export const targetKey = (t: TipTarget | undefined): string => (t ? JSON.stringify(t) : '')

/** A select's value as a target; '' or anything unreadable is none */
export function targetOf(key: string): TipTarget | undefined {
  if (!key) return undefined
  try {
    const v = JSON.parse(key) as unknown
    if (v && typeof v === 'object' && !Array.isArray(v) && (typeof (v as { list?: unknown }).list === 'string' || typeof (v as { report?: unknown }).report === 'string')) return v as TipTarget
  } catch { /* none */ }
  return undefined
}

/** What a step can point at, from the setup itself, as the editor's choices (in order, grouped by list) */
export function targetChoices(s: SetupSummary): Array<{ group: string; options: Array<{ key: string; label: string }> }> {
  const out: Array<{ group: string; options: Array<{ key: string; label: string }> }> = []
  for (const l of s.lists) {
    out.push({
      group: l.name,
      options: [
        { key: targetKey({ list: l.name }), label: `The ${l.name} list in the sidebar` },
        { key: targetKey({ list: l.name, firstRecord: true }), label: `The first ${l.one} in ${l.name}` },
        ...l.columns.map(c => ({ key: targetKey({ list: l.name, column: c }), label: `The ${c} column` })),
        ...l.forms.map(f => ({ key: targetKey({ list: l.name, form: f.name }), label: `The form ${f.name}` })),
        ...(l.stage?.stages ?? []).map(x => ({ key: targetKey({ list: l.name, stage: x.value }), label: `The ${x.value} stage on the board` })),
      ],
    })
  }
  if (s.reports.length) out.push({ group: 'Reports', options: s.reports.map(r => ({ key: targetKey({ report: r.name }), label: `The ${r.name} report` })) })
  return out
}

const lines = (s: string): string[] => s.split('\n').map(x => x.trim()).filter(Boolean)

export type DraftResult = { ok: true; note: PortableTip } | { ok: false; error: string }

/** The note to save, or the first thing to fix, in plain words */
export function noteFromDraft(d: NoteDraft): DraftResult {
  const title = d.title.trim()
  const body = d.body.trim()
  if (!title) return { ok: false, error: 'Give the note a title, like ‘How we take a deposit’.' }
  if (title.length > 100) return { ok: false, error: 'The title can be up to 100 characters.' }
  if (!body) return { ok: false, error: 'Say in a sentence or two what this is about.' }
  if (body.length > 2000) return { ok: false, error: 'What it is about can be up to 2,000 characters.' }
  const steps: NonNullable<PortableTip['steps']> = []
  for (const [i, s] of d.steps.entries()) {
    const parts = [s.do.trim(), s.why.trim(), s.next.trim()]
    if (parts.every(p => !p) && !s.target) continue
    if (parts.some(p => !p)) return { ok: false, error: `Step ${i + 1} needs all three: what to do, what it is for and what happens next. Or remove the step.` }
    if (parts.some(p => p.length > 300)) return { ok: false, error: `Each part of step ${i + 1} can be up to 300 characters.` }
    const target = targetOf(s.target)
    steps.push({ do: parts[0]!, why: parts[1]!, next: parts[2]!, ...(target ? { target } : {}) })
  }
  const asks = lines(d.asks)
  if (asks.some(a => a.length > 200)) return { ok: false, error: 'Each question can be up to 200 characters.' }
  const sections: NonNullable<PortableTip['sections']> = {}
  for (const k of ['why', 'fits', 'mistakes', 'not'] as const) {
    const paras = lines(d[k])
    if (paras.some(p => p.length > 1000)) return { ok: false, error: 'Each paragraph can be up to 1,000 characters.' }
    if (paras.length) sections[k] = paras.slice(0, 10)
  }
  const related = lines(d.related)
  if (related.length) sections.related = related.slice(0, 10).map(r => r.slice(0, 200))
  if (d.kept?.options?.length) sections.options = d.kept.options
  if (d.kept?.examples?.length) sections.examples = d.kept.examples
  return {
    ok: true,
    note: {
      title, body,
      ...(d.kept?.list ? { list: d.kept.list } : {}),
      ...(d.kept?.covers?.length ? { covers: d.kept.covers } : {}),
      ...(asks.length ? { asks: asks.slice(0, 12) } : {}),
      ...(steps.length ? { steps: steps.slice(0, 15) } : {}),
      ...(d.when ? { when: d.when } : {}),
      ...(Object.keys(sections).length ? { sections } : {}),
    },
  }
}

/** A stored note in the editor's boxes */
export function draftFromNote(id: number | null, n: PortableTip): NoteDraft {
  return {
    id,
    title: n.title,
    body: n.intro && n.intro !== n.body ? `${n.intro}\n\n${n.body}` : n.body,
    asks: (n.asks ?? []).join('\n'),
    steps: n.steps?.length ? n.steps.map(s => ({ do: s.do, why: s.why, next: s.next, target: targetKey(s.target) })) : [{ ...EMPTY_STEP }],
    when: n.when ?? '',
    why: (n.sections?.why ?? []).join('\n'),
    fits: (n.sections?.fits ?? []).join('\n'),
    mistakes: (n.sections?.mistakes ?? []).join('\n'),
    not: (n.sections?.not ?? []).join('\n'),
    related: (n.sections?.related ?? []).join('\n'),
    kept: {
      ...(n.list ? { list: n.list } : {}),
      ...(n.covers?.length ? { covers: n.covers } : {}),
      ...(n.sections?.options?.length ? { options: n.sections.options } : {}),
      ...(n.sections?.examples?.length ? { examples: n.sections.examples } : {}),
    },
  }
}
