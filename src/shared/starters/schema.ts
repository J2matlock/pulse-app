/**
 * Starter templates: the `.pulse` v2.0 workspace format (W01 §4.1).
 *
 * A starter is a ready-made setup (lists, columns, deadline rules,
 * checklists, words, feature switches, optional sample data) that people can
 * apply in whole or in part. Pulse ships none of its own: a template comes as
 * a file someone made (Settings → Words & features → "Save my setup as a
 * template file…") and shared.
 *
 * Parts of the format that later phases add (links, stages, forms, …) are
 * rejected with a "needs a newer version" message until this version of
 * Pulse can apply them.
 */
import { starterWorkedOutProblem } from '../workedOutPortable'
import { z } from 'zod'
import { textLength } from '../textLength'
import { RULE_KINDS } from '../deadlineEngine'
import { CARDINALITIES } from '../links'
import { APPT_STATUSES } from '../appointments'
import { vocabSchema, type VocabKey } from '../vocab'
import { featureMapSchema, type FeatureKey } from '../features'
import { ACTIVITY_COLORS } from '../activityTypes'
import { MAX_ACTIVE_MEASURES, measureDefSchema } from '../measures'
import { PERIOD_MAX, PERIODS } from '../periods'
import { DISPLAY_FORMAT_MAX } from '../displayFormat'
import { ALSO_HOWS, FORM_ONS, MAX_ALSO, MAX_MOVES, MAX_WHEN_VALUES } from '../forms'
import { portableStageSchema } from '../stages'
import { MAX_PRESETS, portableBookkeeperColumns, portableBookkeeperSchema } from '../bookkeeper'
import { starterFileTableProblem } from './letterTables'
import { helpTipSchema } from './helpTips'
import type { SetupReview, UpdateOffer } from './update'

export const STARTER_FORMAT = '2.0'
/** Most help tips a file can carry (a full guide is about a dozen topics) */
export const MAX_HELP_TIPS = 40
/** Files larger than this are refused before parsing */
export const MAX_STARTER_BYTES = 2 * 1024 * 1024

/** Keys reserved for later phases; a file using them needs a newer Pulse */
const FUTURE_STARTER_KEYS: string[] = []
const FUTURE_LIST_KEYS: string[] = []

const text = (max: number) => z.string().trim().check(textLength({ min: 1, max }))
const optionalText = (max: number) => z.string().check(textLength({ max })).nullable().optional()
/** Longest "made for" name a template file can carry */
export const MADE_FOR_MAX = 120
/** Longest commercial or usage license terms a template file can carry */
export const TERMS_MAX = 2000
/** Highest template version a file can say it is */
export const TEMPLATE_VERSION_MAX = 100_000
/**
 * Who a template file was made for: a name shown on the file and kept with
 * the workspace, nothing more (no key, no lock). One line of plain text.
 */
export const madeForSchema = z.string('Who the template was made for must be text.').trim()
  .check(textLength({ min: 1, max: MADE_FOR_MAX }, `Who the template was made for must be 1 to ${MADE_FOR_MAX} characters.`))
  .refine(v => ![...v].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127), 'Who the template was made for must be one line of plain text.')
/**
 * License terms a template file carries: plain text (newlines and tabs allowed)
 * shown when opening the file and kept with the workspace.
 */
export const termsSchema = z.string('Template license terms must be text.').trim()
  .check(textLength({ min: 1, max: TERMS_MAX }, `Template license terms must be 1 to ${TERMS_MAX} characters.`))
  .refine(
    v => ![...v].some(ch => { const c = ch.charCodeAt(0); return (c < 32 && c !== 9 && c !== 10) || c === 127 }),
    'Template license terms must be plain text.',
  )
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Keys use lowercase letters, numbers and dashes')

const columnSchema = z.object({
  name: text(100),
  column_type: z.string().check(textLength({ max: 40 })),
  width: z.number().int().min(40).max(1000).optional(),
  position: z.number().int().min(0).max(500),
  is_name_column: z.number().int().min(0).max(1).optional(),
  is_identifier: z.number().int().min(0).max(1).optional(),
  /** Empty cells show "Missing" (ignored for column types that can't be required) */
  is_required: z.number().int().min(0).max(1).optional(),
  default_value: optionalText(1000),
  description: optionalText(1000),
  /** JSON; may name rules and checklists (alert_rule_name, done_checklist_name) */
  config: z.string().check(textLength({ max: 10_000 })).optional(),
}).strict()

const alertRuleSchema = z.object({
  name: text(100),
  description: optionalText(500),
  thresholds: z.string().check(textLength({ max: 10_000 })),
  interval_days: z.number().int().min(0).max(3650).nullable().optional(),
  interval_months: z.number().int().min(0).max(120).nullable().optional(),
  end_of_month: z.number().int().min(0).max(1).nullable().optional(),
  /** W05 kinds; settings name columns as { "column": "Referral date" } */
  kind: z.enum(RULE_KINDS).optional(),
  rule_config: z.string().check(textLength({ max: 10_000 })).nullable().optional(),
  rule_condition: z.string().check(textLength({ max: 2_000 })).nullable().optional(),
  business_days: z.number().int().min(0).max(2).optional(),
}).strict()

const checklistSchema = z.object({
  name: text(100),
  description: optionalText(500),
  items: z.string().check(textLength({ max: 10_000 })),
  is_recurring: z.number().int().min(0).max(1).optional(),
  recurrence_days: z.number().int().min(1).max(3650).nullable().optional(),
}).strict()

const requirementSchema = z.object({
  label: text(100),
  note_types: z.array(z.string().check(textLength({ max: 40 }))).min(1).max(10),
  /** How many per period (the name is kept from the monthly-only format) */
  per_month: z.number().int().min(1).max(365),
  period: z.enum(PERIODS).optional(),
}).strict().refine(r => r.per_month <= PERIOD_MAX[r.period ?? 'month'], { message: 'Too many per period' })

/** A note type to add (W03 §5); matched to the workspace's types by key */
const activityTypeSchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,30}$/),
  label: text(40),
  icon: z.string().check(textLength({ max: 16 })).optional(),
  color: z.enum(ACTIVITY_COLORS).optional(),
}).strict()

/** A link from this list to another list of the starter (W04 §8), by key */
const linkSchema = z.object({
  /** Key of the list on the other side; may be this list (household members) */
  to: key,
  label_forward: text(60),
  label_backward: text(60),
  cardinality: z.enum(CARDINALITIES).default('many_to_one'),
  /** Also add a column on the other list (default yes) */
  showOnOther: z.boolean().optional(),
}).strict()

/**
 * A condition on an answer of the form, by name: the question's column and the
 * answers that let the move or "also" happen ("ticked" / "not ticked" for a checkbox)
 */
const fileFormWhenSchema = z.object({ column: text(100), is: z.array(text(200)).min(1).max(MAX_WHEN_VALUES) }).strict()

/**
 * Also passes the answer to the record(s) linked through the list's link column
 * named `link` (`column` is on the other list), or with no `link` to another
 * column of this list; `when` only when another answer says so
 */
const fileFormAlsoSchema = z.object({ link: text(100).optional(), column: text(100), how: z.enum(ALSO_HOWS), when: fileFormWhenSchema.optional() }).strict()

/**
 * Saving the form also moves the record at the other end of the list's link
 * column named `link` (or with no `link`, the record itself) to the stage named
 * `stage`, optionally only when it is now in one of `onlyFrom` and only when an
 * answer says so (`when`); `on`: 'add' (the default: only when the form adds a
 * record), 'first' (also the first time it is saved on one) or 'every'
 */
const fileFormMoveSchema = z.object({
  link: text(100).optional(), stage: text(200), onlyFrom: z.array(text(200)).min(1).max(30).optional(),
  on: z.enum(FORM_ONS).optional(), when: fileFormWhenSchema.optional(),
  /** The date question (a column of this list asked on the form) the stage fills in its date with, instead of today */
  dateFrom: text(100).optional(),
}).strict()

const fileFormClearSchema = z.object({
  link: text(100).optional(), columns: z.array(text(100)).min(1).max(30), on: z.enum(FORM_ONS).optional(), when: fileFormWhenSchema.optional(),
}).strict()

/** A form on a list (W08 §6), its fields naming columns */
const starterFormSchema = z.object({
  name: text(200),
  intro: optionalText(2000),
  log_activity_type: z.string().regex(/^[a-z0-9_]{1,30}$/).nullable().optional(),
  fields: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('column'), column: text(100), label: z.string().check(textLength({ max: 200 })).optional(), help: z.string().check(textLength({ max: 500 })).optional(), required: z.boolean().optional(), width: z.enum(['full', 'half']).optional(),
      /** One place the answer also goes, or a list of them */
      also: z.union([fileFormAlsoSchema, z.array(fileFormAlsoSchema).min(1).max(MAX_ALSO)]).optional(),
      /** Starts from the column named `column` on the record linked through the link column named `link` */
      start: z.object({ link: text(100), column: text(100), fullAmount: z.literal(true).optional() }).strict().optional(),
      /** A dropdown or status question: always this answer (not shown), or only these answers offered */
      fixed: text(200).optional(),
      offer: z.array(text(200)).min(1).max(MAX_WHEN_VALUES).optional() }).strict(),
    z.object({ kind: z.literal('section'), title: text(200), text: z.string().check(textLength({ max: 1000 })).optional() }).strict(),
    z.object({ kind: z.literal('note'), label: text(200), help: z.string().check(textLength({ max: 500 })).optional(), required: z.boolean().optional() }).strict(),
  ])).min(1).max(80),
  /** One move, or a list of them */
  move: z.union([fileFormMoveSchema, z.array(fileFormMoveSchema).min(1).max(MAX_MOVES)]).optional(),
  /**
   * Saving the form also empties the columns named in `columns` on the record(s)
   * linked through the link column named `link` (left out: on the record the
   * form is filled in on); `on` and `when` as for a move. One, or a list
   */
  clear: z.union([fileFormClearSchema, z.array(fileFormClearSchema).min(1).max(MAX_MOVES)]).optional(),
}).strict()
export type StarterForm = z.infer<typeof starterFormSchema>

const listSchema = z.object({
  key,
  name: text(200),
  description: optionalText(500),
  kind: z.enum(['person', 'thing', 'job']),
  vocab: vocabSchema.optional(),
  /** A `link` entry is not a column to create: it says where the link column made from `links` goes
   *  (matched by name, case-insensitively; `position`, and `width` if given). Positions are expected to be unique. */
  columns: z.array(columnSchema).min(1).max(100),
  alertRules: z.array(alertRuleSchema).max(50).optional(),
  checklists: z.array(checklistSchema).max(50).optional(),
  requirements: z.array(requirementSchema).max(20).optional(),
  /** How each record's name is shown, e.g. "{Year} {Make} {Model}" (W02 §3) */
  displayFormat: z.string().check(textLength({ max: DISPLAY_FORMAT_MAX })).optional(),
  /** Links to other lists, by key; each makes a link column here and, unless `showOnOther` is false, one on the other list. They go
   *  at the far right unless `columns` has a `link` entry of the same name. */
  links: z.array(linkSchema).max(20).optional(),
  /** Which column is the stage, and its settings (W06 §8) */
  stage: portableStageSchema.extend({ column: text(100) }).optional(),
  forms: z.array(starterFormSchema).max(20).optional(),
  /** "Export for your bookkeeper…" already matched: destination and columns by name (src/shared/bookkeeper.ts) */
  bookkeeperExports: z.array(portableBookkeeperSchema).max(MAX_PRESETS).optional(),
}).strict()

const MAX_REPORT_CONFIG_DEPTH = 12
const MAX_REPORT_CONFIG_NODES = 500

function isBoundedJson(value: unknown, maxDepth = MAX_REPORT_CONFIG_DEPTH, maxNodes = MAX_REPORT_CONFIG_NODES): boolean {
  let nodes = 0
  const stack: Array<{ v: unknown; depth: number }> = [{ v: value, depth: 0 }]
  while (stack.length > 0) {
    const { v, depth } = stack.pop()!
    if (depth > maxDepth) return false
    nodes += 1
    if (nodes > maxNodes) return false
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push({ v: v[i], depth: depth + 1 })
    } else if (v && typeof v === 'object') {
      for (const child of Object.values(v)) stack.push({ v: child, depth: depth + 1 })
    }
  }
  return true
}

const sampleValue = z.union([z.string().check(textLength({ max: 1000 })), z.number(), z.null(), z.object({ daysFromToday: z.number().int().min(-36500).max(3650) }).strict()])

const sampleDataSchema = z.object({
  /** list key → records, each a column name → value map */
  records: z.record(key, z.array(z.record(z.string(), sampleValue)).max(200)).refine(r => Object.keys(r).length <= 50, 'Too many sample data lists'),
  activities: z.array(z.object({
    /** "<list key>#<index>" */
    record: z.string().regex(/^[a-z0-9-]+#\d+$/),
    type: z.string().check(textLength({ max: 40 })),
    daysAgo: z.number().int().min(0).max(3650),
    text: text(5000),
    /** Time and mileage on the note, so a mileage report has something to add up */
    minutes: z.number().int().min(1).max(1440).optional(),
    miles: z.number().min(0).max(1000).optional(),
  }).strict()).max(1000).optional(),
  /** Sample links: "<list key>#<index>" to "<list key>#<index>", by the from-list's link name */
  links: z.array(z.object({
    from: z.string().regex(/^[a-z0-9-]+#\d+$/),
    to: z.string().regex(/^[a-z0-9-]+#\d+$/),
    link: text(60),
  }).strict()).max(2000).optional(),
  /**
   * Earlier values of a column, oldest first (odometer readings, stage
   * changes), so forecasts and "days in stage" have something to go on. The
   * last value is normally the record's current one.
   */
  history: z.array(z.object({
    record: z.string().regex(/^[a-z0-9-]+#\d+$/),
    column: text(100),
    values: z.array(z.object({ value: z.string().check(textLength({ max: 1000 })), daysAgo: z.number().int().min(0).max(3650) }).strict()).min(1).max(50),
  }).strict()).max(2000).optional(),
  /** Steps already done on a step-by-step deadline column, so the demo isn't all overdue */
  stepsDone: z.array(z.object({
    record: z.string().regex(/^[a-z0-9-]+#\d+$/),
    column: text(100),
    steps: z.number().int().min(1).max(50),
  }).strict()).max(2000).optional(),
  /**
   * Appointments, days from today, so the calendar isn't empty. Without a
   * time it's all day. `repeatWeekly` makes a weekly series of that many.
   * Past ones are marked done unless `status` says otherwise. Each is about a
   * sample record, so removing the sample data removes it too.
   */
  appointments: z.array(z.object({
    record: z.string().regex(/^[a-z0-9-]+#\d+$/),
    title: text(200),
    dayOffset: z.number().int().min(-365).max(365),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    minutes: z.number().int().min(5).max(720).optional(),
    type: z.string().regex(/^[a-z0-9_]{1,30}$/).optional(),
    location: z.string().check(textLength({ max: 300 })).optional(),
    repeatWeekly: z.number().int().min(2).max(52).optional(),
    status: z.enum(APPT_STATUSES).optional(),
  }).strict()).max(500).optional(),
}).strict()

const variantSchema = z.object({
  key,
  name: text(100),
  description: text(500),
  lists: z.array(listSchema).min(1).max(10),
  /** Sample records for this variant's columns (instead of the starter's) */
  sampleData: sampleDataSchema.optional(),
}).strict()

export const starterSchema = z.object({
  pulse_template: z.literal(STARTER_FORMAT),
  type: z.literal('workspace'),
  id: key,
  name: text(100),
  description: text(1000),
  /** Who the file was made for ("Made for …"); kept with the workspace when applied */
  madeFor: madeForSchema.optional(),
  /** Optional plain-text license terms carried by the template file */
  terms: termsSchema.optional(),
  /** lucide icon name */
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
  group: optionalText(60),
  /** Other words people search for ("daycare", "plumber"); no longer shown, kept so older files stay valid */
  keywords: z.array(text(40)).max(30).optional(),
  vocab: vocabSchema.optional(),
  suggestedFeatures: featureMapSchema.optional(),
  /** Exactly one of `lists` and `variants` */
  lists: z.array(listSchema).min(1).max(50).optional(),
  variants: z.array(variantSchema).min(2).max(20).optional(),
  variantQuestion: optionalText(200),
  activityTypes: z.array(activityTypeSchema).max(30).optional(),
  measures: z.array(measureDefSchema.omit({ archived: true })).max(MAX_ACTIVE_MEASURES).optional(),
  noteFormats: z.array(z.object({ id: key, name: text(60), fields: z.array(text(60)).min(1).max(8) }).strict()).max(20).optional(),
  documentTemplates: z.array(z.object({ name: text(200), content: z.string().check(textLength({ max: 200_000 })) }).strict()).max(50).optional(),
  sampleData: sampleDataSchema.optional(),
  /** A plain tip is { title, body }; a full one is a help topic of its own (starters/helpTips.ts) */
  helpTips: z.array(helpTipSchema).max(MAX_HELP_TIPS).optional(),
  /** Suggested dashboard cards, in order (W10 §4); applied with the feature switches */
  dashboardCards: z.array(z.string().regex(/^[a-zA-Z]{1,40}$/)).max(20).optional(),
  /**
   * Ready-made reports for a trade's own questions, saved with the lists.
   * Settings are a report's (shared/reports.ts) with columns named, not
   * numbered: "col:Estimate sent on". Checked against the list when added.
   */
  reports: z.array(z.object({
    name: text(100),
    list: key,
    /** One line on what it answers, shown with the report */
    description: optionalText(200),
    /** Shown on the dashboard, when the template's features are turned on (like `dashboardCards`) */
    pinned: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()).refine(c => isBoundedJson(c), 'Report settings are too deeply nested or too large.'),
  }).strict()).max(20).optional(),
  // ── Updating a setup already in use (6c) ──
  /**
   * Which version of this template the file is: a whole number, shown as
   * "version 3". A file with the same `id` and a higher version can update a
   * workspace set up from an earlier one instead of adding its lists again.
   */
  version: z.number().int().min(1).max(TEMPLATE_VERSION_MAX).optional(),
  /** Short plain-text notes on what each version changed, shown before an update */
  changes: z.array(z.object({
    version: z.number().int().min(1).max(TEMPLATE_VERSION_MAX),
    notes: z.array(text(300)).min(1).max(20),
  }).strict()).max(100).optional(),
  // ── The organization's own year ──
  /**
   * The month the template's year starts in (1 = January … 12), for reports'
   * years and quarters and summaries' "this year". Applied only to a new
   * workspace still on January; never changed by an update.
   */
  yearStartsIn: z.number().int().min(1).max(12).optional(),
}).strict().refine(s => (s.lists ? 1 : 0) + (s.variants ? 1 : 0) === 1, { message: 'A starter has either lists or variants' })

export type Starter = z.infer<typeof starterSchema>
export type StarterList = z.infer<typeof listSchema>
export type SampleDataSpec = z.infer<typeof sampleDataSchema>

export type ParseResult = { ok: true; starter: Starter } | { ok: false; error: string }

const NEWER_FILE = 'This template file was made with a newer version of Pulse. Update Pulse to open it.'
const NEEDS_NEWER = 'This template file needs a newer version of Pulse. Update Pulse to open it.'

/** Validate starter data (already JSON-parsed) with messages people can act on. */
export function parseStarter(data: unknown): ParseResult {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: "This isn't a Pulse template file." }
  const obj = data as Record<string, unknown>
  if (obj.type !== 'workspace') return { ok: false, error: "This isn't a Pulse template file." }
  const version = typeof obj.pulse_template === 'string' ? obj.pulse_template : ''
  const [major, minor] = version.split('.').map(Number)
  if (!(major! >= 2)) return { ok: false, error: "This isn't a Pulse template file." }
  if (major! > 2 || (minor ?? 0) > 0) return { ok: false, error: NEWER_FILE }
  const lists = [
    ...(Array.isArray(obj.lists) ? obj.lists : []),
    ...(Array.isArray(obj.variants) ? obj.variants.flatMap(v => (v && typeof v === 'object' && Array.isArray((v as { lists?: unknown }).lists) ? (v as { lists: unknown[] }).lists : [])) : []),
  ]
  if (FUTURE_STARTER_KEYS.some(k => k in obj) || lists.some(l => l && typeof l === 'object' && FUTURE_LIST_KEYS.some(k => k in l))) {
    return { ok: false, error: NEEDS_NEWER }
  }
  const parsed = starterSchema.safeParse(data)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.length ? ` (at ${issue.path.join('.')})` : ''
    return { ok: false, error: `This template file has a problem${where}: ${issue?.message ?? 'invalid data'}` }
  }
  const s = parsed.data
  // Keys must be unique so sample data and later links can refer to lists
  const listSets = s.variants ? s.variants.map(v => v.lists) : [s.lists!]
  for (const set of listSets) {
    const keys = set.map(l => l.key)
    if (new Set(keys).size !== keys.length) return { ok: false, error: 'This template file has two lists with the same key.' }
    for (const l of set) {
      if ((l.links ?? []).some(link => !keys.includes(link.to))) return { ok: false, error: `This template file links "${l.name}" to a list it doesn't have.` }
      const names = (l.links ?? []).map(link => link.label_forward.toLowerCase())
      if (new Set(names).size !== names.length) return { ok: false, error: `This template file has two links with the same name on "${l.name}".` }
    }
  }
  // Summaries and calculations name links and columns that must be in the file
  for (const set of listSets) {
    const problem = starterWorkedOutProblem(set)
    if (problem) return { ok: false, error: `This template file has a problem: ${problem}` }
  }
  // Exports for the bookkeeper name columns of their own list
  for (const set of listSets) {
    for (const l of set) {
      // A link column is named after its link, on either side
      const names = new Set([...l.columns.map(c => c.name), ...(l.links ?? []).map(x => x.label_forward),
        ...set.flatMap(o => (o.links ?? []).filter(x => x.to === l.key).map(x => x.label_backward))].map(n => n.trim().toLowerCase()))
      for (const p of l.bookkeeperExports ?? []) {
        const missing = portableBookkeeperColumns(p).find(n => !names.has(n.trim().toLowerCase()))
        if (missing) return { ok: false, error: `This template file has a problem: “${p.name}” for the bookkeeper on "${l.name}" names a column “${missing}” the list doesn't have.` }
      }
    }
  }
  // Moves by themselves name a column of their own list and stages of its board (6b-3)
  for (const set of listSets) {
    for (const l of set) {
      if (!l.stage?.autoMoves?.length) continue
      const columns = new Set(l.columns.map(c => c.name.trim().toLowerCase()))
      const stages = new Set(l.stage.options.map(o => o.value.trim().toLowerCase()))
      for (const m of l.stage.autoMoves) {
        if (!columns.has(m.column.trim().toLowerCase())) return { ok: false, error: `This template file has a problem: a move by itself on "${l.name}" watches a column “${m.column}” the list doesn't have.` }
        const stage = [m.to, ...(m.from ?? [])].find(v => !stages.has(v.trim().toLowerCase()))
        if (stage) return { ok: false, error: `This template file has a problem: a move by itself on "${l.name}" names a stage “${stage}” the board doesn't have.` }
      }
    }
  }
  // A letter's table of linked records names a link and columns of the file's own lists:
  // one that reads against none of them is refused here, in the same words the checks use
  const tables = starterFileTableProblem(listSets, s.documentTemplates ?? [])
  if (tables) return { ok: false, error: `This template file has a problem: ${tables}` }
  if (s.variants && new Set(s.variants.map(v => v.key)).size !== s.variants.length) {
    return { ok: false, error: 'This template file has two variants with the same key.' }
  }
  return { ok: true, starter: s }
}

/** The lists a starter applies: its own, or the chosen (default: first) variant's. */
export function starterLists(s: Starter, variant?: string): StarterList[] {
  if (s.lists) return s.lists
  const v = s.variants!.find(x => x.key === variant) ?? s.variants![0]!
  return v.lists
}

export interface StarterSummary {
  id: string
  name: string
  description: string
  icon: string
  group: string | null
  keywords: string[]
  /** Who the file was made for, as written in it */
  madeFor: string | null
  /** Optional license terms carried by the file */
  terms: string | null
  listNames: string[]
  hasSampleData: boolean
  variantQuestion: string | null
  variants: Array<{ key: string; name: string; description: string; listNames: string[] }>
  /** The file's version (6c), null when it doesn't say */
  version: number | null
}

/** The sample data that goes with the chosen (default: first) variant, if any. */
export function starterSampleData(s: Starter, variant?: string): SampleDataSpec | undefined {
  if (!s.variants) return s.sampleData
  const v = s.variants.find(x => x.key === variant) ?? s.variants[0]!
  return v.sampleData ?? s.sampleData
}

export function summarizeStarter(s: Starter): StarterSummary {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    icon: s.icon,
    group: s.group ?? null,
    keywords: s.keywords ?? [],
    madeFor: s.madeFor ?? null,
    terms: s.terms ?? null,
    listNames: starterLists(s).map(l => l.name),
    hasSampleData: !!s.sampleData || !!s.variants?.some(v => v.sampleData),
    variantQuestion: s.variantQuestion ?? null,
    variants: (s.variants ?? []).map(v => ({ key: v.key, name: v.name, description: v.description, listNames: v.lists.map(l => l.name) })),
    version: s.version ?? null,
  }
}

// ── Preview / apply (main ↔ renderer) ──────────────────────────────────────────

/** Main process: a template file on disk */
export type StarterSource = { filePath: string; fingerprint?: string }
/** Renderer: a file opened through STARTER_OPEN_FILE (the window never sees paths) */
export type StarterRef = { fileToken: string }

export interface ApplyOptions {
  reviewed?: string
  /** List keys to add (from the chosen variant) */
  lists: string[]
  applyWords: boolean
  applyFeatures: boolean
  sampleData: boolean
  variant?: string
}

export interface ApplyResult {
  /** list key → new grid id */
  gridIds: Record<string, number>
  /** Lists, rules and checklists that were renamed to avoid a clash: original → new name */
  renamed: Record<string, string>
  warnings: string[]
  /** Words, feature switches or your own numbers changed (tell open windows) */
  workspaceChanged: boolean
  /** Note types were added (tell open windows) */
  activityTypesChanged?: boolean
  /** The month the year now starts in, when the file set it (Settings → "Our year starts in") */
  yearStart?: number
}

export interface StarterPreview {
  review?: SetupReview
  summary: StarterSummary
  variant: string | null
  lists: Array<{ key: string; name: string; finalName: string; kind: StarterList['kind']; columns: number; columnNames: string[]; rules: string[] }>
  /** Words that would change: current → proposed, plural forms */
  words: Array<{ key: VocabKey; current: string; proposed: string }>
  /** Features the starter would switch on that are off now */
  features: Array<{ key: FeatureKey; label: string }>
  hasSampleData: boolean
  /** Whether this file can update the setup already here instead of adding its lists again (6c) */
  update: UpdateOffer
  /** The file counts its year from another month than this workspace: what it asks, what's here, and whether applying sets it */
  yearStart?: { file: number; here: number; willSet: boolean }
}
