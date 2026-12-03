/** Forms: an answer that also updates a linked record (linked forms, A1). */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_k: string, sql: string) => t.db.prepare(sql),
  upsertCell: (rowId: number, columnId: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value`).run(rowId, columnId, value),
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
const rematerialize = vi.hoisted(() => vi.fn())
vi.mock('../src/main/appointments', async (actual) => ({ ...await actual<typeof import('../src/main/appointments')>(), rematerializeForRecord: rematerialize }))

import { saveForm, listForms, submitForm, undoFormSubmit, redoFormSubmit, FormError } from '../src/main/forms'
import { saveLinkType } from '../src/main/links'
import { ALSO_HOWS, alsoFits, alsoPhrase, alsoTargetColumn, formFieldSchema, type FormAlso, type FormChange } from '../src/shared/forms'

let pay: { gridId: number; rowIds: number[]; columnIds: number[] }
let book: { gridId: number; rowIds: number[]; columnIds: number[] }
let payName: number, amount: number, through: number, method: number
let bookName: number, paid: number, fines: number, notes: number, bookAuto: number
let bookLink: number, backLink: number

const cell = (rowId: number, col: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, col) as { value: string | null } | undefined)?.value ?? null
const setCell = (rowId: number, col: number, v: string) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, col, v)
const historyCount = (rowId: number, col: number) => (t.db.prepare('SELECT COUNT(*) AS n FROM cell_history WHERE row_id = ? AND column_id = ?').get(rowId, col) as { n: number }).n

/** A "Renew and pay" form with the given answers passed on to the book */
function entryForm(also: Partial<Record<'through' | 'amount' | 'method', FormAlso | undefined>>) {
  return saveForm({
    grid_id: pay.gridId, name: 'Renew and pay',
    fields: [
      { kind: 'column', columnId: payName },
      { kind: 'column', columnId: bookLink },
      { kind: 'column', columnId: amount, ...(also.amount ? { also: also.amount } : {}) },
      { kind: 'column', columnId: through, ...(also.through ? { also: also.through } : {}) },
      { kind: 'column', columnId: method, ...(also.method ? { also: also.method } : {}) },
    ],
  })
}
const toPaid = (how: FormAlso['how'], columnId = paid): FormAlso => ({ linkColumnId: bookLink, columnId, how })
const laterForm = () => entryForm({ through: toPaid('later') })
const subtractForm = () => entryForm({ amount: toPaid('subtract', fines) })

beforeEach(() => {
  t = createTestDb()
  pay = seedGrid(t.db, { name: 'Desk log', rowCount: 0, columnCount: 4, columnTypes: ['text', 'currency', 'date', 'text'] })
  book = seedGrid(t.db, { name: 'Books', rowCount: 3, columnCount: 5, columnTypes: ['text', 'date', 'currency', 'text', 'auto_number'] })
  ;[payName, amount, through, method] = pay.columnIds as [number, number, number, number]
  ;[bookName, paid, fines, notes, bookAuto] = book.columnIds as [number, number, number, number, number]
  t.db.prepare("UPDATE columns SET name = 'Due back' WHERE id = ?").run(paid)
  t.db.prepare("UPDATE columns SET name = 'Fines owed' WHERE id = ?").run(fines)
  t.db.prepare("UPDATE columns SET name = 'Last method' WHERE id = ?").run(notes)
  const lt = saveLinkType({ from_grid_id: pay.gridId, to_grid_id: book.gridId, label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_many' })
  const mk = (gridId: number, name: string, direction: string) => Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, 'link', 9, ?)")
    .run(gridId, name, JSON.stringify({ link_type_id: lt.id, direction })).lastInsertRowid)
  bookLink = mk(pay.gridId, 'Book', 'forward')
  backLink = mk(book.gridId, 'Desk log', 'backward')
})
afterEach(() => cleanupTestDb(t))

describe('an answer that also updates a linked record', () => {
  it('"later" fills a blank date, moves an earlier one, and never moves one back', () => {
    const f = laterForm()
    const [u1, u2, u3] = book.rowIds as [number, number, number]
    setCell(u2, paid, '2026-01-31')
    setCell(u3, paid, '2026-06-30')
    const change = submitForm(f.id, null, { [bookLink]: [u1, u2, u3], [through]: '2026-03-31' })
    expect(cell(u1, paid)).toBe('2026-03-31')
    expect(cell(u2, paid)).toBe('2026-03-31')
    expect(cell(u3, paid)).toBe('2026-06-30')
    expect(change.carried).toEqual([
      { rowId: u1, columnId: paid, previous: null, next: '2026-03-31', noteId: null },
      { rowId: u2, columnId: paid, previous: '2026-01-31', next: '2026-03-31', noteId: null },
    ])
  })

  it('"copy" gives the target the answer, between like columns and into plain text', () => {
    const f = entryForm({ through: toPaid('copy'), method: toPaid('copy', notes) })
    const u = book.rowIds[0]!
    submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-04-01', [method]: 'Card' })
    expect(cell(u, paid)).toBe('2026-04-01')
    expect(cell(u, notes)).toBe('Card')
    // It is the answer, whatever was there
    submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-02-01', [method]: 'Cash' })
    expect(cell(u, paid)).toBe('2026-02-01')
    expect(cell(u, notes)).toBe('Cash')
  })

  it('"subtract" takes the amount off, stores a plain number, and stops at 0', () => {
    const f = subtractForm()
    const [u1, u2] = book.rowIds as [number, number, number]
    setCell(u1, fines, '125.50')
    setCell(u2, fines, '30')
    submitForm(f.id, null, { [bookLink]: [u1], [amount]: '$100.10' })
    expect(cell(u1, fines)).toBe('25.4')
    const change = submitForm(f.id, null, { [bookLink]: [u1, u2], [amount]: '1,000' })
    expect(cell(u1, fines)).toBe('0')
    expect(cell(u2, fines)).toBe('0')
    expect(change.carried.map(c => [c.rowId, c.previous, c.next])).toEqual([[u1, '25.4', '0'], [u2, '30', '0']])
  })

  it('"subtract" leaves a blank or zero fines and a zero, negative or unreadable amount alone', () => {
    const f = subtractForm()
    const [u1, u2] = book.rowIds as [number, number, number]
    setCell(u2, fines, '0')
    expect(submitForm(f.id, null, { [bookLink]: [u1, u2], [amount]: '50' }).carried).toEqual([])
    expect(cell(u1, fines)).toBeNull()
    expect(cell(u2, fines)).toBe('0')
    setCell(u1, fines, '80')
    for (const bad of ['0', '-20']) expect(submitForm(f.id, null, { [bookLink]: [u1], [amount]: bad }).carried).toEqual([])
    expect(cell(u1, fines)).toBe('80')
    setCell(u1, fines, 'about 80')
    expect(submitForm(f.id, null, { [bookLink]: [u1], [amount]: '10' }).carried).toEqual([])
    expect(cell(u1, fines)).toBe('about 80')
  })

  it('does nothing for an empty answer, or when no record is linked', () => {
    const f = laterForm()
    const u = book.rowIds[0]!
    expect(submitForm(f.id, null, { [bookLink]: [u] }).carried).toEqual([])
    expect(submitForm(f.id, null, { [bookLink]: [u], [through]: '  ' }).carried).toEqual([])
    expect(submitForm(f.id, null, { [through]: '2026-03-31' }).carried).toEqual([])
    expect(cell(u, paid)).toBeNull()
  })

  it('skips records in the Trash and records of a list in the Trash', () => {
    const f = laterForm()
    const [u1, u2] = book.rowIds as [number, number, number]
    const first = submitForm(f.id, null, { [bookLink]: [u1, u2] })
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(u1)
    // The links stay; the record in the Trash is left alone
    submitForm(f.id, first.rowId, { [through]: '2026-03-31' })
    expect(cell(u1, paid)).toBeNull()
    expect(cell(u2, paid)).toBe('2026-03-31')
    t.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(book.gridId)
    expect(submitForm(f.id, first.rowId, { [through]: '2026-09-30' }).carried).toEqual([])
    expect(cell(u2, paid)).toBe('2026-03-31')
  })

  it('writes cell history and bumps the record, as an edit in the table does', () => {
    const f = laterForm()
    const u = book.rowIds[0]!
    setCell(u, paid, '2026-01-31')
    t.db.prepare("UPDATE rows SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(u)
    submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    expect(historyCount(u, paid)).toBe(1)
    expect(t.db.prepare('SELECT old_value, new_value FROM cell_history WHERE row_id = ? AND column_id = ?').get(u, paid)).toEqual({ old_value: '2026-01-31', new_value: '2026-03-31' })
    expect((t.db.prepare('SELECT updated_at FROM rows WHERE id = ?').get(u) as { updated_at: string }).updated_at).not.toBe('2000-01-01 00:00:00')
  })

  it('ignores a stored "also" whose link or column is gone, or of the wrong type, and never throws', () => {
    const u = book.rowIds[0]!
    const stored = (also: unknown) => {
      const f = laterForm()
      const fields = JSON.parse((t.db.prepare('SELECT fields FROM forms WHERE id = ?').get(f.id) as { fields: string }).fields) as Array<Record<string, unknown>>
      fields.find(x => x.columnId === through)!.also = also
      t.db.prepare('UPDATE forms SET fields = ? WHERE id = ?').run(JSON.stringify(fields), f.id)
      return f.id
    }
    const run = (id: number) => submitForm(id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    for (const also of [
      { linkColumnId: 999999, columnId: paid, how: 'later' },        // no such link column
      { linkColumnId: payName, columnId: paid, how: 'later' },       // not a link column
      { linkColumnId: bookLink, columnId: 999999, how: 'later' },    // no such column
      { linkColumnId: bookLink, columnId: payName, how: 'later' },   // a column of this list, not the other end
      { linkColumnId: bookLink, columnId: bookAuto, how: 'later' },  // an auto number can't be filled
      { linkColumnId: bookLink, columnId: backLink, how: 'copy' },   // a link can't be written
      { linkColumnId: bookLink, columnId: fines, how: 'later' },   // later needs two dates
      { linkColumnId: bookLink, columnId: paid, how: 'subtract' },   // subtract needs numbers
      { linkColumnId: bookLink, columnId: paid, how: 'sideways' },
      'nonsense',
    ]) {
      const id = stored(also)
      expect(run(id).carried).toEqual([])
      // Read back, the field no longer claims it
      expect(listForms(pay.gridId).find(x => x.id === id)!.fields.some(x => x.kind === 'column' && x.also)).toBe(false)
    }
    expect(cell(u, paid)).toBeNull()
    // A column deleted after the form was saved
    const id = stored({ linkColumnId: bookLink, columnId: paid, how: 'later' })
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(paid)
    expect(run(id).carried).toEqual([])
  })

  it('an edit to a saved entry moves a date again but does not take an amount off twice', () => {
    const f = entryForm({ through: toPaid('later'), amount: toPaid('subtract', fines) })
    const u = book.rowIds[0]!
    setCell(u, fines, '200')
    const first = submitForm(f.id, null, { [bookLink]: [u], [amount]: '50', [through]: '2026-03-31' })
    expect(cell(u, fines)).toBe('150')
    // Fix the date on the saved entry: the date moves, the 50 isn't taken off again
    const again = submitForm(f.id, first.rowId, { [bookLink]: [u], [amount]: '50', [through]: '2026-04-30' })
    expect(cell(u, paid)).toBe('2026-04-30')
    expect(cell(u, fines)).toBe('150')
    expect(again.carried.map(c => c.columnId)).toEqual([paid])
    // An amount changed from one filled in isn't a first entry: the target follows by the difference (form-carry.ts)
    submitForm(f.id, first.rowId, { [bookLink]: [u], [amount]: '70', [through]: '2026-04-30' })
    expect(cell(u, fines)).toBe('130')
  })

  it('undo puts the carried cells back (and trashes the record it made), redo applies them again, undo again puts them back', () => {
    const f = entryForm({ through: toPaid('later'), amount: toPaid('subtract', fines) })
    const [u1, u2] = book.rowIds as [number, number, number]
    setCell(u1, fines, '90')
    setCell(u2, paid, '2026-01-31')
    const change = submitForm(f.id, null, { [bookLink]: [u1, u2], [amount]: '40', [through]: '2026-03-31' })
    expect(change.created).toBe(true)
    expect(change.carried).toHaveLength(3)
    const state = () => [cell(u1, paid), cell(u2, paid), cell(u1, fines), cell(u2, fines)]
    const after = ['2026-03-31', '2026-03-31', '50', null]
    expect(state()).toEqual(after)

    undoFormSubmit(change)
    expect(state()).toEqual([null, '2026-01-31', '90', null])
    expect(t.db.prepare('SELECT is_active, deleted_at IS NOT NULL AS gone FROM rows WHERE id = ?').get(change.rowId)).toEqual({ is_active: 0, gone: 1 })

    expect(redoFormSubmit(change)).toBe(true)
    expect(state()).toEqual(after)
    expect(t.db.prepare('SELECT is_active FROM rows WHERE id = ?').get(change.rowId)).toEqual({ is_active: 1 })

    undoFormSubmit(change)
    expect(state()).toEqual([null, '2026-01-31', '90', null])
  })

  it('undo of an update puts back both the record and what it carried', () => {
    const f = laterForm()
    const u = book.rowIds[0]!
    const first = submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    const edit = submitForm(f.id, first.rowId, { [bookLink]: [u], [through]: '2026-05-31' })
    expect(cell(u, paid)).toBe('2026-05-31')
    undoFormSubmit(edit)
    expect(cell(u, paid)).toBe('2026-03-31')
    expect(cell(first.rowId, through)).toBe('2026-03-31')
  })

  it('an older change with no carried list still undoes and redoes', () => {
    const f = laterForm()
    const u = book.rowIds[0]!
    const change = submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    const old = { ...change } as Partial<FormChange>
    delete old.carried
    expect(() => undoFormSubmit(old as FormChange)).not.toThrow()
    expect(cell(u, paid)).toBe('2026-03-31')
    expect(redoFormSubmit(old as FormChange)).toBe(true)
  })

  it('undo skips a carried cell whose column was deleted since', () => {
    const f = laterForm()
    const u = book.rowIds[0]!
    const change = submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(paid)
    expect(() => undoFormSubmit(change)).not.toThrow()
  })
})

describe('saving a form with an "also"', () => {
  const attempt = (also: unknown) => saveForm({
    grid_id: pay.gridId, name: 'X',
    fields: [{ kind: 'column', columnId: through, also: also as FormAlso }, { kind: 'column', columnId: bookLink }],
  })

  it('keeps a good one', () => {
    const f = attempt({ linkColumnId: bookLink, columnId: paid, how: 'later' })
    expect(f.fields[0]).toMatchObject({ also: { linkColumnId: bookLink, columnId: paid, how: 'later' } })
    expect(listForms(pay.gridId)[0]!.fields[0]).toMatchObject({ also: { how: 'later' } })
  })

  it('says in plain words what is wrong', () => {
    expect(() => attempt({ linkColumnId: payName, columnId: paid, how: 'later' })).toThrow(/link it uses isn't on this/)
    expect(() => attempt({ linkColumnId: 424242, columnId: paid, how: 'later' })).toThrow(/link it uses isn't on this/)
    expect(() => attempt({ linkColumnId: bookLink, columnId: payName, how: 'later' })).toThrow(/isn't on the other end of "Book"/)
    expect(() => attempt({ linkColumnId: bookLink, columnId: bookAuto, how: 'copy' })).toThrow(/filled in by Pulse/)
    expect(() => attempt({ linkColumnId: bookLink, columnId: fines, how: 'later' })).toThrow(/both need to be dates/)
    expect(() => attempt({ linkColumnId: bookLink, columnId: paid, how: 'subtract' })).toThrow(FormError)
    expect(() => attempt({ linkColumnId: bookLink, columnId: paid, how: 'copy' })).not.toThrow()
    expect(() => attempt({ linkColumnId: bookLink, columnId: notes, how: 'copy' })).not.toThrow()
    expect(() => attempt({ linkColumnId: bookLink, columnId: paid, how: 'sideways' })).toThrow(FormError)
    expect(() => attempt({ linkColumnId: 0, columnId: paid, how: 'later' })).toThrow(FormError)
    expect(() => attempt({ linkColumnId: bookLink, columnId: paid, how: 'later', extra: 1 })).toThrow(FormError)
  })

  it('refuses an "also" on a link question', () => {
    expect(() => saveForm({ grid_id: pay.gridId, name: 'Y', fields: [{ kind: 'column', columnId: bookLink, also: { linkColumnId: bookLink, columnId: paid, how: 'copy' } }] }))
      .toThrow(/can't also update/)
  })

  it('the link may be one either end holds', () => {
    const f = saveForm({ grid_id: book.gridId, name: 'From the book', fields: [
      { kind: 'column', columnId: paid, also: { linkColumnId: backLink, columnId: through, how: 'later' } }, { kind: 'column', columnId: backLink },
    ] })
    expect(f.fields[0]).toMatchObject({ also: { columnId: through } })
  })
})

describe('the shared helpers', () => {
  it('describe an "also" in words, with the caller\'s record word', () => {
    expect(alsoPhrase('later', 'Due back', 'book')).toBe('Also moves Due back on the book when this date is later')
    expect(alsoPhrase('copy', 'Last method', 'book')).toBe('Also copies this to Last method on the book')
    expect(alsoPhrase('subtract', 'Fines owed', 'book')).toBe('Also takes this off Fines owed on the book')
    for (const how of ALSO_HOWS) expect(alsoPhrase(how, 'X', 'thing')).toContain('thing')
  })

  it('say which columns fit', () => {
    expect(alsoFits('later', 'date', 'date')).toBe(true)
    expect(alsoFits('later', 'date', 'text')).toBe(false)
    expect(alsoFits('subtract', 'currency', 'number')).toBe(true)
    expect(alsoFits('subtract', 'text', 'number')).toBe(false)
    expect(alsoFits('copy', 'tag', 'text')).toBe(false)
    expect(alsoFits('copy', 'dropdown', 'text')).toBe(true)
    for (const never of ['link', 'auto_number', 'age_from_dob', 'calculated_days', 'deadline', 'file_count']) expect(alsoFits('copy', 'text', never)).toBe(false)
  })

  it('are part of the column question\'s schema', () => {
    expect(formFieldSchema.safeParse({ kind: 'column', columnId: 1, also: { linkColumnId: 2, columnId: 3, how: 'copy' } }).success).toBe(true)
    expect(formFieldSchema.safeParse({ kind: 'column', columnId: 1, also: { linkColumnId: -2, columnId: 3, how: 'copy' } }).success).toBe(false)
  })
})

const linkRow = (typeId: number, from: number, to: number) => t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(typeId, from, to)
const hasLink = (typeId: number, from: number, to: number) => !!t.db.prepare('SELECT 1 FROM record_links WHERE link_type_id = ? AND from_row_id = ? AND to_row_id = ?').get(typeId, from, to)
const notesOn = (rowId: number) => t.db.prepare('SELECT id, content, voided_at FROM case_log WHERE row_id = ? ORDER BY id').all(rowId) as Array<{ id: number; content: string; voided_at: string | null }>
const trashed = (rowId: number) => (t.db.prepare('SELECT deleted_at FROM rows WHERE id = ?').get(rowId) as { deleted_at: string | null }).deleted_at !== null

describe('a link the form replaced (finding 1)', () => {
  // A book holds one borrower (Books → Members, many to one); a "New borrower" form is started from the book
  let members: { gridId: number; rowIds: number[]; columnIds: number[] }
  let ur: number, membersBooks: number
  beforeEach(() => {
    members = seedGrid(t.db, { name: 'Members', rowCount: 3, columnCount: 1, columnTypes: ['text'] })
    ur = saveLinkType({ from_grid_id: book.gridId, to_grid_id: members.gridId, label_forward: 'Borrower', label_backward: 'Books', cardinality: 'many_to_one' }).id
    membersBooks = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Books', 'link', 9, ?)")
      .run(members.gridId, JSON.stringify({ link_type_id: ur, direction: 'backward', log_changes: true })).lastInsertRowid)
    t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Borrower', 'link', 10, ?)")
      .run(book.gridId, JSON.stringify({ link_type_id: ur, direction: 'forward', log_changes: true }))
  })
  const newBorrowerForm = () => saveForm({ grid_id: members.gridId, name: 'New borrower', fields: [{ kind: 'column', columnId: members.columnIds[0]! }, { kind: 'column', columnId: membersBooks }] })

  it('records it, undo links it back, redo takes it away again, and undo once more brings it back', () => {
    const [u1] = book.rowIds as [number]
    const [r1] = members.rowIds as [number]
    linkRow(ur, u1, r1)
    const f = newBorrowerForm()
    const change = submitForm(f.id, null, { [members.columnIds[0]!]: 'New one', [membersBooks]: [u1] })
    const n = change.rowId
    expect(hasLink(ur, u1, n)).toBe(true)
    expect(hasLink(ur, u1, r1)).toBe(false)
    expect(change.replacedLinks).toEqual([{ removed: { typeId: ur, fromRowId: u1, toRowId: r1 }, by: { typeId: ur, fromRowId: u1, toRowId: n } }])

    undoFormSubmit(change)
    expect(trashed(n)).toBe(true)
    expect(hasLink(ur, u1, r1)).toBe(true)
    expect(hasLink(ur, u1, n)).toBe(false)

    expect(redoFormSubmit(change)).toBe(true)
    expect(hasLink(ur, u1, n)).toBe(true)
    expect(hasLink(ur, u1, r1)).toBe(false)

    undoFormSubmit(change)
    expect(hasLink(ur, u1, r1)).toBe(true)
    expect(hasLink(ur, u1, n)).toBe(false)
    // The book holds one borrower at every step
    expect((t.db.prepare('SELECT COUNT(*) AS n FROM record_links WHERE link_type_id = ? AND from_row_id = ?').get(ur, u1) as { n: number }).n).toBe(1)
  })

  it('undo of an update links back what the update took from another record', () => {
    const [u1, u2] = book.rowIds as [number, number]
    const [r1, r2] = members.rowIds as [number, number]
    linkRow(ur, u1, r1)
    linkRow(ur, u2, r2)
    const f = newBorrowerForm()
    // r1 now also rents u2, which r2 had
    const change = submitForm(f.id, r1, { [membersBooks]: [u1, u2] })
    expect(hasLink(ur, u2, r1)).toBe(true)
    expect(hasLink(ur, u2, r2)).toBe(false)
    undoFormSubmit(change)
    expect(hasLink(ur, u2, r2)).toBe(true)
    expect(hasLink(ur, u2, r1)).toBe(false)
    expect(hasLink(ur, u1, r1)).toBe(true)
  })

  it('undo does not take a place someone filled since', () => {
    const [u1] = book.rowIds as [number]
    const [r1, , r3] = members.rowIds as [number, number, number]
    linkRow(ur, u1, r1)
    const change = submitForm(newBorrowerForm().id, null, { [membersBooks]: [u1] })
    t.db.prepare('DELETE FROM record_links WHERE link_type_id = ? AND from_row_id = ?').run(ur, u1)
    linkRow(ur, u1, r3)
    undoFormSubmit(change)
    expect(hasLink(ur, u1, r3)).toBe(true)
    expect(hasLink(ur, u1, r1)).toBe(false)
  })

  it('an older change with no replaced links still undoes and redoes', () => {
    const [u1] = book.rowIds as [number]
    const change = submitForm(newBorrowerForm().id, null, { [membersBooks]: [u1] })
    const old = { ...change } as Partial<FormChange>
    delete old.replacedLinks
    expect(() => undoFormSubmit(old as FormChange)).not.toThrow()
    expect(redoFormSubmit(old as FormChange)).toBe(true)
    // Nonsense in the list is left out, not trusted
    expect(() => undoFormSubmit({ ...change, replacedLinks: [{ removed: { typeId: 'x' }, by: null }] } as unknown as FormChange)).not.toThrow()
  })
})

describe('the link back to the record a form was started from (findings 2 and 7)', () => {
  // A "Renew and pay" form with no question for the book, started from the book's Desk log block (backward from the book)
  const amountOnly = () => saveForm({ grid_id: pay.gridId, name: 'Quick renewal', fields: [
    { kind: 'column', columnId: amount, also: toPaid('subtract', fines) },
    { kind: 'column', columnId: through, also: toPaid('later') },
  ] })
  const backTo = (rowId: number) => ({ typeId: linkTypeId(), direction: 'backward' as const, rowId })
  const linkTypeId = () => (t.db.prepare('SELECT id FROM link_types WHERE from_grid_id = ? AND to_grid_id = ?').get(pay.gridId, book.gridId) as { id: number }).id

  it('is made in the same save, before the answers are passed on, so they reach the book', () => {
    const u = book.rowIds[0]!
    setCell(u, fines, '115')
    const change = submitForm(amountOnly().id, null, { [amount]: '105', [through]: '2026-03-31' }, {}, backTo(u))
    expect(hasLink(linkTypeId(), change.rowId, u)).toBe(true)
    expect(cell(u, fines)).toBe('10')
    expect(cell(u, paid)).toBe('2026-03-31')

    undoFormSubmit(change)
    expect(cell(u, fines)).toBe('115')
    expect(cell(u, paid)).toBeNull()
    expect(trashed(change.rowId)).toBe(true)
    expect(redoFormSubmit(change)).toBe(true)
    expect(cell(u, fines)).toBe('10')
    expect(hasLink(linkTypeId(), change.rowId, u)).toBe(true)
  })

  it('undo, redo and undo again leave no "linked" or "unlinked" notes behind, even where the link keeps a history of changes', () => {
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ link_type_id: linkTypeId(), direction: 'backward', log_changes: true }), backLink)
    const u = book.rowIds[0]!
    const change = submitForm(amountOnly().id, null, { [amount]: '5' }, {}, backTo(u))
    undoFormSubmit(change)
    redoFormSubmit(change)
    undoFormSubmit(change)
    expect(notesOn(u).filter(n => /linked|cleared|set to/.test(n.content))).toEqual([])
  })

  it('is refused when the record is gone or on a list the link does not join, and left out on an update', () => {
    const u = book.rowIds[0]!
    const f = amountOnly()
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(book.rowIds[1]!)
    expect(() => submitForm(f.id, null, { [amount]: '5' }, {}, backTo(book.rowIds[1]!))).toThrow(/no longer available/)
    const first = submitForm(f.id, null, { [amount]: '5' }, {})
    // The other end of this link is a book, not a entry
    expect(() => submitForm(f.id, null, { [amount]: '5' }, {}, backTo(first.rowId))).toThrow(FormError)
    expect(() => submitForm(f.id, null, { [amount]: '5' }, {}, { ...backTo(u), direction: 'forward' })).toThrow(FormError)
    expect(() => submitForm(f.id, null, { [amount]: '5' }, {}, { ...backTo(u), typeId: 999999 })).toThrow(FormError)
    // Nothing was added by the refused saves
    expect((t.db.prepare('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?').get(pay.gridId) as { n: number }).n).toBe(1)
    submitForm(f.id, first.rowId, { [amount]: '6' }, {}, backTo(u))
    expect(hasLink(linkTypeId(), first.rowId, u)).toBe(false)
  })
})

describe('an edit passes on only the answers it changed (finding 3)', () => {
  it('"copy": editing an older entry\'s other answers doesn\'t put its method back over a newer one', () => {
    const f = entryForm({ method: toPaid('copy', notes) })
    const u = book.rowIds[0]!
    const a = submitForm(f.id, null, { [bookLink]: [u], [method]: 'Cash' })
    submitForm(f.id, null, { [bookLink]: [u], [method]: 'Card' })
    expect(cell(u, notes)).toBe('Card')
    const edit = submitForm(f.id, a.rowId, { [bookLink]: [u], [payName]: 'Fixed the name', [method]: 'Cash' })
    expect(cell(u, notes)).toBe('Card')
    expect(edit.carried).toEqual([])
    // Changing the method itself does pass it on
    submitForm(f.id, a.rowId, { [bookLink]: [u], [method]: 'Check' })
    expect(cell(u, notes)).toBe('Check')
  })

  it('"later": a date corrected by hand stays when the entry is edited for something else', () => {
    const f = laterForm()
    const u = book.rowIds[0]!
    const a = submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    setCell(u, paid, '2026-02-28')
    submitForm(f.id, a.rowId, { [bookLink]: [u], [payName]: 'Note', [through]: '2026-03-31' })
    expect(cell(u, paid)).toBe('2026-02-28')
  })
})

describe('a carried write is an edit like one in the table (finding 4)', () => {
  beforeEach(() => rematerialize.mockClear())

  it('writes the "Keep a history of changes" note, voids it on undo and brings it back on redo, without adding more', () => {
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ log_changes: true }), paid)
    const u = book.rowIds[0]!
    setCell(u, paid, '2026-01-31')
    const change = submitForm(laterForm().id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    const [note] = notesOn(u)
    expect(notesOn(u)).toHaveLength(1)
    expect(note!.content).toMatch(/^Due back changed from .+ to .+$/)
    expect(change.carried[0]!.noteId).toBe(note!.id)
    undoFormSubmit(change)
    expect(notesOn(u)).toHaveLength(1)
    expect(notesOn(u)[0]!.voided_at).not.toBeNull()
    redoFormSubmit(change)
    expect(notesOn(u)).toEqual([{ ...note!, voided_at: null }])
    undoFormSubmit(change)
    expect(notesOn(u)).toHaveLength(1)
    expect(notesOn(u)[0]!.voided_at).not.toBeNull()
  })

  it('keeps a first value in the history where the column keeps a history of changes, or holds an amount', () => {
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ log_changes: true }), paid)
    const u = book.rowIds[0]!
    submitForm(entryForm({ through: toPaid('later'), amount: toPaid('copy', fines) }).id, null, { [bookLink]: [u], [through]: '2026-03-31', [amount]: '40' })
    expect(historyCount(u, paid)).toBe(1)
    expect(historyCount(u, fines)).toBe(1)
  })

  it('updates a date\'s repeating appointments, as a date edit does, on save, undo and redo', () => {
    const u = book.rowIds[0]!
    const change = submitForm(laterForm().id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    expect(rematerialize).toHaveBeenCalledWith(u)
    rematerialize.mockClear()
    undoFormSubmit(change)
    expect(rematerialize).toHaveBeenCalledWith(u)
    rematerialize.mockClear()
    redoFormSubmit(change)
    expect(rematerialize).toHaveBeenCalledWith(u)
    // An amount isn't a date
    rematerialize.mockClear()
    setCell(u, fines, '50')
    submitForm(subtractForm().id, null, { [bookLink]: [u], [amount]: '5' })
    expect(rematerialize).not.toHaveBeenCalled()
  })

  it('refuses the stage as a target, ignores a stored one, and the builder\'s helper leaves it out', () => {
    const stageCfg = JSON.stringify({ options: ['On shelf', 'On loan'], stage: { options: [{ value: 'On shelf' }, { value: 'On loan' }] }, log_changes: true })
    const bookStatus = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Status', 'dropdown', 11, ?)").run(book.gridId, stageCfg).lastInsertRowid)
    const payStatus = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Book status', 'dropdown', 11, ?)").run(pay.gridId, JSON.stringify({ options: ['On shelf', 'On loan'] })).lastInsertRowid)
    const also = { linkColumnId: bookLink, columnId: bookStatus, how: 'copy' as const }
    expect(() => saveForm({ grid_id: pay.gridId, name: 'S', fields: [{ kind: 'column', columnId: payStatus, also }, { kind: 'column', columnId: bookLink }] })).toThrow(/is the stage/)
    // Stored before the column became the stage: dropped on read, never written
    const f = saveForm({ grid_id: pay.gridId, name: 'S', fields: [{ kind: 'column', columnId: payStatus }, { kind: 'column', columnId: bookLink }] })
    t.db.prepare('UPDATE forms SET fields = ? WHERE id = ?').run(JSON.stringify([{ kind: 'column', columnId: payStatus, also }, { kind: 'column', columnId: bookLink }]), f.id)
    const u = book.rowIds[0]!
    expect(submitForm(f.id, null, { [bookLink]: [u], [payStatus]: 'On loan' }).carried).toEqual([])
    expect(cell(u, bookStatus)).toBeNull()
    expect(alsoTargetColumn({ column_type: 'dropdown', config: stageCfg })).toBe(false)
    expect(alsoTargetColumn({ column_type: 'dropdown', config: JSON.stringify({ options: ['A'] }) })).toBe(true)
    expect(alsoTargetColumn({ column_type: 'auto_number', config: null })).toBe(false)
  })
})

describe('"add it on": an amount added to a linked record\'s number', () => {
  const addForm = () => entryForm({ amount: toPaid('add', fines) })

  it('adds an amount above 0, counts a blank as 0, and stores a plain number', () => {
    const f = addForm()
    const [u1, u2] = book.rowIds as [number, number, number]
    setCell(u1, fines, '20.25')
    const change = submitForm(f.id, null, { [bookLink]: [u1, u2], [amount]: '$1,000.10' })
    expect(cell(u1, fines)).toBe('1020.35')
    expect(cell(u2, fines)).toBe('1000.1')
    expect(change.carried.map(c => [c.rowId, c.previous, c.next])).toEqual([[u1, '20.25', '1020.35'], [u2, null, '1000.1']])
    submitForm(f.id, null, { [bookLink]: [u1], [amount]: '0.1' })
    submitForm(f.id, null, { [bookLink]: [u1], [amount]: '0.2' })
    expect(cell(u1, fines)).toBe('1020.65')
  })

  it('leaves the target alone for a zero, negative or unreadable amount, or a target that isn\'t a number', () => {
    const f = addForm()
    const u = book.rowIds[0]!
    setCell(u, fines, '80')
    for (const bad of ['0', '-20']) expect(submitForm(f.id, null, { [bookLink]: [u], [amount]: bad }).carried).toEqual([])
    expect(cell(u, fines)).toBe('80')
    setCell(u, fines, 'about 80')
    expect(submitForm(f.id, null, { [bookLink]: [u], [amount]: '10' }).carried).toEqual([])
    expect(cell(u, fines)).toBe('about 80')
  })

  it('applies when the amount is first entered, not again on a later edit', () => {
    const f = entryForm({ through: toPaid('later'), amount: toPaid('add', fines) })
    const u = book.rowIds[0]!
    setCell(u, fines, '10')
    // Saved with no amount: the first time one is entered on that entry, it goes on
    const first = submitForm(f.id, null, { [bookLink]: [u], [through]: '2026-03-31' })
    expect(cell(u, fines)).toBe('10')
    submitForm(f.id, first.rowId, { [bookLink]: [u], [amount]: '15', [through]: '2026-03-31' })
    expect(cell(u, fines)).toBe('25')
    submitForm(f.id, first.rowId, { [bookLink]: [u], [amount]: '15', [through]: '2026-04-30' })
    submitForm(f.id, first.rowId, { [bookLink]: [u], [amount]: '40', [through]: '2026-04-30' })
    // Changed from 15 to 40 on the saved entry: the 25 more follows (form-carry.ts)
    expect(cell(u, fines)).toBe('50')
  })

  it('undo puts the number back, redo adds it again', () => {
    const f = addForm()
    const u1 = book.rowIds[0]!
    setCell(u1, fines, '5')
    const change = submitForm(f.id, null, { [bookLink]: [u1], [amount]: '7' })
    expect(cell(u1, fines)).toBe('12')
    undoFormSubmit(change)
    expect(cell(u1, fines)).toBe('5')
    expect(redoFormSubmit(change)).toBe(true)
    expect(cell(u1, fines)).toBe('12')
    undoFormSubmit(change)
    expect(cell(u1, fines)).toBe('5')
  })

  it('is refused onto a summary or calculated column, which is worked out and never stored, with a reason', () => {
    const lt = (t.db.prepare("SELECT id FROM link_types WHERE label_forward = 'Book'").get() as { id: number }).id
    const add = (name: string, type: string, config: object) => Number(t.db.prepare('INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, ?, 20, ?)')
      .run(book.gridId, name, type, JSON.stringify(config)).lastInsertRowid)
    const visits = add('Visits', 'summary', { summary: { link_type_id: lt, direction: 'backward', show: 'count' } })
    const owed = add('Owed with fee', 'formula', { formula: { expr: `[#${fines}] + 5`, result: 'currency', decimals: 2 } })
    for (const target of [visits, owed]) {
      for (const how of ['add', 'subtract', 'copy'] as const) {
        expect(() => entryForm({ amount: toPaid(how, target) })).toThrow(/worked out by Pulse from other columns, so a form can't update it/)
      }
    }
    expect(alsoTargetColumn({ column_type: 'summary', config: '{}' })).toBe(false)
    expect(alsoTargetColumn({ column_type: 'formula', config: '{}' })).toBe(false)
    // A stored "also" pointing at one (a hand-edited database) carries nothing and doesn't throw
    const f = addForm()
    t.db.prepare('UPDATE forms SET fields = ? WHERE id = ?').run(JSON.stringify([{ kind: 'column', columnId: bookLink }, { kind: 'column', columnId: amount, also: toPaid('add', owed) }]), f.id)
    const u = book.rowIds[0]!
    expect(submitForm(f.id, null, { [bookLink]: [u], [amount]: '10' }).carried).toEqual([])
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM cells WHERE column_id = ?').get(owed)).toEqual({ n: 0 })
  })

  it('is refused onto a column that isn\'t an amount, with a reason, and described in words', () => {
    expect(() => entryForm({ amount: toPaid('add', notes) })).toThrow(/add one on to the other/)
    expect(alsoFits('add', 'number', 'currency')).toBe(true)
    expect(alsoFits('add', 'date', 'number')).toBe(false)
    expect(alsoPhrase('add', 'Balance', 'site')).toBe('Also adds this on to Balance on the site')
  })
})
