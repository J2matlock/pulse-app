/**
 * Forms (generalization W08 §2–4): saving forms, and submitting one to add
 * a record or update one, optionally logging a note with the answers.
 * Fields refer to columns by id; a deleted column's field is dropped (and
 * counted, so the builder can say so).
 *
 * Besides its answers, a form can pass an answer on (to a linked record or to
 * another column of this one, maybe only when another answer says so), start
 * a question from a linked record's value, fix or limit a dropdown's answer,
 * move a record along its board and empty columns on a linked record. Each
 * of those that points at something gone is left off when the form is read,
 * except that a missing required amount blocks new entries.
 */
import { parseNumberCell } from '../shared/numbers'
import { getDb } from './database'
import { setCellWithHistory, writeCellEdit, noteValueText, type CellEditColumn } from './cell-write'
import { assignAutoNumbers } from './auto-number'
import { applyStartingValues } from './starting-values'
import { columnAffectsDisplayName, hasDisplayFormat, refreshDisplayNames } from './display-names'
import { addLink, removeLink, getLinkType } from './links'
import { word } from './vocab'
import { isValidLogType, userTypeKeys } from './activity-types'
import { applyNoteDateUpdates, revertNoteDates, localDayOf } from './note-date-updates'
import { rematerializeForRecord } from './appointments'
import { recordColumnValues } from './worked-out'
import { logNonFatal } from './ipc/ipc-utils'
import {
  carryMemoNothingApplied, carryMemoText, checkCarried, collectCarried, currentCarryTargets,
  putCarryMemo, readCarryMemo, rememberCarry, rememberCarriedDate, repeatClearUpdate, replayCarryReset,
  carryResets, syncCarried, withoutCarrySync, type CarryEntry, type RepeatClear,
} from './form-carry'
import {
  formInputSchema, formAlsoSchema, formMoveSchema, formClearSchema, formStartSchema, alsoFits, alsoTargetable, alsoTargetColumn, alsoList,
  formNumberOk, inputMoves, inputClears, startFits, whenable, whenHolds, choosable, NOT_FILLABLE, formShowsOnly, FORM_MOVE_PREFIX, FORM_CLEAR_PREFIX, FORM_USED_PREFIX, MAX_MOVES,
  type AlsoHow, type Form, type FormAlso, type FormBackLink, type FormChange, type FormClear, type FormField, type FormInput, type FormMove, type FormOn, type FormStart, type FormWhen,
} from '../shared/forms'
import { stageConfigOf, stageColumnOf, columnOptionLabels } from '../shared/stages'
import { moveStage, undoStageMove } from './stages'
import { holdsOne, linkColumnSpecs, type LinkRef } from '../shared/links'
import { tagList, tagValueFromText } from '../shared/tagValue'
import { liveGrid, liveRow, notTrashedRow } from '../shared/liveRecords'
import { actsAs, workedOutText } from '../shared/workedOut'
import { unhandledCase } from '../shared/assertNever'
import { isRequiredColumn } from '../shared/requiredFields'

export class FormError extends Error {}

interface FormRow { id: number; grid_id: number; name: string; intro: string | null; fields: string; log_activity_type: string | null; position: number; created_at: string; updated_at: string }
interface Col { id: number; name: string; column_type: string; config: string | null; is_name_column: number }

function columnsOf(gridId: number): Map<number, Col> {
  return new Map((getDb().prepare('SELECT id, name, column_type, config, is_name_column FROM columns WHERE grid_id = ?').all(gridId) as Col[]).map(c => [c.id, c]))
}

type ColumnField = Extract<FormField, { kind: 'column' }>

/** The columns a form asks for */
const askedOn = (fields: FormField[]): Set<number> => new Set(fields.flatMap(f => (f.kind === 'column' ? [f.columnId] : [])))

/** The list at the other end of a link column, or null when it isn't a link column (or its link is gone) */
export function otherGridOf(link: { id: number; column_type: string; config: string | null }): number | null {
  const spec = linkColumnSpecs([link])[0]
  const type = spec ? getDb().prepare('SELECT from_grid_id, to_grid_id FROM link_types WHERE id = ?').get(spec.typeId) as { from_grid_id: number; to_grid_id: number } | undefined : undefined
  return spec && type ? (spec.direction === 'forward' ? type.to_grid_id : type.from_grid_id) : null
}

// ── Conditions ("only when <a question> is one of <answers>") ────────────────

interface WhenTarget { column: Col; values: string[] }

/**
 * Check a condition against the form: its question is a dropdown, status or
 * checkbox asked on this form, and its answers are that column's choices (as
 * the column names them). `lenient` (stored data): answers since removed are
 * left out, and a condition with none left is a problem.
 */
function resolveWhen(cols: Map<number, Col>, fields: FormField[], when: FormWhen, lenient: boolean): WhenTarget | string {
  const c = cols.get(when.columnId)
  if (!c || !askedOn(fields).has(c.id)) return 'The condition is on a question that isn\'t on this form.'
  if (!whenable(c.column_type)) return `"${c.name}" isn't a dropdown, status or checkbox, so a condition can't be on it.`
  const allowed = c.column_type === 'checkbox' ? ['true', 'false'] : columnOptionLabels(c)
  const values: string[] = []
  for (const v of when.values) {
    const found = allowed.find(a => a.trim().toLowerCase() === v.trim().toLowerCase())
    if (found === undefined) { if (lenient) continue; return `"${v}" isn't one of the choices of "${c.name}".` }
    if (!values.includes(found)) values.push(found)
  }
  if (!values.length) return `The condition on "${c.name}" has no choices left.`
  return { column: c, values }
}

const keptWhen = (w: WhenTarget | null): { when?: FormWhen } => (w ? { when: { columnId: w.column.id, values: w.values } } : {})

/** Whether a condition is met by this save's answers */
const whenMet = (w: WhenTarget | null, answers: Map<number, string | null>): boolean => !w || whenHolds(w, w.column.column_type, answers.get(w.column.id) ?? null)

// ── "Also": an answer passed on ───────────────────────────────────────────────

/** Where a question's "also" goes: the link it travels over (null: this record), the column it lands in, how, and when */
interface AlsoTarget { link: Col | null; target: Col; how: AlsoHow; when: WhenTarget | null }

/**
 * Check one of a question's "also" entries against the list and the link it
 * names. Returns the problem in plain words (for the person saving the form),
 * or where it goes.
 */
function resolveAlso(gridId: number, cols: Map<number, Col>, fields: FormField[], f: ColumnField, also: FormAlso, lenient = false): AlsoTarget | string {
  const db = getDb()
  const c = cols.get(f.columnId)
  if (!c) return 'A question on this form is for a column that no longer exists.'
  if (c.column_type === 'link') return `"${c.name}" picks linked ${word('record', { many: true }, gridId)}, so it can't also update one.`
  let link: Col | null = null
  let target: Col | undefined
  let targetGrid = gridId
  if (also.linkColumnId === undefined) {
    target = cols.get(also.columnId)
    if (!target) return `"${c.name}" is set to also update a column that isn't on this ${word('list', {}, gridId)}.`
    if (target.id === c.id) return `"${c.name}" can't also update itself.`
    if (askedOn(fields).has(target.id)) return `"${target.name}" is asked on this form too, so "${c.name}" can't also update it.`
  } else {
    link = cols.get(also.linkColumnId) ?? null
    const otherGrid = link ? otherGridOf(link) : null
    if (!link || otherGrid === null) return `"${c.name}" is set to also update a linked ${word('record', {}, gridId)}, but the link it uses isn't on this ${word('list', {}, gridId)}.`
    targetGrid = otherGrid
    target = db.prepare('SELECT id, name, column_type, config, is_name_column FROM columns WHERE id = ? AND grid_id = ?').get(also.columnId, otherGrid) as Col | undefined
    if (!target) return `"${c.name}" is set to also update a column that isn't on the other end of "${link.name}".`
  }
  if (formShowsOnly(target.column_type)) return `"${target.name}" is worked out by Pulse from other columns, so a form can't update it.`
  if (!alsoTargetable(target.column_type)) return `"${target.name}" is filled in by Pulse, so a form can't update it.`
  // A stage move also adds the stage's note, checklist and date; only moving the stage does that
  if (!alsoTargetColumn(target)) {
    return link
      ? `"${target.name}" is the stage, so a form can't change it on a linked ${word('record', {}, targetGrid)}. Move the stage on that ${word('record', {}, targetGrid)} instead.`
      : `"${target.name}" is the stage, so an answer can't change it. Use "Also move this ${word('record', {}, gridId)}" instead.`
  }
  if (!alsoFits(also.how, c.column_type, target.column_type)) {
    return also.how === 'later' ? `"${c.name}" and "${target.name}" both need to be dates to move one when the other is later.`
      : also.how === 'subtract' ? `"${c.name}" and "${target.name}" both need to be numbers or amounts of money to take one off the other.`
        : also.how === 'add' ? `"${c.name}" and "${target.name}" both need to be numbers or amounts of money to add one on to the other.`
        : `What's entered in "${c.name}" can't be copied into "${target.name}", because they hold different kinds of answers.`
  }
  const when = also.when ? resolveWhen(cols, fields, also.when, lenient) : null
  if (typeof when === 'string') return when
  return { link, target, how: also.how, when }
}

/** An "also" as kept: the condition's answers as the column names them */
const keptAlso = (t: AlsoTarget): FormAlso => ({ ...(t.link ? { linkColumnId: t.link.id } : {}), columnId: t.target.id, how: t.how, ...keptWhen(t.when) })

// ── Starting values, and fixed or limited answers ─────────────────────────────

interface StartTarget { link: Col; otherGrid: number; source: Col }

/** Check a question's starting value: a link on this list and a column (stored or worked out) at its other end that fits */
function resolveStart(cols: Map<number, Col>, f: ColumnField, start: FormStart): StartTarget | string {
  const c = cols.get(f.columnId)
  if (!c) return 'A question on this form is for a column that no longer exists.'
  if (c.column_type === 'link' || formShowsOnly(c.column_type)) return `"${c.name}" can't start from a linked ${word('record')}'s value.`
  const link = cols.get(start.linkColumnId)
  const otherGrid = link && link.column_type === 'link' ? otherGridOf(link) : null
  if (!link || otherGrid === null) return `"${c.name}" is set to start from a linked ${word('record')}, but the link it uses isn't on this ${word('list')}.`
  const source = getDb().prepare('SELECT id, name, column_type, config, is_name_column FROM columns WHERE id = ? AND grid_id = ?').get(start.columnId, otherGrid) as Col | undefined
  if (!source) return `"${c.name}" is set to start from a column that isn't on the other end of "${link.name}".`
  if (start.fullAmount && (c.column_type !== 'currency' || source.column_type !== 'currency')) {
    return `To require the full amount, "${c.name}" and "${source.name}" must both be Money ($) columns.`
  }
  if (!startFits(actsAs(source), c.column_type)) return `"${c.name}" can't start from "${source.name}", because they hold different kinds of answers.`
  return { link, otherGrid, source }
}

/**
 * Check a dropdown question's fixed or limited answer against its choices.
 * `lenient` (stored data): a fixed answer no longer a choice is left off, and
 * so is a limit with none of its choices left.
 */
function resolveChoices(c: Col, f: ColumnField, lenient: boolean): { fixed?: string; offer?: string[] } | string {
  if (f.fixed === undefined && f.offer === undefined) return {}
  const name = f.label || c.name
  if (!choosable(c.column_type)) return lenient ? {} : `"${name}" isn't a dropdown, so the form can't fix or limit its answer.`
  if (f.fixed !== undefined && f.offer !== undefined) return lenient ? {} : `"${name}" can't both always have one answer and offer some.`
  const options = columnOptionLabels(c)
  const find = (v: string) => options.find(o => o.trim().toLowerCase() === v.trim().toLowerCase())
  if (f.fixed !== undefined) {
    if (stageConfigOf(c)) return lenient ? {} : `"${name}" is the stage, so the form can't always set it. Use "Also move this ${word('record')}" instead.`
    const fixed = find(f.fixed)
    if (fixed === undefined) return lenient ? {} : `"${f.fixed}" isn't one of the choices of "${c.name}".`
    return { fixed }
  }
  const offer: string[] = []
  for (const v of f.offer ?? []) {
    const found = find(v)
    if (found === undefined) { if (lenient) continue; return `"${v}" isn't one of the choices of "${c.name}".` }
    if (!offer.includes(found)) offer.push(found)
  }
  return offer.length ? { offer } : lenient ? {} : `Choose at least one answer for "${name}" to offer.`
}

/** A column question as kept when read: every extra setting that still works, the rest left off */
function storedField(gridId: number, cols: Map<number, Col>, fields: FormField[], f: ColumnField): ColumnField {
  const { also, start, fixed: _fixed, offer: _offer, ...rest } = f
  const c = cols.get(f.columnId)!
  const alsos = alsoList(f).flatMap(a => {
    if (!formAlsoSchema.safeParse(a).success) return []
    const t = resolveAlso(gridId, cols, fields, f, a, true)
    return typeof t === 'string' ? [] : [keptAlso(t)]
  })
  // One "also" kept on its own, as before there could be several
  const keptAlsos = also !== undefined && !Array.isArray(also) && alsos.length === 1 ? alsos[0] : alsos.length ? alsos : undefined
  const startOk = start && formStartSchema.safeParse(start).success && (start.fullAmount || typeof resolveStart(cols, f, start) !== 'string')
  const choices = resolveChoices(c, f, true)
  return { ...rest, ...(keptAlsos ? { also: keptAlsos } : {}), ...(startOk ? { start } : {}), ...(typeof choices === 'string' ? {} : choices) }
}

function toForm(r: FormRow): Form {
  let fields: FormField[] = []
  try { fields = JSON.parse(r.fields) as FormField[] } catch { fields = [] }
  if (!Array.isArray(fields)) fields = []
  const cols = columnsOf(r.grid_id)
  const present = fields.filter(f => !!f && typeof f === 'object' && (f.kind !== 'column' || cols.has(f.columnId)))
  // An optional starting value can disappear. Losing a required amount (even
  // the entire question) must never leave a move or clearing unguarded.
  const broken = fields.some(f => f?.kind === 'column' && f.start?.fullAmount !== undefined &&
    (!formStartSchema.safeParse(f.start).success || typeof resolveStart(cols, f, f.start) === 'string'))
  const kept = present.map((f): FormField => (f.kind === 'column' ? storedField(r.grid_id, cols, present, f) : f))
  const moves = storedMoves(r.id, r.grid_id, cols, kept)
  const clears = storedClears(r.id, r.grid_id, cols, kept)
  return {
    ...r, fields: kept,
    ...(kept.length < fields.length ? { dropped: fields.length - kept.length } : {}),
    ...(moves.length ? { moves } : {}),
    ...(clears.length ? { clears } : {}),
    ...(broken ? { fullAmountProblem: "Pulse can't check the full amount. Restore the missing column or edit the form to choose the amount again." } : {}),
  }
}

// ── Moves ────────────────────────────────────────────────────────────────────

/** Where a form's move goes: the link it follows (null: this record), that list and its stage column, the stage, and when */
interface MoveTarget { link: Col | null; otherGrid: number; stageColumn: Col; stage: string; onlyFrom: string[] | null; on: FormOn; when: WhenTarget | null; dateFrom: Col | null }

/**
 * Check a form's move against the list, its link and the other list's stage
 * (or this list's own, for "this record"). Returns the problem in plain words
 * (for the person saving the form), or where it goes. Stage names match as
 * the board shows them, ignoring case. `lenient` (stored data): "only when it
 * is now in" stages and condition answers since removed are left out.
 */
function resolveMove(gridId: number, cols: Map<number, Col>, fields: FormField[], move: FormMove, lenient = false): MoveTarget | string {
  let link: Col | null = null
  let otherGrid = gridId
  let stageColumn: Col | null
  if (move.linkColumnId === undefined) {
    stageColumn = stageColumnOf([...cols.values()])
    if (!stageColumn || !stageConfigOf(stageColumn)) return `This ${word('list', {}, gridId)} has no stages, so a form can't move its ${word('record', { many: true }, gridId)}.`
    if (askedOn(fields).has(stageColumn.id)) return `"${stageColumn.name}" is asked on this form, so the form can't also move this ${word('record', {}, gridId)}.`
  } else {
    link = cols.get(move.linkColumnId) ?? null
    const other = link && link.column_type === 'link' ? otherGridOf(link) : null
    if (!link || other === null) return `The form is set to move a linked ${word('record', {}, gridId)}, but the link it uses isn't on this ${word('list', {}, gridId)}.`
    otherGrid = other
    stageColumn = stageColumnOf(getDb().prepare('SELECT id, name, column_type, config, is_name_column FROM columns WHERE grid_id = ?').all(otherGrid) as Col[])
    if (!stageColumn || !stageConfigOf(stageColumn)) return `The ${word('list', {}, otherGrid)} at the other end of "${link.name}" has no stages, so a form can't move its ${word('record', { many: true }, otherGrid)}.`
  }
  const config = stageConfigOf(stageColumn)!
  const find = (name: string) => config.options.map(o => o.value).find(v => v.trim().toLowerCase() === name.trim().toLowerCase())
  const stage = find(move.stage)
  if (!stage) return `"${move.stage}" isn't one of the stages of "${stageColumn.name}".`
  const onlyFrom: string[] = []
  for (const name of move.onlyFrom ?? []) {
    const found = find(name)
    if (found === undefined) { if (lenient) continue; return `"${name}" isn't one of the stages of "${stageColumn.name}".` }
    if (!onlyFrom.includes(found)) onlyFrom.push(found)
  }
  // Every "only when it is now in" stage gone: the move could never happen
  if (move.onlyFrom && !onlyFrom.length) return `None of the stages it moves from are stages of "${stageColumn.name}" now.`
  const when = move.when ? resolveWhen(cols, fields, move.when, lenient) : null
  if (typeof when === 'string') return when
  // The stage's date from a date question on this form (the day it happened), not today
  let dateFrom: Col | null = null
  if (move.dateFromColumnId !== undefined) {
    const d = cols.get(move.dateFromColumnId)
    if (d && d.column_type === 'date' && askedOn(fields).has(d.id)) dateFrom = d
    else if (!lenient) return 'The date for the move has to be a date question on this form.'
  }
  return { link, otherGrid, stageColumn, stage, onlyFrom: move.onlyFrom ? onlyFrom : null, on: move.on ?? 'add', when, dateFrom }
}

/**
 * What's wrong with one of a question's settings on a list's form, in words,
 * or null when it works (for template files, which leave out only what doesn't
 * work rather than the whole form). `fields` are the form's questions by id.
 */
export function alsoProblem(gridId: number, fields: FormField[], f: ColumnField, also: FormAlso): string | null {
  const found = resolveAlso(gridId, columnsOf(gridId), fields, f, also)
  return typeof found === 'string' ? found : null
}
export function startProblem(gridId: number, f: ColumnField, start: FormStart): string | null {
  const found = resolveStart(columnsOf(gridId), f, start)
  return typeof found === 'string' ? found : null
}
export function choicesProblem(gridId: number, f: ColumnField): string | null {
  const c = columnsOf(gridId).get(f.columnId)
  const found = c ? resolveChoices(c, f, false) : 'A question on this form is for a column that no longer exists.'
  return typeof found === 'string' ? found : null
}

/** What's wrong with a move on a list's form, in words, or null when it works (for template files) */
export function moveProblem(gridId: number, move: FormMove, fields: FormField[] = []): string | null {
  const found = resolveMove(gridId, columnsOf(gridId), fields, move)
  return typeof found === 'string' ? found : null
}

const moveKey = (formId: number) => `${FORM_MOVE_PREFIX}${formId}`
const clearKey = (formId: number) => `${FORM_CLEAR_PREFIX}${formId}`
const usedKey = (formId: number, rowId: number) => `${FORM_USED_PREFIX}${formId}:${rowId}`

/** A move as kept: the stage names as the stage column has them; "only when the form adds" left out, as the default */
const keptMove = (t: MoveTarget): FormMove => ({
  ...(t.link ? { linkColumnId: t.link.id } : {}), stage: t.stage, ...(t.onlyFrom ? { onlyFrom: t.onlyFrom } : {}), ...(t.on !== 'add' ? { on: t.on } : {}), ...keptWhen(t.when),
  ...(t.dateFrom ? { dateFromColumnId: t.dateFrom.id } : {}),
})

/** A form's settings row, parsed; undefined when there is none or it can't be read */
function settingJson(key: string): unknown {
  const raw = (getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value
  if (!raw) return undefined
  try { return JSON.parse(raw) } catch { return undefined }
}

/**
 * A form's stored moves (one, or a list), each as far as it still works: a
 * link, stage, stage column or condition question that's gone leaves that
 * move off (never an error for stored data).
 */
function storedMoves(formId: number, gridId: number, cols: Map<number, Col>, fields: FormField[]): FormMove[] {
  const parsed = settingJson(moveKey(formId))
  if (parsed === undefined || parsed === null) return []
  const list: unknown[] = Array.isArray(parsed) ? parsed.slice(0, MAX_MOVES) : [parsed]
  return list.flatMap(m => {
    const p = formMoveSchema.safeParse(m)
    if (!p.success) return []
    const t = resolveMove(gridId, cols, fields, p.data, true)
    return typeof t === 'string' ? [] : [keptMove(t)]
  })
}

// ── Emptying columns on a linked record, or this one ─────────────────────────

/** Where a form's emptying goes: the link it follows (null: this record), that list, the columns, on which saves and when */
interface ClearTarget { link: Col | null; otherGrid: number; columns: Col[]; on: FormOn; when: WhenTarget | null }

/**
 * Check a form's emptying: a link column on this list and columns at its
 * other end that hold what people enter (or link columns, emptied by taking
 * their links away); or, with no link, columns of this record that the form
 * doesn't ask. `lenient` (stored data): columns since deleted are left out,
 * and a condition's answers since removed too.
 */
function resolveClear(gridId: number, cols: Map<number, Col>, fields: FormField[], clear: FormClear, lenient = false): ClearTarget | string {
  let link: Col | null = null
  let otherGrid = gridId
  let others = cols
  if (clear.linkColumnId !== undefined) {
    link = cols.get(clear.linkColumnId) ?? null
    const other = link && link.column_type === 'link' ? otherGridOf(link) : null
    if (!link || other === null) return `The form is set to empty columns on a linked ${word('record', {}, gridId)}, but the link it uses isn't on this ${word('list', {}, gridId)}.`
    otherGrid = other
    others = columnsOf(otherGrid)
  }
  const followed = link ? linkColumnSpecs([link])[0] : undefined
  const asked = askedOn(fields)
  const columns: Col[] = []
  for (const id of clear.columnIds) {
    const c = others.get(id)
    if (!c) { if (lenient) continue; return link ? `A column to empty isn't on the other end of "${link.name}".` : `A column to empty isn't on this ${word('list', {}, gridId)}.` }
    if (formShowsOnly(c.column_type)) { if (lenient) continue; return `"${c.name}" is worked out by Pulse from other columns, so a form can't update it.` }
    // This record's own answer to that question is what the form saves
    if (!link && asked.has(c.id)) { if (lenient) continue; return `"${c.name}" is asked on this form, so the form can't also empty it.` }
    if (c.column_type === 'link') {
      // Emptying the link the form follows would cut this record off from it
      if (followed && linkColumnSpecs([c])[0]?.typeId === followed.typeId) { if (lenient) continue; return `"${c.name}" is the link back to this ${word('list', {}, gridId)}, so a form can't empty it.` }
    } else if (!alsoTargetable(c.column_type)) { if (lenient) continue; return `"${c.name}" is filled in by Pulse, so a form can't empty it.` }
    else if (stageConfigOf(c)) { if (lenient) continue; return `"${c.name}" is the stage, so a form can't empty it. Use "${link ? `Also move a linked ${word('record', {}, gridId)}` : `Also move this ${word('record', {}, gridId)}`}" instead.` }
    if (!columns.some(x => x.id === c.id)) columns.push(c)
  }
  if (!columns.length) return 'Choose at least one column to empty.'
  const when = clear.when ? resolveWhen(cols, fields, clear.when, lenient) : null
  if (typeof when === 'string') return when
  return { link, otherGrid, columns, on: clear.on ?? 'add', when }
}

const keptClear = (t: ClearTarget): FormClear => ({
  ...(t.link ? { linkColumnId: t.link.id } : {}), columnIds: t.columns.map(c => c.id), ...(t.on !== 'add' ? { on: t.on } : {}), ...keptWhen(t.when),
})

/** What's wrong with a form's emptying, in words, or null when it works (for template files) */
export function clearProblem(gridId: number, clear: FormClear, fields: FormField[] = []): string | null {
  const found = resolveClear(gridId, columnsOf(gridId), fields, clear)
  return typeof found === 'string' ? found : null
}

/** A form's stored emptyings (one, or a list), each as far as it still works */
function storedClears(formId: number, gridId: number, cols: Map<number, Col>, fields: FormField[]): FormClear[] {
  const parsed = settingJson(clearKey(formId))
  if (parsed === undefined || parsed === null) return []
  const list: unknown[] = Array.isArray(parsed) ? parsed.slice(0, MAX_MOVES) : [parsed]
  return list.flatMap(c => {
    const p = formClearSchema.safeParse(c)
    if (!p.success) return []
    const t = resolveClear(gridId, cols, fields, p.data, true)
    return typeof t === 'string' ? [] : [keptClear(t)]
  })
}

// ── Reading and saving forms ──────────────────────────────────────────────────

export function listForms(gridId: number): Form[] {
  return (getDb().prepare('SELECT * FROM forms WHERE grid_id = ? ORDER BY position, id').all(gridId) as FormRow[]).map(toForm)
}

export function getForm(id: number): Form | undefined {
  const r = getDb().prepare('SELECT * FROM forms WHERE id = ?').get(id) as FormRow | undefined
  return r ? toForm(r) : undefined
}

/** Check and save a form; columns must be this list's, once each, and fillable */
export function saveForm(input: FormInput): Form {
  const p = formInputSchema.safeParse(input)
  if (!p.success) throw new FormError(p.error.issues[0]?.message ?? 'Some of the form settings are missing or not allowed.')
  const v = p.data
  const db = getDb()
  if (!db.prepare(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`).get(v.grid_id)) throw new FormError(`That ${word('list')} no longer exists.`)
  const cols = columnsOf(v.grid_id)
  const seen = new Set<number>()
  for (const f of v.fields) {
    if (f.kind !== 'column') continue
    const c = cols.get(f.columnId)
    if (!c) throw new FormError('A question on this form is for a column that no longer exists.')
    if (seen.has(f.columnId)) throw new FormError(`"${c.name}" is on the form twice.`)
    if (NOT_FILLABLE.has(c.column_type) && !formShowsOnly(c.column_type)) throw new FormError(`"${c.name}" is filled in by Pulse, so it can't be on a form.`)
    // A summary or calculation is only shown: it can't be required, pass an answer on, start from anything or be fixed
    if (formShowsOnly(c.column_type) && (f.required || f.also || f.start || f.fixed !== undefined || f.offer)) throw new FormError(`"${c.name}" is worked out by Pulse, so the form only shows it.`)
    seen.add(f.columnId)
  }
  for (const f of v.fields) {
    if (f.kind !== 'column') continue
    for (const a of alsoList(f)) {
      const problem = resolveAlso(v.grid_id, cols, v.fields, f, a)
      if (typeof problem === 'string') throw new FormError(problem)
    }
    if (f.start) {
      const problem = resolveStart(cols, f, f.start)
      if (typeof problem === 'string') throw new FormError(problem)
    }
    const choices = resolveChoices(cols.get(f.columnId)!, f, false)
    if (typeof choices === 'string') throw new FormError(choices)
  }
  if (!v.fields.some(f => f.kind !== 'section')) throw new FormError('Add at least one question.')
  if (v.move && v.moves) throw new FormError('Some of the form settings are missing or not allowed.')
  const moves = inputMoves(v).map(m => {
    const t = resolveMove(v.grid_id, cols, v.fields, m)
    if (typeof t === 'string') throw new FormError(t)
    return keptMove(t)
  })
  if (v.clear && v.clears) throw new FormError('Some of the form settings are missing or not allowed.')
  const clears = inputClears(v).map(c => {
    const t = resolveClear(v.grid_id, cols, v.fields, c)
    if (typeof t === 'string') throw new FormError(t)
    return keptClear(t)
  })
  // One move (or emptying) is kept on its own, as before there could be several, so an older Pulse still reads it
  const moveValue = moves.length ? JSON.stringify(moves.length === 1 ? moves[0] : moves) : null
  const clearValue = clears.length ? JSON.stringify(clears.length === 1 ? clears[0] : clears) : null
  const keepSettings = (id: number) => {
    keepSetting(moveKey(id), moveValue)
    keepSetting(clearKey(id), clearValue)
  }
  if (v.log_activity_type && !userTypeKeys(false).has(v.log_activity_type)) throw new FormError(`That kind of ${word('activity', {}, v.grid_id)} no longer exists.`)
  return db.transaction(() => {
    if (v.id !== undefined) {
      const changed = db.prepare("UPDATE forms SET name = ?, intro = ?, fields = ?, log_activity_type = ?, updated_at = datetime('now') WHERE id = ? AND grid_id = ?")
        .run(v.name, v.intro ?? null, JSON.stringify(v.fields), v.log_activity_type ?? null, v.id, v.grid_id).changes
      if (!changed) throw new FormError('That form no longer exists.')
      keepSettings(v.id)
      return getForm(v.id)!
    }
    const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM forms WHERE grid_id = ?').get(v.grid_id) as { p: number }).p
    const id = Number(db.prepare('INSERT INTO forms (grid_id, name, intro, fields, log_activity_type, position) VALUES (?, ?, ?, ?, ?, ?)')
      .run(v.grid_id, v.name, v.intro ?? null, JSON.stringify(v.fields), v.log_activity_type ?? null, pos).lastInsertRowid)
    keepSettings(id)
    return getForm(id)!
  })()
}

/** Keep (or, with null, take away) one of a form's settings rows */
function keepSetting(key: string, value: string | null): void {
  if (value === null) getDb().prepare('DELETE FROM settings WHERE key = ?').run(key)
  else getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

export function deleteForm(id: number): void {
  const db = getDb()
  if (db.prepare('DELETE FROM forms WHERE id = ?').run(id).changes === 0) throw new FormError('That form no longer exists.')
  const used = `${FORM_USED_PREFIX}${id}:`
  db.prepare('DELETE FROM settings WHERE key = ? OR key = ? OR substr(key, 1, ?) = ?').run(moveKey(id), clearKey(id), used.length, used)
}

/** A column's settings, parsed */
const configOf = (c: Col): Record<string, unknown> => {
  try { return JSON.parse(c.config || '{}') as Record<string, unknown> } catch { return {} }
}

function cleanValue(c: Col, raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') throw new FormError(`"${c.name}" has an answer that can't be saved.`)
  const v = raw.replace(/\0/g, '').trim()
  if (v === '') return null
  if (v.length > 100_000) throw new FormError(`"${c.name}" is too long.`)
  if ((c.column_type === 'date' || c.column_type === 'deadline') && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new FormError(`"${c.name}" needs a date.`)
  if ((c.column_type === 'number' || c.column_type === 'currency') && !formNumberOk(v)) throw new FormError(`"${c.name}" needs a number. Use a period for decimals, like 12.50.`)
  if (c.column_type === 'checkbox') return v === 'true' || v === '1' ? 'true' : 'false'
  // A Tags cell holds a JSON array; the form's box takes "urgent, spanish"
  if (c.column_type === 'tag') return tagValueFromText(tagList(v).join(','))
  return v
}

/** Links this record has through a link column (the other ends) */
function linkedIds(rowId: number, c: Col): number[] {
  const spec = linkColumnSpecs([c])[0]
  if (!spec) return []
  const [mine, other] = spec.direction === 'forward' ? ['from_row_id', 'to_row_id'] : ['to_row_id', 'from_row_id']
  return (getDb().prepare(`SELECT ${other} AS id FROM record_links WHERE link_type_id = ? AND ${mine} = ? ORDER BY id`).all(spec.typeId, rowId) as Array<{ id: number }>).map(r => r.id)
}

/** The live records (not in the Trash, on a live list) among these ids, on one list */
function liveOn(ids: number[], gridId: number): number[] {
  if (!ids.length) return []
  return (getDb().prepare(`SELECT r.id FROM rows r JOIN grids g ON g.id = r.grid_id
    WHERE r.id IN (SELECT value FROM json_each(?)) AND r.grid_id = ? AND ${notTrashedRow('r')} AND ${liveGrid('g')} ORDER BY r.id`).all(JSON.stringify(ids), gridId) as Array<{ id: number }>).map(r => r.id)
}

type ReplacedLink = NonNullable<FormChange['replacedLinks']>[number]

/** Link quietly (as an import does), and say which links the new one took the place of */
function linkReplacing(ref: LinkRef): ReplacedLink[] {
  const done = addLink(ref.typeId, ref.fromRowId, ref.toRowId, { quiet: true })
  return done.added ? done.removed.map(removed => ({ removed, by: done.added! })) : []
}

/** Set a record's links through a link column; returns the links on other records the new ones replaced */
function setLinks(rowId: number, c: Col, ids: number[], undo = false): ReplacedLink[] {
  const spec = linkColumnSpecs([c])[0]
  if (!spec) return []
  const current = linkedIds(rowId, c)
  const ends = (other: number): [number, number] => (spec.direction === 'forward' ? [rowId, other] : [other, rowId])
  // The form never shows records in the Trash. Saving another answer must not
  // detach them. A new one-only choice can still replace a hidden link.
  const otherGrid = !undo && current.length ? otherGridOf(c) : null
  const shown = otherGrid === null ? current : liveOn(current, otherGrid)
  for (const id of shown) if (!ids.includes(id)) removeLink(spec.typeId, ...ends(id), { quiet: true })
  const replaced: ReplacedLink[] = []
  for (const id of ids) {
    if (current.includes(id)) continue
    const [fromRowId, toRowId] = ends(id)
    const ref = { typeId: spec.typeId, fromRowId, toRowId }
    if (undo) restoreLink(ref)
    else replaced.push(...linkReplacing(ref))
  }
  return replaced
}

const linkRefOk = (r: unknown): r is LinkRef => !!r && typeof r === 'object'
  && [(r as LinkRef).typeId, (r as LinkRef).fromRowId, (r as LinkRef).toRowId].every(n => Number.isInteger(n) && n > 0)

/** The replaced links of a change, as far as they can be trusted (an older change has none) */
function replacedOf(change: FormChange): ReplacedLink[] {
  const list: unknown = change.replacedLinks
  if (!Array.isArray(list)) return []
  return list.filter((e): e is ReplacedLink => !!e && typeof e === 'object' && linkRefOk((e as ReplacedLink).removed) && linkRefOk((e as ReplacedLink).by))
}

const sameLink = (a: LinkRef, b: LinkRef) => a.typeId === b.typeId && a.fromRowId === b.fromRowId && a.toRowId === b.toRowId
const involves = (r: LinkRef, rowId: number) => r.fromRowId === rowId || r.toRowId === rowId

/** Take a link away (history kept, no change note: the form's undo and redo put links back as they were) */
function dropLink(ref: LinkRef): void {
  const db = getDb()
  if (db.prepare('DELETE FROM record_links WHERE link_type_id = ? AND from_row_id = ? AND to_row_id = ?').run(ref.typeId, ref.fromRowId, ref.toRowId).changes === 0) return
  db.prepare("INSERT INTO record_link_history (link_type_id, from_row_id, to_row_id, action) VALUES (?, ?, ?, 'remove')").run(ref.typeId, ref.fromRowId, ref.toRowId)
}

/**
 * Put a link back as it was (history kept, no change note), only when it still
 * fits: the link and both records exist, and a side that holds one record
 * isn't held by another since (that later change is someone's, and stays).
 */
function restoreLink(ref: LinkRef): void {
  const db = getDb()
  const type = getLinkType(ref.typeId)
  if (!type) return
  if (db.prepare('SELECT 1 FROM record_links WHERE link_type_id = ? AND from_row_id = ? AND to_row_id = ?').get(ref.typeId, ref.fromRowId, ref.toRowId)) return
  const from = db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(ref.fromRowId) as { grid_id: number } | undefined
  const to = db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(ref.toRowId) as { grid_id: number } | undefined
  if (!from || !to || from.grid_id !== type.from_grid_id || to.grid_id !== type.to_grid_id) return
  if (holdsOne(type.cardinality, 'forward') && db.prepare('SELECT 1 FROM record_links WHERE link_type_id = ? AND from_row_id = ?').get(ref.typeId, ref.fromRowId)) return
  if (holdsOne(type.cardinality, 'backward') && db.prepare('SELECT 1 FROM record_links WHERE link_type_id = ? AND to_row_id = ?').get(ref.typeId, ref.toRowId)) return
  db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(ref.typeId, ref.fromRowId, ref.toRowId)
  db.prepare("INSERT INTO record_link_history (link_type_id, from_row_id, to_row_id, action) VALUES (?, ?, ?, 'add')").run(ref.typeId, ref.fromRowId, ref.toRowId)
}

/**
 * Undo (back) or redo (forward) the links a submit replaced on other records.
 * Back: the link that took the place goes, the replaced one returns. Forward:
 * the reverse. Links between this record and itself are the record's own
 * (previousLinks puts those back), so they're left out.
 */
function putReplaced(change: FormChange, direction: 'back' | 'forward'): void {
  const list = replacedOf(change).filter(e => !involves(e.removed, change.rowId) && !sameLink(e.removed, e.by))
  if (direction === 'back') {
    for (const e of [...list].reverse()) { dropLink(e.by); restoreLink(e.removed) }
  } else {
    for (const e of list) { dropLink(e.removed); restoreLink(e.by) }
  }
}

/** The ends of the link back to the record a form was started from, for the record it made */
function backLinkRef(back: FormBackLink, newRowId: number): LinkRef {
  return back.direction === 'forward'
    ? { typeId: back.typeId, fromRowId: back.rowId, toRowId: newRowId }
    : { typeId: back.typeId, fromRowId: newRowId, toRowId: back.rowId }
}

/** Check the link back before anything is saved: the link exists, the record is there, and the two lists are its ends */
function checkBackLink(back: FormBackLink, formGridId: number): void {
  const type = getLinkType(back.typeId)
  const start = getDb().prepare(`SELECT grid_id FROM rows WHERE id = ? AND ${notTrashedRow('')}`).get(back.rowId) as { grid_id: number } | undefined
  if (!start) throw new FormError(`The ${word('record')} this form was started from is no longer available.`)
  const [fromGrid, toGrid] = back.direction === 'forward' ? [start.grid_id, formGridId] : [formGridId, start.grid_id]
  if (!type || type.from_grid_id !== fromGrid || type.to_grid_id !== toGrid) {
    throw new FormError(`The new ${word('record', {}, formGridId)} can't be linked to the ${word('record', {}, start.grid_id)} this form was started from. Close the form and start it again.`)
  }
}

/** An amount as a number, from what was typed ("$1,200.50"); NaN when it isn't one */
function parseAmount(v: string | null): number {
  return parseNumberCell(v) ?? NaN
}

/** A stored number: plain digits, no float noise (0.1 + 0.2) */
const plainNumber = (n: number): string => String(parseFloat(n.toFixed(6)))

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * What a linked record's cell becomes when an answer is passed on, or undefined
 * to leave it alone. Dates never move back; amounts only come off amounts above 0;
 * an amount above 0 goes on to what's there (a blank counts as 0).
 */
function carriedValue(how: AlsoHow, from: Col, to: Col, answer: string, current: string | null): string | null | undefined {
  const blank = current === null || current.trim() === ''
  switch (how) {
    case 'later':
      if (!ISO_DATE.test(answer)) return undefined
      if (blank) return answer
      return ISO_DATE.test(current) && current < answer ? answer : undefined
    case 'subtract': {
      const take = parseAmount(answer), have = parseAmount(current)
      if (!(take > 0) || !(have > 0)) return undefined
      return plainNumber(Math.max(0, have - take))
    }
    case 'add': {
      const more = parseAmount(answer)
      const have = blank ? 0 : parseAmount(current)
      if (!(more > 0) || !Number.isFinite(have)) return undefined
      return plainNumber(have + more)
    }
    case 'copy':
      if (to.column_type === 'date' || to.column_type === 'deadline') return ISO_DATE.test(answer) ? answer : undefined
      if (to.column_type === 'number' || to.column_type === 'currency') { const n = parseAmount(answer); return Number.isFinite(n) ? plainNumber(n) : undefined }
      return from.column_type === 'checkbox' && to.column_type !== 'checkbox' ? undefined : answer
    default:
      unhandledCase(how)
      return undefined
  }
}

/** A column as a cell edit needs it */
const editColumn = (c: Col): CellEditColumn => ({ name: c.name, column_type: c.column_type, config: configOf(c) })

/**
 * Pass each question's "also" entries on, once the record's own cells and
 * links are saved: to the records linked through the entry's link column, or
 * to another column of this record. Each write is a cell edit like one made
 * in the table (history, change note, the record's name and "last changed").
 *
 * Editing a saved form passes on only the answers it changed, so it doesn't
 * undo what was put there since (a later payment's method, a date fixed by
 * hand), or an answer whose condition has just become true; a subtract or
 * add applies only the first time an amount is entered, so it isn't taken off
 * (or added on) twice. An entry with a condition passes on only while its
 * condition is met. Every change is listed in change.carried.
 */
function carryAnswers(form: Form, cols: Map<number, Col>, answers: Map<number, string | null>, answerBefore: Map<number, string | null>, created: boolean, change: FormChange): void {
  const db = getDb()
  const cell = db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?')
  // An amount already tracked follows its original rules, even if the form
  // was redesigned between clearing that answer and filling it back in.
  const tracked = new Set(readCarryMemo(change.rowId)?.entries.map(e => e.from))
  for (const f of form.fields) {
    if (f.kind !== 'column') continue
    const updates = alsoList(f)
    for (const a of updates) {
      const found = resolveAlso(form.grid_id, cols, form.fields, f, a, true)
      if (typeof found === 'string') continue
      const answer = answers.get(f.columnId) ?? null
      if (answer === null) continue
      let spec: Omit<CarryEntry, 'applied'> | undefined
      if (found.how === 'subtract' || found.how === 'add') {
        // Never infer the history of an existing amount without a memo.
        if (tracked.has(f.columnId) || (!created && answerBefore.get(f.columnId) !== null)) continue
        // Two ways to qualify for the same adjustment still count only once.
        // Save its conditions even if none match yet, and bind its targets
        // now so a later explicit clear retires pending amounts too.
        const same = updates.filter(u => u.how === a.how && u.columnId === a.columnId && u.linkColumnId === a.linkColumnId)
        if (same[0] !== a) continue
        const when = same.every(u => u.when) ? same.map(u => u.when!) : undefined
        spec = { form: form.id, from: f.columnId, how: found.how, ...(found.link ? { link: found.link.id } : {}), to: found.target.id, when }
      } else {
        if (!whenMet(found.when, answers)) continue
        // Copies and dates can pass on when a condition first matches on a later save.
        const turnedTrue = !!found.when && answerBefore.has(found.when.column.id)
          && !whenHolds(found.when, found.when.column.column_type, answerBefore.get(found.when.column.id) ?? null)
        if (!created && !answerBefore.has(f.columnId) && !turnedTrue) continue
      }
      const from = cols.get(f.columnId)!
      const otherGrid = found.link ? otherGridOf(found.link) : form.grid_id
      if (otherGrid === null) continue
      const linked = found.link ? linkedIds(change.rowId, found.link) : [change.rowId]
      // An optional link left blank: keep the question for its eventual first
      // link. A link hidden in the Trash is not a new, unassigned amount.
      if (!linked.length && spec && Number.isFinite(parseAmount(answer))) rememberCarry(change.rowId, spec, null, 0)
      const ids = found.link ? liveOn(linked, otherGrid) : linked
      const active = found.how === 'copy' ? ids : currentCarryTargets(change.rowId, found.target.id, ids)
      if (spec?.when && !spec.when.some(w => whenHolds(w, cols.get(w.columnId)!.column_type, answers.get(w.columnId)))) {
        if (active.length) rememberCarry(change.rowId, spec, null, 0)
        continue
      }
      const targets = active.map(id => ({ id, grid_id: otherGrid }))
      for (const t of targets) {
        const current = (cell.get(t.id, found.target.id) as { value: string | null } | undefined)?.value ?? null
        const next = carriedValue(found.how, from, found.target, answer, current)
        // What was really added on or taken off (after stopping at zero), remembered so it stays true later
        if (spec) {
          const balance = current === null || current.trim() === '' ? 0 : parseAmount(current)
          const applied = next === undefined || next === current ? 0 : parseAmount(next) - balance
          rememberCarry(change.rowId, spec, t.id, applied, parseAmount(answer) > 0 ? balance : undefined)
        }
        if (next === undefined || next === current) continue
        const { previous, sysLogId } = writeCellEdit(t.id, found.target.id, t.grid_id, next, editColumn(found.target))
        change.carried.push({ rowId: t.id, columnId: found.target.id, previous, next, noteId: sysLogId })
        // A later date carried on is remembered with what was there, so the Trash can put it back (form-carry.ts)
        if (found.how === 'later' && next !== null) rememberCarriedDate(change.rowId, { form: form.id, from: f.columnId, ...(found.link ? { link: found.link.id } : {}), to: found.target.id }, t.id, previous, next)
      }
    }
  }
}

/**
 * The form's emptyings: each live record at the other end of its link (or
 * this record) has the chosen columns emptied, as an edit in the table would
 * (history, change note), and a link column there has its links taken away
 * as removing them by hand would; only on the saves it is for and while its
 * condition is met. Cells go in change.carried (next: null), links in change.unlinked.
 */
function applyClear(form: Form, cols: Map<number, Col>, answers: Map<number, string | null>, change: FormChange, fires: (on: FormOn) => boolean,
  resets: ReturnType<typeof carryResets>): void {
  const cell = getDb().prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?')
  const unlinked: NonNullable<FormChange['unlinked']> = []
  for (const clear of form.clears ?? []) {
    const t = resolveClear(form.grid_id, cols, form.fields, clear, true)
    if (typeof t === 'string' || !fires(t.on) || !whenMet(t.when, answers)) continue
    const columns = t.columns.filter(c => alsoFits('add', 'number', c.column_type) || alsoFits('later', 'date', c.column_type))
    const ids = liveOn(t.link ? linkedIds(change.rowId, t.link) : [change.rowId], t.otherGrid)
    // Mark already empty cells too, before removing any links that could move amounts.
    resets.mark(ids, columns.map(c => c.id))
    for (const id of ids) emptyOn(id, t, cell, change, unlinked)
  }
  if (unlinked.length) change.unlinked = unlinked
}

/** Empty one record's columns for an emptying */
function emptyOn(id: number, t: ClearTarget, cell: { get: (rowId: number, columnId: number) => unknown }, change: FormChange, unlinked: NonNullable<FormChange['unlinked']>): void {
  for (const c of t.columns) {
    if (c.column_type === 'link') {
      const spec = linkColumnSpecs([c])[0]
      if (!spec) continue
      for (const other of linkedIds(id, c)) {
        const [fromRowId, toRowId] = spec.direction === 'forward' ? [id, other] : [other, id]
        const done = removeLink(spec.typeId, fromRowId, toRowId)
        if (done.removed.length) unlinked.push({ ref: { typeId: spec.typeId, fromRowId, toRowId }, noteIds: done.sysLogIds })
      }
      continue
    }
    const current = (cell.get(id, c.id) as { value: string | null } | undefined)?.value ?? null
    if (current === null || current === '') continue
    const { previous, sysLogId } = writeCellEdit(id, c.id, t.otherGrid, null, editColumn(c))
    change.carried.push({ rowId: id, columnId: c.id, previous, next: null, noteId: sysLogId })
  }
}

/** The links a change's emptying took away, as far as they can be trusted (an older change has none) */
export function unlinkedOf(change: Pick<FormChange, 'unlinked'>): NonNullable<FormChange['unlinked']> {
  const list: unknown = change.unlinked
  if (!Array.isArray(list)) return []
  return list.filter((e): e is NonNullable<FormChange['unlinked']>[number] => !!e && typeof e === 'object' && linkRefOk((e as { ref: unknown }).ref)
    && idList((e as { noteIds: unknown }).noteIds) && Array.isArray((e as { noteIds: unknown }).noteIds))
}

/** Put the links the emptying took back (their change notes voided), or take them away again (notes restored) */
function putUnlinked(change: FormChange, direction: 'back' | 'forward'): void {
  const db = getDb()
  const voidNote = db.prepare("UPDATE case_log SET voided_at = datetime('now'), voided_reason = 'The form was undone' WHERE id = ? AND row_id IN (?, ?) AND voided_at IS NULL")
  const unvoidNote = db.prepare('UPDATE case_log SET voided_at = NULL, voided_reason = NULL WHERE id = ? AND row_id IN (?, ?)')
  const list = unlinkedOf(change)
  for (const e of direction === 'back' ? [...list].reverse() : list) {
    if (direction === 'back') restoreLink(e.ref)
    else dropLink(e.ref)
    for (const id of e.noteIds) (direction === 'back' ? voidNote : unvoidNote).run(id, e.ref.fromRowId, e.ref.toRowId)
  }
}

/** The carried cells of a change, as far as they can be trusted (an older change has none) */
function carriedOf(change: FormChange): FormChange['carried'] {
  const list: unknown = change.carried
  if (!Array.isArray(list)) return []
  return list.filter((c): c is FormChange['carried'][number] => !!c && typeof c === 'object'
    && Number.isInteger((c as { rowId: unknown }).rowId) && Number.isInteger((c as { columnId: unknown }).columnId)
    && ((c as { previous: unknown }).previous === null || typeof (c as { previous: unknown }).previous === 'string')
    && ((c as { next: unknown }).next === null || typeof (c as { next: unknown }).next === 'string')
    && noteIdOk((c as { noteId?: unknown }).noteId))
}

/** A carried cell's change note: none (an older change, or a column that keeps no history of changes) or a note id */
const noteIdOk = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'number' && Number.isInteger(v) && v > 0)

/**
 * Put carried cells back to what they were (last first), or forward again,
 * the way undo and redo of a table edit do: no new change note; the one the
 * form's write left is voided, or restored on redo.
 */
function putCarried(items: FormChange['carried'], direction: 'back' | 'forward'): void {
  const db = getDb()
  const pair = db.prepare('SELECT r.grid_id, c.id, c.name, c.column_type, c.config, c.is_name_column FROM rows r JOIN columns c ON c.grid_id = r.grid_id WHERE r.id = ? AND c.id = ?')
  const voidNote = db.prepare("UPDATE case_log SET voided_at = datetime('now'), voided_reason = 'The form was undone' WHERE id = ? AND row_id = ? AND voided_at IS NULL")
  const unvoidNote = db.prepare('UPDATE case_log SET voided_at = NULL, voided_reason = NULL WHERE id = ? AND row_id = ?')
  for (const it of direction === 'back' ? [...items].reverse() : items) {
    const found = pair.get(it.rowId, it.columnId) as (Col & { grid_id: number }) | undefined
    if (!found) continue
    writeCellEdit(it.rowId, it.columnId, found.grid_id, direction === 'back' ? it.previous : it.next, editColumn(found), { silent: true })
    if (typeof it.noteId === 'number') (direction === 'back' ? voidNote : unvoidNote).run(it.noteId, it.rowId)
  }
}

/** After carried cells changed: a date that ends a record's repeating appointments moved, as after a table edit */
function afterCarried(items: FormChange['carried']): void {
  const db = getDb()
  const typeOf = db.prepare('SELECT column_type FROM columns WHERE id = ?')
  const rows = new Set(items.filter(it => {
    const ct = (typeOf.get(it.columnId) as { column_type: string } | undefined)?.column_type
    return ct === 'date' || ct === 'deadline'
  }).map(it => it.rowId))
  for (const rowId of rows) {
    try { rematerializeForRecord(rowId) } catch (err) { logNonFatal('forms', 'appointment series', err) }
  }
}

/** A record's stage now, or null */
function stageNow(rowId: number, columnId: number): string | null {
  return (getDb().prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { value: string | null } | undefined)?.value ?? null
}

/**
 * The form's moves, once the record's links are made and its answers passed
 * on: each move that happens on this save (`fires`) and whose condition this
 * save's answers meet takes the record itself, or each live record at the
 * other end of its link, to the stage through moveStage, the very move a drag
 * on the board or an edit of the stage cell makes (its date, checklist, notes
 * and stage history). A record already there, or not in one of the "only
 * when it is now in" stages, is left alone and nothing is listed for it.
 */
function applyMoves(form: Form, cols: Map<number, Col>, answers: Map<number, string | null>, change: FormChange, fires: (on: FormOn) => boolean): void {
  const moved: NonNullable<FormChange['moved']> = []
  for (const m of form.moves ?? []) {
    const target = resolveMove(form.grid_id, cols, form.fields, m, true)
    if (typeof target === 'string' || !fires(target.on) || !whenMet(target.when, answers)) continue
    const ids = liveOn(target.link ? linkedIds(change.rowId, target.link) : [change.rowId], target.otherGrid)
    // The stage fills in its date with this answer when it's a date; left blank, today as on the board
    const answer = target.dateFrom ? answers.get(target.dateFrom.id) ?? null : null
    const stampOn = answer !== null && ISO_DATE.test(answer) ? answer : undefined
    for (const id of ids) {
      const now = stageNow(id, target.stageColumn.id)
      if (now === target.stage) continue
      if (target.onlyFrom && (now === null || !target.onlyFrom.includes(now))) continue
      const result = moveStage(id, target.stageColumn.id, target.stage, stampOn ? { stampOn } : {})
      if (result.changed) moved.push({ rowId: id, columnId: target.stageColumn.id, stage: target.stage, result, ...(stampOn && result.stamped ? { stampOn } : {}) })
    }
  }
  if (moved.length) change.moved = moved
}

const idList = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 1000 && v.every(n => Number.isInteger(n) && n > 0))

/** The moves of a change, as far as they can be trusted (an older change has none) */
export function movedOf(change: Pick<FormChange, 'moved'>): NonNullable<FormChange['moved']> {
  const list: unknown = change.moved
  if (!Array.isArray(list)) return []
  return list.filter((m): m is NonNullable<FormChange['moved']>[number] => {
    if (!m || typeof m !== 'object') return false
    const e = m as Record<string, unknown>
    const r = e.result as Record<string, unknown> | null | undefined
    if (!Number.isInteger(e.rowId) || !Number.isInteger(e.columnId) || typeof e.stage !== 'string' || !r || typeof r !== 'object') return false
    const stamped = r.stamped as Record<string, unknown> | null | undefined
    if (e.stampOn !== undefined && (typeof e.stampOn !== 'string' || !ISO_DATE.test(e.stampOn))) return false
    return (r.previous === null || typeof r.previous === 'string') && idList(r.sysLogIds) && idList(r.checklistItemIds) && idList(r.historyIds)
      && (stamped === null || stamped === undefined || (typeof stamped === 'object' && Number.isInteger(stamped.columnId) && (stamped.previous === null || typeof stamped.previous === 'string')))
  })
}

/** Take a change's moves back, last first, as Undo of a move on the board does (a record or column that's gone is skipped) */
function undoMoves(change: FormChange): void {
  const db = getDb()
  for (const m of [...movedOf(change)].reverse()) {
    if (!db.prepare(`SELECT 1 FROM rows r JOIN columns c ON c.grid_id = r.grid_id WHERE r.id = ? AND c.id = ? AND ${notTrashedRow('r')}`).get(m.rowId, m.columnId)) continue
    undoStageMove(m.rowId, m.columnId, { ...m.result, stamped: m.result.stamped ?? null })
  }
}

/**
 * Move again on redo, as Redo of a move on the board does; the change keeps
 * the new results so a later undo takes this move back. A record that's gone
 * or in the Trash, a stage that's gone, or a record already there is skipped.
 */
function redoMoves(change: FormChange): void {
  const db = getDb()
  const again: NonNullable<FormChange['moved']> = []
  for (const m of movedOf(change)) {
    const col = db.prepare(`SELECT c.id, c.name, c.column_type, c.config, c.is_name_column FROM rows r JOIN columns c ON c.grid_id = r.grid_id
      WHERE r.id = ? AND c.id = ? AND ${notTrashedRow('r')}`).get(m.rowId, m.columnId) as Col | undefined
    const stage = col ? stageConfigOf(col) : null
    if (!stage || !stage.options.some(o => o.value === m.stage) || stageNow(m.rowId, m.columnId) === m.stage) continue
    const result = moveStage(m.rowId, m.columnId, m.stage, m.stampOn ? { stampOn: m.stampOn } : {})
    if (result.changed) again.push({ ...m, result })
  }
  if (change.moved !== undefined || again.length) change.moved = again
}

/** After moves: a stage that filled in a date can end a record's repeating appointments, as after a date edit */
function afterMoved(change: FormChange): void {
  for (const m of movedOf(change)) {
    if (!m.result.stamped) continue
    try { rematerializeForRecord(m.rowId) } catch (err) { logNonFatal('forms', 'appointment series', err) }
  }
}

/** The form has a move or emptying that happens only the first time it is saved on a record */
const firstOnly = (form: Form): boolean => (form.moves ?? []).some(m => m.on === 'first') || (form.clears ?? []).some(c => c.on === 'first')

/**
 * Whether the form was saved on this record before: noted when a form with a
 * first-time move or emptying was saved, or (for earlier saves) a note it
 * logged on the record.
 */
function usedBefore(formId: number, rowId: number): boolean {
  const db = getDb()
  return !!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(usedKey(formId, rowId))
    || !!db.prepare('SELECT 1 FROM case_log WHERE row_id = ? AND source_action_id = ? AND voided_at IS NULL').get(rowId, `form:${formId}`)
}

/** A change's note that the form was used on its record, as far as it can be trusted */
const usedOf = (change: Pick<FormChange, 'used'>): number | null => {
  const u: unknown = change.used
  const id = u && typeof u === 'object' ? (u as { formId?: unknown }).formId : undefined
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null
}

export type FormValues = Record<string, string | null | number[]>

/**
 * Submit a form: add a record (rowId null) or update one (only the changed
 * cells, with history), and log a note with the answers when the form says
 * to. Required answers are checked here as well as in the window; a fixed
 * answer is always saved, and a limited one must be one the form offers. A
 * record added from another record's page links back to it (`back`) in the
 * same step, before any answer is passed on, so an "also" reaches that record
 * too. Then the form's emptying, its answers passed on, and its moves.
 */
export function submitForm(formId: number, rowId: number | null, values: FormValues, noteAnswers: Record<string, string> = {}, back: FormBackLink | null = null, repeat?: RepeatClear): FormChange {
  const db = getDb()
  const form = getForm(formId)
  if (!form) throw new FormError('That form no longer exists.')
  const cols = columnsOf(form.grid_id)
  if (rowId !== null && !db.prepare(`SELECT 1 FROM rows WHERE id = ? AND grid_id = ? AND ${notTrashedRow('')}`).get(rowId, form.grid_id)) throw new FormError(`That ${word('record', {}, form.grid_id)} is no longer available.`)
  // Only a new record links back; an update already has its links
  const backLink = rowId === null ? back : null
  if (backLink) checkBackLink(backLink, form.grid_id)

  const missing: string[] = []
  const cellValues = new Map<number, string | null>()
  const linkValues = new Map<number, number[]>()
  // Each column question's answer after the save, for what it also passes on
  const answers = new Map<number, string | null>()
  const stored = (c: Col) => (rowId !== null ? (db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, c.id) as { value: string | null } | undefined)?.value ?? null : null)
  form.fields.forEach((f, i) => {
    if (f.kind === 'section') return
    if (f.kind === 'note') {
      if (f.required && !(noteAnswers[String(i)] ?? '').trim()) missing.push(f.label)
      return
    }
    const c = cols.get(f.columnId)!
    const required = f.required ?? isRequiredColumn(c)
    const key = String(f.columnId)
    if (c.column_type === 'link') {
      const raw = values[key]
      if (raw !== undefined && (!Array.isArray(raw) || raw.length > 200 || !raw.every(x => Number.isInteger(x) && x > 0))) throw new FormError(`"${c.name}" has an answer that can't be saved.`)
      const ids = raw !== undefined ? raw as number[] : rowId !== null ? linkedIds(rowId, c) : []
      if (raw !== undefined) linkValues.set(c.id, ids)
      if (required && ids.length === 0) missing.push(f.label || c.name)
      return
    }
    // Shown only: whatever was sent for it is ignored
    if (formShowsOnly(c.column_type)) return
    // Always the same answer, whatever was sent (the question isn't shown)
    if (f.fixed !== undefined) {
      cellValues.set(c.id, f.fixed)
      answers.set(c.id, f.fixed)
      return
    }
    const raw = values[key]
    const v = raw !== undefined ? cleanValue(c, raw) : stored(c)
    // Only the answers the form offers (an answer the record already had may stay)
    if (raw !== undefined && f.offer && v !== null && !f.offer.includes(v) && v !== stored(c)) throw new FormError(`"${f.label || c.name}" can't be "${v}" on this form.`)
    if (raw !== undefined) cellValues.set(c.id, v)
    answers.set(c.id, v)
    // A required checkbox ("I agree") has to be ticked
    if (required && (v === null || (c.column_type === 'checkbox' && v !== 'true'))) missing.push(f.label || c.name)
  })
  if (missing.length) throw new FormError(`Please fill in: ${missing.join(', ')}.`)
  const noteType = form.log_activity_type && isValidLogType(form.log_activity_type) && userTypeKeys(false).has(form.log_activity_type) ? form.log_activity_type : null
  // On which saves a move or emptying happens: all of them when the form adds a record
  const wasUsed = rowId !== null && firstOnly(form) && usedBefore(formId, rowId)
  const fires = (on: FormOn): boolean => rowId === null || on === 'every' || (on === 'first' && !wasUsed)

  const change = db.transaction((): FormChange => {
    if (rowId === null) {
      if (form.fullAmountProblem) throw new FormError(form.fullAmountProblem)
      for (const f of form.fields) {
        if (f.kind !== 'column' || !f.start?.fullAmount) continue
        const t = resolveStart(cols, f, f.start)
        if (typeof t === 'string') throw new FormError(t)
        const expected = fullStartValue(t, cols, linkValues, backLink)
        if (!expected) throw new FormError(`Choose one active "${t.link.name}" with an amount greater than zero in "${t.source.name}".`)
        if (positiveMoney(values[f.columnId]) !== expected) {
          throw new FormError(`"${f.label || cols.get(f.columnId)!.name}" must match the full amount in "${t.source.name}". Open the form again to see the current amount.`)
        }
      }
    }
    const change: FormChange = { rowId: rowId ?? 0, created: rowId === null, previous: {}, previousLinks: {}, noteId: null, carried: [], replacedLinks: [] }
    // Amounts this record carried elsewhere follow its edits and new links (form-carry.ts), in this same Undo step
    const memoBefore = rowId !== null ? carryMemoText(rowId) : null
    return collectCarried(change, () => {
    const replaced = change.replacedLinks!
    // What each answer was before this submit (an answer left alone isn't listed)
    const answerBefore = new Map<number, string | null>()
    let id = rowId
    const changedLines: string[] = []
    if (id === null) {
      const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM rows WHERE grid_id = ?').get(form.grid_id) as { p: number }).p
      id = Number(db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))").run(form.grid_id, pos).lastInsertRowid)
      const ins = db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
      for (const [colId, v] of cellValues) if (v !== null) ins.run(id, colId, v)
      // Columns the form doesn't ask start with their "Start new … with" value (an asked one starts the question)
      applyStartingValues(form.grid_id, id, new Set(form.fields.flatMap(f => f.kind === 'column' ? [f.columnId] : [])))
      assignAutoNumbers(form.grid_id, [id])
      if (hasDisplayFormat(form.grid_id)) refreshDisplayNames(form.grid_id, [id])
    } else {
      const existing = id
      let names = false
      for (const [colId, v] of cellValues) {
        // Wait for the other answers and links. Applying an approval halfway
        // through a save can charge the old link or use the old amount.
        const before = withoutCarrySync(() => setCellWithHistory(existing, colId, v))
        if (before === v) continue
        change.previous[colId] = before
        answerBefore.set(colId, before)
        changedLines.push(`${cols.get(colId)!.name}: ${noteValueText(cols.get(colId)!.column_type, v) || '(cleared)'}`)
        if (columnAffectsDisplayName(form.grid_id, colId)) names = true
      }
      if (names) refreshDisplayNames(form.grid_id, [id])
      if (Object.keys(change.previous).length) db.prepare("UPDATE rows SET updated_at = datetime('now') WHERE id = ?").run(id)
    }
    for (const [colId, ids] of linkValues) {
      const c = cols.get(colId)!
      if (rowId !== null) change.previousLinks[colId] = linkedIds(id, c)
      replaced.push(...setLinks(id, c, ids))
    }
    if (backLink) replaced.push(...linkReplacing(backLinkRef(backLink, id)))
    change.rowId = id
    if (answerBefore.size) syncCarried([id], { kind: 'edit', columns: new Set(answerBefore.keys()) })
    // Emptied first, so an answer passed on to one of those columns is what stays
    const update = rowId === null ? undefined : (again: RepeatClear) => submitForm(formId, rowId, values, noteAnswers, back, again)
    const resets = carryResets(change, update, repeat)
    applyClear(form, cols, answers, change, fires, resets)
    carryAnswers(form, cols, answers, answerBefore, rowId === null, change)
    applyMoves(form, cols, answers, change, fires)
    // A first-time move or emptying: noted, so the next save on this record doesn't do it again
    if (firstOnly(form) && !wasUsed && db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(usedKey(formId, id), '1').changes > 0) change.used = { formId }
    if (noteType) {
      const answers = form.fields.flatMap((f, i) => (f.kind === 'note' && (noteAnswers[String(i)] ?? '').trim() ? [`${f.label}: ${noteAnswers[String(i)]!.trim()}`] : []))
      const lines = [...answers, ...changedLines]
      const content = lines.length ? `${form.name}\n${lines.join('\n')}` : `Filled in ${form.name}`
      change.noteId = Number(db.prepare("INSERT INTO case_log (row_id, content, log_type, source_action_id, created_at, updated_at) VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))")
        .run(id, content, noteType, `form:${formId}`).lastInsertRowid)
      try { applyNoteDateUpdates(id, noteType, undefined, change.noteId) } catch { /* dates are a convenience */ }
    }
    const memoAfter = carryMemoText(id)
    if (memoAfter !== memoBefore) change.carryMemo = { before: memoBefore, after: memoAfter }
    checkCarried(change.carried, true)
    resets.finish()
    return change
    })
  })()
  afterCarried(change.carried)
  afterMoved(change)
  return change
}

const staleClear = () => new FormError('Some values this form updated or emptied have changed. Check the form before trying again.')

/** Updates that emptied a carried cell reuse its original marker for subsequent Redo steps. */
export function redoClearUpdate(change: FormChange): FormChange {
  return repeatClearUpdate(change, staleClear())
}

/**
 * Undo a submit: void its note and put back the dates it moved; move the
 * record it made to the Trash (anything added to it since stays with it), or
 * put the old values and links back. What it did to other records (moves,
 * answers passed on, columns emptied, links taken away) goes back too.
 */
export function undoFormSubmit(change: FormChange): void {
  const db = getDb()
  // What it carried is put back as it was, below, not kept in step on the way
  replayCarryReset(change, 'undo', staleClear(), () => withoutCarrySync(() => db.transaction(() => {
    if (!checkCarried(carriedOf(change))) throw new FormError('A form has emptied a column since then. Undo that change first.')
    if (change.noteId !== null) {
      db.prepare("UPDATE case_log SET voided_at = datetime('now'), voided_reason = 'The form was undone' WHERE id = ? AND row_id = ? AND voided_at IS NULL").run(change.noteId, change.rowId)
      revertNoteDates(change.noteId)
    }
    const usedForm = usedOf(change)
    if (usedForm !== null) db.prepare('DELETE FROM settings WHERE key = ?').run(usedKey(usedForm, change.rowId))
    // The move came after the answers were passed on, and those after the emptying, so they go back in that order
    undoMoves(change)
    putCarried(carriedOf(change), 'back')
    putUnlinked(change, 'back')
    const row = db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(change.rowId) as { grid_id: number } | undefined
    // Gone for good (emptied from the Trash): its links went with it, and a link it took still goes back
    if (!row) { putReplaced(change, 'back'); return }
    if (change.created) {
      db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(change.rowId)
      db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, 'Moved to the Trash (the form was undone)', 'system', datetime('now'), datetime('now'))").run(change.rowId)
      // The record's own links stay with it in the Trash; a link it took from another record goes back there
      putReplaced(change, 'back')
      // In the Trash with its amounts taken back: restoring it carries them again
      if (change.carryMemo) putCarryMemo(change.rowId, carryMemoNothingApplied(change.carryMemo.after))
      return
    }
    const cols = columnsOf(row.grid_id)
    for (const [colId, v] of Object.entries(change.previous)) if (cols.has(Number(colId))) setCellWithHistory(change.rowId, Number(colId), v)
    for (const [colId, ids] of Object.entries(change.previousLinks)) { const c = cols.get(Number(colId)); if (c) setLinks(change.rowId, c, ids, true) }
    putReplaced(change, 'back')
    refreshDisplayNames(row.grid_id, [change.rowId])
    if (change.carryMemo) putCarryMemo(change.rowId, change.carryMemo.before)
  })()))
  afterCarried(carriedOf(change))
  afterMoved(change)
}

/**
 * Redo a submit that made a record: bring that record back from the Trash
 * with its note and dates, and do again what it did to other records
 * (change.moved then holds the new move, for the next undo). False when it's
 * gone (emptied from the Trash), so the form is submitted again instead.
 */
export function redoFormSubmit(change: FormChange): boolean {
  if (!change.created) return false
  const db = getDb()
  // A purged source needs a fresh submit. Never replay its resets on their own.
  const row = db.prepare('SELECT deleted_at FROM rows WHERE id = ?').get(change.rowId) as { deleted_at: string | null } | undefined
  if (!row) return false
  if (row.deleted_at === null) throw new FormError('This has already been restored.')
  const redone = replayCarryReset(change, 'redo', staleClear(), () => withoutCarrySync(() => db.transaction((): boolean => {
    if (!checkCarried(carriedOf(change))) throw new FormError('A form has emptied a column since then. Undo that change first.')
    db.prepare("UPDATE rows SET is_active = 1, deleted_at = NULL, updated_at = datetime('now') WHERE id = ?").run(change.rowId)
    db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, 'Restored from the Trash (the form was redone)', 'system', datetime('now'), datetime('now'))").run(change.rowId)
    if (change.noteId !== null) {
      const note = db.prepare('SELECT log_type, occurred_at FROM case_log WHERE id = ? AND row_id = ?').get(change.noteId, change.rowId) as { log_type: string; occurred_at: string } | undefined
      if (note) {
        db.prepare('UPDATE case_log SET voided_at = NULL, voided_reason = NULL WHERE id = ?').run(change.noteId)
        applyNoteDateUpdates(change.rowId, note.log_type, localDayOf(note.occurred_at), change.noteId)
      }
    }
    putReplaced(change, 'forward')
    putUnlinked(change, 'forward')
    putCarried(carriedOf(change), 'forward')
    redoMoves(change)
    const usedForm = usedOf(change)
    if (usedForm !== null) db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(usedKey(usedForm, change.rowId), '1')
    // What it carried is applied again, as putCarried just did
    if (change.carryMemo) putCarryMemo(change.rowId, change.carryMemo.after)
    return true
  })()))
  if (redone) { afterCarried(carriedOf(change)); afterMoved(change) }
  return redone
}

/** Compare exact amounts, never rounding a fraction of a cent or removing misplaced separators. */
function positiveMoney(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim().replace(/^\$/, '')
  const [whole = '', fraction, extra] = text.split('.', 3)
  if (extra !== undefined || (fraction !== undefined && !/^\d{1,2}$/.test(fraction))) return null
  if (whole && !/^\d+$/.test(whole) && !/^\d{1,3}(,\d\d\d)+$/.test(whole)) return null
  const digits = whole.replaceAll(',', '').replace(/^0+/, '') || '0'
  const exact = `${digits}.${(fraction ?? '').padEnd(2, '0')}`
  const amount = Number(exact)
  return amount > 0 && Number.isSafeInteger(Math.round(amount * 100)) && amount.toFixed(2) === exact ? String(amount) : null
}

/** Read the one record this link will actually reach. A second question for
 * the same link or a conflicting link back could otherwise redirect the save. */
function fullStartValue(t: StartTarget, cols: Map<number, Col>, links: Map<number, number[]>, back: FormBackLink | null): string | null {
  const spec = linkColumnSpecs([t.link])[0]!
  const picked = links.get(t.link.id)
  const origin = back && back.typeId === spec.typeId && back.direction !== spec.direction ? back.rowId : undefined
  const rowId = picked ? picked[0] : origin
  if (!rowId || (picked && picked.length !== 1) || (origin && origin !== rowId)) return null
  for (const other of linkColumnSpecs([...cols.values()])) {
    if (other.typeId === spec.typeId && other.direction === spec.direction && other.columnId !== t.link.id && links.has(other.columnId)) return null
  }
  const cell = getDb().prepare(`SELECT c.value FROM cells c JOIN rows r ON r.id = c.row_id JOIN grids g ON g.id = r.grid_id
    WHERE r.id = ? AND r.grid_id = ? AND c.column_id = ? AND ${liveRow('r')} AND ${liveGrid('g')}`)
    .get(rowId, t.otherGrid, t.source.id) as { value: string | null } | undefined
  return positiveMoney(cell?.value)
}

/** A question's starting value as the question takes it, from the linked record's value; null when it doesn't fit */
function startValue(source: Col, question: Col, value: string | null): string | null {
  if (value === null || value.trim() === '') return null
  const as = actsAs(source)
  switch (question.column_type) {
    case 'date': case 'deadline': return ISO_DATE.test(value) ? value : null
    case 'number': case 'currency': { const n = parseAmount(value); return Number.isFinite(n) ? plainNumber(n) : null }
    case 'dropdown': case 'status': return columnOptionLabels(question).find(o => o.trim().toLowerCase() === value.trim().toLowerCase()) ?? null
    case 'checkbox': return as === 'checkbox' ? (value === 'true' || value === '1' ? 'true' : 'false') : null
    case 'text': case 'notes': return formShowsOnly(source.column_type) ? workedOutText(source, value) || null : value
    default: return as === question.column_type ? value : null
  }
}

/**
 * The starting values of a form's questions that start from a linked record:
 * the record linked through the question's link, as picked on the form
 * (`picked`, by link column id), or as the record being updated has it, or the
 * record a new one is started from (`back`). Only when exactly one live
 * record is linked; worked-out columns give what they work out to now.
 */
export function formStartValues(formId: number, rowId: number | null, picked: Record<string, number[]>, back: FormBackLink | null): Record<number, string> {
  const form = getForm(formId)
  if (!form) throw new FormError('That form no longer exists.')
  const cols = columnsOf(form.grid_id)
  const out: Record<number, string> = {}
  for (const f of form.fields) {
    if (f.kind !== 'column' || !f.start) continue
    const t = resolveStart(cols, f, f.start)
    if (typeof t === 'string') continue
    if (rowId === null && f.start.fullAmount) {
      const value = fullStartValue(t, cols, new Map(Object.entries(picked).map(([k, ids]) => [Number(k), ids])), back)
      if (value) out[f.columnId] = value
      continue
    }
    const spec = linkColumnSpecs([t.link])[0]
    const pickedIds = picked[String(t.link.id)]
    const ids = Array.isArray(pickedIds) ? pickedIds.filter(n => Number.isInteger(n) && n > 0)
      : rowId !== null ? linkedIds(rowId, t.link)
        // A new record started from another's page: the link back runs the other way from this column
        : back && spec && spec.typeId === back.typeId && spec.direction !== back.direction ? [back.rowId] : []
    const live = liveOn(ids, t.otherGrid)
    if (live.length !== 1) continue
    const v = startValue(t.source, cols.get(f.columnId)!, recordColumnValues(getDb(), live[0]!, [t.source.id])[t.source.id] ?? null)
    if (v !== null) out[f.columnId] = v
  }
  return out
}
