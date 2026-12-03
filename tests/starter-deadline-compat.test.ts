/**
 * Regression coverage for deadline-column compatibility across portable forms,
 * portable stage stamps, date-based formulas, and longer sequence step labels.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/pulse-test-deadline-compat',
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {},
    exit: () => {},
    on: () => {},
    whenReady: () => Promise.resolve(),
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
    getDb: () => testDb.db,
    openDatabase: () => {},
    closeDatabase: () => {},
    resolveDatabasePath: () => '/tmp/test.db',
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
    upsertCell: (rowId: number, columnId: number, value: string | null) => testDb.db.prepare(
      `INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(rowId, columnId, value),
  }
})

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

import { applyStarter } from '../src/main/starters'
import { formulaInputKind } from '../src/shared/workedOut'
import { submitForm } from '../src/main/forms'

describe('starter deadline column compatibility', () => {
  beforeEach(() => { testDb = createTestDb() })
  afterEach(() => { cleanupTestDb(testDb) })

  it('imports forms (also/start/clear), stage stamps, formulas, and 80+ char sequence steps against deadline columns with 0 warnings', () => {
    const starter = {
      pulse_template: '2.0',
      type: 'workspace',
      id: 'deadline-compat-test',
      name: 'Deadline Compat Test',
      description: 'Verifies deadline columns across forms, stages, formulas, and sequence steps.',
      icon: 'clock',
      lists: [
        {
          key: 'units',
          name: 'Units',
          kind: 'thing',
          columns: [
            { name: 'Unit', column_type: 'text', position: 0, is_name_column: 1 },
            { name: 'Status', column_type: 'status', position: 1, config: JSON.stringify({ options: ['Open', 'Billed'] }) },
            { name: 'Paid through', column_type: 'date', position: 2 },
            { name: 'Checked on', column_type: 'date', position: 3, config: JSON.stringify({ alert_rule_name: 'Check due' }) },
            { name: 'Billed on', column_type: 'date', position: 4, config: JSON.stringify({ alert_rule_name: 'Check due' }) },
            { name: 'Days since billed', column_type: 'formula', position: 5, config: JSON.stringify({ formula: { text: 'today - [Billed on]', result: 'number', decimals: 0 } }) },
            { name: 'Past-due steps', column_type: 'deadline', position: 6, config: JSON.stringify({ alert_rule_name: 'Long steps' }) },
          ],
          alertRules: [
            {
              name: 'Check due',
              thresholds: JSON.stringify([{ daysBefore: 7, bgClass: '#facc15', label: 'Due soon' }, { daysBefore: 0, bgClass: '#dc2626', label: 'Due today' }]),
              kind: 'relative',
              rule_config: JSON.stringify({ kind: 'relative', anchorColumnId: { column: 'Paid through' }, offset: { days: 8, direction: 'after' } }),
            },
            {
              name: 'Long steps',
              thresholds: JSON.stringify([{ daysBefore: 7, bgClass: '#facc15', label: 'Due soon' }, { daysBefore: 0, bgClass: '#dc2626', label: 'Due today' }]),
              kind: 'sequence',
              rule_config: JSON.stringify({
                kind: 'sequence',
                anchorColumnId: { column: 'Paid through' },
                steps: [
                  { label: 'Step one', offset: { days: 5 } },
                  { label: 'Start the lien notice steps (run the military check again first; check your state law)', offset: { days: 30 } },
                ],
              }),
            },
          ],
          stage: {
            column: 'Status',
            options: [
              { value: 'Open' },
              { value: 'Billed', onEnter: { stampColumn: 'Billed on' } },
            ],
          },
        },
        {
          key: 'payments',
          name: 'Payments',
          kind: 'thing',
          columns: [
            { name: 'Note', column_type: 'text', position: 0, is_name_column: 1 },
            { name: 'Unit', column_type: 'link', position: 1 },
            { name: 'Pay date', column_type: 'date', position: 2 },
          ],
          links: [
            { to: 'units', label_forward: 'Unit', label_backward: 'Payments', cardinality: 'many_to_one' as const },
          ],
          forms: [
            {
              name: 'Paid in full',
              fields: [
                { kind: 'column' as const, column: 'Unit' },
                { kind: 'column' as const, column: 'Pay date', also: { link: 'Unit', column: 'Checked on', how: 'copy' as const } },
              ],
              clear: { link: 'Unit', columns: ['Checked on'] },
            },
          ],
        },
        {
          key: 'history',
          name: 'History',
          kind: 'thing',
          columns: [
            { name: 'Record', column_type: 'text', position: 0, is_name_column: 1 },
            { name: 'Unit', column_type: 'link', position: 1 },
            { name: 'Checked on', column_type: 'date', position: 2 },
          ],
          links: [
            { to: 'units', label_forward: 'Unit', label_backward: 'Past records', cardinality: 'many_to_one' as const },
          ],
          forms: [
            {
              name: 'Archive record',
              fields: [
                { kind: 'column' as const, column: 'Unit' },
                { kind: 'column' as const, column: 'Checked on', start: { link: 'Unit', column: 'Checked on' } },
              ],
              clear: { link: 'Unit', columns: ['Checked on'] },
            },
          ],
        },
      ],
      sampleData: {
        records: {
          units: [{ Unit: 'A-101', Status: 'Open', 'Paid through': '2026-01-01' }],
        },
        stepsDone: [
          { record: 'units#0', column: 'Past-due steps', steps: 1 },
        ],
      },
    }

    const tmpFile = join(tmpdir(), `pulse-deadline-compat-${Date.now()}.pulse`)
    writeFileSync(tmpFile, JSON.stringify(starter), 'utf8')
    let res
    try {
      res = applyStarter({ filePath: tmpFile }, {
        lists: ['units', 'payments', 'history'],
        applyWords: false,
        applyFeatures: true,
        sampleData: true,
      })
    } finally {
      try { unlinkSync(tmpFile) } catch { /* ignore */ }
    }
    expect(res.warnings).toEqual([])

    const checkedCol = testDb.db.prepare("SELECT id, column_type FROM columns WHERE grid_id = ? AND name = 'Checked on'").get(res.gridIds.units) as { id: number; column_type: string }
    expect(checkedCol.column_type).toBe('deadline')
    expect(formulaInputKind({ column_type: 'deadline', config: '{}' })).toBe('date')

    // Submitting a form can clear a linked deadline column cleanly
    const form = testDb.db.prepare("SELECT id FROM forms WHERE name = 'Paid in full'").get() as { id: number }
    const unitRow = testDb.db.prepare("SELECT id FROM rows WHERE grid_id = ?").get(res.gridIds.units) as { id: number }
    const unitLinkCol = testDb.db.prepare("SELECT id FROM columns WHERE grid_id = ? AND name = 'Unit'").get(res.gridIds.payments) as { id: number }
    testDb.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(unitRow.id, checkedCol.id, '2026-01-05')
    submitForm(form.id, null, { [unitLinkCol.id]: [unitRow.id] }, {})
    const afterClear = testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(unitRow.id, checkedCol.id) as { value: string | undefined } | undefined
    expect(afterClear?.value ?? null).toBeNull()
  })
})
