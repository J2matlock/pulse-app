/**
 * A record moves along its board by itself (PLAN 6b-3): when a deadline
 * becomes overdue or a step of a series comes due, or when a number, summary
 * or calculated column crosses a line, the record goes to a stage.
 *
 * The moves are kept with the board's other settings, in the stage column's
 * config (`stage.autoMoves`), so the stage they move to, the stages they move
 * from and the columns they watch all belong to one list.
 *
 * This file is pure: the settings' shapes, the cause of a move worked out
 * from the facts (the engine's result or a figure), the decision against the
 * cause ledger, one pass over a list's records, and the loop check made when
 * the settings are saved. src/main/auto-moves.ts loads the facts, makes each
 * move through moveStage (exactly what a drag on the board does) and keeps
 * the ledger and the log.
 *
 * The rule that keeps it from fighting a person: a move happens once per
 * cause. The cause is the fact that triggered it (the due date that passed,
 * the step that came due, the figure being across the line), kept in the
 * ledger per record and move. A person who moves the record back is not
 * overruled until the cause changes: a new due date passes, a new step comes
 * due, or the figure goes back over the line and crosses it again. A record
 * that was somewhere else when the cause first appeared is not moved later
 * because a person moved it into an "only from" stage.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { formatDue, type DeadlineResult } from './deadlineEngine'
import { unhandledCase } from './assertNever'

/** "Reaches", "goes above", "goes below", and the two that include the number itself */
export const AUTO_MOVE_OPS = ['eq', 'gt', 'lt', 'lte', 'gte'] as const
export type AutoMoveOp = typeof AUTO_MOVE_OPS[number]

/** What can start a move */
export const AUTO_MOVE_TRIGGERS = ['overdue', 'step', 'number'] as const
export type AutoMoveTrigger = typeof AUTO_MOVE_TRIGGERS[number]

/** The words on screen for each comparison ("When Rent owed reaches 0") */
export const AUTO_MOVE_OP_WORDS: Record<AutoMoveOp, string> = {
  eq: 'reaches',
  gt: 'goes above',
  lt: 'goes below',
  lte: 'reaches or goes below',
  gte: 'reaches or goes above',
}

/** Settings rows: the cause ledger per stage column, the log per move, and how far the person has looked */
export const AUTO_MOVE_LEDGER_PREFIX = 'auto_move_ledger:'
export const AUTO_MOVE_LOG_PREFIX = 'auto_move_log:'
export const AUTO_MOVES_SEEN_KEY = 'auto_moves_seen'
/** Read where they're used, never with the settings */
export const AUTO_MOVE_SETTING_PREFIXES = [AUTO_MOVE_LEDGER_PREFIX, AUTO_MOVE_LOG_PREFIX] as const

/** A record is moved at most this many times in one pass (two moves on contradictory facts settle) */
export const MAX_MOVES_PER_PASS = 3

const stageName = z.string().trim().check(textLength({ min: 1, max: 200 }))
const id = z.number().int().positive()
const from = z.array(stageName).min(1).max(30)

export const autoMoveSchema = z.discriminatedUnion('when', [
  z.object({
    when: z.literal('overdue'),
    /** The date or deadline column whose rule becomes overdue */
    columnId: id,
    to: stageName,
    /** Only when it is now in one of these; any stage when left out */
    from: from.optional(),
  }).strict(),
  z.object({
    when: z.literal('step'),
    /** A column whose rule is a series of steps */
    columnId: id,
    /** The step, 0-based, in the rule's order */
    step: z.number().int().min(0).max(19),
    to: stageName,
    from: from.optional(),
  }).strict(),
  z.object({
    when: z.literal('number'),
    /** A number, money, summary or calculated column of the list */
    columnId: id,
    op: z.enum(AUTO_MOVE_OPS),
    number: z.number().min(-1e12).max(1e12),
    to: stageName,
    /** Required: a figure alone says nothing about where a record should be */
    from,
  }).strict(),
])
export type AutoMove = z.infer<typeof autoMoveSchema>

export const autoMovesSchema = z.array(autoMoveSchema).max(30)

/** In template files, by names (the column, the step's label, the stages) */
export const portableAutoMoveSchema = z.discriminatedUnion('when', [
  z.object({ when: z.literal('overdue'), column: stageName, to: stageName, from: from.optional() }).strict(),
  z.object({ when: z.literal('step'), column: stageName, step: stageName, to: stageName, from: from.optional() }).strict(),
  z.object({ when: z.literal('number'), column: stageName, op: z.enum(AUTO_MOVE_OPS), number: z.number().min(-1e12).max(1e12), to: stageName, from }).strict(),
])
export type PortableAutoMove = z.infer<typeof portableAutoMoveSchema>

/**
 * Which move this is, for the ledger: what it watches and where it sends a
 * record. Changing what it watches or where it goes makes it a new move.
 */
export function autoMoveKey(m: AutoMove): string {
  switch (m.when) {
    case 'overdue': return `o:${m.columnId}:${m.to}`
    case 'step': return `s:${m.columnId}:${m.step}:${m.to}`
    case 'number': return `n:${m.columnId}:${m.op}:${m.number}:${m.to}`
    default: unhandledCase(m); return 'x'
  }
}

/** What a move watches, without where it sends the record: two moves on the same facts share it */
function factKey(m: AutoMove): string {
  switch (m.when) {
    case 'overdue': return `o:${m.columnId}`
    case 'step': return `s:${m.columnId}:${m.step}`
    case 'number': return `n:${m.columnId}`
    default: unhandledCase(m); return 'x'
  }
}

/** Whether a number holds against a move's comparison (a cent's slack for money worked out in floating point) */
export function numberHolds(op: AutoMoveOp, value: number, target: number): boolean {
  const eps = 1e-9 * Math.max(1, Math.abs(target))
  switch (op) {
    case 'eq': return Math.abs(value - target) <= eps
    case 'gt': return value > target + eps
    case 'lt': return value < target - eps
    case 'lte': return value <= target + eps
    case 'gte': return value >= target - eps
    default: unhandledCase(op); return false
  }
}

/** The facts one move reads for one record */
export type AutoMoveFact =
  | { kind: 'deadline'; result: DeadlineResult | null }
  | { kind: 'number'; value: number | null }

/**
 * The cause that would move this record now, or null when nothing would.
 * Deadline causes carry the date (and step), so a new due date is a new
 * cause; a figure's cause is only "across the line", so it is new again only
 * after the figure has been back on the other side.
 */
export function causeOf(m: AutoMove, fact: AutoMoveFact | undefined): string | null {
  if (!fact) return null
  switch (m.when) {
    case 'overdue': {
      const r = fact.kind === 'deadline' ? fact.result : null
      if (!r || r.state !== 'overdue' || !r.due) return null
      return r.step !== undefined ? `${r.due}#${r.step}` : r.due
    }
    case 'step': {
      const r = fact.kind === 'deadline' ? fact.result : null
      if (!r || r.step !== m.step || !r.due || r.daysUntil === null || r.daysUntil > 0) return null
      if (r.state !== 'due' && r.state !== 'overdue') return null
      return r.due
    }
    case 'number': {
      const v = fact.kind === 'number' ? fact.value : null
      if (v === null || !Number.isFinite(v)) return null
      return numberHolds(m.op, v, m.number) ? 'on' : null
    }
    default: unhandledCase(m); return null
  }
}

/** What to do for one record and one move, given the cause now and what the ledger holds */
export interface AutoMoveDecision {
  /** Write this into the ledger (the cause is now handled); null = remove the entry; undefined = leave it */
  ledger?: string | null
  move: boolean
}

/**
 * The ledger rule. A cause seen for the first time is recorded whether or not
 * the record moves, so a record that was elsewhere then is not moved later;
 * it moves only when it is not already there and is in one of the "only
 * from" stages. A figure's entry is cleared when the figure is back on the
 * other side, so crossing again is a new cause. A date's entry is left: the
 * next cause carries a new date.
 */
export function decideAutoMove(m: AutoMove, cause: string | null, ledger: string | undefined, stage: string | null, movesSoFar: number): AutoMoveDecision {
  if (cause === null) return m.when === 'number' && ledger !== undefined ? { ledger: null, move: false } : { move: false }
  if (ledger === cause) return { move: false }
  const allowed = stage !== m.to && (!m.from || (stage !== null && m.from.includes(stage))) && movesSoFar < MAX_MOVES_PER_PASS
  return { ledger: cause, move: allowed }
}

/** One record in a pass */
export interface PassRecord {
  rowId: number
  stage: string | null
}

/** One move made in a pass */
export interface PassMove {
  rowId: number
  move: AutoMove
  from: string | null
  cause: string
}

/** The ledger, keyed `${rowId}|${autoMoveKey(move)}` */
export type AutoMoveLedger = Map<string, string>

export const ledgerKey = (rowId: number, m: AutoMove): string => `${rowId}|${autoMoveKey(m)}`

/**
 * One pass over a list's records. `factOf` gives what a move reads for a
 * record now; `apply` makes the move (the caller's moveStage) and says
 * whether the record really changed stage. Moves are tried in their saved
 * order, again for records that moved (a stage can fill in a date that
 * starts another move), at most MAX_MOVES_PER_PASS times per record. Changes
 * the ledger in place and returns the moves made, in order.
 */
export function runAutoMovePass(
  records: PassRecord[],
  moves: AutoMove[],
  ledger: AutoMoveLedger,
  factOf: (rowId: number, m: AutoMove) => AutoMoveFact | undefined,
  apply: (rowId: number, m: AutoMove, cause: string, from: string | null) => boolean,
  /** Called after a round with the records that moved, so their facts can be read again */
  refresh?: (rowIds: number[]) => void,
): PassMove[] {
  const made: PassMove[] = []
  const count = new Map<number, number>()
  let round = records
  for (let r = 0; r < MAX_MOVES_PER_PASS && round.length; r++) {
    const movedNow: PassRecord[] = []
    for (const rec of round) {
      let movedThisRound = false
      for (const m of moves) {
        const key = ledgerKey(rec.rowId, m)
        const cause = causeOf(m, factOf(rec.rowId, m))
        const d = decideAutoMove(m, cause, ledger.get(key), rec.stage, count.get(rec.rowId) ?? 0)
        if (d.ledger === null) ledger.delete(key)
        else if (d.ledger !== undefined) ledger.set(key, d.ledger)
        if (!d.move || cause === null) continue
        const from = rec.stage
        if (!apply(rec.rowId, m, cause, from)) continue
        rec.stage = m.to
        count.set(rec.rowId, (count.get(rec.rowId) ?? 0) + 1)
        made.push({ rowId: rec.rowId, move: m, from, cause })
        movedThisRound = true
      }
      if (movedThisRound) movedNow.push(rec)
    }
    if (movedNow.length && refresh) refresh(movedNow.map(x => x.rowId))
    round = movedNow
  }
  return made
}

/**
 * Problems with a list's moves, in plain words, for the moment they are
 * saved: a stage that isn't one, a move to the stage it moves from, the
 * same move twice, and loops: two moves on the same facts that would send a
 * record back and forth (one to A only from B, the other to B only from A or
 * from anywhere, both holding at once).
 */
export function autoMoveProblems(moves: AutoMove[], stages: string[], columnName: (id: number) => string): string[] {
  const out: string[] = []
  const known = new Set(stages)
  const seen = new Set<string>()
  for (const m of moves) {
    for (const s of [m.to, ...(m.from ?? [])]) if (!known.has(s)) out.push(`"${s}" isn't one of the stages.`)
    if (m.from?.includes(m.to)) out.push(`A move to "${m.to}" can't also be only from "${m.to}".`)
    const k = autoMoveKey(m)
    if (seen.has(k)) out.push(`The same move to "${m.to}" is set twice.`)
    seen.add(k)
  }
  for (let i = 0; i < moves.length; i++) {
    for (let j = i + 1; j < moves.length; j++) {
      const a = moves[i]!, b = moves[j]!
      if (factKey(a) !== factKey(b) || a.to === b.to) continue
      if (!overlap(a, b)) continue
      const aFromB = !a.from || a.from.includes(b.to)
      const bFromA = !b.from || b.from.includes(a.to)
      if (aFromB && bFromA) {
        out.push(`Two moves watch ${columnName(a.columnId)} and would send a record back and forth between "${a.to}" and "${b.to}". Change one so they can't both happen.`)
      }
    }
  }
  return [...new Set(out)]
}

/** Whether two moves on the same facts can hold at once */
function overlap(a: AutoMove, b: AutoMove): boolean {
  if (a.when !== 'number' || b.when !== 'number') return true
  // Some value on both sides: try the two lines and a little either side
  const probes = [a.number, b.number, a.number - 1, a.number + 1, b.number - 1, b.number + 1, (a.number + b.number) / 2]
  return probes.some(v => numberHolds(a.op, v, a.number) && numberHolds(b.op, v, b.number))
}

/** Names a move's description needs */
export interface AutoMoveNames {
  column: string
  /** A step move: the step's label */
  step?: string
  /** "unit" */
  record: string
}

/** "When Rent due date becomes overdue, move the unit to Past due, only when it is now in Rented." */
export function describeAutoMove(m: AutoMove, names: AutoMoveNames): string {
  const only = m.from?.length ? `, only when it is now in ${m.from.map(s => `"${s}"`).join(' or ')}` : ''
  switch (m.when) {
    case 'overdue': return `When ${names.column} becomes overdue, move the ${names.record} to "${m.to}"${only}.`
    case 'step': return `When "${names.step ?? `step ${m.step + 1}`}" of ${names.column} comes due, move the ${names.record} to "${m.to}"${only}.`
    case 'number': return `When ${names.column} ${AUTO_MOVE_OP_WORDS[m.op]} ${m.number.toLocaleString('en-US')}, move the ${names.record} to "${m.to}"${only}.`
    default: unhandledCase(m); return ''
  }
}

/** "Rent due date passed on Nov 18, 2026": the reason written in the record's note */
export function autoMoveReason(m: AutoMove, cause: string, names: { column: string; step?: string; value?: string }): string {
  const date = cause.split('#')[0] ?? ''
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? formatDue(date) : date
  switch (m.when) {
    case 'overdue': return `${names.column} passed on ${day}`
    case 'step': return `${names.step ?? `Step ${m.step + 1}`} of ${names.column} came due on ${day}`
    case 'number': {
      const n = m.number.toLocaleString('en-US')
      const now = names.value ? ` (now ${names.value})` : ''
      switch (m.op) {
        case 'eq': return `${names.column} reached ${n}${now}`
        case 'gt': return `${names.column} went above ${n}${now}`
        case 'lt': return `${names.column} went below ${n}${now}`
        case 'lte': return `${names.column} reached ${n} or less${now}`
        case 'gte': return `${names.column} reached ${n} or more${now}`
        default: unhandledCase(m.op); return names.column
      }
    }
    default: unhandledCase(m); return ''
  }
}

/** The note written on the record */
export function autoMoveNote(to: string, reason: string): string {
  return `Moved to ${to} by itself: ${reason}`
}

/**
 * The moves after a stage column's choices are edited: a renamed choice is
 * followed, a removed one drops out of "only from", and a move whose stage
 * is gone (or whose "only from" is now empty, for a figure) is dropped.
 * `renamedFrom`: new label → old label.
 */
export function followStageChoices(moves: AutoMove[], options: string[], renamedFrom: Map<string, string>): AutoMove[] {
  const now = new Map<string, string>()
  for (const o of options) now.set(renamedFrom.get(o) ?? o, o)
  const map = (s: string): string | null => now.get(s) ?? null
  const out: AutoMove[] = []
  for (const m of moves) {
    const to = map(m.to)
    if (!to) continue
    const fromList = m.from?.map(map).filter((s): s is string => s !== null)
    if (m.when === 'number') {
      if (!fromList?.length) continue
      out.push({ ...m, to, from: fromList })
    } else {
      const { from: _old, ...rest } = m
      out.push(fromList?.length ? { ...rest, to, from: fromList } : { ...rest, to })
    }
  }
  return out
}

/** One entry of "moved by themselves", for the dashboard and its Undo */
export interface AutoMovedItem {
  /** The log entry's id */
  id: number
  rowId: number
  gridId: number
  name: string
  gridName: string
  /** The list's word for its records ("unit", "units") */
  record: string
  records: string
  from: string | null
  to: string
  reason: string
  /** UTC timestamp as stored */
  at: string
}
