/** Document placeholders (W10 commit 2): new names, every old alias, links, deadlines, unknown ones reported. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))

import { resolvePlaceholders, placeholderFields, placeholderScope, unknownPlaceholders } from '../src/main/placeholders'
import { saveLinkType, addLink } from '../src/main/links'

let vehicles: { gridId: number; rowIds: number[]; columnIds: number[] }
let customers: { gridId: number; rowIds: number[]; columnIds: number[] }
const today = new Date(2026, 9, 2)
const set = (rowId: number, columnId: number, value: string) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnId, value)
const col = (id: number, name: string, type: string, config = '{}') => t.db.prepare('UPDATE columns SET name = ?, column_type = ?, config = ? WHERE id = ?').run(name, type, config, id)

beforeEach(() => {
  t = createTestDb()
  vehicles = seedGrid(t.db, { name: 'Vehicles', rowCount: 1, columnCount: 6 })
  customers = seedGrid(t.db, { name: 'Customers', rowCount: 1, columnCount: 2 })
  const [nameC, dob, price, washed, lastService, medicaid] = vehicles.columnIds as [number, number, number, number, number, number]
  const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Service', '[]', 30)").run().lastInsertRowid)
  col(nameC, 'Vehicle', 'text'); col(dob, 'Date of Birth', 'date'); col(price, 'Price', 'currency'); col(washed, 'Washed', 'checkbox')
  col(lastService, 'Last service', 'date', JSON.stringify({ alert_rule_id: rule })); col(medicaid, 'Medicaid CIN', 'text')
  const v = vehicles.rowIds[0]!
  set(v, nameC, '2017 Civic'); set(v, dob, '2000-10-05'); set(v, price, '1234.5'); set(v, washed, 'true'); set(v, lastService, '2026-09-20'); set(v, medicaid, 'AB12345C')
  t.db.prepare("UPDATE rows SET display_name = '2017 Civic' WHERE id = ?").run(v)
  col(customers.columnIds[1]!, 'Phone', 'phone')
  set(customers.rowIds[0]!, customers.columnIds[1]!, '555-0100')
  t.db.prepare("UPDATE rows SET display_name = 'Jane Smith' WHERE id = ?").run(customers.rowIds[0])
  t.db.prepare("INSERT INTO settings (key, value) VALUES ('profile_name', 'Dana Cole'), ('profile_org', 'Acme Auto')").run()
})
afterEach(() => cleanupTestDb(t))

const fill = (content: string) => resolvePlaceholders(content, vehicles.rowIds[0]!, vehicles.gridId, today)

describe('placeholders', () => {
  it('fill names, fields by column name, profile and dates', () => {
    expect(fill('{{name}} / {{field:price}} / {{field:Washed}} / {{field: Date of Birth }} / {{my_name}} at {{my_org}} / {{today}} / {{today:long}}').text)
      .toBe('2017 Civic / $1,234.50 / Yes / October 5, 2000 / Dana Cole at Acme Auto / Oct 2, 2026 / October 2, 2026')
  })

  it('fill a date some days from today, and the time the letter is made (what a snippet\'s {today+N} and {now} become)', () => {
    const at = new Date(2026, 9, 2, 14, 5)
    const res = resolvePlaceholders('{{today+14}} / {{today-2}} / {{today + 30}} / {{now}}', vehicles.rowIds[0]!, vehicles.gridId, at)
    expect(res.text).toBe('Oct 16, 2026 / Sep 30, 2026 / Nov 1, 2026 / 2:05 pm')
    expect(res.unknown ?? []).toEqual([])
    // {{now}} follows the clock chosen in Settings, like every other time a letter writes
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('clock_format', '24h')").run()
    expect(resolvePlaceholders('{{now}}', vehicles.rowIds[0]!, vehicles.gridId, at).text).toBe('14:05')
  })

  it('keep every older placeholder working', () => {
    expect(fill('{{client_name}}|{{case_manager_name}}|{{case_manager_org}}|{{today_date}}|{{dob}}|{{age}}|{{medicaid_cin}}|{{last_service}}').text)
      .toBe('2017 Civic|Dana Cole|Acme Auto|October 2, 2026|October 5, 2000|25|AB12345C|September 20, 2026')
  })

  it('mark blank profile fields as holes and say which are blank (C-05)', () => {
    t.db.prepare("DELETE FROM settings WHERE key = 'profile_org'").run()
    expect(fill('{{my_name}} / {{case_manager_title}} / {{my_org}} / {{case_manager_org}}'))
      .toEqual({ text: 'Dana Cole / [your title] / [your organization] / [your organization]', unknown: [], empty: ['title', 'org'] })
  })

  it('spell out a Deadline column\'s date like any date', () => {
    t.db.prepare("UPDATE columns SET column_type = 'deadline' WHERE name = 'Last service'").run()
    expect(fill('{{field:Last service}}').text).toBe('September 20, 2026')
  })

  it('give a deadline\'s due date from the engine', () => {
    expect(fill('Due {{deadline:Last service}}').text).toBe('Due October 20, 2026')
  })

  it('reach into a linked record', () => {
    const owner = saveLinkType({ from_grid_id: vehicles.gridId, to_grid_id: customers.gridId, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' })
    expect(fill('{{linked:Owner.name}} {{linked:Owner.Phone}}').text).toBe(' ')
    addLink(owner.id, vehicles.rowIds[0]!, customers.rowIds[0]!)
    expect(fill('{{linked:Owner.name}} {{linked:owner.phone}}')).toEqual({ text: 'Jane Smith 555-0100', unknown: [], empty: [] })
    expect(fill('{{linked:Owner.Fax}}').unknown).toEqual(['{{linked:Owner.Fax}}'])
  })

  it('leave unknown placeholders as typed and list them once', () => {
    expect(fill('Hi {{nope}}, {{field:Missing}} and {{nope}}')).toEqual({ text: 'Hi {{nope}}, {{field:Missing}} and {{nope}}', unknown: ['{{nope}}', '{{field:Missing}}'], empty: [] })
  })

  it('offer the list\'s columns, deadlines and links to insert', () => {
    saveLinkType({ from_grid_id: vehicles.gridId, to_grid_id: customers.gridId, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' })
    const groups = placeholderFields(vehicles.gridId)
    expect(groups.map(g => g.label)).toEqual(['Columns', 'Deadlines', 'Linked'])
    expect(groups[0]!.items[0]).toEqual({ key: '{{field:Vehicle}}', desc: 'Vehicle' })
    expect(groups[1]!.items).toEqual([{ key: '{{deadline:Last service}}', desc: 'When Last service is due' }])
    expect(groups[2]!.items.map(i => i.key)).toEqual(['{{linked:Owner.name}}', '{{linked:Owner.Phone}}'])
    // The customers' side holds many vehicles, so it has nothing single to reach into
    expect(placeholderFields(customers.gridId).map(g => g.label)).toEqual(['Columns'])
  })
})

describe('placeholders that used to print the wrong thing or nothing', () => {
  const addCol = (gridId: number, name: string, type: string, config = '{}') =>
    Number(t.db.prepare('INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, ?, 99, ?)').run(gridId, name, type, config).lastInsertRowid)

  it('{{dob}} and {{age}} come from the birth date, not a later "Birth certificate received" checkbox', () => {
    const cert = addCol(vehicles.gridId, 'Birth certificate received', 'checkbox')
    set(vehicles.rowIds[0]!, cert, 'true')
    expect(fill('{{dob}}|{{age}}').text).toBe('October 5, 2000|25')
  })

  it('{{medicaid_cin}} matches CIN as a word, so "Vaccine date" and "Medicine" do not overwrite it', () => {
    set(vehicles.rowIds[0]!, addCol(vehicles.gridId, 'Vaccine date', 'date'), '2026-01-01')
    set(vehicles.rowIds[0]!, addCol(vehicles.gridId, 'Medicine', 'text'), 'Aspirin')
    expect(fill('{{medicaid_cin}}').text).toBe('AB12345C')
  })

  it('computed columns offered under "Insert field" fill in: Age, Days until, Files and links', () => {
    const dob = vehicles.columnIds[1]!
    addCol(vehicles.gridId, 'Age', 'age_from_dob', JSON.stringify({ source_column_id: dob }))
    addCol(vehicles.gridId, 'Until service', 'calculated_days', JSON.stringify({ source_column_id: vehicles.columnIds[4]! }))
    addCol(vehicles.gridId, 'Files', 'file_count')
    const owner = saveLinkType({ from_grid_id: vehicles.gridId, to_grid_id: customers.gridId, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' })
    addCol(vehicles.gridId, 'Owner', 'link', JSON.stringify({ link_type_id: owner.id, direction: 'forward' }))
    addLink(owner.id, vehicles.rowIds[0]!, customers.rowIds[0]!)
    const att = t.db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256, deleted_at) VALUES (?, 'a.pdf', 'application/pdf', 1, 'x', ?)")
    att.run(vehicles.rowIds[0], null); att.run(vehicles.rowIds[0], null); att.run(vehicles.rowIds[0], '2026-01-01')
    // "Last service" Sep 20 has a 30-day rule: due Oct 20, 18 days after Oct 2, as the list says (AUDIT-027)
    expect(fill('{{field:Age}}|{{field:Until service}}|{{field:Files}}|{{field:Owner}}')).toEqual({ text: '25|18 days|2|Jane Smith', unknown: [], empty: [] })
    expect(fill('{{until_service}}').text).toBe('18 days')
  })

  it('a Days-until column counts to the date itself when the date has no deadline rule', () => {
    addCol(vehicles.gridId, 'Until birthday', 'calculated_days', JSON.stringify({ source_column_id: vehicles.columnIds[1]! }))
    t.db.prepare('UPDATE cells SET value = ? WHERE column_id = ?').run('2026-10-05', vehicles.columnIds[1]!)
    expect(fill('{{field:Until birthday}}').text).toBe('3 days')
    t.db.prepare('UPDATE cells SET value = ? WHERE column_id = ?').run('2026-10-02', vehicles.columnIds[1]!)
    expect(fill('{{field:Until birthday}}').text).toBe('Due today')
  })

  it('a linked column whose name has dots ("D.O.B.") fills in', () => {
    const owner = saveLinkType({ from_grid_id: vehicles.gridId, to_grid_id: customers.gridId, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' })
    const dob = addCol(customers.gridId, 'D.O.B.', 'date')
    set(customers.rowIds[0]!, dob, '1980-02-03')
    addLink(owner.id, vehicles.rowIds[0]!, customers.rowIds[0]!)
    expect(fill('{{linked:Owner.D.O.B.}}')).toEqual({ text: 'February 3, 1980', unknown: [], empty: [] })
  })

  it('"Insert field" says a Deadline column\'s field is the day it was last done, and offers when it\'s due beside it', () => {
    t.db.prepare("UPDATE columns SET column_type = 'deadline' WHERE name = 'Last service'").run()
    const groups = placeholderFields(vehicles.gridId)
    expect(groups.find(g => g.label === 'Columns')!.items.find(i => i.key === '{{field:Last service}}')!.desc).toBe('Last service (last done)')
    expect(groups.find(g => g.label === 'Deadlines')!.items).toEqual([{ key: '{{deadline:Last service}}', desc: 'When Last service is due' }])
    // What each prints: the day it was done, and when it's due next
    expect(fill('{{field:Last service}} / {{deadline:Last service}}').text).toBe('September 20, 2026 / October 20, 2026')
  })

  it('{{deadline:…}} names a summary date that carries a deadline rule, and "Insert field" offers it', () => {
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Inspection', '[]', 0)").run().lastInsertRowid)
    const lt = saveLinkType({ from_grid_id: vehicles.gridId, to_grid_id: customers.gridId, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' })
    addCol(vehicles.gridId, 'Next inspection', 'summary', JSON.stringify({ summary: { link_type_id: lt.id, direction: 'forward', show: 'latest', column_id: customers.columnIds[1]! }, alert_rule_id: rule }))
    // A summary that is a count can't be due
    addCol(vehicles.gridId, 'Visits', 'summary', JSON.stringify({ summary: { link_type_id: lt.id, direction: 'forward', show: 'count' }, alert_rule_id: rule }))
    expect(fill('{{deadline:Next inspection}}').unknown).toEqual([])
    expect(fill('{{deadline:Visits}}').unknown).toEqual(['{{deadline:Visits}}'])
    expect(placeholderFields(vehicles.gridId).find(g => g.label === 'Deadlines')!.items.map(i => i.key))
      .toEqual(['{{deadline:Last service}}', '{{deadline:Next inspection}}'])
  })

  it('a column whose name holds a brace isn\'t offered to insert, and a placeholder that can never be read is reported, not printed as if fine', () => {
    addCol(vehicles.gridId, 'Rent {monthly}', 'currency')
    expect(placeholderFields(vehicles.gridId).flatMap(g => g.items.map(i => i.key)).some(k => k.includes('Rent'))).toBe(false)
    const r = fill('Rent: {{field:Rent {monthly}}} for {{name}}')
    expect(r.unknown).toEqual(['{{field:Rent {monthly}}'])
    expect(unknownPlaceholders('Rent: {{field:Rent {monthly}}}', placeholderScope(vehicles.gridId))).toEqual(['{{field:Rent {monthly}}'])
    expect(r.text).toBe('Rent: {{field:Rent {monthly}}} for 2017 Civic')
  })

  it('a Tags column prints as a list, not JSON', () => {
    const tags = addCol(vehicles.gridId, 'Tags', 'tag')
    set(vehicles.rowIds[0]!, tags, '["urgent","spanish"]')
    expect(fill('{{field:Tags}}').text).toBe('urgent, spanish')
  })
})

describe('next appointment placeholders (W07 §7)', () => {
  it('fill from the record\'s next scheduled appointment, or blank', () => {
    expect(fill('[{{appointment.date}}|{{appointment.time}}]').text).toBe('[|]')
    t.db.prepare("INSERT INTO appointments (row_id, title, start_at, location) VALUES (?, 'Service', '2026-10-09T14:30', 'Main St shop')").run(vehicles.rowIds[0])
    t.db.prepare("INSERT INTO appointments (row_id, title, start_at) VALUES (?, 'Old', '2026-09-01T09:00')").run(vehicles.rowIds[0])
    expect(fill('{{appointment.date}} at {{appointment.time}}, {{appointment.location}}')).toEqual({ text: 'October 9, 2026 at 2:30 pm, Main St shop', unknown: [], empty: [] })
    // A 24-hour clock chosen in Settings writes the time as the window shows it
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('clock_format', '24h')").run()
    expect(fill('{{appointment.time}}').text).toBe('14:30')
  })
})
