/** The pure engine of moves by themselves (PLAN 6b-3): causes, the ledger rule, one pass, loops, renamed stages. */
import { describe, it, expect } from 'vitest'
import {
  causeOf, decideAutoMove, runAutoMovePass, autoMoveProblems, followStageChoices, autoMoveReason, numberHolds,
  MAX_MOVES_PER_PASS, type AutoMove, type AutoMoveFact, type AutoMoveLedger,
} from '../src/shared/autoMoves'
import type { DeadlineResult } from '../src/shared/deadlineEngine'

const overdue: AutoMove = { when: 'overdue', columnId: 1, to: 'Past due', from: ['Rented'] }
const paid: AutoMove = { when: 'number', columnId: 2, op: 'lte', number: 0, to: 'Rented', from: ['Past due'] }
const res = (p: Partial<DeadlineResult>): DeadlineResult => ({ due: '2026-11-18', state: 'overdue', daysUntil: -3, estimated: false, detail: '', ...p })

describe('the cause', () => {
  it('of an overdue deadline is its due date (and step), nothing otherwise', () => {
    expect(causeOf(overdue, { kind: 'deadline', result: res({}) })).toBe('2026-11-18')
    expect(causeOf(overdue, { kind: 'deadline', result: res({ step: 2 }) })).toBe('2026-11-18#2')
    for (const state of ['ok', 'soon', 'due', 'paused', 'done', 'none'] as const) expect(causeOf(overdue, { kind: 'deadline', result: res({ state }) })).toBeNull()
    expect(causeOf(overdue, { kind: 'deadline', result: null })).toBeNull()
    expect(causeOf(overdue, undefined)).toBeNull()
  })

  it('of a step is that step coming due', () => {
    const step: AutoMove = { when: 'step', columnId: 1, step: 1, to: 'Late' }
    expect(causeOf(step, { kind: 'deadline', result: res({ step: 1, state: 'due', daysUntil: 0 }) })).toBe('2026-11-18')
    expect(causeOf(step, { kind: 'deadline', result: res({ step: 1, state: 'soon', daysUntil: 3 }) })).toBeNull()
    expect(causeOf(step, { kind: 'deadline', result: res({ step: 0 }) })).toBeNull()
  })

  it('of a figure is being across the line; blank, NaN and the wrong side are nothing', () => {
    expect(causeOf(paid, { kind: 'number', value: 0 })).toBe('on')
    expect(causeOf(paid, { kind: 'number', value: -5 })).toBe('on')
    expect(causeOf(paid, { kind: 'number', value: 0.01 })).toBeNull()
    expect(causeOf(paid, { kind: 'number', value: null })).toBeNull()
    expect(causeOf(paid, { kind: 'number', value: Number.NaN })).toBeNull()
    expect(numberHolds('eq', 0.1 + 0.2, 0.3)).toBe(true)
    expect(numberHolds('gt', 0, 0)).toBe(false)
    expect(numberHolds('gte', 0, 0)).toBe(true)
  })
})

describe('the ledger rule', () => {
  it('records a new cause whether or not the record moves, and moves only from an allowed stage', () => {
    expect(decideAutoMove(overdue, 'd1', undefined, 'Rented', 0)).toEqual({ ledger: 'd1', move: true })
    expect(decideAutoMove(overdue, 'd1', undefined, 'Vacant', 0)).toEqual({ ledger: 'd1', move: false })
    expect(decideAutoMove(overdue, 'd1', undefined, null, 0)).toEqual({ ledger: 'd1', move: false })
    expect(decideAutoMove({ ...overdue, from: undefined }, 'd1', undefined, null, 0)).toEqual({ ledger: 'd1', move: true })
    expect(decideAutoMove(overdue, 'd1', undefined, 'Past due', 0)).toEqual({ ledger: 'd1', move: false })
    expect(decideAutoMove(overdue, 'd1', undefined, 'Rented', MAX_MOVES_PER_PASS)).toEqual({ ledger: 'd1', move: false })
  })

  it('never acts twice on one cause; clears a figure that is back over the line, keeps a date', () => {
    expect(decideAutoMove(overdue, 'd1', 'd1', 'Rented', 0)).toEqual({ move: false })
    expect(decideAutoMove(overdue, 'd2', 'd1', 'Rented', 0)).toEqual({ ledger: 'd2', move: true })
    expect(decideAutoMove(overdue, null, 'd1', 'Rented', 0)).toEqual({ move: false })
    expect(decideAutoMove(paid, null, 'on', 'Past due', 0)).toEqual({ ledger: null, move: false })
    expect(decideAutoMove(paid, null, undefined, 'Past due', 0)).toEqual({ move: false })
  })
})

describe('one pass', () => {
  function world(stage: string | null, facts: Record<string, AutoMoveFact>) {
    const records = [{ rowId: 7, stage }]
    const ledger: AutoMoveLedger = new Map()
    const applied: string[] = []
    const pass = (moves: AutoMove[]) => runAutoMovePass(records, moves, ledger,
      (_r, m) => facts[m.when === 'number' ? 'n' : 'd'],
      (_r, m) => { applied.push(m.to); return true })
    return { records, ledger, applied, pass, facts }
  }

  it('moves once per cause and does not fight a person who moves it back', () => {
    const w = world('Rented', { d: { kind: 'deadline', result: res({}) } })
    expect(w.pass([overdue]).map(m => m.cause)).toEqual(['2026-11-18'])
    expect(w.records[0]!.stage).toBe('Past due')
    w.records[0]!.stage = 'Rented'
    expect(w.pass([overdue])).toEqual([])
    w.facts.d = { kind: 'deadline', result: res({ due: '2026-12-18' }) }
    expect(w.pass([overdue])).toHaveLength(1)
  })

  it('a figure must go back over the line before it moves a record again', () => {
    const w = world('Past due', { n: { kind: 'number', value: 0 } })
    expect(w.pass([paid])).toHaveLength(1)
    w.records[0]!.stage = 'Past due'
    expect(w.pass([paid])).toEqual([])
    w.facts.n = { kind: 'number', value: 30 }
    expect(w.pass([paid])).toEqual([])
    expect(w.ledger.size).toBe(0)
    w.facts.n = { kind: 'number', value: 0 }
    expect(w.pass([paid])).toHaveLength(1)
  })

  it('settles contradictory facts instead of looping, and moves a record at most three times', () => {
    const w = world('Rented', { d: { kind: 'deadline', result: res({}) }, n: { kind: 'number', value: 0 } })
    expect(w.pass([overdue, paid]).map(m => m.move.to)).toEqual(['Past due', 'Rented'])
    expect(w.pass([overdue, paid])).toEqual([])
    // Moves that keep finding new causes stop at the cap
    let n = 0
    const records = [{ rowId: 1, stage: 'A' as string | null }]
    const moves: AutoMove[] = [{ when: 'overdue', columnId: 1, to: 'B' }, { when: 'overdue', columnId: 2, to: 'A' }]
    const made = runAutoMovePass(records, moves, new Map(), () => ({ kind: 'deadline', result: res({ due: `2026-11-${String(10 + n).padStart(2, '0')}` }) }), () => { n++; return true }, () => {})
    expect(made).toHaveLength(MAX_MOVES_PER_PASS)
  })

  it('a move the board refuses (the stage did not change) is not counted', () => {
    const records = [{ rowId: 1, stage: 'Rented' as string | null }]
    expect(runAutoMovePass(records, [overdue], new Map(), () => ({ kind: 'deadline', result: res({}) }), () => false)).toEqual([])
    expect(records[0]!.stage).toBe('Rented')
  })
})

describe('the settings', () => {
  const stages = ['Vacant', 'Rented', 'Past due']
  const name = () => '"Rent owed"'
  it('refuse moves on the same facts that would send a record back and forth', () => {
    expect(autoMoveProblems([
      { when: 'number', columnId: 2, op: 'gt', number: 0, to: 'Past due' , from: ['Rented'] },
      { when: 'number', columnId: 2, op: 'gte', number: 0, to: 'Rented', from: ['Past due'] },
    ], stages, name)).toEqual(['Two moves watch "Rent owed" and would send a record back and forth between "Past due" and "Rented". Change one so they can\'t both happen.'])
    // Either side of the line: fine
    expect(autoMoveProblems([
      { when: 'number', columnId: 2, op: 'gt', number: 0, to: 'Past due', from: ['Rented'] },
      { when: 'number', columnId: 2, op: 'lte', number: 0, to: 'Rented', from: ['Past due'] },
    ], stages, name)).toEqual([])
    // Same deadline, opposite ways
    expect(autoMoveProblems([overdue, { when: 'overdue', columnId: 1, to: 'Rented' }], stages, name)).toHaveLength(1)
    // Different facts are allowed: a pass settles them
    expect(autoMoveProblems([overdue, paid], stages, name)).toEqual([])
    expect(autoMoveProblems([{ ...overdue, to: 'Gone' }], stages, name)).toEqual(['"Gone" isn\'t one of the stages.'])
    expect(autoMoveProblems([overdue, overdue], stages, name)).toEqual(['The same move to "Past due" is set twice.'])
  })

  it('follow renamed stages and drop moves to removed ones', () => {
    const renamed = new Map([['Late', 'Past due']])
    expect(followStageChoices([overdue, paid], ['Vacant', 'Rented', 'Late'], renamed)).toEqual([{ ...overdue, to: 'Late' }, { ...paid, from: ['Late'] }])
    expect(followStageChoices([overdue, paid], ['Vacant', 'Past due'], new Map())).toEqual([{ when: 'overdue', columnId: 1, to: 'Past due' }])
  })

  it('say why in plain words', () => {
    expect(autoMoveReason(overdue, '2026-11-18', { column: 'Rent due date' })).toBe('Rent due date passed on Nov 18, 2026')
    expect(autoMoveReason(paid, 'on', { column: 'Rent owed', value: '$0.00' })).toBe('Rent owed reached 0 or less (now $0.00)')
    expect(autoMoveReason({ when: 'step', columnId: 1, step: 1, to: 'Late' }, '2026-11-20', { column: 'Notices', step: 'Second notice' })).toBe('Second notice of Notices came due on Nov 20, 2026')
  })
})
