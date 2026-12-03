/**
 * What a topic needs before its "Show me" can point at anything, and how to
 * get it when it isn't there, so on a blank workspace (no lists, no records,
 * Letters and Forms switched off) every question still leads somewhere.
 *
 * Every built-in topic declares `needs` (an empty list when it needs
 * nothing) and may have a `feature`. A need that isn't met has a topic whose
 * guide makes it (NEED_TOPIC): no list → "Make a new list", no date column →
 * "Add a date column", and so on; a feature switched off → "Turn features on
 * or off". The help box runs that guide first and then comes back to the
 * one asked for ("Show me how to do that first"), re-checking each time, so
 * a chain of them (no list, then no date column, then no rule) is walked one
 * at a time.
 *
 * planGuide() walks the same chain on paper, with what each guide makes
 * (GIVES), so a test can run every topic against a blank workspace and one
 * with an empty list and prove none of them dead-ends.
 */
import { FEATURES, type FeatureKey } from '../features'
import type { GuideNeed, HelpTopic } from './types'
import type { SetupSummary } from './setup'

/** What is there now, as far as the guides care */
export interface NeedState {
  lists: number
  dateColumn: boolean
  board: boolean
  link: boolean
  records: number
  form: boolean
  letter: boolean
  rule: boolean
  /** Feature switches that are on */
  features: ReadonlySet<FeatureKey>
}

/** A thing to have first: a need, or a feature switched on */
export type Prereq = { need: GuideNeed } | { feature: FeatureKey }

/** The topic whose guide makes each need */
export const NEED_TOPIC: Record<GuideNeed, string> = {
  list: 'list-new',
  secondList: 'list-new',
  dateColumn: 'col-date',
  board: 'stage-setup',
  link: 'link-setup',
  record: 'rec-add',
  recordPage: 'rec-add',
  form: 'form-make',
  letter: 'letter-template',
  rule: 'dl-add-rule',
}

/** The topic that switches a feature on */
export const FEATURE_TOPIC = 'set-features'

/** What is missing, said plainly ("This needs … first") */
export const NEED_WORDS: Record<GuideNeed, string> = {
  list: '{a list}',
  secondList: 'a second {list}',
  dateColumn: 'a date column',
  board: '{a list} with {stage:many} (a board)',
  link: 'two {list:many} linked together',
  record: 'at least one {record}',
  recordPage: 'at least one {record}, to open its page',
  form: 'a form',
  letter: 'a letter template',
  rule: 'a date column with a deadline rule',
}

export function needMet(need: GuideNeed, s: NeedState): boolean {
  switch (need) {
    case 'list': return s.lists > 0
    case 'secondList': return s.lists > 1
    case 'dateColumn': return s.dateColumn
    case 'board': return s.board
    case 'link': return s.link
    case 'record': return s.records > 0
    case 'recordPage': return s.records > 0
    case 'form': return s.form
    case 'letter': return s.letter
    case 'rule': return s.rule
  }
}

/** What the topic still needs, the feature first (a guide can't point at something switched off) */
export function unmetPrereqs(t: Pick<HelpTopic, 'needs' | 'feature'>, s: NeedState): Prereq[] {
  const out: Prereq[] = []
  if (t.feature && !s.features.has(t.feature)) out.push({ feature: t.feature })
  for (const n of t.needs ?? []) if (!needMet(n, s)) out.push({ need: n })
  return out
}

export const prereqTopic = (p: Prereq): string => ('need' in p ? NEED_TOPIC[p.need] : FEATURE_TOPIC)

export function prereqWords(p: Prereq): string {
  if ('need' in p) return NEED_WORDS[p.need]
  const label = FEATURES.find(f => f.key === p.feature)?.label ?? p.feature
  return `"${label}" switched on`
}

/** Needs as they are in an open workspace: its summary, the records in the open list, and the features on */
export function needStateOf(setup: SetupSummary, features: ReadonlySet<FeatureKey>, records: number): NeedState {
  const lists = setup.lists
  return {
    lists: lists.length,
    dateColumn: lists.some(l => (l.dates?.length ?? 0) > 0 || l.rules.length > 0),
    board: lists.some(l => !!l.stage),
    link: lists.some(l => (l.links?.length ?? 0) > 0),
    records: Math.max(records, lists.reduce((n, l) => n + (l.records ?? 0), 0)),
    form: lists.some(l => l.forms.length > 0),
    letter: setup.letters.length > 0,
    rule: lists.some(l => l.rules.length > 0),
    features,
  }
}

// ── On paper: every topic leads to completion ────────────────────────────────

/** What doing each prerequisite topic's guide makes */
const GIVES: Record<string, (s: NeedState, asked: Prereq) => NeedState> = {
  'list-new': s => ({ ...s, lists: s.lists + 1 }),
  'col-date': s => ({ ...s, dateColumn: true }),
  'stage-setup': s => ({ ...s, board: true }),
  'link-setup': s => ({ ...s, link: true }),
  'rec-add': s => ({ ...s, records: s.records + 1 }),
  'form-make': s => ({ ...s, form: true }),
  'letter-template': s => ({ ...s, letter: true }),
  'dl-add-rule': s => ({ ...s, rule: true, dateColumn: true }),
  [FEATURE_TOPIC]: (s, asked) => ('feature' in asked ? { ...s, features: new Set([...s.features, asked.feature]) } : s),
}

export type GuidePlan =
  | { ok: true; /** The guides run, prerequisites first, the topic itself last */ path: string[] }
  | { ok: false; path: string[]; deadEnd: string }

/**
 * The guides someone would be led through to do this topic from this state:
 * each unmet prerequisite's guide (and its own prerequisites) first, then the
 * topic. ok: false names where it would stop.
 */
export function planGuide(id: string, start: NeedState, topicOf: (id: string) => Pick<HelpTopic, 'id' | 'needs' | 'feature'> | undefined): GuidePlan {
  const path: string[] = []
  let state = start
  const run = (topicId: string, depth: number): string | null => {
    if (depth > 8) return `${topicId}: prerequisites go round in a circle`
    const t = topicOf(topicId)
    if (!t) return `${topicId}: no such topic`
    for (let guard = 0; guard < 6; guard++) {
      const [first] = unmetPrereqs(t, state)
      if (!first) { path.push(topicId); return null }
      const pre = prereqTopic(first)
      if (pre === topicId) return `${topicId} needs ${'need' in first ? first.need : first.feature}, which only it would make`
      const before = state
      const problem = run(pre, depth + 1)
      if (problem) return problem
      const give = GIVES[pre]
      if (!give) return `${pre} is a prerequisite but says nothing about what it makes`
      state = give(state, first)
      if (state === before || JSON.stringify({ ...state, features: [...state.features] }) === JSON.stringify({ ...before, features: [...before.features] })) {
        return `${pre} doesn't give ${topicId} what it needs`
      }
    }
    return `${topicId}: still missing something after its prerequisites`
  }
  const problem = run(id, 0)
  return problem ? { ok: false, path, deadEnd: problem } : { ok: true, path }
}

/** A brand-new workspace: nothing, every feature that starts off switched off */
export function blankState(featuresOn: ReadonlySet<FeatureKey>): NeedState {
  return { lists: 0, dateColumn: false, board: false, link: false, records: 0, form: false, letter: false, rule: false, features: featuresOn }
}
