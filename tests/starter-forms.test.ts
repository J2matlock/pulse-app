/** Forms in starters and shared workspaces (W08 §6): by column name, resolved on apply. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

let testDb: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  // upsertCell is overridden too: the real one reaches its own (closed) connection, not getDb above
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql),
    upsertCell: (rowId: number, columnId: number, value: string | null) => testDb.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { parseStarter } from '../src/shared/starters/schema'
import { readTemplate } from './templateFixtures'
import { listForms } from '../src/main/forms'

let dir: string
beforeEach(() => { testDb = createTestDb(); dir = mkdtempSync(join(tmpdir(), 'pulse-starter-forms-')) })
afterEach(() => { cleanupTestDb(testDb); rmSync(dir, { recursive: true, force: true }) })
const fileSource = (data: unknown) => { const filePath = join(dir, `s-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(filePath, JSON.stringify(data)); return { filePath } }

const shop = {
  pulse_template: '2.0', type: 'workspace', id: 'shop', name: 'Shop', description: 'Vehicles', icon: 'wrench',
  lists: [{
    key: 'vehicles', name: 'Vehicles', kind: 'thing',
    columns: [{ name: 'Vehicle', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Mileage', column_type: 'number', position: 1 }],
    forms: [{ name: 'Check-in', log_activity_type: 'note', fields: [
      { kind: 'column', column: 'vehicle', required: true }, { kind: 'column', column: 'Mileage', width: 'half' },
      { kind: 'column', column: 'Plate' }, { kind: 'note', label: 'Concerns?' },
    ] }],
  }],
}
const opts = { lists: ['vehicles'], applyWords: false, applyFeatures: false, sampleData: false }

describe('forms in starter files', () => {
  it('apply with columns found by name, leaving out ones the list lacks', async () => {
    expect(parseStarter(shop)).toMatchObject({ ok: true })
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter(fileSource(shop), opts)
    expect(res.warnings).toEqual(['The form "Check-in" in Vehicles left out Plate, which isn\'t a column there.'])
    const [f] = listForms(res.gridIds.vehicles!)
    expect(f).toMatchObject({ name: 'Check-in', log_activity_type: 'note' })
    expect(f!.fields.map(x => x.kind === 'column' ? `col:${x.required ? 'req' : ''}${x.width ?? ''}` : x.kind)).toEqual(['col:req', 'col:half', 'note'])
  })

  it('survive sharing the workspace', async () => {
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    applyStarter(fileSource(shop), opts)
    const shared = exportWorkspaceStarter()
    expect(shared.lists![0]!.forms).toEqual([{ name: 'Check-in', log_activity_type: 'note', fields: [
      { kind: 'column', column: 'Vehicle', required: true }, { kind: 'column', column: 'Mileage', width: 'half' }, { kind: 'note', label: 'Concerns?' },
    ] }])
  })

  it('a template file can bring a form, applied after its links so link questions resolve', async () => {
    const library = readTemplate('library')
    expect(parseStarter(library)).toMatchObject({ ok: true })
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter(fileSource(library), { lists: ['books', 'members', 'desk-log'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(res.warnings).toEqual([])
    const [f] = listForms(res.gridIds['desk-log']!)
    expect(f!.name).toBe('Renew and pay')
    const col = (grid: number, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
    const book = col(res.gridIds['desk-log']!, 'Book')
    expect(f!.fields.filter(x => x.kind === 'column' && x.also).map(x => x.kind === 'column' && x.also)).toEqual([
      { linkColumnId: book, columnId: col(res.gridIds.books!, 'Due back'), how: 'later' },
      { linkColumnId: book, columnId: col(res.gridIds.books!, 'Fines owed'), how: 'subtract' },
      { linkColumnId: book, columnId: col(res.gridIds.books!, 'Shelf'), how: 'copy' },
    ])
  })
})

const library = (also: unknown, extra: Record<string, unknown> = {}) => ({
  pulse_template: '2.0', type: 'workspace', id: 'library', name: 'Library', description: 'Books', icon: 'book-open',
  lists: [
    { key: 'books', name: 'Books', kind: 'thing',
      columns: [{ name: 'Title', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Due back', column_type: 'date', position: 1 }, { name: 'Fines owed', column_type: 'currency', position: 2 }, { name: 'Number', column_type: 'auto_number', position: 3 }] },
    { key: 'desk-log', name: 'Desk log', kind: 'thing',
      columns: [{ name: 'Entry', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Paid', column_type: 'currency', position: 1 }, { name: 'Renewed until', column_type: 'date', position: 2 }],
      links: [{ to: 'books', label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_one' }],
      forms: [{ name: 'Renew and pay', fields: [
        { kind: 'column', column: 'Entry' }, { kind: 'column', column: 'book' },
        { kind: 'column', column: 'Paid', ...extra },
        { kind: 'column', column: 'Renewed until', ...(also ? { also } : {}) },
      ] }] },
  ],
})
const libraryOpts = { lists: ['books', 'desk-log'], applyWords: false, applyFeatures: false, sampleData: false }

describe('a form answer that also updates a linked record, in starters', () => {
  it('is read from names and kept as ids, and link questions now resolve too', async () => {
    const file = library({ link: 'Book', column: 'due back', how: 'later' })
    expect(parseStarter(file)).toMatchObject({ ok: true })
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter(fileSource(file), libraryOpts)
    expect(res.warnings).toEqual([])
    const [f] = listForms(res.gridIds['desk-log']!)
    const col = (grid: number, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
    expect(f!.fields).toHaveLength(4)
    expect(f!.fields[1]).toMatchObject({ kind: 'column', columnId: col(res.gridIds['desk-log']!, 'Book') })
    expect(f!.fields[3]).toMatchObject({ also: { linkColumnId: col(res.gridIds['desk-log']!, 'Book'), columnId: col(res.gridIds.books!, 'Due back'), how: 'later' } })
  })

  it('keep the field and warn when it can\'t be resolved', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const cases: Array<[unknown, RegExp]> = [
      [{ link: 'Borrower', column: 'Due back', how: 'later' }, /won't also update "Due back": "Borrower" isn't a link/],
      [{ link: 'Book', column: 'Shelf date', how: 'later' }, /"Shelf date" isn't a column .* at the other end of "Book"/],
      [{ link: 'Book', column: 'Number', how: 'copy' }, /"Number" is filled in by Pulse/],
      [{ link: 'Book', column: 'Fines owed', how: 'later' }, /"Fines owed" both need to be dates/],
    ]
    for (const [also, why] of cases) {
      const res = applyStarter(fileSource(library(also)), libraryOpts)
      expect(res.warnings).toHaveLength(1)
      expect(res.warnings[0]).toMatch(why)
      const [f] = listForms(res.gridIds['desk-log']!)
      expect(f!.fields).toHaveLength(4)
      expect(f!.fields.some(x => x.kind === 'column' && x.also)).toBe(false)
    }
  })

  it('"add" on an amount is read from the file, applied, and written back out by name', async () => {
    const file = library(undefined, { also: { link: 'Book', column: 'Fines owed', how: 'add' } })
    expect(parseStarter(file)).toMatchObject({ ok: true })
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    const { submitForm } = await import('../src/main/forms')
    const res = applyStarter(fileSource(file), libraryOpts)
    expect(res.warnings).toEqual([])
    const [f] = listForms(res.gridIds['desk-log']!)
    const id = (grid: number, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
    expect(f!.fields[2]).toMatchObject({ also: { columnId: id(res.gridIds.books!, 'Fines owed'), how: 'add' } })
    const bookRow = Number(testDb.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 0)').run(res.gridIds.books).lastInsertRowid)
    submitForm(f!.id, null, { [id(res.gridIds['desk-log']!, 'Book')]: [bookRow], [id(res.gridIds['desk-log']!, 'Paid')]: '12' })
    expect((testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(bookRow, id(res.gridIds.books!, 'Fines owed')) as { value: string }).value).toBe('12')
    const out = exportWorkspaceStarter()
    const desk = out.lists!.find(l => l.name === 'Desk log')!
    expect(desk.forms![0]!.fields[2]).toEqual({ kind: 'column', column: 'Paid', also: { link: 'Book', column: 'Fines owed', how: 'add' } })
  })

  it('is refused by the file check when its how is not one it knows', () => {
    expect(parseStarter(library({ link: 'Book', column: 'Due back', how: 'sideways' }))).toMatchObject({ ok: false })
    expect(parseStarter(library({ link: 'Book', column: 'Due back' }))).toMatchObject({ ok: false })
  })

  it('survives sharing the workspace, by names, and comes back in on import', async () => {
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    applyStarter(fileSource(library({ link: 'Book', column: 'Due back', how: 'later' })), libraryOpts)
    const shared = exportWorkspaceStarter()
    const desk = shared.lists!.find(l => l.name === 'Desk log')!
    expect(desk.forms![0]!.fields.map(x => x.kind === 'column' ? x.column : x.kind)).toEqual(['Entry', 'Book', 'Paid', 'Renewed until'])
    expect(desk.forms![0]!.fields[3]).toEqual({ kind: 'column', column: 'Renewed until', also: { link: 'Book', column: 'Due back', how: 'later' } })
    expect(parseStarter(shared)).toMatchObject({ ok: true })

    // Into a fresh workspace
    cleanupTestDb(testDb); testDb = createTestDb()
    const res = applyStarter(fileSource(shared), { ...libraryOpts, lists: shared.lists!.map(l => l.key) })
    expect(res.warnings).toEqual([])
    const [f] = listForms(res.gridIds[desk.key]!)
    expect(f!.fields[3]).toMatchObject({ also: { how: 'later' } })
  })

  it('drops quietly, on export, an "also" whose column is gone', async () => {
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    const res = applyStarter(fileSource(library({ link: 'Book', column: 'Due back', how: 'later' })), libraryOpts)
    testDb.db.prepare("DELETE FROM columns WHERE grid_id = ? AND name = 'Due back'").run(res.gridIds.books)
    const desk = exportWorkspaceStarter().lists!.find(l => l.name === 'Desk log')!
    expect(desk.forms![0]!.fields[3]).toEqual({ kind: 'column', column: 'Renewed until' })
  })

  it('a starter form carrying one works end to end when its form is filled in', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const { submitForm } = await import('../src/main/forms')
    const res = applyStarter(fileSource(library({ link: 'Book', column: 'Due back', how: 'later' })), libraryOpts)
    const bookRow = Number(testDb.db.prepare("INSERT INTO rows (grid_id, position) VALUES (?, 0)").run(res.gridIds.books).lastInsertRowid)
    const [f] = listForms(res.gridIds['desk-log']!)
    const id = (name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(res.gridIds['desk-log'], name) as { id: number }).id
    submitForm(f!.id, null, { [id('Book')]: [bookRow], [id('Renewed until')]: '2026-05-31' })
    const due = (testDb.db.prepare("SELECT c.value FROM cells c JOIN columns k ON k.id = c.column_id WHERE c.row_id = ? AND k.name = 'Due back'").get(bookRow) as { value: string }).value
    expect(due).toBe('2026-05-31')
  })
})
