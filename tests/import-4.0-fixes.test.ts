/**
 * Import Wizard 4.0 Fixes — unit tests covering:
 * 1. Sample-row duplicate collision exclusion (`sample_rows`)
 * 2. Importing into `dropdown`, `status` (incl. Board `stage`), `number` (comma stripping),
 *    `currency` (accounting negatives, spaced signs, 1-decimal, €/£), `tag` (JSON array),
 *    and multi-`link` (comma round-trip + `"Smith, Jane"` target preservation)
 * 3. Creatable column types (`dropdown`, `status`, `tag`, `url`, `address`, `auto_number`),
 *    `startingWidth`, column name deduplication, and `applyDateRules` width widening
 * 4. `isNameHeader` SMB/trade headers and non-date/non-number fallback in `autoMatchColumns`
 * 5. Skipping hidden/veryHidden `.xlsx` sheets and header coverage weighting in `detectHeaderRow`
 * 6. `ImportResult.createdColumnIds` / `createdLinkedRowIds` and full `IMPORT_UNDO` cleanup
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import ExcelJS from 'exceljs'
import { writeFileSync, rmSync, mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
let testDb: TestDb

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => join(tmpdir(), 'pulse-import-40-mock', name),
    getName: () => 'Pulse Test',
    getVersion: () => '4.0.0',
    whenReady: () => Promise.resolve(),
    commandLine: { appendSwitch: () => {} },
    on: () => {},
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
    on: () => {},
  },
  BrowserWindow: class {
    static getAllWindows() { return [] }
  },
  dialog: { showMessageBoxSync: () => 0 },
  shell: {},
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

vi.mock('electron-store', () => ({
  default: class {
    private d = new Map<string, unknown>()
    get(k: string, dv?: unknown) { return this.d.has(k) ? this.d.get(k) : dv }
    set(k: string | Record<string, unknown>, v?: unknown) {
      if (typeof k === 'object') {
        for (const [key, val] of Object.entries(k)) this.d.set(key, val)
      } else {
        this.d.set(k, v)
      }
    }
    has(k: string) { return this.d.has(k) }
    delete(k: string) { this.d.delete(k) }
  },
}))

vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => testDb.db,
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
  }
})

vi.mock('../src/main/auth', () => ({
  isPasswordSetup: () => true,
  getDbKey: () => Buffer.from('a'.repeat(64), 'hex'),
  getAutoLockMinutes: () => 30,
  lockApp: vi.fn(),
}))

import { IPC } from '../src/shared/ipc-channels'
import { isNameHeader } from '../src/shared/listWords'
import { parseImportFile, autoMatchColumns, executeImport, detectHeaderRow, clearImportCache } from '../src/main/import'
import { markSampleRows } from '../src/main/sample-data'
import { setupLink } from '../src/main/links'
import { applyDateRules } from '../src/main/starters'
import { registerExportHandlers } from '../src/main/ipc/ipc-export'

let dir: string

beforeEach(() => {
  testDb = createTestDb()
  dir = mkdtempSync(join(tmpdir(), 'pulse-import-40-'))
  clearImportCache()
  handlers.clear()
  registerExportHandlers()
})

afterEach(() => {
  clearImportCache()
  cleanupTestDb(testDb)
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
})

function writeCsv(name: string, content: string): string {
  const p = join(dir, name)
  writeFileSync(p, content, 'utf-8')
  return p
}

function makeGrid(
  name: string,
  columns: Array<{ name: string; type?: string; isName?: boolean; config?: string; width?: number }>,
): { gridId: number; columnIds: number[] } {
  const gridId = Number(
    testDb.db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))").run(name).lastInsertRowid,
  )
  const columnIds = columns.map((c, i) => Number(
    testDb.db.prepare(
      'INSERT INTO columns (grid_id, name, column_type, position, is_name_column, width, config, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime(\'now\'))',
    ).run(gridId, c.name, c.type ?? 'text', i, c.isName ? 1 : 0, c.width ?? 150, c.config ?? '{}').lastInsertRowid,
  ))
  return { gridId, columnIds }
}

function insertSeedRow(gridId: number, cells: Array<{ colId: number; value: string }>, pos = 0): number {
  const rowId = Number(
    testDb.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))").run(gridId, pos).lastInsertRowid,
  )
  const ins = testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
  for (const c of cells) ins.run(rowId, c.colId, c.value)
  const nameCol = testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND is_name_column = 1').get(gridId) as { id: number } | undefined
  const nameVal = nameCol ? cells.find(c => c.colId === nameCol.id)?.value : undefined
  if (nameVal) testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run(nameVal, rowId)
  return rowId
}

function invokeIpc(channel: string, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`No handler for ${channel}`)
  const topFrame = { url: 'app://bundle/index.html', parent: null }
  const fakeEvent = { senderFrame: { ...topFrame, top: topFrame }, sender: { getURL: () => 'app://bundle/index.html' } }
  return fn(fakeEvent, ...args)
}

describe('1. Sample-data duplicate collision', () => {
  it('never skips real user records ("Unit 101", "Site 1") as duplicates of sample_rows', async () => {
    const { gridId, columnIds } = makeGrid('Units', [
      { name: 'Unit #', isName: true },
      { name: 'Tenant' },
    ])
    const sample1 = insertSeedRow(gridId, [{ colId: columnIds[0]!, value: 'Unit 101' }, { colId: columnIds[1]!, value: 'Sample Tenant' }], 0)
    const sample2 = insertSeedRow(gridId, [{ colId: columnIds[0]!, value: 'Site 1' }, { colId: columnIds[1]!, value: 'Demo Person' }], 1)
    markSampleRows([sample1, sample2])
    // Also add one real row to verify real duplicates ARE still skipped
    insertSeedRow(gridId, [{ colId: columnIds[0]!, value: 'Unit 202' }, { colId: columnIds[1]!, value: 'Real Tenant' }], 2)

    const csvPath = writeCsv('units.csv', 'Unit #,Tenant\nUnit 101,Alice Wong\nSite 1,Bob Patel\nUnit 202,Duplicate Real\n')
    const preview = await parseImportFile(csvPath)
    const result = await executeImport({
      gridId,
      filePath: csvPath,
      cleanData: true,
      duplicateStrategy: 'by_name',
      columnMappings: [
        { sourceIndex: 0, action: columnIds[0]! },
        { sourceIndex: 1, action: columnIds[1]! },
      ],
    }, preview)

    expect(result.imported).toBe(2)
    expect(result.skipped).toBe(1)
    expect(result.skippedNames).toEqual(['Unit 202'])

    const importedTenants = (testDb.db.prepare(
      'SELECT c.value FROM cells c WHERE c.column_id = ? AND c.row_id IN (SELECT value FROM json_each(?)) ORDER BY c.row_id',
    ).all(columnIds[1]!, JSON.stringify(result.newRowIds)) as Array<{ value: string }>).map(r => r.value)
    expect(importedTenants).toEqual(['Alice Wong', 'Bob Patel'])
  })
})

describe('2. Column value normalization and options registration', () => {
  it('case-matches existing dropdown/status options and auto-appends new options (incl. Board stage)', async () => {
    const initialStatusCfg = JSON.stringify({
      options: [
        { label: 'Active', color: '#22c55e' },
        { label: 'Pending', color: '#eab308' },
      ],
      stage: {
        options: [{ value: 'Active' }, { value: 'Pending' }],
      },
    })
    const initialDropCfg = JSON.stringify({ options: ['Monthly', 'Annual'] })
    const { gridId, columnIds } = makeGrid('Leases', [
      { name: 'Tenant', isName: true },
      { name: 'Stage', type: 'status', config: initialStatusCfg },
      { name: 'Billing', type: 'dropdown', config: initialDropCfg },
    ])

    const csvPath = writeCsv(
      'leases.csv',
      'Tenant,Stage,Billing\nAna,active,monthly\nBen,Past Due,Quarterly\nCara,PAST DUE,ANNUAL\n',
    )
    const preview = await parseImportFile(csvPath)
    const result = await executeImport({
      gridId,
      filePath: csvPath,
      cleanData: true,
      duplicateStrategy: 'none',
      columnMappings: [
        { sourceIndex: 0, action: columnIds[0]! },
        { sourceIndex: 1, action: columnIds[1]! },
        { sourceIndex: 2, action: columnIds[2]! },
      ],
    }, preview)

    expect(result.imported).toBe(3)
    const stageValues = (testDb.db.prepare('SELECT value FROM cells WHERE column_id = ? ORDER BY row_id').all(columnIds[1]!) as Array<{ value: string }>).map(r => r.value)
    expect(stageValues).toEqual(['Active', 'Past Due', 'Past Due'])

    const dropValues = (testDb.db.prepare('SELECT value FROM cells WHERE column_id = ? ORDER BY row_id').all(columnIds[2]!) as Array<{ value: string }>).map(r => r.value)
    expect(dropValues).toEqual(['Monthly', 'Quarterly', 'Annual'])

    const updatedStatusCfg = JSON.parse(
      (testDb.db.prepare('SELECT config FROM columns WHERE id = ?').get(columnIds[1]!) as { config: string }).config,
    ) as { options: Array<{ label: string; color: string }>; stage: { options: Array<{ value: string }> } }
    expect(updatedStatusCfg.options.map(o => o.label)).toEqual(['Active', 'Pending', 'Past Due'])
    expect(updatedStatusCfg.options[0]!.color).toBe('#22c55e')
    expect(updatedStatusCfg.options[2]!.color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(updatedStatusCfg.stage.options.map(o => o.value)).toEqual(['Active', 'Pending', 'Past Due'])

    const updatedDropCfg = JSON.parse(
      (testDb.db.prepare('SELECT config FROM columns WHERE id = ?').get(columnIds[2]!) as { config: string }).config,
    ) as { options: string[] }
    expect(updatedDropCfg.options).toEqual(['Monthly', 'Annual', 'Quarterly'])
  })

  it('strips thousands-separator commas from valid numbers while preserving unparseable text', async () => {
    const { gridId, columnIds } = makeGrid('Inventory', [
      { name: 'Item', isName: true },
      { name: 'Qty', type: 'number' },
    ])
    const csvPath = writeCsv('qty.csv', 'Item,Qty\nBolts,"1,250"\nAdjustment,"-1,250.5"\nPlain,42\nNote,approx 5\n')
    const preview = await parseImportFile(csvPath)
    await executeImport({
      gridId,
      filePath: csvPath,
      cleanData: true,
      duplicateStrategy: 'none',
      columnMappings: [
        { sourceIndex: 0, action: columnIds[0]! },
        { sourceIndex: 1, action: columnIds[1]! },
      ],
    }, preview)

    const values = (testDb.db.prepare('SELECT value FROM cells WHERE column_id = ? ORDER BY row_id').all(columnIds[1]!) as Array<{ value: string }>).map(r => r.value)
    expect(values).toEqual(['1250', '-1250.5', '42', 'approx 5'])
  })

  it('detects accounting negatives, spaced currency signs, 1-decimal amounts, and €/£ as currency', async () => {
    const csvPath = writeCsv(
      'money.csv',
      'Name,AcctNeg,Spaced,OneDec,Euro,Pound\nA,($50.00),"$ 1,200.00",$12.5,€45.00,£19.99\nB,(25.00),$ 80.00,$9,€10,£5.5\n',
    )
    const preview = await parseImportFile(csvPath)
    expect(preview.detectedColumns.slice(1).map(c => c.detectedType)).toEqual([
      'currency', 'currency', 'currency', 'currency', 'currency',
    ])
  })

  it('formats tag values as JSON arrays and never flips two-tag cells as Last, First names', async () => {
    const { gridId, columnIds } = makeGrid('Contacts', [
      { name: 'Name', isName: true },
      { name: 'Tags', type: 'tag' },
    ])
    const csvPath = writeCsv('tags.csv', 'Name,Tags\nAlice,"VIP, Urgent"\nBob,"Wholesale; VIP"\nCara,"[""Existing""]"\n')
    const preview = await parseImportFile(csvPath)
    await executeImport({
      gridId,
      filePath: csvPath,
      cleanData: true,
      flipLastFirst: true,
      duplicateStrategy: 'none',
      columnMappings: [
        { sourceIndex: 0, action: columnIds[0]! },
        { sourceIndex: 1, action: columnIds[1]! },
      ],
    }, preview)

    const tagCells = (testDb.db.prepare('SELECT value FROM cells WHERE column_id = ? ORDER BY row_id').all(columnIds[1]!) as Array<{ value: string }>).map(r => r.value)
    expect(tagCells).toEqual(['["VIP","Urgent"]', '["Wholesale","VIP"]', '["Existing"]'])
  })

  it('splits multi-link CSV values on commas when needed while keeping exact "Smith, Jane" targets intact', async () => {
    const projects = makeGrid('Projects', [{ name: 'Project', isName: true }])
    const staff = makeGrid('Staff', [{ name: 'Name', isName: true }])
    insertSeedRow(staff.gridId, [{ colId: staff.columnIds[0]!, value: 'Jane Smith' }], 0)
    insertSeedRow(staff.gridId, [{ colId: staff.columnIds[0]!, value: 'Bob Lee' }], 1)
    insertSeedRow(staff.gridId, [{ colId: staff.columnIds[0]!, value: 'Smith, Jane' }], 2)

    const { columnIds: linkColIds } = setupLink(
      { from_grid_id: projects.gridId, to_grid_id: staff.gridId, label_forward: 'Assigned', label_backward: 'Projects', cardinality: 'many_to_many' },
      { showOnOther: false, logChanges: false },
    )

    const csvPath = writeCsv(
      'projects.csv',
      'Project,Assigned\nAlpha,"Jane Smith, Bob Lee"\nBeta,"Smith, Jane"\nGamma,"Jane Smith; Bob Lee"\n',
    )
    const preview = await parseImportFile(csvPath)
    await executeImport({
      gridId: projects.gridId,
      filePath: csvPath,
      cleanData: true,
      flipLastFirst: true,
      duplicateStrategy: 'none',
      columnMappings: [
        { sourceIndex: 0, action: projects.columnIds[0]! },
        { sourceIndex: 1, action: linkColIds[0]! },
      ],
    }, preview)

    const linkedFor = (proj: string) => (testDb.db.prepare(
      'SELECT s.display_name FROM record_links l JOIN rows p ON p.id = l.from_row_id JOIN rows s ON s.id = l.to_row_id WHERE p.display_name = ? ORDER BY s.id',
    ).all(proj) as Array<{ display_name: string }>).map(r => r.display_name)

    expect(linkedFor('Alpha')).toEqual(['Jane Smith', 'Bob Lee'])
    expect(linkedFor('Beta')).toEqual(['Smith, Jane'])
    expect(linkedFor('Gamma')).toEqual(['Jane Smith', 'Bob Lee'])
  })
})

describe('3. Creatable column types, widths, deduplication, and date rule widths', () => {
  it('creates dropdown, status, tag, url, address, and auto_number columns with proper config, width, and deduplicated names', async () => {
    const { gridId, columnIds } = makeGrid('Vendors', [
      { name: 'Vendor', isName: true },
      { name: 'Status', type: 'text' },
    ])
    const csvPath = writeCsv(
      'vendors.csv',
      'Vendor,Status,Category,Labels,Website,Address,Ticket #\nAcme,Active,Plumbing,"Preferred, Local",https://acme.example,10 Main St,0010\nBeta,Pending,Electrical,Local,https://beta.example,20 Oak Ave,\n',
    )
    const preview = await parseImportFile(csvPath)
    const result = await executeImport({
      gridId,
      filePath: csvPath,
      cleanData: true,
      duplicateStrategy: 'none',
      columnMappings: [
        { sourceIndex: 0, action: columnIds[0]! },
        { sourceIndex: 1, action: 'create', newName: 'Status', newType: 'status' },
        { sourceIndex: 2, action: 'create', newName: 'Category', newType: 'dropdown' },
        { sourceIndex: 3, action: 'create', newName: 'Labels', newType: 'tag' },
        { sourceIndex: 4, action: 'create', newName: 'Website', newType: 'url' },
        { sourceIndex: 5, action: 'create', newName: 'Address', newType: 'address' },
        { sourceIndex: 6, action: 'create', newName: 'Ticket #', newType: 'auto_number' },
      ],
    }, preview)

    expect(result.imported).toBe(2)
    expect(result.createdColumnIds).toHaveLength(6)

    const cols = testDb.db.prepare('SELECT id, name, column_type, width, config FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Array<{
      id: number; name: string; column_type: string; width: number; config: string
    }>
    const statusCreated = cols.find(c => c.column_type === 'status')!
    expect(statusCreated.name).toBe('Status 2')
    expect(statusCreated.width).toBeGreaterThanOrEqual(160)
    expect((JSON.parse(statusCreated.config) as { options: Array<{ label: string }> }).options.map(o => o.label)).toEqual(['Active', 'Pending'])

    const dropCreated = cols.find(c => c.column_type === 'dropdown')!
    expect((JSON.parse(dropCreated.config) as { options: string[] }).options).toEqual(['Plumbing', 'Electrical'])

    const autoCreated = cols.find(c => c.column_type === 'auto_number')!
    const autoCells = (testDb.db.prepare('SELECT value FROM cells WHERE column_id = ? ORDER BY row_id').all(autoCreated.id) as Array<{ value: string }>).map(r => r.value)
    expect(autoCells).toEqual(['0010', '0011'])
  })

  it('widens narrow date columns to at least 250px when applyDateRules attaches a deadline rule', () => {
    const { gridId, columnIds } = makeGrid('Permits', [
      { name: 'Site', isName: true },
      { name: 'Expires', type: 'date', width: 150 },
    ])
    applyDateRules(gridId, [{ columnId: columnIds[1]!, repeat: 'due' }])
    const col = testDb.db.prepare('SELECT width, config FROM columns WHERE id = ?').get(columnIds[1]!) as { width: number; config: string }
    expect(col.width).toBeGreaterThanOrEqual(250)
    expect(JSON.parse(col.config)).toHaveProperty('alert_rule_id')
  })
})

describe('4. SMB/trade isNameHeader & non-date fallback', () => {
  it('recognizes trade and SMB name headers', () => {
    for (const h of [
      'Customer', 'Customer Name', 'Company', 'Business', 'Business Name', 'Organization',
      'Tenant', 'Tenant Name', 'Renter', 'Vendor', 'Contact', 'Contact Name', 'Title',
      'Item', 'Item Name', 'Unit', 'Unit #', 'Unit number', 'Site', 'Property',
      'Driver', 'Driver Name', 'Horse', 'Vessel', 'Boat', 'Boat Name',
      'Grant', 'Project', 'Employee', 'Staff',
    ]) {
      expect(isNameHeader(h), h).toBe(true)
    }
    for (const nonName of ['First Name', 'Last Name', 'Client ID', 'Contact Phone', 'Start Date']) {
      expect(isNameHeader(nonName), nonName).toBe(false)
    }
  })

  it('autoMatchColumns maps trade headers to Name and avoids hijacking Column 0 when Column 0 is a date or amount', () => {
    const { gridId, columnIds } = makeGrid('Jobs', [{ name: 'Name', isName: true }])

    const withTenant = autoMatchColumns(gridId, ['Lease Start', 'Tenant', 'Monthly Rent'])
    expect(withTenant.map(m => m.action)).toEqual(['create', columnIds[0], 'create'])

    const fallback = autoMatchColumns(
      gridId,
      ['Order Date', 'Amount', 'Subcontractor'],
      [
        { index: 0, detectedType: 'date' },
        { index: 1, detectedType: 'currency' },
        { index: 2, detectedType: 'text' },
      ],
    )
    expect(fallback.map(m => m.action)).toEqual(['create', 'create', columnIds[0]])
  })
})

describe('5. Hidden .xlsx sheets and header coverage weighting', () => {
  it('skips hidden and veryHidden worksheets by default when parsing .xlsx files', async () => {
    const wb = new ExcelJS.Workbook()
    const hiddenLookup = wb.addWorksheet('_Lookups', { state: 'hidden' })
    hiddenLookup.addRow(['Code', 'Label', 'Sort'])
    hiddenLookup.addRow(['A', 'Active', 1])
    const veryHidden = wb.addWorksheet('_Internal', { state: 'veryHidden' })
    veryHidden.addRow(['Secret'])
    const main = wb.addWorksheet('Tenants')
    main.addRow(['Tenant', 'Unit #', 'Rent'])
    main.addRow(['Maria Gomez', '101', 1450])

    const xlsxPath = join(dir, 'with-hidden-sheets.xlsx')
    await wb.xlsx.writeFile(xlsxPath)

    const preview = await parseImportFile(xlsxPath)
    expect(preview.sheets).toEqual(['Tenants'])
    expect(preview.headers).toEqual(['Tenant', 'Unit #', 'Rent'])
    expect(preview.rows[0]).toEqual(['Maria Gomez', '101', '1450'])
  })

  it('weights column coverage so a narrow metadata row does not beat the full header row', () => {
    const rows = [
      ['Prepared by:', 'North Office', 'Region: West', '', '', '', ''],
      ['', '', '', '', '', '', ''],
      ['Unit #', 'Tenant', 'Phone', 'Rent', 'Lease End', 'Status', 'Notes'],
      ['101', 'Alice Wong', '555-0101', '1200', '2027-01-01', 'Active', 'On time'],
    ]
    const detection = detectHeaderRow(rows)
    expect(detection.headerRowIndex).toBe(2)
  })
})

describe('6. Full IMPORT_UNDO cleanup (created columns & created linked rows)', () => {
  it('moves imported rows to Trash AND deletes created columns and missing-link rows in one transaction', async () => {
    const properties = makeGrid('Properties', [{ name: 'Unit #', isName: true }])
    const owners = makeGrid('Owners', [{ name: 'Owner Name', isName: true }])
    const existingOwnerId = insertSeedRow(owners.gridId, [{ colId: owners.columnIds[0]!, value: 'Existing LLC' }], 0)

    const { columnIds: linkColIds } = setupLink(
      { from_grid_id: properties.gridId, to_grid_id: owners.gridId, label_forward: 'Owner', label_backward: 'Units', cardinality: 'many_to_one' },
      { showOnOther: false, logChanges: false },
    )

    const csvPath = writeCsv('props.csv', 'Unit #,Owner,Sq Ft\n101,Existing LLC,"1,100"\n102,Brand New Owner,950\n')
    const preview = await parseImportFile(csvPath)
    const result = await executeImport({
      gridId: properties.gridId,
      filePath: csvPath,
      cleanData: true,
      createMissingLinks: true,
      duplicateStrategy: 'none',
      columnMappings: [
        { sourceIndex: 0, action: properties.columnIds[0]! },
        { sourceIndex: 1, action: linkColIds[0]! },
        { sourceIndex: 2, action: 'create', newName: 'Sq Ft', newType: 'number' },
      ],
    }, preview)

    expect(result.imported).toBe(2)
    expect(result.createdColumnIds).toHaveLength(1)
    expect(result.createdLinkedRowIds).toHaveLength(1)

    const undoRes = await invokeIpc(IPC.IMPORT_UNDO, properties.gridId, result.newRowIds, {
      createdColumnIds: result.createdColumnIds,
      createdLinkedRowIds: result.createdLinkedRowIds,
    }) as { ok: boolean; data: { moved: number; deletedColumns: number; deletedLinkedRows: number } }

    expect(undoRes).toEqual({ ok: true, data: { moved: 2, deletedColumns: 1, deletedLinkedRows: 1 } })

    // Imported rows are in the Trash
    const activePropRows = (testDb.db.prepare('SELECT COUNT(*) AS c FROM rows WHERE grid_id = ? AND deleted_at IS NULL').get(properties.gridId) as { c: number }).c
    expect(activePropRows).toBe(0)

    // Newly created "Sq Ft" column is gone so rematching columns won't create "Sq Ft 2"
    const propCols = (testDb.db.prepare('SELECT name FROM columns WHERE grid_id = ? ORDER BY position').all(properties.gridId) as Array<{ name: string }>).map(c => c.name)
    expect(propCols).toEqual(['Unit #', 'Owner'])

    // Created missing-link owner row is removed while pre-existing owner stays
    const ownerRows = (testDb.db.prepare('SELECT id, display_name FROM rows WHERE grid_id = ?').all(owners.gridId) as Array<{ id: number; display_name: string }>)
    expect(ownerRows).toEqual([{ id: existingOwnerId, display_name: 'Existing LLC' }])
  })
})
