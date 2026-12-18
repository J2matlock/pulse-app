/**
 * Forms in starters and shared workspaces (W08 §6): fields name columns, and
 * are matched to the list's columns when applied. Everything a form points at
 * (a link, a column on the other list, a stage, the question a condition is
 * on) is written by name and found by name.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import type { StarterForm } from '../shared/starters/schema'
import { NOT_FILLABLE, formShowsOnly, type FormAlso, type FormClear, type FormField, type FormMove, type FormStart, type FormWhen } from '../shared/forms'
import { listForms, saveForm, otherGridOf, moveProblem, clearProblem, alsoProblem, startProblem, choicesProblem, FormError } from './forms'
import { userTypeKeys } from './activity-types'
import { word } from './vocab'

type FileField = StarterForm['fields'][number]
type FileColumnField = Extract<FileField, { kind: 'column' }>
type FileAlso = NonNullable<FileColumnField['also']> extends infer A ? (A extends Array<infer E> ? E : A) : never
type FileMove = NonNullable<StarterForm['move']> extends infer M ? (M extends Array<infer E> ? E : M) : never
type FileWhen = NonNullable<FileMove['when']>
type FileClear = NonNullable<StarterForm['clear']> extends infer C ? (C extends Array<infer E> ? E : C) : never
type ColumnField = Extract<FormField, { kind: 'column' }>
interface Col { id: number; name: string; column_type: string; config: string | null }

const one = <T>(xs: T[]): T | T[] | undefined => (xs.length === 0 ? undefined : xs.length === 1 ? xs[0] : xs)
const listOf = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x])

/** A checkbox condition's answers in a file read as words */
const TICK_WORDS: Record<string, string> = { true: 'ticked', false: 'not ticked' }
const fromTickWord = (v: string): string | null => {
  const w = v.trim().toLowerCase()
  return w === 'ticked' || w === 'yes' || w === 'true' ? 'true' : w === 'not ticked' || w === 'no' || w === 'false' ? 'false' : null
}

/** A list's forms for a file, by column name */
export function portableForms(db: Database, gridId: number, leftOut?: string[]): StarterForm[] {
  const colOf = db.prepare('SELECT id, name, column_type, config FROM columns WHERE id = ?')
  const col = (id: number | undefined) => (id === undefined ? undefined : colOf.get(id) as Col | undefined)
  const whenOut = (w: FormWhen | undefined): { when?: FileWhen } => {
    const c = col(w?.columnId)
    return w && c ? { when: { column: c.name, is: c.column_type === 'checkbox' ? w.values.map(v => TICK_WORDS[v] ?? v) : w.values } } : {}
  }
  // Never send a form with its full amount check silently removed.
  return listForms(gridId).filter(f => {
    if (!f.fullAmountProblem) return true
    leftOut?.push(`Form "${f.name}" (${f.fullAmountProblem})`)
    return false
  }).map(f => {
    // The form read leaves off whatever no longer works, so every id here still has a column
    const moves = (f.moves ?? []).flatMap((m): FileMove[] => {
      const link = col(m.linkColumnId)
      if (m.linkColumnId !== undefined && !link) return []
      const dateFrom = col(m.dateFromColumnId)
      return [{ ...(link ? { link: link.name } : {}), stage: m.stage, ...(m.onlyFrom ? { onlyFrom: m.onlyFrom } : {}), ...(m.on ? { on: m.on } : {}), ...whenOut(m.when), ...(dateFrom ? { dateFrom: dateFrom.name } : {}) }]
    })
    const clears = (f.clears ?? []).flatMap((c): FileClear[] => {
      const link = col(c.linkColumnId)
      const names = c.columnIds.flatMap(id => { const x = col(id); return x ? [x.name] : [] })
      if ((c.linkColumnId !== undefined && !link) || !names.length) return []
      return [{ ...(link ? { link: link.name } : {}), columns: names, ...(c.on ? { on: c.on } : {}), ...whenOut(c.when) }]
    })
    const clear = one(clears)
    const move = one(moves)
    return {
      name: f.name,
      ...(f.intro ? { intro: f.intro } : {}),
      ...(f.log_activity_type ? { log_activity_type: f.log_activity_type } : {}),
      ...(move ? { move } : {}),
      ...(clear ? { clear } : {}),
      fields: f.fields.flatMap((x): StarterForm['fields'] => {
        if (x.kind !== 'column') return [x]
        const name = col(x.columnId)?.name
        if (!name) return []
        const { columnId: _id, also, start, ...rest } = x
        // The link and the column it lands in, by name; left out when either is gone
        const alsos = (Array.isArray(also) ? also : also ? [also] : []).flatMap((a): FileAlso[] => {
          const link = col(a.linkColumnId)
          const target = col(a.columnId)
          if (!target || (a.linkColumnId !== undefined && !link)) return []
          return [{ ...(link ? { link: link.name } : {}), column: target.name, how: a.how, ...whenOut(a.when) }]
        })
        const startLink = col(start?.linkColumnId), startCol = col(start?.columnId)
        const fileAlso = one(alsos)
        const fileStart = startLink && startCol ? { link: startLink.name, column: startCol.name, ...(start?.fullAmount ? { fullAmount: start.fullAmount } : {}) } : undefined
        return [{ ...rest, column: name, ...(fileAlso ? { also: fileAlso } : {}), ...(fileStart ? { start: fileStart } : {}) }]
      }),
    }
  })
}

/** A form's settings for this list, worked out from a file's form */
export interface PortableFormInput { grid_id: number; name: string; intro: string | null; fields: FormField[]; log_activity_type: string | null; moves: FormMove[]; clears: FormClear[] }

/**
 * A file's form as this list's form settings, nothing saved: fields for
 * columns the list doesn't have are left out, with a warning, and so is any
 * "also", starting value, fixed or limited answer, move or emptying that
 * can't be found or doesn't work there.
 */
export function portableFormInput(db: Database, gridId: number, listName: string, f: StarterForm): { input: PortableFormInput; warnings: string[]; blocked: boolean } {
  const warnings: string[] = []
  const cols = new Map((db.prepare('SELECT id, name, column_type, config FROM columns WHERE grid_id = ?').all(gridId) as Col[]).map(c => [c.name.trim().toLowerCase(), c]))
  const byName = (m: Map<string, Col>, name: string) => m.get(name.trim().toLowerCase())
  const otherCols = (gid: number) => new Map((db.prepare('SELECT id, name, column_type, config FROM columns WHERE grid_id = ?').all(gid) as Col[]).map(c => [c.name.trim().toLowerCase(), c]))
  const types = userTypeKeys(false)
  const missing: string[] = []
  const filledByPulse: string[] = []
  const skipped: string[] = []
  const what = (thing: string) => `The form "${f.name}" in ${listName} won't ${thing}`
  const seen = new Set<number>()

  // First the questions, so a condition can find its question among them
  const pending: Array<{ field: ColumnField; file: FileColumnField }> = []
  const fields = f.fields.flatMap((x): FormField[] => {
    if (x.kind !== 'column') return [x]
    const c = byName(cols, x.column)
    if (!c || (NOT_FILLABLE.has(c.column_type) && !formShowsOnly(c.column_type)) || seen.has(c.id)) {
      if (!c) missing.push(x.column)
      else if (!seen.has(c.id)) filledByPulse.push(c.name)
      return []
    }
    seen.add(c.id)
    const { column: _name, also, start, fixed, offer, ...rest } = x
    // A summary or calculation is only shown: never required, never passed on
    if (formShowsOnly(c.column_type)) {
      for (const a of listOf(also)) skipped.push(`${what(`also update "${a.column}"`)}: "${c.name}" is worked out by Pulse, so the form only shows it.`)
      const { required: _required, ...shown } = rest
      return [{ ...shown, columnId: c.id }]
    }
    const field: ColumnField = { ...rest, columnId: c.id }
    pending.push({ field, file: x })
    return [field]
  })
  if (missing.length) warnings.push(`The form "${f.name}" in ${listName} left out ${missing.join(', ')}, which ${missing.length === 1 ? "isn't a column" : "aren't columns"} there.`)
  // Said, not dropped quietly: a column Pulse fills in by itself can't be a question
  if (filledByPulse.length) warnings.push(`The form "${f.name}" in ${listName} left out ${filledByPulse.join(', ')}: Pulse fills ${filledByPulse.length === 1 ? 'that column' : 'those columns'} in by itself, so ${filledByPulse.length === 1 ? "it can't be a question" : "they can't be questions"}.`)

  /** A condition by names, as ids; the reason in words when its question isn't on this form */
  const whenIn = (w: FileWhen): FormWhen | string => {
    const c = byName(cols, w.column)
    if (!c || !seen.has(c.id)) return `"${w.column}" isn't a question on this form.`
    const values = c.column_type === 'checkbox' ? w.is.map(v => fromTickWord(v) ?? v) : w.is
    return { columnId: c.id, values }
  }
  /** A link column on this list by name, and the columns at its other end */
  const linkIn = (name: string): { link: Col; others: Map<string, Col> } | string => {
    const link = byName(cols, name)
    const other = link && link.column_type === 'link' ? otherGridOf(link) : null
    return link && other !== null ? { link, others: otherCols(other) } : `"${name}" isn't a link on this ${word('list')}.`
  }

  for (const { field, file } of pending) {
    const alsos: FormAlso[] = []
    for (const a of listOf(file.also)) {
      const where = a.link === undefined ? { link: null, others: cols } : linkIn(a.link)
      const target = typeof where === 'string' ? undefined : byName(where.others, a.column)
      const when = a.when ? whenIn(a.when) : undefined
      const also: FormAlso | null = typeof where !== 'string' && target && typeof when !== 'string'
        ? { ...(where.link ? { linkColumnId: where.link.id } : {}), columnId: target.id, how: a.how, ...(when ? { when } : {}) } : null
      const problem = typeof where === 'string' ? where
        : !target ? (a.link === undefined ? `"${a.column}" isn't a column on this ${word('list')}.` : `"${a.column}" isn't a column on the ${word('list')} at the other end of "${where.link!.name}".`)
          : typeof when === 'string' ? when
            : alsoProblem(gridId, fields, field, also!)
      if (problem) skipped.push(`${what(`also update "${a.column}"`)}: ${problem}`)
      else alsos.push(also!)
    }
    if (alsos.length) field.also = alsos.length === 1 ? alsos[0] : alsos
    if (file.start) {
      const where = linkIn(file.start.link)
      const source = typeof where === 'string' ? undefined : byName(where.others, file.start.column)
      const start: FormStart | null = typeof where !== 'string' && source ? { linkColumnId: where.link.id, columnId: source.id, ...(file.start.fullAmount ? { fullAmount: file.start.fullAmount } : {}) } : null
      const problem = typeof where === 'string' ? where : !start ? `"${file.start.column}" isn't a column on the ${word('list')} at the other end of "${where.link.name}".` : startProblem(gridId, field, start)
      if (problem) skipped.push(`${what(`start "${file.column}" from "${file.start.column}"`)}: ${problem}`)
      else field.start = start!
    }
    if (file.fixed !== undefined || file.offer !== undefined) {
      const tried: ColumnField = { ...field, ...(file.fixed !== undefined ? { fixed: file.fixed } : {}), ...(file.offer ? { offer: file.offer } : {}) }
      const problem = choicesProblem(gridId, tried)
      if (problem) skipped.push(`${what(`fix or limit the answer to "${file.column}"`)}: ${problem}`)
      else Object.assign(field, file.fixed !== undefined ? { fixed: file.fixed } : {}, file.offer ? { offer: file.offer } : {})
    }
  }
  warnings.push(...skipped)

  // The moves, by names: the link column on this list (or none, for the record itself), the stage on the list it moves along
  const moves: FormMove[] = []
  for (const m of listOf(f.move)) {
    const link = m.link === undefined ? null : byName(cols, m.link)
    const when = m.when ? whenIn(m.when) : undefined
    const wanted: FormMove | null = (m.link === undefined || link) && typeof when !== 'string'
      ? { ...(link ? { linkColumnId: link.id } : {}), stage: m.stage, ...(m.onlyFrom ? { onlyFrom: m.onlyFrom } : {}), ...(m.on ? { on: m.on } : {}), ...(when ? { when } : {}) } : null
    const problem = typeof when === 'string' ? when : wanted ? moveProblem(gridId, wanted, fields) : `"${m.link}" isn't a link on this ${word('list')}.`
    const moveWhat = what(m.link === undefined ? `move its ${word('record')}` : `move a linked ${word('record')}`)
    if (problem) { warnings.push(`${moveWhat}: ${problem}`); continue }
    // The stage's date from a date question, by name; one that isn't a date question here leaves today's date, and says so
    if (m.dateFrom !== undefined) {
      const d = byName(cols, m.dateFrom)
      const tried: FormMove | null = d ? { ...wanted!, dateFromColumnId: d.id } : null
      const dateProblem = tried ? moveProblem(gridId, tried, fields) : `"${m.dateFrom}" isn't a column of this ${word('list')}.`
      if (dateProblem) warnings.push(`${moveWhat}: ${dateProblem} The stage will fill in today's date instead.`)
      else { moves.push(tried!); continue }
    }
    moves.push(wanted!)
  }

  // The emptyings, by names: the link column on this list (or none, for the record itself) and the columns at its end
  const clears: FormClear[] = []
  for (const fc of listOf(f.clear)) {
    const self = fc.link === undefined
    const where = self ? { link: null, others: cols } : linkIn(fc.link!)
    const whereWords = self ? `empty columns on its ${word('record')}` : `empty columns on a linked ${word('record')}`
    if (typeof where === 'string') { warnings.push(`${what(whereWords)}: ${where}`); continue }
    const when = fc.when ? whenIn(fc.when) : undefined
    if (typeof when === 'string') { warnings.push(`${what(whereWords)}: ${when}`); continue }
    const ids: number[] = []
    for (const name of fc.columns) {
      const c = byName(where.others, name)
      if (!c) { warnings.push(`${what(`empty "${name}"`)}: ${where.link ? `it isn't a column on the ${word('list')} at the other end of "${where.link.name}".` : `it isn't a column on this ${word('list')}.`}`); continue }
      const problem = clearProblem(gridId, { ...(where.link ? { linkColumnId: where.link.id } : {}), columnIds: [c.id] }, fields)
      if (problem) warnings.push(`${what(`empty "${c.name}"`)}: ${problem}`)
      else if (!ids.includes(c.id)) ids.push(c.id)
    }
    if (ids.length) clears.push({ ...(where.link ? { linkColumnId: where.link.id } : {}), columnIds: ids, ...(fc.on ? { on: fc.on } : {}), ...(when ? { when } : {}) })
  }
  const blocked = f.fields.filter(x => x.kind === 'column' && x.start?.fullAmount).length !== fields.filter(x => x.kind === 'column' && x.start?.fullAmount).length
  if (blocked) warnings.push(`Pulse skipped the form "${f.name}" in ${listName} because it couldn't check the full amount.`)
  return { input: { grid_id: gridId, name: f.name, intro: f.intro ?? null, fields, log_activity_type: f.log_activity_type && types.has(f.log_activity_type) ? f.log_activity_type : null, moves, clears }, warnings, blocked }
}

/** Add a file's forms to a list; fields for columns it doesn't have are left out, with a warning */
export function applyPortableForms(db: Database, gridId: number, listName: string, forms: StarterForm[]): string[] {
  const warnings: string[] = []
  for (const f of forms) {
    const { input, warnings: w, blocked } = portableFormInput(db, gridId, listName, f)
    warnings.push(...w)
    if (blocked) continue
    try {
      saveForm(input)
    } catch (err) {
      if (!(err instanceof FormError)) throw err
      warnings.push(`The form "${f.name}" in ${listName} wasn't added: ${err.message}`)
    }
  }
  return warnings
}
