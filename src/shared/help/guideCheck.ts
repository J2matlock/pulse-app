/**
 * The guide checker for a template file's own help (`helpTips`): what a
 * template builder runs before shipping (scripts/starters/check_guide.ts).
 *
 * It reports
 *   - every form, report, board stage, deadline rule, letter and checklist in
 *     the file that no tip explains: named in a tip's `covers`, or pointed at
 *     by one of its steps;
 *   - every move a record makes along the board by itself (`stage.autoMoves`)
 *     and every summary showing the next due date of linked deadlines
 *     (`show: "next_due"`) that nothing explains: a tip names the column it
 *     watches (or the summary column) in `covers` or points a step at it; a
 *     summary column's own "What this column is for" (`description`) also
 *     explains it, since it shows wherever the column does;
 *   - every tip whose named targets (its list, and each step's list, column,
 *     form, stage or report) don't exist in the file;
 *   - every full topic (one with steps, ways of asking, when or sections)
 *     with fewer than three ways of asking;
 *   - whether the file has the standard topics a sold setup should have:
 *     "Start here", a daily routine, a month-end or season-end routine (where
 *     the setup has such work: requirements, monthly or yearly reports, a
 *     bookkeeper's file, a year that starts in another month), and "What
 *     this does not do".
 *
 * Reads the file as plain data and never throws, so it can report on a file
 * that doesn't open yet.
 */
import { setupFromStarter } from './setup'
import type { TipWhen } from './types'

export const GUIDE_THING_KINDS = ['form', 'report', 'stage', 'rule', 'letter', 'checklist', 'move', 'next-due'] as const
export type GuideThingKind = typeof GUIDE_THING_KINDS[number]

export const GUIDE_THING_WORDS: Record<GuideThingKind, string> = {
  form: 'form', report: 'report', stage: 'board stage', rule: 'deadline rule', letter: 'letter', checklist: 'checklist',
  move: 'move by itself', 'next-due': 'next-due summary',
}

export const STANDARD_TOPICS = ['start-here', 'daily', 'period-end', 'not'] as const
export type StandardTopic = typeof STANDARD_TOPICS[number]

export const STANDARD_WORDS: Record<StandardTopic, string> = {
  'start-here': '"Start here" (the first hour: remove the sample data, enter your own first records, set up backups)',
  daily: 'a daily routine',
  'period-end': 'a month-end or season-end routine',
  not: '"What this does not do"',
}

export interface GuideThing {
  kind: GuideThingKind
  name: string
  list: string | null
  /** A move or a next-due summary: the column a tip names to explain it */
  column?: string
}

export interface GuideReport {
  tips: number
  fullTopics: number
  /** Things nothing in the guide explains */
  uncovered: GuideThing[]
  /** A tip naming something the file doesn't have */
  badTargets: Array<{ tip: string; problem: string }>
  /** Full topics with fewer than three ways of asking */
  fewAsks: Array<{ tip: string; asks: number }>
  /** The standard topics: which tip is each, and whether this setup needs one */
  standard: Array<{ topic: StandardTopic; tip: string | null; needed: boolean }>
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const low = (s: string): string => s.trim().toLowerCase()
/** A column's config, written in a file as an object or as JSON text */
const configObj = (v: unknown): unknown => { if (typeof v !== 'string') return v; try { return JSON.parse(v) as unknown } catch { return null } }

interface Tip { title: string; asks: string[]; when: TipWhen | null; covers: string[]; list: string | null; steps: Array<{ target: Record<string, unknown> | null }>; full: boolean; hasNot: boolean }

function tipsOf(d: Record<string, unknown>): Tip[] {
  return arr(d.helpTips).map(obj).map(t => {
    const steps = arr(t.steps).map(obj).map(s => ({ target: s.target ? obj(s.target) : null }))
    const sections = obj(t.sections)
    return {
      title: str(t.title),
      asks: arr(t.asks).map(str).filter(Boolean),
      when: (str(t.when) || null) as TipWhen | null,
      covers: arr(t.covers).map(str).filter(Boolean),
      list: str(t.list) || null,
      steps,
      full: steps.length > 0 || arr(t.asks).length > 0 || !!t.when || Object.keys(sections).length > 0 || !!t.intro,
      hasNot: arr(sections.not).length > 0,
    }
  })
}

/** Every form, report, stage, rule, letter and checklist a file sets up */
export function guideThings(data: unknown): GuideThing[] {
  const d = obj(data)
  const lists = [...arr(d.lists), ...arr(d.variants).flatMap(v => arr(obj(v).lists))].map(obj)
  const keyName = new Map(lists.map(l => [str(l.key), str(l.name)]))
  const out: GuideThing[] = []
  const add = (kind: GuideThingKind, name: string, list: string | null) => {
    if (name && !out.some(x => x.kind === kind && low(x.name) === low(name) && x.list === list)) out.push({ kind, name, list })
  }
  for (const l of lists) {
    const name = str(l.name)
    for (const f of arr(l.forms)) add('form', str(obj(f).name), name)
    for (const o of arr(obj(l.stage).options)) add('stage', str(obj(o).value), name)
    for (const r of arr(l.alertRules)) add('rule', str(obj(r).name), name)
    for (const c of arr(l.checklists)) add('checklist', str(obj(c).name), name)
    for (const m of arr(obj(l.stage).autoMoves).map(obj)) {
      const column = str(m.column)
      const what = `${column} → ${str(m.to)}`
      if (column && !out.some(x => x.kind === 'move' && x.name === what && x.list === name)) out.push({ kind: 'move', name: what, list: name, column })
    }
    for (const c of arr(l.columns).map(obj)) {
      if (str(obj(obj(configObj(c.config)).summary).show) !== 'next_due' || str(c.description).trim()) continue
      out.push({ kind: 'next-due', name: str(c.name), list: name, column: str(c.name) })
    }
  }
  for (const r of arr(d.reports)) add('report', str(obj(r).name), keyName.get(str(obj(r).list)) ?? null)
  for (const t of arr(d.documentTemplates)) add('letter', str(obj(t).name), null)
  return out
}

/** Whether the setup has work done at the end of a month, a season or a year */
function hasPeriodWork(d: Record<string, unknown>): boolean {
  const lists = [...arr(d.lists), ...arr(d.variants).flatMap(v => arr(obj(v).lists))].map(obj)
  if (typeof d.yearStartsIn === 'number' && d.yearStartsIn !== 1) return true
  if (lists.some(l => arr(l.requirements).length > 0 || arr(l.bookkeeperExports).length > 0)) return true
  return arr(d.reports).some(r => {
    const cfg = obj(obj(r).config)
    const buckets = arr(cfg.groupBy).map(g => str(obj(g).bucket))
    const preset = str(obj(cfg.dateRange).preset)
    return buckets.some(b => ['month', 'quarter', 'year'].includes(b)) || /month|quarter|year/.test(preset)
  })
}

export function checkGuide(data: unknown): GuideReport {
  const d = obj(data)
  const tips = tipsOf(d)
  const setup = setupFromStarter(data)
  const listNamed = (n: string) => setup.lists.find(l => low(l.name) === low(n))

  // What each tip explains: its covers, and what its steps point at
  const explained = new Set<string>()
  const mark = (kind: GuideThingKind | 'column' | '*', name: string) => explained.add(`${kind}:${low(name)}`)
  for (const t of tips) {
    for (const c of t.covers) mark('*', c)
    for (const s of t.steps) {
      const g = s.target
      if (!g) continue
      if (g.form) mark('form', str(g.form))
      if (g.stage) mark('stage', str(g.stage))
      if (g.report) mark('report', str(g.report))
      if (g.column) mark('column', str(g.column))
    }
  }
  // A move or a next-due summary is explained by naming (or pointing at) the column it watches
  const explains = (x: GuideThing): boolean => x.column !== undefined
    ? explained.has(`*:${low(x.column)}`) || explained.has(`column:${low(x.column)}`) || explained.has(`*:${low(x.name)}`)
    : explained.has(`*:${low(x.name)}`) || explained.has(`${x.kind}:${low(x.name)}`)
  const uncovered = guideThings(data).filter(x => !explains(x))

  const badTargets: GuideReport['badTargets'] = []
  for (const t of tips) {
    if (t.list && !listNamed(t.list)) badTargets.push({ tip: t.title, problem: `no list called "${t.list}"` })
    for (const [i, s] of t.steps.entries()) {
      const g = s.target
      if (!g) continue
      const at = `step ${i + 1}`
      if ('report' in g) {
        if (!setup.reports.some(r => low(r.name) === low(str(g.report)))) badTargets.push({ tip: t.title, problem: `${at}: no report called "${str(g.report)}"` })
        continue
      }
      const l = listNamed(str(g.list))
      if (!l) { badTargets.push({ tip: t.title, problem: `${at}: no list called "${str(g.list)}"` }); continue }
      if (g.column !== undefined && ![...l.columns, ...(l.links ?? [])].some(c => low(c) === low(str(g.column)))) badTargets.push({ tip: t.title, problem: `${at}: no column called "${str(g.column)}" on ${l.name}` })
      if (g.form !== undefined && !l.forms.some(f => low(f.name) === low(str(g.form)))) badTargets.push({ tip: t.title, problem: `${at}: no form called "${str(g.form)}" on ${l.name}` })
      if (g.stage !== undefined && !l.stage?.stages.some(x => low(x.value) === low(str(g.stage)))) badTargets.push({ tip: t.title, problem: `${at}: no stage called "${str(g.stage)}" on ${l.name}` })
    }
  }

  const fewAsks = tips.filter(t => t.full && t.asks.length < 3).map(t => ({ tip: t.title, asks: t.asks.length }))

  const find = (test: (t: Tip) => boolean) => tips.find(test)?.title ?? null
  const standard: GuideReport['standard'] = [
    { topic: 'start-here', tip: find(t => t.when === 'first-day' || /start here/i.test(t.title)), needed: true },
    { topic: 'daily', tip: find(t => t.when === 'every-day' || /\b(every ?day|daily)\b/i.test(t.title)), needed: true },
    { topic: 'period-end', tip: find(t => (t.when !== null && ['each-month', 'end-of-season', 'end-of-year'].includes(t.when)) || /\b(month|season|year)\b/i.test(t.title)), needed: hasPeriodWork(d) },
    { topic: 'not', tip: find(t => /\b(does ?n[o']?t|not) do\b/i.test(t.title)), needed: true },
  ]

  return { tips: tips.length, fullTopics: tips.filter(t => t.full).length, uncovered, badTargets, fewAsks, standard }
}

/** Whether a report has anything to fix (a period-end topic is only asked for where the setup has such work) */
export function guideProblems(r: GuideReport): number {
  return r.uncovered.length + r.badTargets.length + r.fewAsks.length + r.standard.filter(s => s.needed && !s.tip).length
}

/** The report as lines for a person to read */
export function guideReportLines(r: GuideReport): string[] {
  const out: string[] = [`${r.tips} help tips, ${r.fullTopics} of them full topics.`]
  if (r.uncovered.length) {
    out.push('', 'Not explained by any tip (add its name to a tip\'s "covers", or point a step at it):')
    for (const x of r.uncovered) out.push(`  - ${GUIDE_THING_WORDS[x.kind]} "${x.name}"${x.list ? ` (${x.list})` : ''}${x.column && x.kind === 'move' ? `: name "${x.column}" in "covers"` : ''}`)
  }
  if (r.badTargets.length) {
    out.push('', 'Tips that point at something the file does not have:')
    for (const b of r.badTargets) out.push(`  - "${b.tip}": ${b.problem}`)
  }
  if (r.fewAsks.length) {
    out.push('', 'Full topics with fewer than three ways of asking:')
    for (const f of r.fewAsks) out.push(`  - "${f.tip}": ${f.asks}`)
  }
  out.push('', 'Standard topics:')
  for (const s of r.standard) {
    out.push(`  ${s.tip ? 'yes' : s.needed ? 'MISSING' : 'not needed'}  ${STANDARD_WORDS[s.topic]}${s.tip ? `: "${s.tip}"` : ''}`)
  }
  const n = guideProblems(r)
  out.push('', n === 0 ? 'The guide covers this setup.' : `${n} thing${n === 1 ? '' : 's'} to fix.`)
  return out
}
