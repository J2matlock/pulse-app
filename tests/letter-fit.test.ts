/** Letters follow links: which templates fit a record, which fit through a link, which are for another list. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))

import { resolvePlaceholders, placeholderScope, unknownPlaceholders } from '../src/main/placeholders'
import { letterTemplateFits } from '../src/main/letter-fit'
import { generateLetter } from '../src/main/templates'
import { saveLinkType, addLink } from '../src/main/links'

let books: { gridId: number; rowIds: number[]; columnIds: number[] }
let members: { gridId: number; rowIds: number[]; columnIds: number[] }
let vendors: { gridId: number; rowIds: number[]; columnIds: number[] }
let linkTypeId: number

const set = (rowId: number, columnId: number, value: string) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnId, value)
const name = (rowId: number, display: string) => t.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run(display, rowId)
const rename = (columnId: number, n: string, type = 'text') => t.db.prepare('UPDATE columns SET name = ?, column_type = ? WHERE id = ?').run(n, type, columnId)
const template = (n: string, content: string) => Number(t.db.prepare('INSERT INTO letter_templates (name, content, is_system) VALUES (?, ?, 0)').run(n, content).lastInsertRowid)
const addRow = (gridId: number, display: string) => {
  const id = Number(t.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 9)').run(gridId).lastInsertRowid)
  name(id, display)
  return id
}

const LATE = 'Dear {{linked:Borrower.Name}}, the loan of book {{name}} was due back {{field:Due back}}. You owe {{field:Fines owed}}.'
let lateId: number
let generalId: number
let brokenId: number
let vendorId: number

const fits = (rowId: number, gridId: number) => letterTemplateFits(gridId, rowId)
const byName = (list: ReturnType<typeof fits>) => Object.fromEntries(list.map(f => [f.template.name, f]))

beforeEach(() => {
  t = createTestDb()
  books = seedGrid(t.db, { name: 'Books', rowCount: 2, columnCount: 3 })
  members = seedGrid(t.db, { name: 'Members', rowCount: 2, columnCount: 2 })
  vendors = seedGrid(t.db, { name: 'Vendors', rowCount: 1, columnCount: 2 })
  t.db.prepare('UPDATE grids SET position = ? WHERE id = ?').run(0, books.gridId)
  t.db.prepare('UPDATE grids SET position = ? WHERE id = ?').run(1, members.gridId)
  t.db.prepare('UPDATE grids SET position = ? WHERE id = ?').run(2, vendors.gridId)
  rename(books.columnIds[0]!, 'Book'); rename(books.columnIds[1]!, 'Due back', 'date'); rename(books.columnIds[2]!, 'Fines owed', 'currency')
  rename(members.columnIds[0]!, 'Borrower'); rename(members.columnIds[1]!, 'Phone', 'phone')
  rename(vendors.columnIds[0]!, 'Vendor'); rename(vendors.columnIds[1]!, 'Invoice number')
  name(books.rowIds[0]!, 'Atlas'); name(books.rowIds[1]!, 'Birds')
  name(members.rowIds[0]!, "Ada Fernwood"); name(members.rowIds[1]!, 'Maria Lopez')
  name(vendors.rowIds[0]!, 'Acme Locks')
  set(books.rowIds[0]!, books.columnIds[1]!, '2026-09-30'); set(books.rowIds[0]!, books.columnIds[2]!, '250')
  linkTypeId = saveLinkType({ from_grid_id: books.gridId, to_grid_id: members.gridId, label_forward: 'Borrower', label_backward: 'Books', cardinality: 'many_to_one' }).id
  addLink(linkTypeId, books.rowIds[0]!, members.rowIds[0]!)
  lateId = template('Overdue notice', LATE)
  generalId = template('Plain note', 'Dear {{name}}, today is {{today}}. {{my_name}}')
  brokenId = template('Broken', 'Dear {{nobody_has_this}}')
  vendorId = template('Invoice reminder', 'Please send invoice {{field:Invoice number}}')
})
afterEach(() => cleanupTestDb(t))

describe('does a template fit a list', () => {
  const unknownIn = (content: string, gridId: number) => unknownPlaceholders(content, placeholderScope(gridId))

  it('a book-only template fits Books and not Members', () => {
    expect(unknownIn(LATE, books.gridId)).toEqual([])
    expect(unknownIn(LATE, members.gridId)).toEqual(['{{linked:Borrower.Name}}', '{{field:Due back}}', '{{field:Fines owed}}'])
  })

  it('a template with only general placeholders fits every list, and so does one with none', () => {
    for (const g of [books, members, vendors]) {
      expect(unknownIn('Dear {{name}}, {{today}} {{my_name}} {{client_name}} {{dob}} {{appointment.date}} {{today:long}}', g.gridId)).toEqual([])
      expect(unknownIn('No placeholders, just [text]', g.gridId)).toEqual([])
    }
  })

  it('an unknown placeholder fits nowhere', () => {
    for (const g of [books, members, vendors]) expect(unknownIn('{{nobody_has_this}}', g.gridId)).toEqual(['{{nobody_has_this}}'])
  })

  it('a placeholder that can never be read (a brace in its name) fits nowhere', () => {
    const stray = template('Rent', 'Rent: {{field:Rent {monthly}}} for {{name}}')
    for (const g of [books, members]) expect(byName(fits(g.rowIds[0]!, g.gridId)).Rent).toMatchObject({ template: { id: stray }, fit: 'other', list_id: null })
  })

  it('agrees with filling a letter, key by key', () => {
    const keys = ['name', 'client_name', 'today:long', 'field:Due back', 'field:due back ', 'field:Phone', 'deadline:Due back', 'deadline:Book',
      'linked:Borrower.Name', 'linked:borrower.phone', 'linked:Borrower.Fax', 'linked:Borrower.', 'linked:Books.Phone', 'appointment.time', 'book', 'due_back', 'nope', 'field:', 'dob']
    for (const g of [books, members]) {
      const row = (g === books ? books : members).rowIds[0]!
      const content = keys.map(k => `{{${k}}}`).join(' ')
      const filled = resolvePlaceholders(content, row, g.gridId, new Date(2026, 9, 2))
      expect(unknownPlaceholders(content, placeholderScope(g.gridId))).toEqual(filled.unknown)
    }
  })
})

describe('letter-template:for-record', () => {
  it('a book sees the book letter here and the plain one here too', () => {
    const f = byName(fits(books.rowIds[0]!, books.gridId))
    expect(f['Overdue notice']).toMatchObject({ fit: 'here' })
    expect(f['Plain note']).toMatchObject({ fit: 'here' })
    expect(f['Broken']).toEqual(expect.objectContaining({ fit: 'other', list_id: null, list_name: null }))
    expect(f['Invoice reminder']).toEqual(expect.objectContaining({ fit: 'other', list_id: vendors.gridId, list_name: 'Vendors' }))
  })

  it('a borrower gets the book letter through the link (backward), with the linked book', () => {
    const f = byName(fits(members.rowIds[0]!, members.gridId))
    expect(f['Overdue notice']).toEqual({
      template: expect.objectContaining({ id: lateId }), fit: 'linked', list_id: books.gridId, list_name: 'Books',
      records: [{ row_id: books.rowIds[0], grid_id: books.gridId, display_name: 'Atlas', is_active: 1 }],
    })
    expect(f['Plain note']).toMatchObject({ fit: 'here' })
    // Not linked to a vendor, so the vendor letter is just for another list
    expect(f['Invoice reminder']).toMatchObject({ fit: 'other', list_name: 'Vendors' })
  })

  it('works the other way too: a letter written for members, made from a book (forward)', () => {
    const toBorrower = template('Welcome', 'Welcome {{name}}, call {{field:Phone}}')
    const f = byName(fits(books.rowIds[0]!, books.gridId))
    expect(f['Welcome']).toMatchObject({ fit: 'linked', list_id: members.gridId, list_name: 'Members', records: [{ row_id: members.rowIds[0], display_name: "Ada Fernwood" }] })
    expect(toBorrower).toBeGreaterThan(0)
    // Birds has no borrower, so the same letter is for another list
    expect(byName(fits(books.rowIds[1]!, books.gridId))['Welcome']).toMatchObject({ fit: 'other', list_name: 'Members' })
  })

  it('returns every linked record, active before archived, then by name', () => {
    addLink(linkTypeId, books.rowIds[1]!, members.rowIds[0]!)
    const extra = addRow(books.gridId, 'A-001')
    addLink(linkTypeId, extra, members.rowIds[0]!)
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(books.rowIds[1])
    const late = byName(fits(members.rowIds[0]!, members.gridId))['Overdue notice']!
    expect(late).toMatchObject({ fit: 'linked' })
    expect(late.fit === 'linked' && late.records.map(r => [r.display_name, r.is_active])).toEqual([['A-001', 1], ['Atlas', 1], ['Birds', 0]])
  })

  it('leaves out records in the Trash, and lists in the Trash', () => {
    addLink(linkTypeId, books.rowIds[1]!, members.rowIds[0]!)
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(books.rowIds[1])
    const late = () => byName(fits(members.rowIds[0]!, members.gridId))['Overdue notice']!
    expect(late().fit === 'linked' && late().records.map(r => r.display_name)).toEqual(['Atlas'])
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(books.rowIds[0])
    // Nothing linked is left, so the letter is only "for another list"
    expect(late()).toMatchObject({ fit: 'other', list_name: 'Books' })
    t.db.prepare("UPDATE rows SET is_active = 1, deleted_at = NULL WHERE id = ?").run(books.rowIds[0])
    t.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(books.gridId)
    expect(late()).toMatchObject({ fit: 'other', list_id: null, list_name: null })
    // The vendor letter doesn't name the Books list either
    t.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(vendors.gridId)
    expect(byName(fits(members.rowIds[0]!, members.gridId))['Invoice reminder']).toMatchObject({ fit: 'other', list_name: null })
  })

  it('keeps the library order inside every group', () => {
    const order = fits(members.rowIds[0]!, members.gridId).map(f => f.template.id)
    const library = (t.db.prepare('SELECT id FROM letter_templates ORDER BY is_system DESC, name ASC').all() as Array<{ id: number }>).map(r => r.id)
    expect(order).toEqual(library)
    expect(brokenId).toBeGreaterThan(0); expect(generalId).toBeGreaterThan(0); expect(vendorId).toBeGreaterThan(0)
  })

  it('a link inside the same list is not another list', () => {
    const tie = saveLinkType({ from_grid_id: books.gridId, to_grid_id: books.gridId, label_forward: 'Next door', label_backward: 'Next door too', cardinality: 'many_to_many' }).id
    addLink(tie, books.rowIds[0]!, books.rowIds[1]!)
    expect(byName(fits(books.rowIds[0]!, books.gridId))['Invoice reminder']).toMatchObject({ fit: 'other' })
  })

  it('for a list (no record) it only says here or other', () => {
    const f = byName(letterTemplateFits(members.gridId, null))
    expect(f['Overdue notice']).toMatchObject({ fit: 'other', list_name: 'Books' })
    expect(f['Plain note']).toMatchObject({ fit: 'here' })
    expect(Object.values(f).some(x => x.fit === 'linked')).toBe(false)
  })
})

describe('making the letter for the linked record', () => {
  it('fills in the real data when made for the book, and leaves holes when made for the borrower', () => {
    const forBook = generateLetter(lateId, books.rowIds[0]!, books.gridId)
    expect(forBook.unknown).toEqual([])
    expect(forBook.text).toBe("Dear Ada Fernwood, the loan of book Atlas was due back September 30, 2026. You owe $250.00.")
    const forBorrower = generateLetter(lateId, members.rowIds[0]!, members.gridId)
    expect(forBorrower.unknown).toEqual(['{{linked:Borrower.Name}}', '{{field:Due back}}', '{{field:Fines owed}}'])
  })
})
