/** Tables of linked records in letters: reading the placeholder, filling it in, the PDF, and a batch. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { resolvePlaceholders, placeholderScope, unknownPlaceholders, tableProblems } from '../src/main/placeholders'
import { LetterTableLoader } from '../src/main/letter-table'
import { letterTemplateFits } from '../src/main/letter-fit'
import { buildBatchPdf } from '../src/main/export-documents'
import { exportLetterPdf } from '../src/main/export-pdf'
import { drawLetter } from '../src/main/letter-pdf'
import { jsPDF } from '../src/main/export-shared'
import { parseTableBlock, writeTableBlock, type TableBlock } from '../src/shared/letterTable'

const today = new Date(2026, 2, 20) // March 20, 2026
let members: { gridId: number; rowIds: number[]; columnIds: number[] }
let charges: { gridId: number; rowIds: number[]; columnIds: number[] }
let linkType: number
const C: Record<string, number> = {}
const M: Record<string, number> = {}

const set = (rowId: number, columnId: number, value: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnId, value)
const col = (id: number, name: string, type: string, config = '{}') => t.db.prepare('UPDATE columns SET name = ?, column_type = ?, config = ? WHERE id = ?').run(name, type, config, id)
const link = (charge: number, member: number) => t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(linkType, charge, member)

/** Six charges for the first member, one for the second */
const ROWS: Array<[string, string, string, string, string]> = [
  // item, date, amount, paid, kind
  ['Locker', '2026-03-02', '25', 'false', 'Fee'],
  ['Guest pass, "deluxe"', '2026-03-15', '12.5', 'true', 'Extra'],
  ['Refund', '2026-03-10', '-5', 'false', 'Credit'],
  ['Dues', '2026-02-01', '100', 'false', 'Fee'],
  ['Clinic', '2026-03-18', '40', 'false', 'Extra'],
  ['Old fee', '2025-03-01', '10', 'false', 'Fee'],
]

beforeEach(() => {
  t = createTestDb()
  members = seedGrid(t.db, { name: 'Members', rowCount: 3, columnCount: 4 })
  charges = seedGrid(t.db, { name: 'Charges', rowCount: ROWS.length + 1, columnCount: 6 })
  ;['Name', 'Amount owed', 'Period start', 'Period end'].forEach((n, i) => { M[n] = members.columnIds[i]! })
  col(M.Name!, 'Name', 'text'); col(M['Amount owed']!, 'Amount owed', 'currency'); col(M['Period start']!, 'Period start', 'date'); col(M['Period end']!, 'Period end', 'date')
  ;['Item', 'Date', 'Amount', 'Paid', 'Kind', 'Line total'].forEach((n, i) => { C[n] = charges.columnIds[i]! })
  col(C.Item!, 'Item', 'text'); col(C.Date!, 'Date', 'date'); col(C.Amount!, 'Amount', 'currency'); col(C.Paid!, 'Paid', 'checkbox')
  col(C.Kind!, 'Kind', 'dropdown', JSON.stringify({ options: ['Fee', 'Extra', 'Credit'] }))
  col(C['Line total']!, 'Line total', 'formula', JSON.stringify({ formula: { expr: `[#${C.Amount}] * 2`, result: 'currency', decimals: 2 } }))
  members.rowIds.forEach((id, i) => t.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run(['Avery', 'Blake', 'Casey'][i], id))
  set(members.rowIds[0]!, M['Amount owed']!, '172.5')
  set(members.rowIds[0]!, M['Period start']!, '2026-03-05')
  set(members.rowIds[0]!, M['Period end']!, '2026-03-16')
  linkType = Number(t.db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Member', 'Charges', 'many_to_one')").run(charges.gridId, members.gridId).lastInsertRowid)
  ROWS.forEach(([item, date, amount, paid, kind], i) => {
    const r = charges.rowIds[i]!
    set(r, C.Item!, item); set(r, C.Date!, date); set(r, C.Amount!, amount); set(r, C.Paid!, paid); set(r, C.Kind!, kind)
    link(r, members.rowIds[0]!)
  })
  const other = charges.rowIds[ROWS.length]!
  set(other, C.Item!, 'Not mine'); set(other, C.Date!, '2026-03-03'); set(other, C.Amount!, '999')
  link(other, members.rowIds[1]!)
})
afterEach(() => cleanupTestDb(t))

const fill = (content: string, row = 0) => resolvePlaceholders(content, members.rowIds[row]!, members.gridId, today)
const rows = (content: string) => fill(content).tables?.[0]?.body.map(r => r[0])

describe('reading and writing the placeholder', () => {
  const scope = {
    links: [{ label: 'Charges', listName: 'Charges', columns: [
      { name: 'Date', kind: 'date' as const }, { name: 'Item', kind: 'text' as const }, { name: 'Item code', kind: 'text' as const },
      { name: 'Amount', kind: 'money' as const }, { name: 'Paid', kind: 'yesno' as const }, { name: 'Kind', kind: 'choice' as const },
    ] }],
    own: [{ name: 'Amount owed', kind: 'money' as const }, { name: 'Start', kind: 'date' as const }, { name: 'End', kind: 'date' as const }],
  }
  it('round-trips every part, matching the longest column name', () => {
    const block: TableBlock = {
      link: 'Charges', show: ['Date', 'Item code', 'Item', 'Amount'],
      only: [{ column: 'Kind', op: 'is', value: 'Board and care' }, { column: 'Amount', op: 'more', value: '0' }],
      period: { column: 'Date', when: 'between', from: 'Start', to: 'End' }, sort: { column: 'Date', newest: true },
      totals: ['Amount'], running: { column: 'Amount', minus: null, label: 'Balance' }, then: [{ column: 'Amount owed', label: 'Amount due' }], empty: 'No charges.',
    }
    const text = writeTableBlock(block)
    expect(text).toBe('{{table: Charges | show Date, Item code, Item, Amount | only Kind is Board and care and Amount is more than 0 | period Date from Start to End | sort Date newest first | total Amount | running total Amount as Balance | then Amount owed as Amount due | if none No charges.}}')
    const back = parseTableBlock(text.slice(2, -2), scope)
    expect(back).toEqual({ ok: true, block })
  })

  it('says what is wrong in plain words, never throws', () => {
    const msg = (s: string) => { const r = parseTableBlock(s, scope, '“Members”'); return r.ok ? 'ok' : r.message }
    expect(msg('table: Bills | show Date')).toBe('There\'s no link called “Bills” on “Members”.')
    expect(msg('table: Charges | show Date, Colour')).toMatch(/no column called “Colour” in Charges/)
    expect(msg('table: Charges | total Amount')).toMatch(/Say which columns/)
    expect(msg('table: Charges | show Date | total Item')).toMatch(/“Item” isn't a number/)
    expect(msg('table: Charges | show Date | only Paid is yes')).toMatch(/checkbox/)
    expect(msg('table: Charges | show Date | only Amount is more than lots')).toMatch(/“lots” isn't a number/)
    expect(msg('table: Charges | show Date | period Item this month')).toMatch(/isn't a date/)
    expect(msg('table: Charges | show Date | period Date next week')).toMatch(/can't read the period/)
    expect(msg('table: Charges | show Date | colour red')).toMatch(/doesn't know “colour red”/)
    expect(msg('table:')).toMatch(/Start the table/)
  })
})

describe('filling in a table', () => {
  it('lists the linked records in list order, leaving out other records\' and trashed or archived ones', () => {
    t.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(charges.rowIds[0])
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(charges.rowIds[1])
    expect(rows('{{table: Charges | show Item, Amount}}')).toEqual(['Refund', 'Dues', 'Clinic', 'Old fee'])
  })

  it('filters by choice, checkbox and number, then sorts by date', () => {
    expect(rows('{{table: Charges | show Item | only Kind is extra}}')).toEqual(['Guest pass, "deluxe"', 'Clinic'])
    expect(rows('{{table: Charges | show Item | only Paid is not ticked and Amount is more than 0 | sort Date newest first}}')).toEqual(['Clinic', 'Locker', 'Dues', 'Old fee'])
    expect(rows('{{table: Charges | show Item | only Kind is not Fee | sort Date oldest first}}')).toEqual(['Refund', 'Guest pass, "deluxe"', 'Clinic'])
  })

  it('keeps a period: this month, last month, the year, the last N days, between the record\'s own dates', () => {
    expect(rows('{{table: Charges | show Item | period Date this month | sort Date oldest first}}')).toEqual(['Locker', 'Refund', 'Guest pass, "deluxe"', 'Clinic'])
    expect(rows('{{table: Charges | show Item | period Date last month}}')).toEqual(['Dues'])
    expect(rows('{{table: Charges | show Item | period Date last 10 days | sort Date oldest first}}')).toEqual(['Guest pass, "deluxe"', 'Clinic'])
    expect(rows('{{table: Charges | show Item | period Date from Period start to Period end | sort Date oldest first}}')).toEqual(['Refund', 'Guest pass, "deluxe"'])
    expect(rows('{{table: Charges | show Item | period Date this year}}')).toHaveLength(5)
    // The organization's year starting in July: July 2025 to June 2026
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('year_start', '7')").run()
    expect(rows('{{table: Charges | show Item | period Date this year}}')).toHaveLength(5)
    // Starting in March: March 2026 to February 2027, so February's dues are last year's
    t.db.prepare("UPDATE settings SET value = '3' WHERE key = 'year_start'").run()
    expect(rows('{{table: Charges | show Item | period Date this year}}')).toHaveLength(4)
  })

  it('totals money with negatives, adds a running total and lines from the record, in the date format chosen', () => {
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('date_format', 'eu')").run()
    const r = fill('Dear {{name}},\n{{table: Charges | show Date, Item, Amount, Line total | period Date this month | sort Date oldest first | total Amount, Line total | running total Amount as Balance | then Amount owed as Amount due}}\nThanks')
    const tb = r.tables![0]!
    expect(tb.head).toEqual(['Date', 'Item', 'Amount', 'Line total', 'Balance'])
    expect(tb.body).toEqual([
      ['02/03/2026', 'Locker', '$25.00', '$50.00', '$25.00'],
      ['10/03/2026', 'Refund', '-$5.00', '-$10.00', '$20.00'],
      ['15/03/2026', 'Guest pass, "deluxe"', '$12.50', '$25.00', '$32.50'],
      ['18/03/2026', 'Clinic', '$40.00', '$80.00', '$72.50'],
    ])
    expect(tb.totals).toEqual(['Total', '', '$72.50', '$145.00', ''])
    expect(tb.lines).toEqual([{ label: 'Amount due', value: '$172.50' }])
    expect(tb.align).toEqual(['left', 'left', 'right', 'right', 'right'])
    // Aligned for a fixed-width font, on lines of its own
    const text = r.text.split('\n')
    expect(text[0]).toBe('Dear Avery,')
    expect(text[1]).toBe('Date        Item                  Amount  Line total  Balance')
    expect(text[3]).toBe('02/03/2026  Locker                $25.00      $50.00   $25.00')
    expect(text.at(-2)).toBe('                     Amount due  $172.50'.padStart(text[1]!.length))
    expect(text.at(-1)).toBe('Thanks')
    expect(r.unknown).toEqual([])
  })

  it('says the "if none" sentence instead of an empty table, and still gives the lines under it', () => {
    const r = fill('{{table: Charges | show Item | only Kind is Nothing | then Amount owed | if none No charges this month.}}')
    expect(r.text).toBe('No charges this month.\nAmount owed: $172.50')
    expect(r.tables![0]!.empty).toBe(true)
    expect(fill('{{table: Charges | show Item}}', 2).text).toMatch(/^No .+ to list\.$/)
  })

  it('reports a broken one as unknown with the reason, and a column removed later the same way', () => {
    const r = fill('{{table: Charges | show Colour}} and {{table: Bills | show Date}}')
    expect(r.unknown).toEqual(['{{table: Charges | show Colour}}', '{{table: Bills | show Date}}'])
    expect(r.problems?.map(p => p.message)).toEqual([expect.stringMatching(/no column called “Colour”/), expect.stringMatching(/no link called “Bills”/)])
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(C.Kind)
    expect(fill('{{table: Charges | show Item | only Kind is Fee}}').unknown).toHaveLength(1)
    expect(tableProblems('{{table: Charges | show Item | only Kind is Fee}}', placeholderScope(members.gridId))).toHaveLength(1)
  })

  it('a long table fits the placeholder pattern; a record\'s text holding braces is not filled in again', () => {
    set(charges.rowIds[0]!, C.Item!, '{{name}}')
    const long = `{{table: Charges | show Item | if none ${'x'.repeat(400)}}}`
    expect(fill(long).unknown).toEqual([])
    expect(rows('{{table: Charges | show Item}}')![0]).toBe('{{name}}')
  })
})

describe('which list a letter is written for', () => {
  it('a table fits the list with that link, and letters follow links from the other side', () => {
    const content = '{{name}}: {{table: Charges | show Item, Amount | total Amount}}'
    expect(unknownPlaceholders(content, placeholderScope(members.gridId))).toEqual([])
    expect(unknownPlaceholders(content, placeholderScope(charges.gridId))).toHaveLength(1)
    t.db.prepare("INSERT INTO letter_templates (name, content) VALUES ('Statement', ?)").run(content)
    const fit = letterTemplateFits(charges.gridId, charges.rowIds[0]!)
    expect(fit[0]).toMatchObject({ fit: 'linked', list_id: members.gridId })
    expect(letterTemplateFits(members.gridId, null)[0]!.fit).toBe('here')
  })
})

describe('PDF', () => {
  /** jsPDF's text runs: "x y Td (text) Tj", y counted from the bottom of the page */
  const runs = (pdf: string) => [...pdf.matchAll(/([\d.]+) ([\d.]+) Td\s*\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]), text: m[3]! }))

  it('keeps a digit appended to the last value with the value in the PDF', async () => {
    const r = fill('{{table: Charges | show Item, Amount}}', 1)
    const path = join(tmpdir(), `letter-edit-${process.pid}.pdf`)
    expect(r.text).toMatch(/\$999\.00$/)
    await exportLetterPdf(r.text + '1', path, r.tables)
    const all = runs(readFileSync(path, 'latin1'))
    expect(all.some(run => run.text.endsWith('$999.001'))).toBe(true)
    expect(all.some(run => run.text === '$999.00' || run.text === '1')).toBe(false)
  })

  it.each([20, 25.4])('keeps dates and amounts together in a nine-column statement with %s mm letter margins', margin => {
    const doc = new jsPDF({ unit: 'mm', format: 'letter' })
    const head = ['Date', 'Location', 'Reason', 'Notes', 'Charge', 'Tax', 'Amount due', 'Payment', 'Balance']
    const amounts = ['$5,500.50', '$225.10', '$5,725.60', '$1,300.30', '$4,425.30']
    const date = '11/25/2026'
    const row = [date, 'South Building Annex', 'Workshop orientation', 'dispatched at 11:30 in the afternoon', ...amounts]
    const text = head.join('  ') + '\n' + row.join('  ')
    drawLetter(doc, text, [{
      text, head, body: [row], align: head.map((_, i) => i < 4 ? 'left' : 'right'),
      empty: false, lines: [], totals: null,
    }], margin, { margin, fontSize: 12, lineH: 6 })
    const all = runs(doc.output())
    const positions = [date, ...amounts].map(value => all.find(run => run.text === value)?.y)
    expect(positions[0]).toBeGreaterThan(0)
    expect(positions).toEqual(Array(6).fill(positions[0]))
  })

  it('draws a real table that breaks across pages with its header repeated, money right-aligned', async () => {
    const many = Array.from({ length: 70 }, (_, i) => i)
    const ids = many.map(i => {
      const r = Number(t.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))").run(charges.gridId, 100 + i).lastInsertRowid)
      set(r, C.Item!, `Extra ${i}`); set(r, C.Date!, '2026-03-04'); set(r, C.Amount!, i % 2 ? '7' : '1234.5')
      link(r, members.rowIds[2]!)
      return r
    })
    expect(ids).toHaveLength(70)
    const r = resolvePlaceholders('Statement\n{{table: Charges | show Item, Amount | total Amount}}\nEND-OF-LETTER', members.rowIds[2]!, members.gridId, today)
    const path = join(tmpdir(), `letter-table-${process.pid}.pdf`)
    await exportLetterPdf(r.text, path, r.tables)
    const pdf = readFileSync(path, 'latin1')
    const pages = pdf.split('/Type /Page\n').length - 1
    expect(pages).toBeGreaterThanOrEqual(2)
    const all = runs(pdf)
    // The header is drawn on each page the table is on
    expect(all.filter(x => x.text === 'Amount').length).toBeGreaterThanOrEqual(2)
    // Right-aligned: a short amount starts further right than a long one, and both end at the same place
    const long = all.find(x => x.text === '$1,234.50')!, short = all.find(x => x.text === '$7.00')!
    expect(short.x).toBeGreaterThan(long.x)
    for (const heading of all.filter(x => x.text === 'Amount')) {
      expect(Math.abs(heading.x - long.x)).toBeLessThan(14)
    }
    expect(all.some(x => x.text === 'Total')).toBe(true)
    expect(all.some(x => x.text === 'END-OF-LETTER')).toBe(true)
    // Text that was edited away from the table's form prints as text
    await exportLetterPdf(r.text.replace('Extra 1 ', 'Changed '), path, r.tables)
    expect(runs(readFileSync(path, 'latin1')).filter(x => x.text === 'Amount')).toHaveLength(0)
  })
})

describe('a column one link away, and a balance carried forward', () => {
  /** Charges link to one Site each (a site's address); Visits are many per charge, so not offered */
  let sites: { gridId: number; rowIds: number[]; columnIds: number[] }, siteLink: number, siteCol: number
  beforeEach(() => {
    sites = seedGrid(t.db, { name: 'Sites', rowCount: 2, columnCount: 2 })
    col(sites.columnIds[0]!, 'Site', 'text'); col(sites.columnIds[1]!, 'Address', 'address')
    set(sites.rowIds[0]!, sites.columnIds[0]!, 'North'); set(sites.rowIds[0]!, sites.columnIds[1]!, '1 Hill Rd')
    set(sites.rowIds[1]!, sites.columnIds[0]!, 'South'); set(sites.rowIds[1]!, sites.columnIds[1]!, '9 Low St')
    siteLink = Number(t.db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Site', 'Charges at site', 'many_to_one')").run(charges.gridId, sites.gridId).lastInsertRowid)
    siteCol = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Site', 'link', 50, ?)").run(charges.gridId, JSON.stringify({ link_type_id: siteLink, direction: 'forward' })).lastInsertRowid)
    void siteCol
    const linkSite = (charge: number, site: number) => t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(siteLink, charge, site)
    linkSite(charges.rowIds[0]!, sites.rowIds[0]!)
    linkSite(charges.rowIds[4]!, sites.rowIds[1]!)
  })

  it('shows each listed record\'s one linked record\'s column, blank where there is none or it is archived', () => {
    const r = fill('{{table: Charges | show Item, Site.Address | sort Date oldest first}}')
    expect(r.unknown).toEqual([])
    const tb = r.tables![0]!
    expect(tb.head).toEqual(['Item', 'Address'])
    const byItem = Object.fromEntries(tb.body.map(x => [x[0], x[1]]))
    expect(byItem).toMatchObject({ Locker: '1 Hill Rd', Clinic: '9 Low St', Dues: '' })
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(sites.rowIds[1]!)
    expect(Object.fromEntries(fill('{{table: Charges | show Item, Site.Address}}').tables![0]!.body.map(x => [x[0], x[1]])).Clinic).toBe('')
  })

  it('is offered only through a link that gives one record each; a many link is refused in words', () => {
    t.db.prepare("UPDATE link_types SET cardinality = 'many_to_many' WHERE id = ?").run(siteLink)
    expect(fill('{{table: Charges | show Item, Site.Address}}').unknown).toEqual(['{{table: Charges | show Item, Site.Address}}'])
    expect(tableProblems('{{table: Charges | show Item, Site.Address}}', placeholderScope(members.gridId))[0]!.message).toMatch(/no column called “Site.Address”/)
  })

  it('reads the far records once for a whole batch', () => {
    const content = '{{table: Charges | show Item, Site.Address, Site.Site}}'
    const loader = new LetterTableLoader(members.gridId, members.rowIds, '2026-03-20')
    for (const id of members.rowIds) resolvePlaceholders(content, id, members.gridId, today, { tables: loader })
    const more = new LetterTableLoader(members.gridId, [...members.rowIds, ...members.rowIds], '2026-03-20')
    for (const id of [...members.rowIds, ...members.rowIds]) resolvePlaceholders(content, id, members.gridId, today, { tables: more })
    expect(more.queries).toBe(loader.queries)
  })

  it('a balance carried forward is the running total of everything before the period, on a first line, its label editable', () => {
    const r = fill('{{table: Charges | show Date, Item, Amount | period Date this month | sort Date oldest first | running total Amount as Balance | carried forward}}')
    const tb = r.tables![0]!
    // Before March: Dues 100 and the old fee 10
    expect(tb.body[0]).toEqual(['Balance carried forward', '', '', '$110.00'])
    expect(tb.body.map(x => x[3])).toEqual(['$110.00', '$135.00', '$130.00', '$142.50', '$182.50'])
    expect(r.text).toContain('Balance carried forward')
    const named = fill('{{table: Charges | show Date, Amount | period Date this month | running total Amount | carried forward as Opening balance}}').tables![0]!
    expect(named.body[0]![0]).toBe('Opening balance')
    // Only the records the table counts: "only" leaves out paid ones before the period too
    const unpaid = fill('{{table: Charges | show Date, Amount | only Paid is not ticked | period Date this month | running total Amount | carried forward}}').tables![0]!
    expect(unpaid.body[0]![2]).toBe('$110.00')
    // Nothing in the period: the line still opens the table
    const none = fill('{{table: Charges | show Date, Amount | period Date last 1 days | running total Amount | carried forward}}').tables![0]!
    expect(none.empty).toBe(false)
    expect(none.body).toEqual([['Balance carried forward', '', '$182.50']])
  })

  it('needs a running total and a period, and round-trips', () => {
    const scope = placeholderScope(members.gridId)
    expect(tableProblems('{{table: Charges | show Date, Amount | running total Amount | carried forward}}', scope)[0]!.message).toMatch(/needs a running total and a period/)
    const key = 'table: Charges | show Date, Amount | period Date this month | running total Amount | carried forward as Opening balance'
    const parsed = parseTableBlock(key, { links: [{ label: 'Charges', listName: 'Charges', columns: [{ name: 'Date', kind: 'date' }, { name: 'Amount', kind: 'money' }] }], own: [] })
    expect(parsed.ok && writeTableBlock(parsed.block)).toBe(`{{${key}}}`)
  })
})

describe('a batch of letters', () => {
  it('fits a short table on a postcard without moving the amounts out of their column', () => {
    const target = { gridId: members.gridId, rowIds: [members.rowIds[0]!] }
    const statement = '{{table: Charges | show Item, Amount}}'
    const id = Number(t.db.prepare("INSERT INTO letter_templates (name, content) VALUES ('Short', ?)").run(statement).lastInsertRowid)
    const pdf = buildBatchPdf(id, target, 'postcard').pdf.output()
    const lines = fill(statement).text.split('\n')
    for (const line of lines) expect(pdf).toContain(`(${line}) Tj`)
    const wide = '{{table: Charges | show Date, Item, Amount, Kind, Line total | running total Amount}}'
    t.db.prepare('UPDATE letter_templates SET content = ? WHERE id = ?').run(wide, id)
    expect(() => buildBatchPdf(id, target, 'postcard')).toThrow(/table on postcard 1 won't fit.*Choose Letter/)
    expect(buildBatchPdf(id, target, 'letter').pdf.output()).toContain('Line total')
  })

  it('reads each table once for every record, not once per letter', () => {
    const loader = new LetterTableLoader(members.gridId, members.rowIds, '2026-03-20')
    const content = '{{table: Charges | show Item, Amount | then Amount owed}} {{table: Charges | show Date}}'
    for (const id of members.rowIds) resolvePlaceholders(content, id, members.gridId, today, { tables: loader })
    const once = loader.queries
    const more = new LetterTableLoader(members.gridId, [...members.rowIds, ...members.rowIds], '2026-03-20')
    for (const id of [...members.rowIds, ...members.rowIds]) resolvePlaceholders(content, id, members.gridId, today, { tables: more })
    expect(more.queries).toBe(once)
    t.db.prepare("INSERT INTO letter_templates (name, content) VALUES ('S', ?)").run(content)
    const id = (t.db.prepare("SELECT id FROM letter_templates WHERE name = 'S'").get() as { id: number }).id
    const made = buildBatchPdf(id, { gridId: members.gridId }, 'letter')
    expect(made.count).toBe(3)
    expect(made.unknown).toEqual([])
  })
})
