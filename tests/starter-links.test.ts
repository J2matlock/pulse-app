/**
 * Links in starters and shared workspaces (W04 commit 8): by list key, sample links, export round trip
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'


vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join } = require('path'); return join(tmpdir(), 'pulse-test-starters') },
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {}, exit: () => {}, on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: {
    handle: () => {},
    on: () => {},
  },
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
    cachedStmt: (key: string, sql: string) => testDb.db.prepare(sql),
  }
})

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { parseStarter } from '../src/shared/starters/schema'

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })


let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-starter-links-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
const fileSource = (data: unknown) => {
  const filePath = join(dir, `s-${Math.random().toString(36).slice(2)}.pulse`)
  writeFileSync(filePath, JSON.stringify(data))
  return { filePath }
}
const shop = {
  pulse_template: '2.0', type: 'workspace', id: 'shop', name: 'Shop', description: 'Customers and vehicles', icon: 'wrench',
  lists: [
    { key: 'customers', name: 'Customers', kind: 'person', columns: [{ name: 'Name', column_type: 'text', position: 0, is_name_column: 1 }] },
    {
      key: 'vehicles', name: 'Vehicles', kind: 'thing',
      columns: [{ name: 'Vehicle', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Stray link', column_type: 'link', position: 1, config: '{"link_type_id":99}' }],
      links: [{ to: 'customers', label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' }],
    },
  ],
  sampleData: {
    records: { customers: [{ Name: 'Jane Smith' }], vehicles: [{ Vehicle: '2017 Civic' }, { Vehicle: '2019 F-150' }] },
    links: [{ from: 'vehicles#0', to: 'customers#0', link: 'owner' }, { from: 'vehicles#1', to: 'customers#0', link: 'Owner' }],
  },
}
const all = { lists: ['customers', 'vehicles'], applyWords: false, applyFeatures: false, sampleData: true }
const linkCols = () => testDb.db.prepare("SELECT grid_id, name, config FROM columns WHERE column_type = 'link' ORDER BY id").all() as Array<{ grid_id: number; name: string; config: string }>

describe('links in starter files', () => {
  it('must point at lists the file has, with distinct names', () => {
    expect(parseStarter(shop)).toMatchObject({ ok: true })
    const bad = structuredClone(shop)
    bad.lists[1]!.links![0]!.to = 'nowhere'
    expect(parseStarter(bad)).toEqual({ ok: false, error: 'This template file links "Vehicles" to a list it doesn\'t have.' })
    const twice = structuredClone(shop)
    twice.lists[1]!.links!.push({ ...twice.lists[1]!.links![0]!, label_forward: 'OWNER' })
    expect(parseStarter(twice)).toMatchObject({ ok: false, error: expect.stringMatching(/two links with the same name/) })
  })

  it('apply as link types with columns on both lists, plus sample links', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter(fileSource(shop), all)
    expect(res.warnings).toEqual([])
    const cols = linkCols()
    expect(cols.map(c => [c.grid_id, c.name, JSON.parse(c.config).direction])).toEqual([
      [res.gridIds.vehicles, 'Owner', 'forward'], [res.gridIds.customers, 'Vehicles', 'backward'],
    ])
    expect(testDb.db.prepare('SELECT COUNT(*) AS n FROM record_links').get()).toEqual({ n: 2 })
  })

  it('skip a link whose other list was not chosen', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter(fileSource(shop), { ...all, lists: ['vehicles'], sampleData: false })
    expect(res.warnings).toEqual([expect.stringMatching(/"Owner" wasn't added because its other list wasn't chosen/)])
    expect(linkCols()).toEqual([])
  })

  it('round-trip through sharing the workspace; single-list setup files leave links out', async () => {
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    const { exportGridAsPulse } = await import('../src/main/templates')
    const first = applyStarter(fileSource(shop), { ...all, sampleData: false })
    const shared = exportWorkspaceStarter()
    const vehiclesList = shared.lists!.find(l => l.name === 'Vehicles')!
    expect(vehiclesList.links).toEqual([{ to: 'customers', label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' }])
    expect(vehiclesList.columns.some(c => c.column_type === 'link')).toBe(false)
    expect(exportGridAsPulse(first.gridIds.vehicles!).columns.some(c => c.column_type === 'link')).toBe(false)

    cleanupTestDb(testDb); testDb = createTestDb()
    const again = applyStarter(fileSource(shared), { ...all, sampleData: false, lists: shared.lists!.map(l => l.key) })
    expect(again.warnings).toEqual([])
    expect(linkCols()).toHaveLength(2)
  })
  describe('link entries in columns place the link columns', () => {
    const withCols = (customers: unknown[], vehicles: unknown[]) => {
      const f = structuredClone(shop) as typeof shop & { lists: Array<{ columns: unknown[] }> }
      f.lists[0]!.columns = customers
      f.lists[1]!.columns = vehicles
      return f
    }
    const vehicleCols = [
      { name: 'Vehicle', column_type: 'text', position: 0, is_name_column: 1 },
      { name: 'Plate', column_type: 'text', position: 1 },
      { name: 'Notes', column_type: 'notes', position: 3 },
    ]
    const customerCols = [
      { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
      { name: 'Phone', column_type: 'phone', position: 1 },
      { name: 'Notes', column_type: 'notes', position: 3 },
    ]
    const order = (gridId: number) => (testDb.db.prepare('SELECT name, width FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Array<{ name: string; width: number }>)

    it('put the forward and the backward link column where the file says (and as wide)', async () => {
      const { applyStarter } = await import('../src/main/starters')
      const f = withCols(
        [...customerCols, { name: 'vehicles', column_type: 'link', position: 2, width: 260 }],
        [...vehicleCols, { name: 'OWNER', column_type: 'link', position: 2 }],
      )
      expect(parseStarter(f)).toMatchObject({ ok: true })
      const res = applyStarter(fileSource(f), { ...all, sampleData: false })
      expect(res.warnings).toEqual([])
      expect(order(res.gridIds.vehicles!).map(c => c.name)).toEqual(['Vehicle', 'Plate', 'Owner', 'Notes'])
      expect(order(res.gridIds.customers!).map(c => c.name)).toEqual(['Name', 'Phone', 'Vehicles', 'Notes'])
      expect(order(res.gridIds.customers!).find(c => c.name === 'Vehicles')!.width).toBe(260)
      expect(order(res.gridIds.vehicles!).find(c => c.name === 'Owner')!.width).toBe(200) // no width in the hint: the usual one
      // The hint is no column of its own
      expect(testDb.db.prepare("SELECT COUNT(*) AS n FROM columns WHERE column_type = 'link'").get()).toEqual({ n: 2 })
    })

    it('leave a starter without hints as it was: link columns last', async () => {
      const { applyStarter } = await import('../src/main/starters')
      const res = applyStarter(fileSource(withCols(customerCols, vehicleCols)), { ...all, sampleData: false })
      expect(order(res.gridIds.vehicles!).map(c => c.name)).toEqual(['Vehicle', 'Plate', 'Notes', 'Owner'])
      expect(order(res.gridIds.customers!).map(c => c.name)).toEqual(['Name', 'Phone', 'Notes', 'Vehicles'])
    })

    it('ignore a hint that matches no link column, and show no extra column in the preview', async () => {
      const { applyStarter, previewStarter } = await import('../src/main/starters')
      const f = withCols(customerCols, [...vehicleCols, { name: 'Garage', column_type: 'link', position: 2 }])
      const res = applyStarter(fileSource(f), { ...all, sampleData: false })
      expect(res.warnings).toEqual([])
      expect(order(res.gridIds.vehicles!).map(c => c.name)).toEqual(['Vehicle', 'Plate', 'Notes', 'Owner'])
      const preview = previewStarter(fileSource(withCols(customerCols, [...vehicleCols, { name: 'Owner', column_type: 'link', position: 2 }])))
      const v = preview.lists.find(l => l.key === 'vehicles')!
      expect(v.columns).toBe(3)
      expect(v.columnNames).toEqual(['Vehicle', 'Plate', 'Notes'])
    })
  })
})
