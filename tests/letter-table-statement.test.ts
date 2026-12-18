/**
 * Letter tables, third round: a statement merged from two links by date with
 * one running balance, a balance carried forward that starts from a number of
 * the record, headings of one's own, and "or" / "is one of" in a filter.
 * The arithmetic is checked line by line: a part payment, an overpayment, a
 * refund, entries on the same day, a blank amount, an empty period with a
 * balance carried forward, trashed and archived records, and a column or link
 * deleted later.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { resolvePlaceholders, placeholderScope, tableProblems } from '../src/main/placeholders'
import { LetterTableLoader } from '../src/main/letter-table'
import { parseTableBlock, writeTableBlock, type TableScope } from '../src/shared/letterTable'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
let pos = 0
const grid = (name: string) => ins("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", name)
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const row = (gridId: number, name = '') => ins("INSERT INTO rows (grid_id, position, display_name, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), datetime('now'))", gridId, pos++, name)
const set = (rowId: number, colId: number, value: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, value)
const linkRows = (type: number, from: number, to: number) => ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', type, from, to)

const TODAY = new Date(2026, 2, 20, 12) // Mar 20, 2026
let members: number, member: number, other: number
const C: Record<string, number> = {}
const P: Record<string, number> = {}
const M: Record<string, number> = {}
let chargeLink: number, paymentLink: number
const R: Record<string, number> = {}

beforeEach(() => {
  t = createTestDb(); pos = 0
  members = grid('Members')
  const charges = grid('Charges'), payments = grid('Payments'), units = grid('Units')
  M.Name = col(members, 'Name', 'text')
  M.Opening = col(members, 'Opening balance', 'currency')
  M.From = col(members, 'Statement from', 'date'); M.To = col(members, 'Statement to', 'date')
  C.Date = col(charges, 'Date', 'date'); C.Item = col(charges, 'Item', 'text'); C.Amount = col(charges, 'Amount', 'currency')
  C.Status = col(charges, 'Status', 'dropdown', { options: ['Open', 'Part paid', 'Paid', 'Void'] })
  C.Address = col(charges, 'Address', 'text')
  P.Date = col(payments, 'Paid on', 'date'); P.Method = col(payments, 'Method', 'text'); P.Amount = col(payments, 'Amount', 'currency')
  const unitName = col(units, 'Unit', 'text'), unitAddress = col(units, 'Address', 'text')
  chargeLink = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Member', 'Charges', 'many_to_one')", charges, members)
  paymentLink = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Member', 'Payments', 'many_to_one')", payments, members)
  const unitLink = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Unit', 'Charges for unit', 'many_to_one')", charges, units)
  col(charges, 'Unit', 'link', { link_type_id: unitLink, direction: 'forward' })
  const unit = row(units, 'A1'); set(unit, unitName, 'A1'); set(unit, unitAddress, '5 Dock Rd')
  member = row(members, 'Avery'); other = row(members, 'Blake')
  set(member, M.Opening!, '15')
  const charge = (key: string, on: string, item: string, amount: string, status = 'Open', owner = member) => {
    const id = row(charges); R[key] = id
    set(id, C.Date!, on); set(id, C.Item!, item); if (amount) set(id, C.Amount!, amount); set(id, C.Status!, status); set(id, C.Address!, 'Office')
    linkRows(chargeLink, id, owner); linkRows(unitLink, id, unit)
  }
  const payment = (key: string, on: string, method: string, amount: string, owner = member) => {
    const id = row(payments); R[key] = id
    set(id, P.Date!, on); set(id, P.Method!, method); if (amount) set(id, P.Amount!, amount)
    linkRows(paymentLink, id, owner)
  }
  // Before March: 50 charged, 20 paid (30 carried), plus the opening 15
  charge('feb', '2026-02-01', 'February dues', '50', 'Part paid')
  payment('febPaid', '2026-02-03', 'Cash', '20')
  // March: dues 100, a part payment of 40, an overpayment of 80 (owes -20), a refund of the 20, then a fee and a payment the same day
  charge('mar', '2026-03-02', 'March dues', '100')
  payment('part', '2026-03-05', 'Check', '40')
  payment('over', '2026-03-10', 'Card', '80')
  payment('refund', '2026-03-12', 'Refund', '-20')
  payment('sameDay', '2026-03-15', 'Card', '10')
  charge('fee', '2026-03-15', 'Late fee', '10', 'Void')
  payment('blank', '2026-03-16', 'Promise', '')
  // Someone else's, never shown
  charge('theirs', '2026-03-03', 'Not mine', '999', 'Open', other)
})
afterEach(() => cleanupTestDb(t))

const fill = (content: string) => resolvePlaceholders(content, member, members, TODAY)
const table = (content: string) => {
  const r = fill(content)
  expect(r.problems ?? []).toEqual([])
  return r.tables![0]!
}

const STATEMENT = '{{table: from Charges, date Date, about Item, adds Amount | from Payments, date Paid on, about Method, takes off Amount | period this month | running total as Balance | carried forward from Opening balance}}'

describe('statements as of today', () => {
  it('keeps dated history through today, with an optional opening number and no future or undated entries', () => {
    set(R.feb!, C.Date!, '2011-01-10')
    set(R.mar!, C.Date!, '2026-03-20')
    set(R.fee!, C.Date!, '2026-03-21')
    const history = '{{table: Charges | show Date, Amount | period Date through today | sort Date oldest first | total Amount | running total Amount}}'
    const monthly = history.replace('through today', 'month to date')
    const balances = (key: string) => table(key).body.map(r => r.at(-1))
    expect(balances(history)).toEqual(['$50.00', '$150.00'])
    expect(balances(history.replace('}}', ' | carried forward from Opening balance}}'))).toEqual(['$15.00', '$65.00', '$165.00'])
    expect(balances(monthly)).toEqual(['$100.00'])
    expect(balances(monthly.replace('}}', ' | carried forward}}'))).toEqual(['$50.00', '$150.00'])
    expect(table(monthly).totals).toEqual(['Total', '$100.00', ''])
    expect(balances(monthly.replace('month to date', 'this month'))).toEqual(['$100.00', '$110.00'])
    set(R.fee!, C.Date!, '')
    expect(balances(history)).toEqual(['$50.00', '$150.00'])
    expect(balances(monthly)).toEqual(['$100.00'])
  })

  it('uses each link’s date in a merged statement and carries only the lines before the first of the month', () => {
    set(R.mar!, C.Date!, '2026-03-01')
    set(R.fee!, C.Date!, '2026-03-21')
    set(R.part!, P.Date!, '2026-03-20')
    set(R.over!, P.Date!, '')
    const balances = (period: string) => table(STATEMENT.replace('this month', period)).body.map(r => r.at(-1))
    // $15 opening, $50 less $20 in February. In March a refund adds $20.
    const march = ['$145.00', '$165.00', '$155.00', '$155.00', '$115.00']
    expect(balances('month to date')).toEqual(['$45.00', ...march])
    expect(balances('through today')).toEqual(['$15.00', '$65.00', '$45.00', ...march])
  })
})

describe('a statement from two links, merged by date', () => {
  it('adds charges and takes off payments in one running balance, carried forward from both and the opening number', () => {
    const tb = table(STATEMENT)
    // Same column names on both sides ("Amount"): the links name the amount columns
    expect(tb.head).toEqual(['Date', 'Details', 'Charges', 'Payments', 'Balance'])
    expect(tb.align).toEqual(['left', 'left', 'right', 'right', 'right'])
    // 15 opening + 50 - 20 before March
    expect(tb.body[0]).toEqual(['Balance carried forward', '', '', '', '$45.00'])
    expect(tb.body.slice(1).map(r => [r[1], r[2], r[3], r[4]])).toEqual([
      ['March dues', '$100.00', '', '$145.00'],
      ['Check', '', '$40.00', '$105.00'],          // a part payment
      ['Card', '', '$80.00', '$25.00'],
      ['Refund', '', '-$20.00', '$45.00'],         // a refund given back adds again
      // The same day: in the order the links are written, charges first
      ['Late fee', '$10.00', '', '$55.00'],
      ['Card', '', '$10.00', '$45.00'],
      ['Promise', '', '', '$45.00'],               // a blank amount counts as nothing
    ])
    expect(tb.body.every(r => !r.includes('Not mine'))).toBe(true)
  })

  it('goes below zero on an overpayment', () => {
    t.db.prepare("UPDATE cells SET value = '200' WHERE row_id = ? AND column_id = ?").run(R.over!, P.Amount!)
    const tb = table(STATEMENT)
    expect(tb.body.find(r => r[1] === 'Card')![4]).toBe('-$95.00')
  })

  it('opens with the balance carried forward when nothing falls in the period', () => {
    const tb = table(STATEMENT.replace('period this month', 'period last 1 days'))
    expect(tb.empty).toBe(false)
    // Everything up to yesterday: 15 + 50 - 20 + 100 - 40 - 80 + 20 + 10 - 10
    expect(tb.body).toEqual([['Balance carried forward', '', '', '', '$45.00']])
  })

  it('without a period, starts from the opening number alone', () => {
    const tb = table(STATEMENT.replace(' | period this month', ''))
    expect(tb.body[0]).toEqual(['Balance carried forward', '', '', '', '$15.00'])
    expect(tb.body.at(-1)![4]).toBe('$45.00')
    // A blank opening number starts at nothing
    t.db.prepare('DELETE FROM cells WHERE row_id = ? AND column_id = ?').run(member, M.Opening!)
    expect(table(STATEMENT.replace(' | period this month', '')).body[0]![4]).toBe('$0.00')
  })

  it('leaves trashed records out everywhere, and counts archived ones', () => {
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(R.mar!)
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id IN (?, ?)").run(R.febPaid!, R.part!)
    const tb = table(STATEMENT)
    // Archived February payment still counts before the period; the archived part payment is still listed
    expect(tb.body[0]![4]).toBe('$45.00')
    expect(tb.body.map(r => r[1])).not.toContain('March dues')
    expect(tb.body.map(r => r[1])).toContain('Check')
    expect(tb.body.at(-1)![4]).toBe('-$55.00')
  })

  it('newest first, a total row, headings of one\'s own and a filter per link', () => {
    const tb = table('{{table: from Charges, date Date, about Item, adds Amount, only Status is not Void | from Payments, date Paid on, takes off Amount | headings When, What, Charged, Paid | period this month | sort newest first | total | if none Nothing.}}')
    expect(tb.head).toEqual(['When', 'What', 'Charged', 'Paid'])
    expect(tb.body[0]![1]).toBe('')                  // the blank-amount payment, the newest
    expect(tb.body.map(r => r[1])).not.toContain('Late fee')
    // Payments as entered: 40 + 80 - 20 + 10
    expect(tb.totals).toEqual(['Total', '', '$100.00', '$110.00'])
  })

  it('the batch reads each link once for every record', () => {
    const loader = new LetterTableLoader(members, [member, other], '2026-03-20')
    for (const id of [member, other]) resolvePlaceholders(STATEMENT, id, members, TODAY, { tables: loader })
    const more = new LetterTableLoader(members, [member, other, member, other], '2026-03-20')
    for (const id of [member, other, member, other]) resolvePlaceholders(STATEMENT, id, members, TODAY, { tables: more })
    expect(more.queries).toBe(loader.queries)
  })

  it('says what is wrong in the preview instead of printing a number when a column or link is deleted', () => {
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(P.Date!)
    const gone = fill(STATEMENT)
    expect(gone.tables ?? []).toEqual([])
    expect(gone.problems![0]!.message).toMatch(/no column called “Paid on” in Payments/)
    t.db.prepare('DELETE FROM link_types WHERE id = ?').run(paymentLink)
    expect(fill(STATEMENT).problems![0]!.message).toMatch(/no link called “Payments”/)
    void chargeLink
  })
})

describe('reading a merged table', () => {
  const scope: TableScope = {
    links: [
      { label: 'Charges', listName: 'Charges', columns: [{ name: 'Date', kind: 'date' }, { name: 'Item', kind: 'text' }, { name: 'Amount', kind: 'money' }, { name: 'Status', kind: 'choice' }] },
      { label: 'Payments', listName: 'Payments', columns: [{ name: 'Paid on', kind: 'date' }, { name: 'Method', kind: 'text' }, { name: 'Amount', kind: 'money' }, { name: 'Bounced', kind: 'yesno' }] },
    ],
    own: [{ name: 'Opening balance', kind: 'money' }, { name: 'Start', kind: 'date' }, { name: 'End', kind: 'date' }, { name: 'Notes', kind: 'text' }],
  }
  const read = (body: string) => parseTableBlock(`table: ${body}`, scope)
  const problem = (body: string) => { const r = read(body); return r.ok ? null : r.message }

  it('round-trips both date cutoffs and requires a start or an opening number to carry forward', () => {
    for (const [start, running] of [
      ['Charges | show Date, Amount | period Date', 'running total Amount'],
      ['from Charges, date Date, adds Amount | from Payments, date Paid on, takes off Amount | period', 'running total'],
    ]) {
      for (const period of ['through today', 'month to date']) {
        const body = `${start} ${period} | ${running} | carried forward`
        const valid = period === 'through today' ? body + ' from Opening balance' : body
        const parsed = read(valid)
        expect(parsed.ok && writeTableBlock(parsed.block)).toBe(`{{table: ${valid}}}`)
        if (period === 'through today') expect(problem(body)).toMatch(/start date/)
      }
    }
  })

  it('round-trips every part', () => {
    const body = 'from Charges, date Date, about Item, adds Amount, only Status is one of Open, Part paid | from Payments, date Paid on, takes off Amount, only Bounced is not ticked | headings Date, For, Charged, Paid | period from Start to End | sort newest first | total | running total as Balance | carried forward from Opening balance as Brought forward | then Opening balance as Opened with | if none Nothing yet.'
    const r = read(body)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.block.link).toBe('Charges')
      expect(r.block.sources!.map(s => [s.link, s.takesOff])).toEqual([['Charges', false], ['Payments', true]])
      expect(writeTableBlock(r.block)).toBe(`{{table: ${body}}}`)
    }
  })

  it('says what is wrong with a malformed block', () => {
    expect(problem('from Charges, date Date')).toMatch(/which amount/)
    expect(problem('from Charges, adds Amount')).toMatch(/which date/)
    expect(problem('from Charges, date Item, adds Amount')).toMatch(/isn't a date/)
    expect(problem('from Charges, date Date, adds Item')).toMatch(/isn't a number/)
    expect(problem('from Charges, date Date, adds Amount, takes off Amount')).toMatch(/one amount/)
    expect(problem('from Charges, date Date, minus Amount')).toMatch(/doesn't know “minus Amount”/)
    expect(problem('from Charges date Date adds Amount')).toMatch(/no link called|comma/)
    expect(problem('from Charges, date Date, adds Amount | from Refunds, date Date, adds Amount')).toMatch(/no link called “Refunds”/)
    expect(problem('from Charges, date Date, adds Amount | show Date')).toMatch(/each “from” says what it shows/)
    expect(problem('from Charges, date Date, adds Amount | total Amount')).toMatch(/write just “total”/)
    expect(problem('from Charges, date Date, adds Amount | sort Date oldest first')).toMatch(/sort oldest first/)
    expect(problem('from Charges, date Date, adds Amount | running total Amount')).toMatch(/running total as Balance/)
    expect(problem('from Charges, date Date, adds Amount | headings A, B, C')).toMatch(/2 columns before its running total \(Date, Amount\)/)
    expect(problem('from Charges, date Date, adds Amount | carried forward')).toMatch(/needs a running total and a period/)
    expect(problem('from Charges, date Date, adds Amount | running total | carried forward')).toMatch(/needs a running total and a period/)
    expect(problem('from Charges, date Date, adds Amount | running total | carried forward from Notes')).toMatch(/isn't a number/)
    expect(problem('from Charges, date Date, adds Amount | running total | carried forward from Opening balance')).toBeNull()
    expect(problem(`from Charges, date Date, adds Amount${' | from Payments, date Paid on, takes off Amount'.repeat(3)}`)).toMatch(/at most 3 links/)
  })

  it('a starter-file check with the same reading refuses the same mistakes (placeholders know it too)', () => {
    expect(tableProblems('{{table: from Charges, date Date}}', placeholderScope(members))[0]!.message).toMatch(/which amount/)
    expect(tableProblems(STATEMENT, placeholderScope(members))).toEqual([])
  })
})

describe('a column\'s own heading, a balance from the record, and "or" in a filter (one link)', () => {
  it('takes a heading for any shown column; one link away reads as its own name unless another column does', () => {
    const tb = table('{{table: Charges | show Date as Day, Unit.Address, Amount as Charged | sort Date oldest first}}')
    expect(tb.head).toEqual(['Day', 'Address', 'Charged'])
    expect(table('{{table: Charges | show Address, Unit.Address}}').head).toEqual(['Address', 'Unit: Address'])
    // Written the way the heading used to read, too
    expect(table('{{table: Charges | show Item, Unit: Address as Where}}').head).toEqual(['Item', 'Where'])
    expect(fill('{{table: Charges | show Date as, Amount}}').problems![0]!.message).toMatch(/Write the heading after “Date as”/)
  })

  it('carries forward from a number of the record, with or without a period', () => {
    const own = table('{{table: Charges | show Date, Item, Amount | sort Date oldest first | running total Amount as Balance | carried forward from Opening balance as Opening balance}}')
    expect(own.body[0]).toEqual(['Opening balance', '', '', '$15.00'])
    expect(own.body.at(-1)![3]).toBe('$175.00')
    const both = table('{{table: Charges | show Date, Amount | period Date this month | sort Date oldest first | running total Amount | carried forward from Opening balance}}')
    expect(both.body[0]![2]).toBe('$65.00')
  })

  it('keeps archived records in a balance and out of a plain list', () => {
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(R.feb!)
    expect(table('{{table: Charges | show Item | sort Date oldest first}}').body.map(r => r[0])).not.toContain('February dues')
    expect(table('{{table: Charges | show Date, Amount | period Date this month | running total Amount | carried forward}}').body[0]![2]).toBe('$50.00')
  })

  it('reads "or" and "is one of", and still reads a value holding "or" as one value', () => {
    const items = (only: string) => table(`{{table: Charges | show Item | only ${only} | sort Date oldest first}}`).body.map(r => r[0])
    expect(items('Status is Void or Status is Part paid')).toEqual(['February dues', 'Late fee'])
    expect(items('Status is one of Void, Part paid')).toEqual(['February dues', 'Late fee'])
    expect(items('Status is not one of Void, Part paid')).toEqual(['March dues'])
    expect(fill('{{table: Charges | show Item | only Status is Open or Amount is more than 60 and Item is not March dues}}').problems![0]!.message).toMatch(/can't tell how/)
    // A value with "or" in it that doesn't make a second condition stays one value
    t.db.prepare("UPDATE columns SET config = ? WHERE id = ?").run(JSON.stringify({ options: ['Open', 'Paid or closed'] }), C.Status!)
    t.db.prepare("UPDATE cells SET value = 'Paid or closed' WHERE row_id = ? AND column_id = ?").run(R.mar!, C.Status!)
    expect(items('Status is Paid or closed')).toEqual(['March dues'])
    const parsed = parseTableBlock('table: Charges | show Item | only Status is Void or Status is one of Paid, Open and Amount is at least 10', {
      links: [{ label: 'Charges', listName: 'Charges', columns: [{ name: 'Item', kind: 'text' }, { name: 'Status', kind: 'choice' }, { name: 'Amount', kind: 'money' }] }], own: [],
    })
    expect(parsed.ok).toBe(false)
    const round = parseTableBlock('table: Charges | show Item as Line | only Status is Void or Status is one of Paid, Open | only Amount is at least 10', {
      links: [{ label: 'Charges', listName: 'Charges', columns: [{ name: 'Item', kind: 'text' }, { name: 'Status', kind: 'choice' }, { name: 'Amount', kind: 'money' }] }], own: [],
    })
    expect(round.ok && writeTableBlock(round.block)).toBe('{{table: Charges | show Item as Line | only Status is Void or Status is one of Paid, Open | only Amount is at least 10}}')
  })
})
