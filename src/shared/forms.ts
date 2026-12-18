/**
 * Forms (generalization W08): fields, settings and validation, shared by
 * main and the window.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { numberInputOk } from './numbers'
import { columnTypesWhere, columnTraits } from './columnTraits'
import { unhandledCase } from './assertNever'
import { stageConfigOf, type StageMoveResult } from './stages'
import type { LinkRef } from './links'

export const MAX_FORM_FIELDS = 80

/** How a form answer reaches a linked record's column: copied, moved later (dates), taken off or added on (numbers) */
export const ALSO_HOWS = ['copy', 'later', 'subtract', 'add'] as const
export type AlsoHow = typeof ALSO_HOWS[number]

/**
 * When a form's move or emptying happens: only when the form adds a record
 * ('add', all a form could do before this was a choice), also the first time
 * it is saved on a record already there ('first'), or every time it is saved
 * ('every').
 */
export const FORM_ONS = ['add', 'first', 'every'] as const
export type FormOn = typeof FORM_ONS[number]

/** The most answers a condition may list, and places one answer may go */
export const MAX_WHEN_VALUES = 30
export const MAX_ALSO = 10

/**
 * One condition on an answer of this form: "only when <a dropdown, status or
 * checkbox question on this form> is one of <values>". A checkbox's values
 * are 'true' (ticked) and 'false'.
 */
export const formWhenSchema = z.object({
  /** A dropdown, status or checkbox column asked on this form */
  columnId: z.number().int().positive(),
  values: z.array(z.string().trim().check(textLength({ min: 1, max: 200 }))).min(1).max(MAX_WHEN_VALUES),
}).strict()
export type FormWhen = z.infer<typeof formWhenSchema>

/** Column types a condition can be on */
export function whenable(columnType: string): boolean {
  return columnType === 'dropdown' || columnType === 'status' || columnType === 'checkbox'
}

/** Whether an answer meets a condition (a blank checkbox is not ticked) */
export function whenHolds(when: Pick<FormWhen, 'values'>, columnType: string, answer: string | null | undefined): boolean {
  if (columnType === 'checkbox') {
    const ticked = answer === 'true' || answer === '1'
    return when.values.includes(ticked ? 'true' : 'false')
  }
  if (answer === null || answer === undefined) return false
  const a = answer.trim().toLowerCase()
  return when.values.some(v => v.trim().toLowerCase() === a)
}

/** A condition in words: "Result is Passed", "Exam outcome is Fit or Fit with limits", "Signed is ticked" */
export function whenPhrase(when: Pick<FormWhen, 'values'>, questionName: string, columnType: string): string {
  if (columnType === 'checkbox') {
    const on = when.values.includes('true'), off = when.values.includes('false')
    return `${questionName} is ${on && off ? 'ticked or not' : on ? 'ticked' : 'not ticked'}`
  }
  return `${questionName} is ${orList(when.values)}`
}

/**
 * A column question's answer, passed on to the record(s) linked through one of
 * the form's own link columns, or (no link) to another column of the record
 * the form is filled in on; optionally only when another answer says so.
 */
export const formAlsoSchema = z.object({
  /** A link column on the form's own list; left out: this record */
  linkColumnId: z.number().int().positive().optional(),
  /** A column on the list at the other end of that link (or on this list) */
  columnId: z.number().int().positive(),
  how: z.enum(ALSO_HOWS),
  when: formWhenSchema.optional(),
}).strict()
export type FormAlso = z.infer<typeof formAlsoSchema>

/** One "also", or several (one answer can go to more than one place) */
export const alsoListSchema = z.union([formAlsoSchema, z.array(formAlsoSchema).min(1).max(MAX_ALSO)])

/** A question's "also" entries as a list, however they're kept */
export function alsoList(field: { also?: FormAlso | FormAlso[] }): FormAlso[] {
  const a = field.also
  return a === undefined ? [] : Array.isArray(a) ? a : [a]
}

/** "Also" entries as kept: one on its own (as before there could be several), several as a list */
export function alsoValue(list: FormAlso[]): FormAlso | FormAlso[] | undefined {
  return list.length === 0 ? undefined : list.length === 1 ? list[0] : list
}

/** A question's starting value: a column on the record linked through one of the form's link columns */
export const formStartSchema = z.object({
  linkColumnId: z.number().int().positive(),
  /** A column on the other list: stored, or worked out (summary, calculated) */
  columnId: z.number().int().positive(),
  /** On add, require the entire positive amount from one linked currency column. */
  fullAmount: z.literal(true).optional(),
}).strict()
export type FormStart = z.infer<typeof formStartSchema>

const isNumeric = (type: string) => type === 'number' || type === 'currency'

/** A column a form can write into on a linked record: typed values or deadline done-dates, kept in cells */
export function alsoTargetable(type: string): boolean {
  if (type === 'deadline') return true
  const t = columnTraits(type)
  return t.typed && t.storesCells && !t.readOnly
}

/**
 * A column a form can write into on a linked record, with its settings: not
 * the stage, because moving a stage also adds its note, checklist and date,
 * which only a stage move does.
 */
export function alsoTargetColumn(column: { column_type: string; config: string | null }): boolean {
  return alsoTargetable(column.column_type) && stageConfigOf(column) === null
}

/**
 * Can an answer in a column of type `from` be passed on to one of type `to`
 * this way? Dates move only into dates, amounts come off (or go on) only amounts; a copy
 * goes between the same type, between numbers and money, or into plain text.
 */
export function alsoFits(how: AlsoHow, from: string, to: string): boolean {
  if (!alsoTargetable(to)) return false
  const f = from === 'deadline' ? 'date' : from
  const t = to === 'deadline' ? 'date' : to
  switch (how) {
    case 'later': return f === 'date' && t === 'date'
    case 'subtract': case 'add': return isNumeric(f) && isNumeric(t)
    case 'copy': return f === t || (isNumeric(f) && isNumeric(t)) || ((t === 'text' || t === 'notes') && f !== 'tag' && f !== 'checkbox')
    default: unhandledCase(how); return false
  }
}

/**
 * Can a question of type `to` start from a value of type `from` on a linked
 * record (a worked-out column or deadline column acts as what it shows)?
 */
export function startFits(from: string, to: string): boolean {
  if (to === 'link' || !columnTraits(to).formFillable) return false
  const f = from === 'deadline' ? 'date' : from
  const t = to === 'deadline' ? 'date' : to
  if ((f === 'dropdown' || f === 'status') && (t === 'dropdown' || t === 'status')) return true
  return f === t || (isNumeric(f) && isNumeric(t)) || ((t === 'text' || t === 'notes') && f !== 'tag' && f !== 'checkbox' && f !== 'link')
}

/**
 * What the "also" says in words, for under the question: "Also moves Due back
 * on the book when this date is later". `self`: the column is on this record
 * ("on this job"); `when`: the condition in words ("Result is Passed").
 */
export function alsoPhrase(how: AlsoHow, targetColumnName: string, recordWord: string, opts: { self?: boolean; when?: string } = {}): string {
  const on = opts.self ? `this ${recordWord}` : `the ${recordWord}`
  const only = opts.when ? `, only when ${opts.when}` : ''
  switch (how) {
    case 'later': return `Also moves ${targetColumnName} on ${on} when this date is later${only}`
    case 'subtract': return `Also takes this off ${targetColumnName} on ${on}${only}`
    case 'add': return `Also adds this on to ${targetColumnName} on ${on}${only}`
    case 'copy': return `Also copies this to ${targetColumnName} on ${on}${only}`
    default: unhandledCase(how); return `Also updates ${targetColumnName} on ${on}${only}`
  }
}

export function startPhrase(sourceColumnName: string, recordWord: string, fullAmount = false): string {
  if (fullAmount) return `Uses the full amount from ${sourceColumnName} on one linked ${recordWord}. It must be greater than zero.`
  return `Starts from ${sourceColumnName} on the linked ${recordWord}; it can be changed`
}

/** What a dropdown question's fixed or limited answer says */
export function choicesPhrase(f: { fixed?: string; offer?: string[] }): string | null {
  if (f.fixed !== undefined) return `Always saved as ${f.fixed}; the question isn't shown`
  if (f.offer?.length) return `Offers only ${orList(f.offer)}`
  return null
}

/** Column types whose answer a form can fix or limit */
export function choosable(columnType: string): boolean {
  return columnType === 'dropdown' || columnType === 'status'
}

export const formFieldSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('column'),
    columnId: z.number().int().positive(),
    label: z.string().trim().check(textLength({ max: 200 })).optional(),
    help: z.string().trim().check(textLength({ max: 500 })).optional(),
    required: z.boolean().optional(),
    width: z.enum(['full', 'half']).optional(),
    also: alsoListSchema.optional(),
    /** Starts from a column on the linked record. Editable unless fullAmount applies. */
    start: formStartSchema.optional(),
    /** A dropdown or status question: always this answer, not shown */
    fixed: z.string().trim().check(textLength({ min: 1, max: 200 })).optional(),
    /** A dropdown or status question: only these answers are offered */
    offer: z.array(z.string().trim().check(textLength({ min: 1, max: 200 }))).min(1).max(MAX_WHEN_VALUES).optional(),
  }).strict(),
  z.object({
    kind: z.literal('section'),
    title: z.string().trim().check(textLength({ min: 1, max: 200 })),
    text: z.string().trim().check(textLength({ max: 1000 })).optional(),
  }).strict(),
  z.object({
    kind: z.literal('note'),
    label: z.string().trim().check(textLength({ min: 1, max: 200 })),
    help: z.string().trim().check(textLength({ max: 500 })).optional(),
    required: z.boolean().optional(),
  }).strict(),
])
export type FormField = z.infer<typeof formFieldSchema>

const stageName = z.string().trim().check(textLength({ min: 1, max: 200 }))

/**
 * Saving a form may also move a record along its board, to a stage (by name):
 * the record at the other end of one of the list's link columns, or (no link)
 * the record the form is filled in on; optionally only when it is now in one
 * of the `onlyFrom` stages, and only when an answer says so (`when`). `on`
 * says on which saves (left out: only when the form adds a record, as before).
 */
export const formMoveSchema = z.object({
  /** A link column on the form's own list; left out: this record */
  linkColumnId: z.number().int().positive().optional(),
  /** A stage of the list at the other end of that link (or of this list) */
  stage: stageName,
  onlyFrom: z.array(stageName).min(1).max(30).optional(),
  on: z.enum(FORM_ONS).optional(),
  when: formWhenSchema.optional(),
  /** The date question on this form whose answer the stage fills in its date with (left out: today) */
  dateFromColumnId: z.number().int().positive().optional(),
}).strict()
export type FormMove = z.infer<typeof formMoveSchema>

/** The most moves a form may make */
export const MAX_MOVES = 10

/** Where a form's moves are kept: a settings row per form (no schema change); one move, or a list */
export const FORM_MOVE_PREFIX = 'form_move:'

/**
 * Saving a form may also empty columns on the record(s) linked through one of
 * the list's link columns (a link column there is emptied by taking its
 * links away), or (no link) on the record the form is filled in on. `on` and
 * `when` (only when an answer says so) as for a move.
 */
export const formClearSchema = z.object({
  /** A link column on the form's own list; left out: this record */
  linkColumnId: z.number().int().positive().optional(),
  columnIds: z.array(z.number().int().positive()).min(1).max(30),
  on: z.enum(FORM_ONS).optional(),
  when: formWhenSchema.optional(),
}).strict()
export type FormClear = z.infer<typeof formClearSchema>

/** Where a form's emptying is kept: a settings row per form */
export const FORM_CLEAR_PREFIX = 'form_clear:'

/**
 * That a form was saved on a record, kept as `form_used:<formId>:<rowId>`, for
 * forms with a move or emptying that happens only the first time
 */
export const FORM_USED_PREFIX = 'form_used:'

/**
 * What a record's answers added on or took off elsewhere, kept as
 * `form_carry:<rowId>` (src/main/form-carry.ts), so the amounts stay true
 * when the record is edited, moved to the Trash or linked elsewhere
 */
export const FORM_CARRY_PREFIX = 'form_carry:'
/** Last explicit form clear per column of a record. */
export const FORM_CARRY_RESET_PREFIX = 'form_carry_reset:'

/** Settings rows that belong to forms, never listed with the settings */
export const FORM_SETTING_PREFIXES = [FORM_MOVE_PREFIX, FORM_CLEAR_PREFIX, FORM_USED_PREFIX, FORM_CARRY_PREFIX, FORM_CARRY_RESET_PREFIX] as const

const articled = (w: string) => `${/^[aeiou]/i.test(w) ? 'an' : 'a'} ${w}`

/** On which saves, in words, to follow a move or an emptying */
export function onPhrase(on: FormOn | undefined, recordWord: string): string {
  const o = on ?? 'add'
  switch (o) {
    case 'add': return `only when the form adds ${articled(recordWord)}`
    case 'first': return `when the form adds ${articled(recordWord)}, or the first time it is saved on one`
    case 'every': return 'every time the form is saved'
    default: unhandledCase(o); return `only when the form adds ${articled(recordWord)}`
  }
}

/**
 * What a form's move says in words: "Also moves the linked unit to Rented when
 * it is now in Free or Held"; "Also moves this driver to Off the road, only
 * when Exam outcome is Not qualified".
 */
export function movePhrase(move: Pick<FormMove, 'stage' | 'onlyFrom'> & { linkColumnId?: number }, recordWord: string, opts: { self?: boolean; when?: string } = {}): string {
  const from = move.onlyFrom?.length ? ` when it is now in ${orList(move.onlyFrom)}` : ''
  const who = opts.self ? `this ${recordWord}` : `the linked ${recordWord}`
  return `Also moves ${who} to ${move.stage}${from}${opts.when ? `, only when ${opts.when}` : ''}`
}

/**
 * What a form's emptying says: "Also empties Renter, Monthly rent and Paid
 * through on the linked unit"; "Also empties Certified on on this driver,
 * only when Result is Failed".
 */
export function clearPhrase(columnNames: string[], recordWord: string, opts: { self?: boolean; when?: string } = {}): string {
  return `Also empties ${andList(columnNames)} on ${opts.self ? 'this' : 'the linked'} ${recordWord}${opts.when ? `, only when ${opts.when}` : ''}`
}

const orList = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`)
const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

export const formInputSchema = z.object({
  id: z.number().int().positive().optional(),
  grid_id: z.number().int().positive(),
  name: z.string().trim().check(textLength({ min: 1, max: 200 })),
  intro: z.string().trim().check(textLength({ max: 2000 })).nullable().optional(),
  fields: z.array(formFieldSchema).min(1).max(MAX_FORM_FIELDS),
  log_activity_type: z.string().regex(/^[a-z0-9_]{1,30}$/).nullable().optional(),
  /** null or left out: the form moves nothing. One move here, or several in `moves` (not both) */
  move: formMoveSchema.nullable().optional(),
  moves: z.array(formMoveSchema).max(MAX_MOVES).optional(),
  /** null or left out: the form empties nothing. One emptying here, or several in `clears` (not both) */
  clear: formClearSchema.nullable().optional(),
  clears: z.array(formClearSchema).max(MAX_MOVES).optional(),
}).strict()
export type FormInput = z.input<typeof formInputSchema>

/** A form input's emptyings, however they were given */
export function inputClears(input: { clear?: FormClear | null; clears?: FormClear[] }): FormClear[] {
  return input.clears ?? (input.clear ? [input.clear] : [])
}

/** A form input's moves, however they were given */
export function inputMoves(input: { move?: FormMove | null; moves?: FormMove[] }): FormMove[] {
  return input.moves ?? (input.move ? [input.move] : [])
}

export interface Form {
  id: number
  grid_id: number
  name: string
  intro: string | null
  fields: FormField[]
  log_activity_type: string | null
  position: number
  created_at: string
  updated_at: string
  /** Fields whose column no longer exists, dropped when the form was read */
  dropped?: number
  /** A required amount lost its question or source. Adding must stop until the form is repaired. */
  fullAmountProblem?: string
  /** Moves a record to a stage on saving (each left out when its link, stage or condition is gone) */
  moves?: FormMove[]
  /** Empties columns on a linked record or this one on saving (each left out when its link, every column or its condition is gone) */
  clears?: FormClear[]
}

/** Column types a form can't fill (Pulse fills them, or they show a rule) */
export const NOT_FILLABLE = new Set<string>(columnTypesWhere(t => !t.formFillable))

/** Worked-out columns (summary, calculated) can be on a form to be shown, never answered */
export function formShowsOnly(columnType: string): boolean {
  return columnType === 'summary' || columnType === 'formula'
}

/** What a form submit changed, so one undo step can put it back */
export interface FormChange {
  /** Main keeps the exact linked records this submit created for Undo and Redo. */
  linkedToken?: string
  linkedGridIds?: number[]
  rowId: number
  /** The record was made by this submit */
  created: boolean
  /** Column id → value before (updates only) */
  previous: Record<number, string | null>
  /** Link column id → linked record ids before (updates only) */
  previousLinks: Record<number, number[]>
  noteId: number | null
  /**
   * Cells on linked records (or other cells of this record) this submit
   * changed ("also" answers, and columns it emptied): the value before and
   * after, so undo and redo can put them back, and the change note written
   * when the column keeps a history of changes (voided on undo)
   */
  carried: Array<{ rowId: number; columnId: number; previous: string | null; next: string | null; noteId?: number | null; reset?: string }>
  /** Main keeps reset markers for explicitly emptied cells and any linked records' changed carry memos. */
  carryResetToken?: string
  /**
   * Links this submit took away because a new link took the place on a side
   * that holds one record (a "New borrower" form from a book replaces the book's
   * borrower), each with the link that took it. Undo puts them back, redo takes
   * them away again. A change made before this was kept has none.
   */
  replacedLinks?: Array<{ removed: LinkRef; by: LinkRef }>
  /**
   * Records the form's moves took to a stage, each with what the move did (the
   * same result a move on the board gives), so undo takes it all back and redo
   * moves it again. A change made before this was kept has none.
   */
  moved?: Array<{ rowId: number; columnId: number; stage: string; result: StageMoveResult; /** The date the stage filled in, when it came from an answer (redo fills in the same) */ stampOn?: string }>
  /**
   * Links the form's emptying took away from a linked record (one of its link
   * columns emptied), each with the change notes that wrote; undo puts them back
   */
  unlinked?: Array<{ ref: LinkRef; noteIds: number[] }>
  /** This submit noted that this form was used on the record (undo takes the note away, redo puts it back) */
  used?: { formId: number }
  /**
   * The record's memory of amounts it added on or took off elsewhere
   * (form_carry, src/main/form-carry.ts) before and after this submit, so undo
   * and redo put it back with the cells. A change made before this was kept has none.
   */
  carryMemo?: { before: string | null; after: string | null }
}

/**
 * A new record started from another record's page links back to it even when
 * the form has no question for that link: the link type, which way it runs
 * seen from the starting record, and that record.
 */
export const formBackLinkSchema = z.object({
  typeId: z.number().int().positive(),
  direction: z.enum(['forward', 'backward']),
  rowId: z.number().int().positive(),
}).strict()
export type FormBackLink = z.infer<typeof formBackLinkSchema>

/**
 * A number as a form (and a column default) may give it: "1,200.50",
 * "$90", "-3". The same test the save makes, so the window can't offer what
 * saving would refuse.
 */
export function formNumberOk(text: string): boolean {
  return numberInputOk(text)
}
