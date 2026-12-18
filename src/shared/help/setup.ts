/**
 * "This setup": help made from the open workspace itself, with no authoring.
 * Every list, its board, its deadline rules and forms, the reports, the
 * checklists and the letters become runtime topics of the same shape as the
 * built-in ones, their guides pointing at things by name. A setup built by
 * hand gets this as much as one from a template file.
 *
 * Main reads a SetupSummary from the database (src/main/help-setup.ts); the
 * tests read one from a template file (setupFromStarter), so both describe
 * the same things the same way.
 */
import type { GuideStep, HelpTopic, TemplateTip, TopicSections } from './types'
import { AUTO_MOVE_OPS, AUTO_MOVE_OP_WORDS, type AutoMoveOp } from '../autoMoves'
import {
  OPERATOR_LABELS, filterNeedsValue, formatYmd, isFilterActive, parseThresholds, presetWords,
  type DateBucket, type DatePreset, type FilterMatch, type ReportOperator, type ValueFn,
} from '../reports'
import { describeFormula, describeSummary, isWorkedOutType, type SummaryConfig } from '../workedOut'
import { portableFormulaSchema, portableLinkTarget, portableSummarySchema, workedOutColumnProblem } from '../workedOutPortable'
import { conditionWords, ruleSummary } from '../ruleSummary'
import { engineRuleFrom, type RuleKind } from '../deadlineEngine'
import { unhandledCase } from '../assertNever'
import { alsoPhrase, choicesPhrase, clearPhrase, movePhrase, onPhrase, type AlsoHow, type FormOn } from '../forms'

export interface SetupStage {
  value: string
  done: boolean
  /** What entering it does, in plain words ("adds the checklist Haul-out") */
  onEnter: string[]
}

export interface SetupWorkedOut {
  column: string
  kind: 'formula' | 'summary'
  how: string
  expr?: string
  sourceList?: string
  problem?: string | null
}

export interface SetupList {
  name: string
  kind: 'person' | 'thing' | 'job' | null
  /** The list's own words for one and more than one */
  one: string
  many: string
  description: string | null
  columns: string[]
  /** "What this column is for" (columns.description), for the columns that have one */
  columnsAbout?: Array<{ column: string; about: string }>
  /** Calculated and summary columns, in plain words */
  workedOut?: SetupWorkedOut[]
  /** `moves`: what moves a record along the board by itself, in sentences (6b-3) */
  stage: { column: string; stages: SetupStage[]; moves?: string[] } | null
  /** Each column with a deadline rule: the rule in plain words */
  rules: Array<{
    column: string; rule: string; summary: string
    /** The rule's kind, for what is done about it (a quota is renewed, a meter asks for a reading …) */
    kind?: RuleKind
    /** On a worked-out column: it follows the working-out, nothing to mark done */
    workedOut?: boolean
    /** "Due while this is empty": filled in clears it, nothing to mark done */
    missing?: boolean
    /** Its "only when…" in words, with the columns named */
    when?: string
    /** Plain-English color threshold timing */
    timing?: string
    /** Stage auto-move watching this column */
    autoMove?: string
  }>
  /** Each form and what it also updates or moves, in plain words */
  forms: Array<{
    name: string
    also: string[]
    fields?: string[]
    prefills?: string[]
  }>
  /** Saved "Export for your bookkeeper…" choices: their name and where the file goes */
  exports?: Array<{ name: string; destination: string }>
  /** Its date columns, its link columns and how many live records it has (what a guide needs first; needs.ts) */
  dates?: string[]
  links?: string[]
  records?: number
  /** Its choice columns (Dropdown, Status), for "Build it yourself" progress */
  choices?: string[]
  /** Live records that aren't made-up samples: what "Add a record" progress counts */
  ownRecords?: number
}

export interface SetupSummary {
  lists: SetupList[]
  reports: Array<{
    name: string; list: string | null; about: string | null
    filters?: string[]
    groupBy?: string | null
    sort?: string | null
    pinned?: boolean
  }>
  checklists: Array<{ name: string; description: string | null; addedWhen: string[] }>
  letters: Array<{
    name: string; forList: string | null
    placeholders?: string[]
    tables?: string[]
  }>
}

export const EMPTY_SETUP: SetupSummary = { lists: [], reports: [], checklists: [], letters: [] }

/** A summary as it came over the wire, or the empty one when it isn't one (never throws) */
export function asSetupSummary(v: unknown): SetupSummary {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return EMPTY_SETUP
  const o = v as Partial<Record<keyof SetupSummary, unknown>>
  const list = <T>(x: unknown): T[] => (Array.isArray(x) ? x as T[] : [])
  return { lists: list(o.lists), reports: list(o.reports), checklists: list(o.checklists), letters: list(o.letters) }
}

/** Ids of runtime topics start with these, so they never clash with built-in ones */
export const SETUP_PREFIX = 'setup:'
export const TIP_TOPIC_PREFIX = 'tip:'
/** A help note written in the app ("Write a help note for this setup…") */
export const NOTE_TOPIC_PREFIX = 'note:'

// Leave common names readable. Escape punctuation (including literal dashes)
// so “A-B”, “A B” and names in other alphabets don't share a topic.
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9 ]/gu, ch => `~${ch.codePointAt(0)!.toString(16)}~`).replaceAll(' ', '-')
const g = (target: GuideStep['target'], what: string, why: string, next: string, place?: GuideStep['place']): GuideStep =>
  (place ? { target, do: what, why, next, place } : { target, do: what, why, next })
const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

const BG_COLOR_NAME: Record<string, string> = {
  '#bbf7d0': 'green', 'alert-green': 'green',
  '#facc15': 'yellow', '#fde047': 'yellow', '#fef08a': 'yellow', 'alert-yellow': 'yellow',
  '#fb923c': 'orange', '#fdba74': 'orange', 'alert-orange': 'orange',
  '#dc2626': 'red', '#f87171': 'red', '#ef4444': 'red', 'alert-red': 'red', 'alert-pulse': 'red',
  'alert-pulse-dark': 'dark red',
}

/** Plain-English color threshold timing from stored thresholds JSON, or undefined when empty */
export function describeThresholds(raw: string | null | undefined): string | undefined {
  const parsed = parseThresholds(raw)
  if (parsed.length === 0) return undefined
  const colors = new Map<string, string>()
  try {
    const arr = JSON.parse(raw || '[]') as unknown
    if (Array.isArray(arr)) {
      for (const item of arr) {
        const o = item as { daysBefore?: unknown; label?: unknown; bgClass?: unknown }
        if (typeof o?.daysBefore === 'number' && typeof o.label === 'string' && typeof o.bgClass === 'string') {
          const name = BG_COLOR_NAME[o.bgClass.trim().toLowerCase()]
          if (name) colors.set(`${o.daysBefore}:${o.label.trim()}`, name)
        }
      }
    }
  } catch { /* ignore unreadable bgClass */ }
  const sorted = [...parsed].sort((a, b) => b.daysBefore - a.daysBefore)
  const parts = sorted.map(t => {
    const color = colors.get(`${t.daysBefore}:${t.label}`) ?? t.label.toLowerCase()
    const when = t.daysBefore > 0
      ? `${t.daysBefore} ${t.daysBefore === 1 ? 'day' : 'days'} before`
      : t.daysBefore === 0
        ? 'on the due date'
        : t.daysBefore === -1
          ? '1 day overdue'
          : `${Math.abs(t.daysBefore)} days overdue`
    return `${color} ${when}`
  })
  return `turns ${parts.join(', ')}`
}

const PLACEHOLDER_SCAN_RE = /\{\{\s*(table\s*:[^{}\n]{1,1500}?|[^{}\n]{1,200}?)\s*\}\}/g
const PROFILE_PLACEHOLDER_LABELS: Record<string, string> = {
  my_name: 'your name', case_manager_name: 'your name',
  my_title: 'your title', case_manager_title: 'your title',
  my_org: 'your organization', case_manager_org: 'your organization',
  my_phone: 'your phone', case_manager_phone: 'your phone',
  my_email: 'your email', case_manager_email: 'your email',
}

/** Extract readable field placeholders and linked table names from letter template content */
export function scanLetterPlaceholders(content: string): { placeholders: string[]; tables: string[] } {
  const placeholders: string[] = []
  const tables: string[] = []
  const add = (arr: string[], val: string) => {
    const trimmed = val.trim()
    if (trimmed && !arr.some(x => x.toLowerCase() === trimmed.toLowerCase())) arr.push(trimmed)
  }
  for (const m of content.matchAll(PLACEHOLDER_SCAN_RE)) {
    let key = m[1]!.trim()
    if (/^table\s*:/i.test(key)) {
      const body = key.replace(/^table\s*:/i, '').trim()
      const parts = body.split('|').map(p => p.trim()).filter(Boolean)
      if (parts[0] && /^from\s+/i.test(parts[0])) {
        for (const p of parts) {
          const fm = /^from\s+([^,|]+)/i.exec(p)
          if (fm) add(tables, fm[1]!)
        }
      } else if (parts[0]) {
        add(tables, parts[0])
      }
      continue
    }
    const ifM = /^if\s+(.+)$/i.exec(key)
    if (ifM) key = ifM[1]!.trim()
    const low = key.toLowerCase()
    if (low === 'name' || low === 'client_name') { add(placeholders, 'record name'); continue }
    if (low === 'today' || low === 'today:long' || low === 'today_date') { add(placeholders, "today's date"); continue }
    // {{today+14}}, {{today - 2}} and {{now}}: worked out on the day the letter is made
    const offset = /^today\s*([+-])\s*(\d{1,4})$/.exec(low)
    if (offset) { add(placeholders, `the date ${offset[2]} ${offset[2] === '1' ? 'day' : 'days'} ${offset[1] === '+' ? 'after' : 'before'} the letter is made`); continue }
    if (low === 'now') { add(placeholders, 'the time the letter is made'); continue }
    if (low === 'dob') { add(placeholders, 'date of birth'); continue }
    if (PROFILE_PLACEHOLDER_LABELS[low]) { add(placeholders, PROFILE_PLACEHOLDER_LABELS[low]!); continue }
    const prefixed = /^(field|deadline|used|left|linked):(.+)$/i.exec(key)
    if (prefixed) { add(placeholders, prefixed[2]!); continue }
    add(placeholders, key.replace(/_/g, ' '))
  }
  return { placeholders, tables }
}

export interface ReportConfigLike {
  match?: FilterMatch
  includeArchived?: boolean
  filters?: Array<{ field: string; operator: ReportOperator; value: string }>
  anyOf?: Array<{ field: string; operator: ReportOperator; value: string }>
  dateRange?: { field: string; from?: string; to?: string; preset?: DatePreset; days?: number }
  groupBy?: Array<{ field: string; bucket?: DateBucket; ranges?: number[] }>
  values?: Array<{ fn: ValueFn; field?: string; label?: string }>
  sort?: { field: string; dir: 'asc' | 'desc' }
}

/** Plain-English filters, groupBy and sort extracted from a saved report's config */
export function summarizeReportConfig(config: ReportConfigLike, fieldLabel: (id: string) => string): {
  filters?: string[]
  groupBy?: string | null
  sort?: string | null
} {
  const filters: string[] = []
  const describe = (f: { field: string; operator: ReportOperator; value: string }) => {
    const op = OPERATOR_LABELS[f.operator] ?? f.operator
    return `${fieldLabel(f.field)} ${op}${filterNeedsValue(f.operator) ? ` ${f.value}` : ''}`
  }
  // The two groups are tested independently. Joining all the conditions
  // with "and" can describe a report that could never match anything.
  function addGroup(group: ReportConfigLike['filters'], any: boolean) {
    const conditions = (group ?? []).filter(isFilterActive).map(describe)
    if (any && conditions.length > 1) filters.push(`(${conditions.join(' or ')})`)
    else filters.push(...conditions)
  }
  addGroup(config.filters, config.match === 'any')
  addGroup(config.anyOf, true)
  if (config.includeArchived) filters.push('including archived {record:many}')
  if (config.dateRange) {
    const r = config.dateRange
    const when = r.preset
      ? presetWords(r)
      : [r.from && `from ${formatYmd(r.from)}`, r.to && `to ${formatYmd(r.to)}`].filter(Boolean).join(' ')
    if (when) filters.push(`${fieldLabel(r.field)}: ${when}`)
  }
  const groupBy = config.groupBy?.length
    ? config.groupBy.map(g => (g.bucket ? `${fieldLabel(g.field)} (${g.bucket})` : g.ranges ? `${fieldLabel(g.field)} (ranges)` : fieldLabel(g.field))).join(', ')
    : null
  let sort: string | null = null
  if (config.sort) {
    const sf = config.sort.field
    const vm = /^v(\d+)$/.exec(sf)
    const gm = /^g(\d+)$/.exec(sf)
    let label = fieldLabel(sf)
    if (vm) {
      const val = config.values?.[Number(vm[1])]
      label = val?.label?.trim() || (val?.fn === 'count' ? 'How many' : val?.field ? fieldLabel(val.field) : sf)
    } else if (gm) {
      const grp = config.groupBy?.[Number(gm[1])]
      if (grp) label = fieldLabel(grp.field)
    }
    sort = `${label} (${config.sort.dir === 'desc' ? 'highest/newest first' : 'lowest/oldest first'})`
  }
  return {
    ...(filters.length ? { filters } : {}),
    groupBy,
    sort,
  }
}

/** What is done about one rule's deadline, in the words its card uses */
function ruleDoneStep(r: SetupList['rules'][number], one: string): string {
  if (r.workedOut) return `${r.column} is worked out, so it updates by itself: there is nothing to mark done.`
  const kind = r.kind ?? 'interval'
  switch (kind) {
    case 'quota': return `The rule counts matching {activity:many} or a summary column. Using up the allowance makes it overdue even before the end date. When it runs out or ends, "Renew…" on the dashboard opens the ${one} to set new dates and how many are allowed.`
    case 'meter': return `Mark it done on the dashboard or the ${one}'s page when it is done; Pulse asks for the reading.`
    case 'sequence': return `Mark each step done on the dashboard or the ${one}'s page as it happens; the next step comes due after it.`
    case 'missing': return `Fill in ${r.column} on the ${one}: it stops being due by itself. There is no Done for it; Extend… gives more time.`
    case 'interval':
    case 'relative':
    case 'calendar':
      return `Mark one done on the dashboard or the ${one}'s page when it is done.`
    default:
      unhandledCase(kind)
      return `Mark one done on the dashboard or the ${one}'s page when it is done.`
  }
}

/** Every runtime topic for one setup, in the order "This setup" lists them */
export function setupTopics(s: SetupSummary): HelpTopic[] {
  const out: HelpTopic[] = []
  for (const l of s.lists) {
    const id = `${SETUP_PREFIX}list:${slug(l.name)}`
    const holds = l.kind === 'person' ? 'people' : l.kind === 'job' ? 'jobs and tasks' : l.kind === 'thing' ? 'things' : 'records'
    out.push({
      id, area: 'setup',
      title: `The ${l.name} list`,
      intro: [`${l.name} holds ${holds}: each line is one ${l.one}.`, l.description ?? '', l.columns.length ? `Its columns: ${andList(l.columns)}.` : ''].filter(Boolean).join(' '),
      // The toolbar's button uses this list's own word, not the workspace's
      steps: [`Click "${l.name}" in the sidebar.`, `Click "Add ${l.one.charAt(0).toUpperCase()}${l.one.slice(1)}" to add ${l.one.match(/^[aeiou]/i) ? 'an' : 'a'} ${l.one}, or click a line to change it.`],
      asks: [l.name, `open ${l.name}`, `where are my ${l.many}`, `${l.name} list`],
      words: [l.one, l.many, ...l.columns],
      screens: ['grid'],
      go: { screen: 'grid', list: l.name },
      guide: [
        g({ list: l.name }, `Click "${l.name}" in the sidebar.`, `It holds your ${l.many}.`, `The ${l.name} list opens on the right.`),
        g({ list: l.name, firstRecord: true }, `Click a line to see one ${l.one}.`, `Each line is one ${l.one}.`, 'Its page opens with everything about it.'),
      ],
      // "What this column is for", as the setup says it: found by the search, opened under the short version
      ...(l.columnsAbout?.length ? { sections: { fits: l.columnsAbout.map(c => `${c.column}: ${c.about}`) } } : {}),
    })
    for (const w of l.workedOut ?? []) {
      const aboutCol = l.columnsAbout?.find(c => c.column.toLowerCase() === w.column.toLowerCase())?.about
      const introParts = [
        w.how,
        w.expr && !w.how.includes(w.expr) ? `Formula: ${w.expr}.` : '',
        w.sourceList && !w.how.toLowerCase().includes(w.sourceList.toLowerCase()) ? `Reads from ${w.sourceList}.` : '',
        aboutCol ?? '',
        w.problem ? `Problem: ${w.problem}` : '',
      ].filter(Boolean)
      out.push({
        id: `${SETUP_PREFIX}calc:${slug(l.name)}:${slug(w.column)}`, area: 'setup',
        title: `How ${w.column} is worked out (${l.name})`,
        intro: introParts.join(' '),
        steps: [
          `Open "${l.name}" in the sidebar.`,
          `Click ⋯ on the "${w.column}" column header and choose "How it's worked out…" to inspect or change it.`,
        ],
        asks: [
          `how is ${w.column} worked out`,
          `where does ${w.column} come from`,
          `how is ${w.column} calculated`,
          `${w.column} ${w.kind === 'formula' ? 'formula' : 'summary'}`,
          `${l.name} ${w.column}`,
        ],
        words: [w.column, l.name, w.sourceList ?? '', 'worked out', 'formula', 'summary', 'calculate', 'balance', 'rollup'].filter(Boolean),
        screens: ['grid'],
        go: { screen: 'grid', list: l.name },
        guide: [
          g({ list: l.name, column: w.column }, `Look at the "${w.column}" column on ${l.name}.`, w.how, `Open its ⋯ menu and pick "How it's worked out…" to see or adjust the settings.`),
        ],
        related: [w.kind === 'formula' ? 'col-calculated' : 'col-summary'],
      })
    }
    if (l.stage) {
      const st = l.stage
      out.push({
        id: `${SETUP_PREFIX}board:${slug(l.name)}`, area: 'setup',
        title: `The ${l.name} board: ${andList(st.stages.map(x => x.value))}`,
        intro: `${l.name} moves through ${st.stages.length} stages in ${st.column}, in this order. ${st.stages.map(x => `${x.value}${x.done ? ' (counts as done)' : ''}${x.onEnter.length ? `: moving here ${andList(x.onEnter)}` : ''}.`).join(' ')}${st.moves?.length ? ` ${st.moves.join(' ')}` : ''}`,
        steps: [`Open ${l.name}, then click the "Board" tab in the toolbar.`, 'Drag a card to the next stage, or use "Move to…" on it.'],
        asks: [`${l.name} board`, `stages of ${l.name}`, `what happens when a ${l.one} moves to ${st.stages[1]?.value ?? st.stages[0]?.value ?? 'a stage'}`, `move a ${l.one} to the next stage`],
        words: [st.column, ...st.stages.map(x => x.value)],
        screens: ['grid'],
        feature: 'stages',
        go: { screen: 'grid', list: l.name },
        guide: [
          g({ list: l.name }, `Open ${l.name} from the sidebar.`, `Its ${l.many} move through ${st.column}.`, 'The list opens.'),
          ...st.stages.map(x => g({ list: l.name, stage: x.value }, `This is ${x.value}.`, x.onEnter.length ? `Moving a ${l.one} here ${andList(x.onEnter)}.` : x.done ? 'It counts as done.' : `A ${l.one} waits here until it moves on.`, 'Next shows the next stage.')),
        ],
      })
    }
    for (const r of l.rules) {
      const isMissing = !!r.missing || r.summary.toLowerCase().includes('missing')
      const timingSentence = r.timing ? `It ${r.timing}, and shows on the dashboard.`
        : r.kind === 'quota' ? 'It shows on the dashboard as it runs low or its end date comes near.'
          : 'It turns yellow, orange and red as it comes near, and shows on the dashboard.'
      const ruleFits = [
        // A blank in the column "only when" tests never hides a deadline (deadlineEngine's conditionBlank)
        r.when ? `Applies ${r.when}. A ${l.one} whose column there is blank still counts, so nothing is missed.` : '',
        r.timing ? `Color timing: ${r.timing}.` : '',
        r.autoMove ? `Board auto-move: ${r.autoMove}` : '',
      ].filter(Boolean)
      out.push({
        id: `${SETUP_PREFIX}rule:${slug(l.name)}:${slug(r.column)}`, area: 'setup',
        title: `When ${r.column} comes due (${l.name})`,
        intro: r.missing
          ? `${r.column} on ${l.name} follows the deadline rule "${r.rule}": ${r.summary}${r.when ? `, ${r.when}` : ''}. A ${l.one} with ${r.column} not filled in shows as due, and late, on the list and the dashboard, until someone fills it in.${r.timing ? ` It ${r.timing}.` : ''}${r.autoMove ? ` ${r.autoMove}` : ''}`
          : `${r.column} on ${l.name} follows the deadline rule "${r.rule}": ${r.summary}${r.when ? `, ${r.when}` : ''}. ${timingSentence}${r.autoMove ? ` ${r.autoMove}` : ''}`,
        steps: r.missing
          ? [`Open ${l.name} and find the ${r.column} column.`, `Fill in ${r.column} on the ${l.one}: it stops being due by itself. There is no Done for it; Extend… gives more time.`]
          : [`Open ${l.name} and find the ${r.column} column.`, ruleDoneStep(r, l.one)],
        asks: [
          `when is ${r.column} due`,
          `${r.column} deadline`,
          `${r.rule} rule`,
          `how does ${r.column} work`,
          `when does ${r.column} turn red`,
          ...(isMissing ? [`why does ${r.column} show missing`] : []),
          ...(r.autoMove ? [`what moves ${l.one} when ${r.column} is overdue`] : []),
        ],
        words: [r.rule, r.summary, ...(r.timing ? [r.timing] : []), ...(r.when ? [r.when] : []), ...(r.autoMove ? [r.autoMove] : [])],
        screens: ['grid', 'dashboard'],
        go: { screen: 'grid', list: l.name },
        guide: [g({ list: l.name, column: r.column }, `This is the ${r.column} column.`, `Its dates follow "${r.rule}": ${r.summary}.`, 'Its colors say how soon each one is due.')],
        related: r.missing ? ['dl-make-rule'] : ['dl-make-rule', 'dl-done'],
        ...(ruleFits.length ? { sections: { fits: ruleFits } } : {}),
      })
    }
    for (const f of l.forms) {
      const formFits = [
        f.fields?.length ? `Fields asked: ${andList(f.fields)}.` : '',
        ...(f.prefills ?? []),
        ...f.also,
      ].filter(Boolean)
      const prefillText = (f.prefills ?? []).map(p => (p.endsWith('.') ? p : `${p}.`)).join(' ')
      out.push({
        id: `${SETUP_PREFIX}form:${slug(l.name)}:${slug(f.name)}`, area: 'setup',
        title: `The ${f.name} form (${l.name})`,
        intro: [
          `${f.name} is a form on ${l.name} for adding or updating ${l.one === '' ? 'one' : `${l.one.match(/^[aeiou]/i) ? 'an' : 'a'} ${l.one}`}.`,
          f.fields?.length ? `It asks for ${andList(f.fields)}.` : '',
          f.also.length ? `${andList(f.also)}.` : '',
          prefillText,
        ].filter(Boolean).join(' '),
        steps: [`Open ${l.name}.`, `Click "Use a form" and choose ${f.name}.`, 'Check your answers and any new names in link questions. They are saved together. One Undo takes back the form and any new linked {record:many} it created.'],
        asks: [f.name, `${f.name} form`, `fill in ${f.name}`, `where is the ${f.name} form`, `what does ${f.name} form update`],
        words: [...f.also, ...(f.fields ?? []), ...(f.prefills ?? [])],
        screens: ['grid'],
        feature: 'forms',
        go: { screen: 'grid', list: l.name },
        guide: [g({ list: l.name, form: f.name }, `Click "Use a form", then ${f.name}.`, f.also.length ? `${andList(f.also)}.` : `It adds or updates ${l.many}.`, 'The form opens to fill in.')],
        related: ['form-fill', 'form-also-in-step'],
        ...(formFits.length ? { sections: { fits: formFits } } : {}),
      })
    }
  }
  for (const l of s.lists) {
    for (const x of l.exports ?? []) {
      out.push({
        id: `${SETUP_PREFIX}bookkeeper:${slug(l.name)}:${slug(x.name)}`, area: 'setup',
        title: `The ${x.name} file for your bookkeeper (${l.name})`,
        intro: `${x.name} is a saved choice for the bookkeeper's file from ${l.name}: ${x.destination}.`,
        steps: [`Open ${l.name}.`, 'Click "More" and choose "Export for your bookkeeper…".', `Pick ${x.name} under "Use choices you saved" and click "Save the file…".`],
        asks: [x.name, `${x.name} for the bookkeeper`, `make the ${x.name} file`, `bookkeeper file from ${l.name}`],
        words: [x.destination],
        screens: ['grid'],
        go: { screen: 'grid', list: l.name },
        guide: [
          g({ list: l.name }, `Open ${l.name} from the sidebar.`, `${x.name} is saved with ${l.name}.`, 'The list opens.'),
          g({ tour: 'export-btn' }, 'Click "More".', 'The bookkeeper export is in the More menu.', 'The menu opens.'),
          g({ label: 'Export for your bookkeeper…' }, 'Choose "Export for your bookkeeper…".', `Pick ${x.name} under "Use choices you saved".`, 'The first lines show as they will be written.'),
        ],
        related: ['export-bookkeeper', 'export-bookkeeper-again'],
      })
    }
  }
  for (const r of s.reports) {
    const reportIntro = [
      r.about ? `${r.about}${r.list ? ` (from ${r.list})` : ''}` : `A saved report${r.list ? ` on ${r.list}` : ''}.`,
      r.filters?.length ? `Filters: ${andList(r.filters)}.` : '',
      r.groupBy ? `Grouped by ${r.groupBy}.` : '',
      r.sort ? `Sorted by ${r.sort}.` : '',
      r.pinned ? 'Pinned to the dashboard.' : '',
    ].filter(Boolean).join(' ')
    const reportFits = [
      r.filters?.length ? `Filters: ${andList(r.filters)}.` : '',
      r.groupBy ? `Grouped by ${r.groupBy}.` : '',
      r.sort ? `Sorted by ${r.sort}.` : '',
      r.pinned === true ? 'Pinned to the dashboard.' : r.pinned === false ? 'Shown on the Reports screen (not pinned to the dashboard).' : '',
    ].filter(Boolean)
    out.push({
      id: `${SETUP_PREFIX}report:${slug(r.name)}`, area: 'setup',
      title: `The ${r.name} report`,
      intro: reportIntro,
      steps: ['Click "Reports" in the sidebar.', `Click the ${r.name} card.`],
      asks: [r.name, `${r.name} report`, `open the ${r.name} report`, ...(r.about ? [r.about] : [])],
      ...(r.list || r.filters?.length || r.groupBy || r.sort || r.pinned ? {
        words: [...(r.list ? [r.list] : []), ...(r.filters ?? []), ...(r.groupBy ? [r.groupBy] : []), ...(r.sort ? [r.sort] : []), ...(r.pinned ? ['dashboard', 'pinned'] : [])],
      } : {}),
      screens: ['reports'],
      go: { screen: 'reports' },
      guide: [g({ report: r.name }, `Click the ${r.name} card.`, r.about ?? 'It answers a question about your work.', 'The whole report opens.', { screen: 'reports' })],
      related: ['report-pin', 'report-export'],
      ...(reportFits.length ? { sections: { fits: reportFits } } : {}),
    })
  }
  for (const c of s.checklists) {
    out.push({
      id: `${SETUP_PREFIX}checklist:${slug(c.name)}`, area: 'setup',
      title: `The ${c.name} checklist`,
      intro: [c.description ?? `${c.name} is a checklist you can add to a record.`, c.addedWhen.length ? `It is added on its own ${andList(c.addedWhen)}.` : 'Add it from a record\'s page with "Templates…".'].join(' '),
      steps: ['Click "Templates" in the sidebar to see or change it.', 'On a record\'s page, "Templates…" in the Checklist adds it by hand.'],
      asks: [c.name, `${c.name} checklist`, `when is the ${c.name} checklist added`, `steps for ${c.name}`],
      screens: ['templates', 'profile'],
      feature: 'checklists',
      go: { screen: 'templates' },
      guide: [g({ label: c.name, template: 'checklist' }, `This is the ${c.name} checklist.`, c.addedWhen.length ? `It is added ${andList(c.addedWhen)}.` : 'You add it to a record by hand.', 'Click it to see or change its items.', { screen: 'templates' })],
    })
  }
  for (const lt of s.letters) {
    const letterFits = [
      lt.placeholders?.length ? `Fields filled in: ${andList(lt.placeholders)}.` : '',
      lt.tables?.length ? `Linked tables: ${andList(lt.tables)}.` : '',
    ].filter(Boolean)
    out.push({
      id: `${SETUP_PREFIX}letter:${slug(lt.name)}`, area: 'setup',
      title: `The ${lt.name} letter`,
      intro: [
        lt.forList ? `${lt.name} is written for ${lt.forList}: make it from a ${lt.forList} record's page with "Make a letter…".` : `${lt.name} is a letter template.`,
        lt.placeholders?.length ? `It fills in ${andList(lt.placeholders)}.` : '',
        lt.tables?.length ? `It includes ${lt.tables.length === 1 ? 'a table' : 'tables'} of linked ${andList(lt.tables)}.` : '',
      ].filter(Boolean).join(' '),
      steps: ['Click "Letters" in the sidebar to read or change it.', 'On {a record}\'s page, click "Make a letter…" and choose it.', 'Read the whole draft. If any parts need review, use "Select next part" to replace or remove them before printing. Keep them as written only if intentional.'],
      related: ['letter-make', 'letter-batch'],
      asks: [lt.name, `${lt.name} letter`, `print the ${lt.name} letter`, `make the ${lt.name} letter`, ...(lt.tables?.length ? [`what does ${lt.name} letter include`] : [])],
      ...(lt.forList || lt.placeholders?.length || lt.tables?.length ? {
        words: [...(lt.forList ? [lt.forList] : []), ...(lt.placeholders ?? []), ...(lt.tables ?? [])],
      } : {}),
      screens: ['letters', 'profile'],
      feature: 'letters',
      go: { screen: 'letters' },
      guide: [g({ label: lt.name, template: 'letter' }, `This is the ${lt.name} letter.`, lt.forList ? `It is written for ${lt.forList}.` : 'It is filled in from a record.', 'Click it to read or change it.', { screen: 'letters' })],
      ...(letterFits.length ? { sections: { fits: letterFits } } : {}),
    })
  }
  // The same name can also appear twice (for example two saved reports).
  const counts = new Map<string, number>()
  for (const topic of out) {
    const n = (counts.get(topic.id) ?? 0) + 1
    counts.set(topic.id, n)
    if (n > 1) topic.id += `:${n}`
  }
  return out
}

/**
 * A template's tip (or a help note written here) as a help topic. A tip that
 * is only a title and a body reads as an intro; one that brings ways of
 * asking, steps with named targets, when and sections is a full topic, its
 * targeted steps its "Show me". The one place tips are turned into topics.
 */
export function tipTopic(tip: TemplateTip, i: number): HelpTopic {
  const steps = tip.steps ?? []
  const intro = tip.intro && tip.intro.trim() !== tip.body.trim() ? `${tip.intro}\n\n${tip.body}` : tip.body
  // A check can be about a list but start in Reports. Both ways into
  // the instructions should lead to the same screen in that case.
  const first = steps.find(s => s.target)?.target
  const list = tip.list ?? (first && 'list' in first ? first.list : undefined)
  return {
    id: `${tip.own ? NOTE_TOPIC_PREFIX : TIP_TOPIC_PREFIX}${tip.id ?? i}`,
    area: 'setup',
    title: tip.title,
    intro,
    // No guide bubble will show the cautions on a step without a target.
    steps: steps.map(s => s.target ? s.do : [s.do, s.why, s.next].join(' ')),
    asks: tip.asks?.length ? tip.asks : [tip.title],
    ...(tip.covers?.length ? { words: tip.covers } : {}),
    go: first && 'report' in first ? { screen: 'reports' } : list ? { screen: 'grid', list } : { screen: 'grid' },
    guide: steps.flatMap(s => (s.target ? [g(s.target, s.do, s.why, s.next, 'report' in s.target ? { screen: 'reports' } : undefined)] : [])),
    needs: [],
    ...(tip.when ? { when: tip.when } : {}),
    ...(tip.sections ? { sections: tipSections(tip.sections) } : {}),
  }
}

/** A tip's sections as a topic's (an example's steps may be left out in a file) */
function tipSections(s: NonNullable<TemplateTip['sections']>): TopicSections {
  const { examples, ...rest } = s
  return examples ? { ...rest, examples: examples.map(e => ({ goal: e.goal, steps: e.steps ?? [], example: e.example })) } : rest
}

/** A file's automatic move (by names) in the sentence This setup says for one in the database */
function portableMoveWords(m: Record<string, unknown>, record: string): string {
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  const from = Array.isArray(m.from) ? m.from.map(str).filter(Boolean) : []
  const only = from.length ? `, only when it is now in ${from.map(x => `"${x}"`).join(' or ')}` : ''
  const to = `move the ${record} to "${str(m.to)}"${only}.`
  if (m.when === 'step') return `When "${str(m.step)}" of ${str(m.column)} comes due, ${to}`
  if (m.when === 'number' && typeof m.number === 'number' && (AUTO_MOVE_OPS as readonly unknown[]).includes(m.op)) return `When ${str(m.column)} ${AUTO_MOVE_OP_WORDS[m.op as AutoMoveOp]} ${m.number.toLocaleString('en-US')}, ${to}`
  return `When ${str(m.column)} becomes overdue, ${to}`
}

const parseJsonObj = (raw: unknown): Record<string, unknown> => {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const v = JSON.parse(raw) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

const strOf = (v: unknown): string => (typeof v === 'string' ? v : '')
const arrOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

interface StarterFileList {
  key: string
  name: string
  many: string
  columns: Array<{ name: string; column_type: string; config?: string }>
  links?: Array<{ to: string; label_forward: string; label_backward: string }>
}

function starterWorkedOut(fileLists: StarterFileList[], fileList: StarterFileList): SetupWorkedOut[] {
  const out: SetupWorkedOut[] = []
  for (const c of fileList.columns) {
    if (c.column_type !== 'formula' && c.column_type !== 'summary') continue
    const cfg = parseJsonObj(c.config)
    const problem = workedOutColumnProblem(fileLists, fileList, c)
    if (c.column_type === 'formula') {
      const p = portableFormulaSchema.safeParse(cfg.formula)
      if (!p.success) {
        out.push({ column: c.name, kind: 'formula', how: "A calculation that isn't set up yet.", problem })
        continue
      }
      const f = p.data
      out.push({
        column: c.name, kind: 'formula', expr: f.text,
        how: describeFormula(f.text, { expr: f.text, result: f.result, decimals: f.decimals, blank_zero: f.blank_zero }),
        problem,
      })
    } else {
      const p = portableSummarySchema.safeParse(cfg.summary)
      if (!p.success) {
        out.push({ column: c.name, kind: 'summary', how: "A summary that isn't set up yet.", problem })
        continue
      }
      const s = p.data
      const target = s.link ? portableLinkTarget(fileLists, fileList, s.link) : null
      const targetMany = target ? fileLists.find(fl => fl.key === target.key)?.many : undefined
      const records = s.notes ? 'notes' : targetMany || (target ? target.name.toLowerCase() : 'records')
      const summaryCfg = {
        show: s.show,
        ...(s.notes ? { notes: s.notes } : {}),
        ...(s.where ? { where: { column_id: 1, op: s.where.op, values: s.where.values } } : {}),
        ...(s.and ? { and: { column_id: 1, op: s.and.op, values: s.and.values } } : {}),
        ...(s.within ? {
          within: {
            period: s.within.period,
            ...(s.within.days !== undefined ? { days: s.within.days } : {}),
            ...(s.within.from !== undefined ? { from_column_id: 1 } : {}),
            ...(s.within.to !== undefined ? { to_column_id: 1 } : {}),
          },
        } : {}),
        ...(s.andWithin ? { and_within: { column_id: 1, period: s.andWithin.period, ...(s.andWithin.days !== undefined ? { days: s.andWithin.days } : {}) } } : {}),
        ...(s.archived ? { archived: true } : {}),
      } as SummaryConfig
      const how = describeSummary(summaryCfg, {
        link: s.link ?? null, column: s.column ?? null,
        whereColumn: s.where?.column ?? null, withinColumn: s.within?.column ?? null,
        andColumn: s.and?.column ?? null, byColumn: s.by ?? null,
        fromColumn: s.within?.from ?? null, toColumn: s.within?.to ?? null,
        noteKinds: s.notes?.types.join(' or ') ?? null, andWithinColumn: s.andWithin?.column ?? null,
      }, records)
      out.push({
        column: c.name, kind: 'summary', how,
        ...(target ? { sourceList: target.name } : {}),
        problem,
      })
    }
  }
  return out
}

function resolveStarterRefs(val: unknown, colIdByName: Map<string, number>): unknown {
  if (Array.isArray(val)) return val.map(v => resolveStarterRefs(v, colIdByName))
  if (val && typeof val === 'object') {
    const o = val as Record<string, unknown>
    if (typeof o.column === 'string' && Object.keys(o).length === 1) {
      return colIdByName.get(o.column.trim().toLowerCase()) ?? val
    }
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) next[k] = resolveStarterRefs(v, colIdByName)
    return next
  }
  return val
}

function starterRules(l: Record<string, unknown>, recordOne: string): SetupList['rules'] {
  const cols = arrOf(l.columns).map(parseJsonObj)
  const colNames = cols.map(c => strOf(c.name))
  const colIdByName = new Map(colNames.map((n, i) => [n.trim().toLowerCase(), i + 1]))
  const nameOf = (id: number) => colNames[id - 1]
  const alertRules = arrOf(l.alertRules).map(parseJsonObj)
  const ruleByName = new Map(alertRules.map(r => [strOf(r.name), r]))
  const autoMoves = arrOf(parseJsonObj(l.stage).autoMoves).map(parseJsonObj)
  const out: SetupList['rules'] = []
  for (const c of cols) {
    const colName = strOf(c.name)
    const ruleName = strOf(parseJsonObj(c.config).alert_rule_name)
    if (!ruleName) continue
    const rawRule = ruleByName.get(ruleName)
    if (!rawRule) continue
    const resolvedRule = {
      interval_days: typeof rawRule.interval_days === 'number' ? rawRule.interval_days : null,
      interval_months: typeof rawRule.interval_months === 'number' ? rawRule.interval_months : null,
      end_of_month: typeof rawRule.end_of_month === 'number' ? rawRule.end_of_month : null,
      kind: strOf(rawRule.kind) || null,
      rule_config: rawRule.rule_config ? JSON.stringify(resolveStarterRefs(parseJsonObj(rawRule.rule_config), colIdByName)) : null,
      rule_condition: rawRule.rule_condition ? JSON.stringify(resolveStarterRefs(parseJsonObj(rawRule.rule_condition), colIdByName)) : null,
      business_days: typeof rawRule.business_days === 'number' ? rawRule.business_days : null,
    }
    const engine = engineRuleFrom(resolvedRule)
    const timing = describeThresholds(strOf(rawRule.thresholds))
    const moves = autoMoves.filter(m => strOf(m.column).toLowerCase() === colName.toLowerCase())
    const autoMove = moves.length ? moves.map(m => portableMoveWords(m, recordOne)).join(' ') : undefined
    out.push({
      column: colName,
      rule: ruleName,
      summary: ruleSummary(resolvedRule, nameOf),
      kind: engine.kind,
      ...(isWorkedOutType(strOf(c.column_type)) ? { workedOut: true } : {}),
      ...(engine.kind === 'missing' ? { missing: true } : {}),
      ...(engine.condition ? { when: conditionWords(engine.condition, nameOf) } : {}),
      ...(timing ? { timing } : {}),
      ...(autoMove ? { autoMove } : {}),
    })
  }
  return out
}

function starterForms(l: Record<string, unknown>, allLists: Record<string, unknown>[], recordOne: string): SetupList['forms'] {
  const cols = arrOf(l.columns).map(parseJsonObj)
  const linkCols = new Set(cols.filter(c => c.column_type === 'link').map(c => strOf(c.name).toLowerCase()))
  for (const x of arrOf(l.links)) linkCols.add(strOf(parseJsonObj(x).label_forward).toLowerCase())
  const listKey = strOf(l.key)
  for (const other of allLists) {
    for (const x of arrOf(other.links)) {
      const xo = parseJsonObj(x)
      if (strOf(xo.to) === listKey) linkCols.add(strOf(xo.label_backward).toLowerCase())
    }
  }
  return arrOf(l.forms).map(raw => {
    const f = parseJsonObj(raw)
    const fields: string[] = []
    const prefills: string[] = []
    const also: string[] = []
    let hasLinkField = false
    for (const rawField of arrOf(f.fields)) {
      const field = parseJsonObj(rawField)
      if (field.kind === 'note') {
        const lbl = strOf(field.label).trim()
        if (lbl) fields.push(lbl)
        continue
      }
      if (field.kind !== 'column') continue
      const colName = strOf(field.column)
      const label = strOf(field.label).trim() || colName
      if (label) fields.push(label)
      if (linkCols.has(colName.toLowerCase())) hasLinkField = true
      if (field.start) {
        const st = parseJsonObj(field.start)
        const srcCol = strOf(st.column)
        const srcLink = strOf(st.link)
        if (srcCol && srcLink) prefills.push(`${label} starts from ${srcCol} on the linked ${srcLink}`)
      }
      for (const rawAlso of Array.isArray(field.also) ? field.also : field.also ? [field.also] : []) {
        const a = parseJsonObj(rawAlso)
        const targetCol = strOf(a.column)
        const how = strOf(a.how) as AlsoHow
        if (targetCol && how) {
          const targetWord = strOf(a.link) ? strOf(a.link).toLowerCase() : recordOne
          also.push(alsoPhrase(how, targetCol, targetWord, { self: !a.link }))
        }
      }
      const choices = choicesPhrase({
        ...(typeof field.fixed === 'string' ? { fixed: field.fixed } : {}),
        ...(Array.isArray(field.offer) ? { offer: field.offer.map(strOf).filter(Boolean) } : {}),
      })
      if (choices) also.push(`${label}: ${choices}`)
    }
    if (hasLinkField) prefills.push('Starting from a linked record pre-fills its link')
    for (const rawMove of Array.isArray(f.move) ? f.move : f.move ? [f.move] : []) {
      const m = parseJsonObj(rawMove)
      const stage = strOf(m.stage)
      if (!stage) continue
      const self = !m.link
      const on = (strOf(m.on) || 'add') as FormOn
      also.push(`${movePhrase({ stage, onlyFrom: Array.isArray(m.onlyFrom) ? m.onlyFrom.map(strOf).filter(Boolean) : undefined }, self ? recordOne : strOf(m.link).toLowerCase(), { self })}, ${onPhrase(on, recordOne)}`)
    }
    for (const rawClear of Array.isArray(f.clear) ? f.clear : f.clear ? [f.clear] : []) {
      const c = parseJsonObj(rawClear)
      const names = arrOf(c.columns).map(strOf).filter(Boolean)
      if (!names.length) continue
      const self = !c.link
      const on = (strOf(c.on) || 'add') as FormOn
      also.push(`${clearPhrase(names, self ? recordOne : strOf(c.link).toLowerCase(), { self })}, ${onPhrase(on, recordOne)}`)
    }
    return {
      name: strOf(f.name),
      also,
      ...(fields.length ? { fields } : {}),
      ...(prefills.length ? { prefills } : {}),
    }
  })
}

const STARTER_REPORT_FIELDS: Record<string, string> = {
  'rec:created': 'Date added', 'rec:stage_days': 'Days in stage',
  'act:date': 'Date', 'act:type': 'Type', 'act:minutes': 'Minutes', 'act:miles': 'Miles',
  'appt:date': 'Date', 'appt:title': 'Title', 'appt:status': 'Status', 'appt:type': 'Type', 'appt:minutes': 'Length (minutes)',
  'dl:rule': 'Deadline', 'dl:state': 'State', 'dl:due': 'Due date', 'dl:overdue': 'Days overdue',
  'dl:list': 'List', 'dl:record': 'Record',
}

function starterReportFieldLabel(id: string | undefined): string {
  if (!id) return ''
  if (STARTER_REPORT_FIELDS[id]) return STARTER_REPORT_FIELDS[id]!
  if (id.startsWith('col:')) return id.slice(4)
  if (id.startsWith('lnk:')) {
    const parts = id.slice(4).split(':')
    return parts.length >= 2 ? `${parts[0]}: ${parts.slice(1).join(':')}` : id.slice(4)
  }
  return id
}

/** A minimal summary of what a template file sets up, for checking runtime topics against it */
export function setupFromStarter(data: unknown): SetupSummary {
  const d = parseJsonObj(data)
  const lists = [...arrOf(d.lists), ...arrOf(d.variants).flatMap(v => arrOf(parseJsonObj(v).lists))].map(parseJsonObj)
  const keyName = new Map(lists.map(l => [strOf(l.key), strOf(l.name)]))
  const fileLists: StarterFileList[] = lists.map(l => ({
    key: strOf(l.key),
    name: strOf(l.name),
    many: strOf(parseJsonObj(parseJsonObj(l.vocab).record).many) || 'records',
    columns: arrOf(l.columns).map(c => {
      const co = parseJsonObj(c)
      return { name: strOf(co.name), column_type: strOf(co.column_type), ...(typeof co.config === 'string' ? { config: co.config } : {}) }
    }),
    ...(Array.isArray(l.links) ? {
      links: l.links.map(x => {
        const xo = parseJsonObj(x)
        return { to: strOf(xo.to), label_forward: strOf(xo.label_forward), label_backward: strOf(xo.label_backward) }
      }),
    } : {}),
  }))
  return {
    lists: lists.map((l, idx) => {
      const words = parseJsonObj(parseJsonObj(l.vocab).record)
      const one = strOf(words.one) || 'record'
      const stage = parseJsonObj(l.stage)
      const workedOut = starterWorkedOut(fileLists, fileLists[idx]!)
      return {
        name: strOf(l.name), kind: (['person', 'thing', 'job'] as const).find(k => k === l.kind) ?? null,
        one, many: strOf(words.many) || 'records', description: strOf(l.description) || null,
        columns: arrOf(l.columns).map(c => strOf(parseJsonObj(c).name)),
        dates: arrOf(l.columns).filter(c => parseJsonObj(c).column_type === 'date').map(c => strOf(parseJsonObj(c).name)),
        links: [...arrOf(l.columns).filter(c => parseJsonObj(c).column_type === 'link').map(c => strOf(parseJsonObj(c).name)), ...arrOf(l.links).map(x => strOf(parseJsonObj(x).label_forward))],
        ...(workedOut.length ? { workedOut } : {}),
        stage: stage.column ? {
          column: strOf(stage.column), stages: arrOf(stage.options).map(o => ({ value: strOf(parseJsonObj(o).value), done: !!parseJsonObj(o).done, onEnter: [] })),
          ...(arrOf(stage.autoMoves).length ? { moves: arrOf(stage.autoMoves).map(parseJsonObj).map(m => portableMoveWords(m, one)) } : {}),
        } : null,
        ...(arrOf(l.columns).some(c => strOf(parseJsonObj(c).description).trim()) ? { columnsAbout: arrOf(l.columns).map(parseJsonObj).filter(c => strOf(c.description).trim()).map(c => ({ column: strOf(c.name), about: strOf(c.description).trim() })) } : {}),
        rules: starterRules(l, one),
        forms: starterForms(l, lists, one),
      }
    }),
    reports: arrOf(d.reports).map(raw => {
      const r = parseJsonObj(raw)
      const cfg = parseJsonObj(r.config)
      const summary = summarizeReportConfig(cfg as ReportConfigLike, starterReportFieldLabel)
      const pinned = Boolean(r.pinned || cfg.dashboard || cfg.showOnDashboard)
      return {
        name: strOf(r.name),
        list: keyName.get(strOf(r.list)) ?? null,
        about: strOf(r.description) || null,
        ...summary,
        ...(r.pinned !== undefined || cfg.dashboard !== undefined || cfg.showOnDashboard !== undefined ? { pinned } : {}),
      }
    }),
    checklists: lists.flatMap(l => arrOf(l.checklists).map(c => ({ name: strOf(parseJsonObj(c).name), description: strOf(parseJsonObj(c).description) || null, addedWhen: [] }))),
    letters: arrOf(d.documentTemplates).map(t => {
      const lt = parseJsonObj(t)
      const scanned = scanLetterPlaceholders(strOf(lt.content))
      return {
        name: strOf(lt.name),
        forList: null,
        ...(scanned.placeholders.length ? { placeholders: scanned.placeholders } : {}),
        ...(scanned.tables.length ? { tables: scanned.tables } : {}),
      }
    }),
  }
}

/**
 * What's wrong with a runtime topic, checked against the setup it is for:
 * its parts are there, it has ways of asking, and every named target is in
 * the setup. Empty when it is fine. Used to validate topics a template brings.
 */
export function runtimeTopicProblems(t: HelpTopic, s: SetupSummary, appHasLabel: (label: string) => boolean = () => true): string[] {
  const problems: string[] = []
  if (!t.title.trim()) problems.push('no title')
  if (!t.intro.trim()) problems.push('no intro')
  if (t.steps.length === 0) problems.push('no steps')
  if (t.asks.length < 3) problems.push('fewer than three ways of asking')
  if (t.guide.length === 0) problems.push('no guide steps')
  const list = (name: string) => s.lists.find(l => l.name.toLowerCase() === name.toLowerCase())
  for (const step of t.guide) {
    if (!step.do.trim() || !step.why.trim() || !step.next.trim()) problems.push('a guide step without what to do, what it is for and what happens next')
    const target = step.target
    if ('label' in target) {
      // A label names a thing in the setup (a checklist, a letter…) or a control the app has
      const names = [...s.lists.flatMap(l => [l.name, ...l.columns, ...l.forms.map(f => f.name)]), ...s.reports.map(r => r.name), ...s.checklists.map(c => c.name), ...s.letters.map(x => x.name)]
      if (!names.some(n => n.toLowerCase() === target.label.toLowerCase()) && !appHasLabel(target.label)) problems.push(`nothing called "${target.label}" in the setup or the app`)
    } else if ('report' in target) {
      if (!s.reports.some(r => r.name.toLowerCase() === target.report.toLowerCase())) problems.push(`no report called "${target.report}"`)
    } else if ('list' in target) {
      const l = list(target.list)
      if (!l) { problems.push(`no list called "${target.list}"`); continue }
      if (target.column !== undefined && !l.columns.some(c => c.toLowerCase() === target.column!.toLowerCase())) problems.push(`no column called "${target.column}" on ${l.name}`)
      if (target.form !== undefined && !l.forms.some(f => f.name.toLowerCase() === target.form!.toLowerCase())) problems.push(`no form called "${target.form}" on ${l.name}`)
      if (target.stage !== undefined && !l.stage?.stages.some(x => x.value.toLowerCase() === target.stage!.toLowerCase())) problems.push(`no stage called "${target.stage}" on ${l.name}`)
    }
  }
  if (t.go.list && !list(t.go.list)) problems.push(`"Take me there" names no list called "${t.go.list}"`)
  return problems
}
