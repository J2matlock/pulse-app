// @vitest-environment jsdom
/**
 * "Must be filled in" has one truth (src/shared/requiredFields.ts): the
 * column's settings. A template file says `is_required: 1`; every column a
 * file makes must be treated as required exactly when the file says so: the
 * Missing information report lists a blank one, the cell shows "Missing",
 * and a form asks for it. Before this, applying a file wrote only
 * columns.is_required, which nothing read.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest'
import React from 'react'
import { render, cleanup } from '@testing-library/react'
import { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir: t } = require('os'); const { join: j } = require('path'); return j(t(), 'pulse-test-required') },
    getName: () => 'Pulse Test', getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} }, requestSingleInstanceLock: () => true,
    quit: () => {}, exit: () => {}, on: () => {}, whenReady: () => Promise.resolve(),
  },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true, filePath: undefined }) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => testDb.db, openDatabase: () => {}, closeDatabase: () => {},
    resolveDatabasePath: () => '/tmp/test.db',
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
    registerCloseHook: () => {},
  }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter, loadStarter, exportWorkspaceStarter } from '../src/main/starters'
import { planStarterUpdate, applyStarterUpdate } from '../src/main/starter-update'
import { applyPulseToNewGrid, applyPulseToExistingGrid, exportGridAsPulse, type PulseFile } from '../src/main/templates'
import { getMissingInfo } from '../src/main/missing-info'
import { saveForm, submitForm, FormError } from '../src/main/forms'
import { starterLists, type Starter } from '../src/shared/starters/schema'
import { canBeRequired, isRequiredColumn } from '../src/shared/requiredFields'
import { columnTraits } from '../src/shared/columnTraits'
import { formShowsOnly } from '../src/shared/forms'
import { CellDisplay } from '../src/renderer/components/grid/CellDisplay'
import type { Column } from '../src/shared/types'
import { setWords } from './renderer/vocabFixture'

const FIXTURES = join(__dirname, 'fixtures', 'templates')
const db = () => testDb.db

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-required-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb(); setWords() })
afterEach(() => { cleanup(); cleanupTestDb(testDb) })

const fileOf = (data: unknown): { filePath: string } => {
  const filePath = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`)
  writeFileSync(filePath, JSON.stringify(data))
  return { filePath }
}
const settingsOf = (config: string | undefined): Record<string, unknown> => { try { return JSON.parse(config || '{}') as Record<string, unknown> } catch { return {} } }

/** What the file says, read here on its own (not through the app's helper) */
const fileSays = (c: { is_required?: number; config?: string }, madeType: string): boolean =>
  columnTraits(madeType).requirable && (c.is_required === 1 || settingsOf(c.config).required === true)

const columnsOf = (gridId: number) => db().prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]

/** Every way the app can treat a column as required, for one list: name → [missing-info, cell, form, copy] */
function howTreated(gridId: number): Map<string, [boolean, boolean, boolean, boolean]> {
  const cols = columnsOf(gridId)
  const rowId = Number(db().prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 999, datetime('now'), datetime('now'))").run(gridId).lastInsertRowid)
  const report = getMissingInfo(gridId).find(g => g.gridId === gridId)
  const listed = new Set(report?.clients.find(c => c.rowId === rowId)?.missing ?? [])
  // One form with every question a form can ask of this list's columns, sent blank
  const asked = cols.filter(c => columnTraits(c.column_type).formFillable && !formShowsOnly(c.column_type) && c.column_type !== 'link')
  let formMissing = new Set<string>()
  if (asked.length) {
    const form = saveForm({ grid_id: gridId, name: `Check ${gridId}`, fields: asked.map(c => ({ kind: 'column' as const, columnId: c.id })) })
    try { submitForm(form.id, null, {}) } catch (err) {
      if (!(err instanceof FormError)) throw err
      const m = /^Please fill in: (.*)\.$/.exec(err.message)
      if (!m) throw err
      formMissing = new Set(m[1]!.split(', '))
    }
  }
  const out = new Map<string, [boolean, boolean, boolean, boolean]>()
  for (const c of cols) {
    if (c.column_type === 'link') continue
    let parsed: Record<string, unknown> | undefined
    try { parsed = JSON.parse(c.config || '{}') as Record<string, unknown> } catch { parsed = undefined }
    const { container, unmount } = render(<CellDisplay column={c} value={null} row={{}} allColumns={cols} parsedConfig={parsed} />)
    const cell = container.textContent === 'Missing'
    unmount()
    const inForm = asked.some(a => a.id === c.id) ? formMissing.has(c.name) : listed.has(c.name)
    out.set(c.name, [listed.has(c.name), cell, inForm, c.is_required === 1])
  }
  return out
}

/** Apply a template file and check every column it made */
function checkStarter(s: Starter, gridIds: Record<string, number>, variant?: string): number {
  let required = 0
  for (const l of starterLists(s, variant)) {
    const gridId = gridIds[l.key]
    if (gridId === undefined) continue
    const made = new Map(columnsOf(gridId).map(c => [c.name, c]))
    const treated = howTreated(gridId)
    for (const c of l.columns) {
      if (c.column_type === 'link') continue
      const col = made.get(c.name)!
      const expected = fileSays(c, col.column_type)
      if (expected) required++
      expect({ list: l.name, column: c.name, treated: treated.get(c.name) }).toEqual({ list: l.name, column: c.name, treated: [expected, expected, expected, expected] })
      expect(isRequiredColumn(col)).toBe(expected)
    }
  }
  return required
}

const applyAll = (src: { filePath: string }, variant?: string) => {
  const s = loadStarter(src)
  const res = applyStarter(src, { lists: starterLists(s, variant).map(l => l.key), applyWords: true, applyFeatures: true, sampleData: false, ...(variant ? { variant } : {}) })
  return { s, res }
}

const FIXTURE_FILES = readdirSync(FIXTURES).filter(f => f.endsWith('.pulse')).sort()

describe('a template file\'s required columns are required everywhere', () => {
  it('there are fixtures to check', () => { expect(FIXTURE_FILES.length).toBeGreaterThanOrEqual(7) })

  it.each(FIXTURE_FILES)('%s', (name) => {
    const { s, res } = applyAll({ filePath: join(FIXTURES, name) })
    checkStarter(s, res.gridIds)
  })

  it('the library file\'s required columns, name column or not, show "Missing" and are listed', () => {
    const { s, res } = applyAll({ filePath: join(FIXTURES, 'library.pulse') })
    expect(checkStarter(s, res.gridIds)).toBeGreaterThanOrEqual(3)
    const members = getMissingInfo(res.gridIds.members).find(g => g.gridId === res.gridIds.members)!
    expect(members.requiredColumns).toEqual(expect.arrayContaining(['Name', 'Phone']))
  })

  // Every way a file can say it, and the types that must refuse it
  const mixed = {
    pulse_template: '2.0', type: 'workspace', id: 'required-mix', name: 'Required mix', description: 'Test', icon: 'file',
    lists: [{
      key: 'people', name: 'People', kind: 'person',
      columns: [
        { name: 'Name', column_type: 'text', position: 0, is_name_column: 1, is_required: 1 },
        { name: 'Phone', column_type: 'phone', position: 1, is_required: 1, config: '{"note":"x"}' },
        { name: 'Born', column_type: 'date', position: 2, config: '{"required":true}' },
        { name: 'Town', column_type: 'text', position: 3, is_required: 0, config: '{"required":false}' },
        { name: 'Agreed', column_type: 'checkbox', position: 4, is_required: 1 },
        { name: 'Age', column_type: 'age_from_dob', position: 5, is_required: 1, config: '{"source_column_name":"Born"}' },
        { name: 'Days since', column_type: 'calculated_days', position: 6, is_required: 1, config: '{"source_column_name":"Born"}' },
        { name: 'Ref', column_type: 'auto_number', position: 7, is_required: 1 },
        { name: 'Count', column_type: 'number', position: 10 },
        { name: 'Sum', column_type: 'formula', position: 8, is_required: 1, config: '{"required":true,"formula":{"text":"[Count] + 1","result":"number","decimals":0}}' },
        { name: 'Mileage', column_type: 'odometer', position: 9, is_required: 1 },
      ],
    }],
  }

  it('is_required, settings from a saved file, and types that can\'t be missing (refused)', () => {
    const { s, res } = applyAll(fileOf(mixed))
    expect(checkStarter(s, res.gridIds)).toBe(4)
    const cols = new Map(columnsOf(res.gridIds.people!).map(c => [c.name, c]))
    // A calculation never carries the flag, even when the file's settings had it
    expect(settingsOf(cols.get('Sum')!.config ?? undefined).required).toBeUndefined()
    // A type this version doesn't know is kept as text, and text can be required
    expect(cols.get('Mileage')!.column_type).toBe('text')
    expect(isRequiredColumn(cols.get('Mileage')!)).toBe(true)
  })

  it('round-trips: apply, "Save my setup", apply again', () => {
    applyAll(fileOf(mixed))
    const shared = exportWorkspaceStarter()
    const people = shared.lists!.find(l => l.name === 'People')!
    expect(people.columns.filter(c => c.is_required).map(c => c.name).sort()).toEqual(['Born', 'Mileage', 'Name', 'Phone'])
    const before = columnsOf(db().prepare("SELECT id FROM grids WHERE name = 'People'").pluck().get() as number).filter(isRequiredColumn).map(c => c.name).sort()
    db().prepare("DELETE FROM grids WHERE name = 'People'").run()
    const again = applyAll(fileOf({ ...shared, lists: [people] }))
    checkStarter(again.s, again.res.gridIds)
    expect(columnsOf(again.res.gridIds[people.key]!).filter(isRequiredColumn).map(c => c.name).sort()).toEqual(before)
  })

  it('an update from the same file reports no change to "must be filled in"; a new mark is reported and honoured', () => {
    const { res } = applyAll(fileOf({ ...mixed, version: 1 }))
    const same = planStarterUpdate(loadStarter(fileOf({ ...mixed, version: 2 })))
    const details = same.groups.flatMap(g => g.items).filter(i => i.kind === 'column' && i.action !== 'kept').map(i => `${i.name}: ${i.detail ?? ''}`)
    expect(details.filter(d => /filled in|left blank/.test(d))).toEqual([])

    const next = { ...mixed, version: 3, lists: [{ ...mixed.lists[0]!, columns: mixed.lists[0]!.columns.map(c => c.name === 'Town' ? { ...c, is_required: 1 } : c) }] }
    const plan = planStarterUpdate(loadStarter(fileOf(next)))
    const town = plan.groups.flatMap(g => g.items).find(i => i.kind === 'column' && i.name === 'Town')!
    expect(town.detail).toMatch(/must be filled in/)
    applyStarterUpdate(loadStarter(fileOf(next)), { take: [] })
    const townCol = columnsOf(res.gridIds.people!).find(c => c.name === 'Town')!
    expect(isRequiredColumn(townCol)).toBe(true)
    expect(howTreated(res.gridIds.people!).get('Town')).toEqual([true, true, true, true])
  })

  it('single-list layout files (format 1.0): a new list, and columns added to an existing one', () => {
    const pulse: PulseFile = {
      pulse_template: '1.0', type: 'setup', name: 'Tool shed', description: null,
      columns: [
        { name: 'Tool', column_type: 'text', position: 0, is_name_column: 1, is_required: 1 },
        { name: 'Lent to', column_type: 'text', position: 1, is_required: 1 },
        { name: 'Bought', column_type: 'date', position: 2, config: '{"required":true}' },
        { name: 'Sharp', column_type: 'checkbox', position: 3, is_required: 1 },
      ],
      alert_rules: [], checklists: [],
    } as unknown as PulseFile
    const gridId = applyPulseToNewGrid(pulse)
    expect(columnsOf(gridId).filter(isRequiredColumn).map(c => c.name)).toEqual(['Tool', 'Lent to', 'Bought'])
    const t = howTreated(gridId)
    for (const [name, want] of [['Tool', true], ['Lent to', true], ['Bought', true], ['Sharp', false]] as const) expect(t.get(name)).toEqual([want, want, want, want])
    // Saved as a layout again, it says so in the file's own way
    expect(exportGridAsPulse(gridId).columns.filter(c => c.is_required).map(c => c.name)).toEqual(['Tool', 'Lent to', 'Bought'])

    const other = Number(db().prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('Shed 2', datetime('now'), datetime('now'))").run().lastInsertRowid)
    db().prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column) VALUES (?, 'Tool', 'text', 0, 1)").run(other)
    applyPulseToExistingGrid(pulse, other)
    expect(columnsOf(other).filter(isRequiredColumn).map(c => c.name)).toEqual(['Lent to', 'Bought'])
  })

  it('checkbox and worked-out types never count as required, whatever their settings say', () => {
    for (const type of ['checkbox', 'summary', 'formula', 'calculated_days', 'age_from_dob', 'auto_number', 'deadline', 'link', 'file_count']) {
      expect(canBeRequired(type)).toBe(false)
      expect(isRequiredColumn({ column_type: type, config: '{"required":true}' })).toBe(false)
    }
  })
})

describe('nothing reads the is_required copy', () => {
  it('no source outside the migrations reads columns.is_required', () => {
    const files: string[] = []
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) { if (!p.endsWith(join('main', 'migrations'))) walk(p) } else if (/\.tsx?$/.test(e.name)) files.push(p)
      }
    }
    walk(join(__dirname, '..', 'src'))
    const offenders: string[] = []
    for (const f of files) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (!line.includes('is_required')) return
        const sqlRead = /\b(SELECT|WHERE|AND|OR|ORDER BY)\b[^'`"]*\bis_required\b/.test(line) && !/\bSET\b/.test(line)
        // Reading it off a database row (a file's column entry is fine: requiredFields.ts and the 1.0 file conversion;
        // so is the help box's name for the file's key, 'column.is_required', in shared/help/coverage.ts)
        const propRead = /\.is_required\b/.test(line) && !f.endsWith('requiredFields.ts') && !/pulse\.columns\.map|c\.is_required \? \{ is_required: 1 \}/.test(line)
          && !(f.endsWith(join('help', 'coverage.ts')) && /'column\.is_required'/.test(line))
        if (sqlRead || propRead) offenders.push(`${f.split('/src/')[1]}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
