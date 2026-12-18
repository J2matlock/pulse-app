/**
 * Updating a setup from a newer version of its template file (6c), on a
 * workspace full of edited data: records, cells with history, notes, files,
 * links, done dates, extensions and stage moves.
 *
 * The decisive checks compare whole tables, not samples: every row of every
 * table that isn't setup is identical before and after the update (and after
 * Undo and Redo), only the expected setup rows change, and Undo puts the
 * setup tables back exactly. Then the same for a workspace set up before
 * Pulse kept track of templates (no provenance: matched by name).
 *
 * Fixtures: tests/fixtures/templates/puppet-workshop-v1.pulse and -v2.pulse,
 * an invented template.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join: j } = require('path'); return j(tmpdir(), 'pulse-test-starter-update') },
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
    getDb: () => testDb.db,
    openDatabase: () => {},
    closeDatabase: () => {},
    resolveDatabasePath: () => '/tmp/test.db',
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
    registerCloseHook: () => {},
  }
})

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

import { applyStarter, loadStarter } from '../src/main/starters'
import { planStarterUpdate, applyStarterUpdate } from '../src/main/starter-update'
import { revertSetupChange, SETUP_TABLES } from '../src/main/setup-change'
import { moveStage } from '../src/main/stages'
import { addLink } from '../src/main/links'
import { setCellWithHistory } from '../src/main/cell-write'
import { updateOffer } from '../src/main/template-items'
import type { UpdatePlan } from '../src/shared/starters/update'

const DIR = join(__dirname, 'fixtures', 'templates')
const V1 = { filePath: join(DIR, 'puppet-workshop-v1.pulse') }
const V2 = { filePath: join(DIR, 'puppet-workshop-v2.pulse') }

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const db = () => testDb.db
const SETUP = new Set<string>(SETUP_TABLES.map(t => t.table))

type Tables = Record<string, string[]>

/** Every row of every table, as text, in a fixed order (whole tables, not samples) */
function allTables(which: 'data' | 'setup'): Tables {
  const names = (db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map(t => t.name).filter(n => (which === 'setup') === SETUP.has(n))
  const out: Tables = {}
  for (const n of names) {
    out[n] = (db().prepare(`SELECT * FROM ${n}`).all() as Array<Record<string, unknown>>)
      .map(r => JSON.stringify(r, (_k, v) => (Buffer.isBuffer(v) ? `blob:${v.toString('hex')}` : v as unknown)))
      .sort()
  }
  return out
}

const gridId = (name: string) => (db().prepare('SELECT id FROM grids WHERE name = ? AND is_active = 1').get(name) as { id: number }).id
const colId = (grid: string, name: string) => (db().prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId(grid), name) as { id: number }).id
const column = (grid: string, name: string) => db().prepare('SELECT * FROM columns WHERE grid_id = ? AND name = ?').get(gridId(grid), name) as { id: number; column_type: string; description: string | null; config: string }
const letter = (name: string) => (db().prepare('SELECT content FROM letter_templates WHERE name = ?').get(name) as { content: string } | undefined)?.content
const rule = (name: string) => db().prepare('SELECT * FROM alert_rules WHERE name = ?').get(name) as { id: number; interval_months: number | null; thresholds: string } | undefined
const options = (grid: string, name: string) => {
  const cfg = JSON.parse(column(grid, name).config) as { options: Array<string | { label: string }> }
  return cfg.options.map(o => typeof o === 'string' ? o : o.label)
}
const actionOf = (plan: UpdatePlan, id: string) => plan.groups.flatMap(g => g.items).find(i => i.id === id)?.action

function applyV1(sampleData = true): void {
  applyStarter(V1, { lists: ['puppets', 'puppeteers'], applyWords: true, applyFeatures: true, sampleData })
}

/** Records, values with history, notes, a file, links, a done date, an extension and stage moves */
function fillWithData(): { puppet: number; second: number; person: number } {
  const ins = db().prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))")
  const puppet = Number(ins.run(gridId('Puppets'), 10).lastInsertRowid)
  const second = Number(ins.run(gridId('Puppets'), 11).lastInsertRowid)
  const person = Number(ins.run(gridId('Puppeteers'), 10).lastInsertRowid)
  setCellWithHistory(puppet, colId('Puppets', 'Name'), 'Captain Felt')
  setCellWithHistory(puppet, colId('Puppets', 'Name'), 'Captain Felt the Second')
  setCellWithHistory(puppet, colId('Puppets', 'Kind'), 'String')
  setCellWithHistory(puppet, colId('Puppets', 'Last repaint'), '2026-03-14')
  setCellWithHistory(puppet, colId('Puppets', 'Workshop notes'), 'Left arm squeaks')
  setCellWithHistory(second, colId('Puppets', 'Name'), 'Moth Queen')
  setCellWithHistory(person, colId('Puppeteers', 'Name'), 'Robin Quill')
  setCellWithHistory(person, colId('Puppeteers', 'Phone'), '555-0101')
  setCellWithHistory(person, colId('Puppeteers', 'Safety talk'), '2025-09-01')
  moveStage(puppet, colId('Puppets', 'Stage'), 'Building')
  moveStage(puppet, colId('Puppets', 'Stage'), 'On stage')
  moveStage(second, colId('Puppets', 'Stage'), 'Retired')
  const note = Number(db().prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Repainted the hat', 'repair')").run(puppet).lastInsertRowid)
  db().prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Talked through the rigging', 'note')").run(person)
  const file = Number(db().prepare("INSERT INTO attachments (row_id, case_log_id, file_name, mime_type, size_bytes, sha256) VALUES (?, ?, 'hat.png', 'image/png', 4, 'abcd')").run(puppet, note).lastInsertRowid)
  db().prepare('INSERT INTO attachment_blobs (attachment_id, data) VALUES (?, ?)').run(file, Buffer.from([1, 2, 3, 4]))
  const linkType = (db().prepare("SELECT id FROM link_types WHERE label_forward = 'Played by'").get() as { id: number }).id
  addLink(linkType, puppet, person)
  addLink(linkType, second, person)
  db().prepare("INSERT INTO deadline_done (row_id, column_id, done_for) VALUES (?, ?, '2027-03-14')").run(puppet, colId('Puppets', 'Last repaint'))
  db().prepare("INSERT INTO deadline_extensions (row_id, column_id, original_due, new_due, reason) VALUES (?, ?, '2027-09-01', '2027-10-01', 'Away on tour')").run(person, colId('Puppeteers', 'Safety talk'))
  return { puppet, second, person }
}

/** The customer's own changes to the setup */
function customise(): void {
  db().prepare("UPDATE letter_templates SET content = 'Dear {{field:Name}}, our puppet misses home. Kindly return it.' WHERE name = 'Late return notice'").run()
  db().prepare(`UPDATE checklist_templates SET items = '["Check the seams","Sew it up"]' WHERE name = 'Repair steps'`).run()
  db().prepare("UPDATE alert_rules SET interval_months = 18 WHERE name = 'Safety talk every two years'").run()
  db().prepare("UPDATE columns SET name = 'Member since' WHERE id = ?").run(colId('Puppeteers', 'Joined'))
}

describe('applying a file remembers what came from it', () => {
  it('records the template, its version and its items with fingerprints', () => {
    applyV1()
    expect(db().prepare('SELECT template_id, version FROM template_sources').all()).toEqual([{ template_id: 'puppet-workshop', version: 1 }])
    const items = db().prepare('SELECT kind, item_key, fingerprint, file_fingerprint FROM template_items ORDER BY kind, item_key').all() as Array<{ kind: string; item_key: string; fingerprint: string | null; file_fingerprint: string | null }>
    const keys = items.map(i => `${i.kind}:${i.item_key}`)
    for (const k of ['list:puppets', 'list:puppeteers', 'column:puppets/kind', 'rule:puppets/repaint yearly', 'checklist:puppets/repair steps', 'stage:puppets',
      'form:puppets/log a repair', 'link:puppets/played by', 'requirement:puppets/monthly look-over', 'report:puppets/puppets by stage', 'letter:late return notice', 'note_type:repair']) {
      expect(keys).toContain(k)
    }
    expect(items.every(i => i.fingerprint && i.file_fingerprint)).toBe(true)
  })

  it("doesn't claim a letter that was already the customer's", () => {
    db().prepare("INSERT INTO letter_templates (name, content, is_system) VALUES ('Thank-you letter', 'My own thanks', 0)").run()
    applyV1()
    // The file's own is added beside it as "Thank-you letter 2", and only that one is remembered as the template's
    const mine = (db().prepare("SELECT id FROM letter_templates WHERE name = 'Thank-you letter'").get() as { id: number }).id
    const claimed = db().prepare("SELECT item_id FROM template_items WHERE kind = 'letter' AND item_key = 'thank-you letter'").get() as { item_id: number }
    expect(claimed.item_id).not.toBe(mine)
    expect(db().prepare('SELECT name FROM letter_templates WHERE id = ?').get(claimed.item_id)).toEqual({ name: 'Thank-you letter 2' })
    expect(letter('Thank-you letter')).toBe('My own thanks')
  })

  it('offers an update only for a higher version of the same template', () => {
    applyV1()
    expect(updateOffer(db(), loadStarter(V2)).kind).toBe('update')
    expect(updateOffer(db(), loadStarter(V1)).kind).toBe('same')
  })

  it('adding a newer copy leaves the original version and its missing columns alone', () => {
    applyV1(false)
    applyStarter(V2, { lists: ['puppets'], applyWords: false, applyFeatures: false, sampleData: false })
    const next = loadStarter(V2)
    expect(updateOffer(db(), next)).toMatchObject({ kind: 'update', installedVersion: 1 })
    const key = 'column:puppets/insurance value'
    expect(actionOf(planStarterUpdate(next), key)).toBe('add')
    const copy = column('Puppets 2', 'Insurance value')
    // Simulate the wrong-list binding saved by an older release.
    db().prepare(`INSERT INTO template_items(template_id, kind, item_key, list_key, file_name, item_id)
      VALUES ('puppet-workshop', 'column', 'puppets/insurance value', 'puppets', 'Insurance value', ?)`).run(copy.id)
    next.version = 3
    next.lists![0]!.columns.find(c => c.name === 'Insurance value')!.description = 'Updated instructions'
    expect(actionOf(planStarterUpdate(next), key)).toBe('add')
    applyStarterUpdate(next, { take: [] })
    expect(column('Puppets', 'Insurance value').description).toBe('Updated instructions')
    expect(column('Puppets 2', 'Insurance value')).toEqual(copy)
  })

  it('adding a previously omitted list remembers it without upgrading the rest', () => {
    applyV1(false)
    applyStarter(V2, { lists: ['shows'], applyWords: false, applyFeatures: false, sampleData: false })
    const next = loadStarter(V2)
    expect(updateOffer(db(), next)).toMatchObject({ kind: 'update', installedVersion: 1 })
    db().prepare("UPDATE grids SET name = 'Performances' WHERE name = 'Shows'").run()
    expect(actionOf(planStarterUpdate(next), 'list:shows')).toBeUndefined()
    applyStarterUpdate(next, { take: [] })
    expect(db().prepare("SELECT id FROM grids WHERE name = 'Shows'").get()).toBeUndefined()
  })
})

describe('updating a tracked setup', () => {
  it('plans in plain groups: added, changed, kept, copied, cannot, gone', () => {
    applyV1()
    fillWithData()
    customise()
    const plan = planStarterUpdate(loadStarter(V2))
    expect(plan.fromVersion).toBe(1)
    expect(plan.toVersion).toBe(2)
    expect(plan.byName).toBe(false)
    expect(plan.changes[0]!.version).toBe(2)
    expect(actionOf(plan, 'list:shows')).toBe('add')
    expect(actionOf(plan, 'column:puppets/kind')).toBe('change')
    expect(actionOf(plan, 'column:puppets/insurance value')).toBe('add')
    expect(actionOf(plan, 'column:puppets/built on')).toBe('change')
    expect(actionOf(plan, 'stage:puppets')).toBe('change')
    expect(actionOf(plan, 'rule:puppets/repaint yearly')).toBe('change')
    expect(actionOf(plan, 'rule:puppets/check before each season')).toBe('add')
    expect(actionOf(plan, 'checklist:puppets/repair steps')).toBe('copy')
    expect(actionOf(plan, 'form:puppets/log a repair')).toBe('change')
    expect(actionOf(plan, 'form:puppets/retire a puppet')).toBe('add')
    expect(actionOf(plan, 'link:puppets/shows')).toBe('add')
    expect(actionOf(plan, 'column:puppeteers/phone')).toBe('cannot')
    expect(actionOf(plan, 'column:puppeteers/joined')).toBe('change')
    const kept = plan.groups.flatMap(g => g.items).find(i => i.id === 'rule:puppeteers/safety talk every two years')!
    expect(kept.action).toBe('kept')
    expect(kept.canTake).toBe(true)
    expect(kept.detail).toMatch(/every 12 months/)
    expect(actionOf(plan, 'letter:late return notice')).toBe('copy')
    expect(actionOf(plan, 'letter:thank-you letter')).toBeUndefined()
    expect(actionOf(plan, 'letter:show invitation')).toBe('add')
    expect(actionOf(plan, 'report:puppets/puppets by kind')).toBe('add')
    expect(actionOf(plan, 'note_type:rehearsal')).toBe('add')
    expect(actionOf(plan, 'gone:column:puppets/workshop notes')).toBe('gone')
    // Grouped by list, the customer's own names
    expect(plan.groups.map(g => g.listName)).toEqual(expect.arrayContaining(['Puppets', 'Puppeteers', 'Shows', 'The whole setup']))
    expect(plan.nothingToDo).toBe(false)
  })

  it('changes only setup: every row of every data table is the same, before, after, after Undo and after Redo', () => {
    applyV1()
    fillWithData()
    customise()
    const dataBefore = allTables('data')
    const setupBefore = allTables('setup')

    const out = applyStarterUpdate(loadStarter(V2), { take: [] })
    expect(out.added).toBeGreaterThan(5)
    expect(out.changed).toBeGreaterThan(3)
    expect(out.copies).toBe(2)

    const dataAfter = allTables('data')
    expect(dataAfter).toEqual(dataBefore)
    const setupAfter = allTables('setup')

    // What changed is what the plan said
    expect(options('Puppets', 'Kind')).toEqual(['Hand', 'String', 'Shadow', 'Rod'])
    expect(options('Puppets', 'Stage')).toEqual(['Idea', 'Building', 'On stage', 'Retired', 'Touring'])
    const stage = (JSON.parse(column('Puppets', 'Stage').config) as { stage: { options: Array<{ value: string; color?: string; done?: boolean }> } }).stage
    expect(stage.options.map(o => o.value)).toEqual(['Idea', 'Building', 'On stage', 'Retired', 'Touring'])
    expect(stage.options.find(o => o.value === 'Retired')?.done).toBe(true)
    expect(column('Puppets', 'Built on').description).toBe('The day it was first finished')
    expect(column('Puppets', 'Insurance value').column_type).toBe('currency')
    expect((JSON.parse(column('Puppets', 'Next check').config) as { alert_rule_id?: number }).alert_rule_id).toBe(rule('Check before each season')!.id)
    expect(JSON.parse(rule('Repaint yearly')!.thresholds)).toHaveLength(4)
    // Kept as the customer had them
    expect(letter('Late return notice')).toMatch(/misses home/)
    expect(letter('Late return notice (updated)')).toMatch(/overdue/)
    expect(letter('Show invitation')).toMatch(/invited/)
    expect(db().prepare("SELECT items FROM checklist_templates WHERE name = 'Repair steps'").get()).toEqual({ items: '["Check the seams","Sew it up"]' })
    expect((db().prepare("SELECT items FROM checklist_templates WHERE name = 'Repair steps (updated)'").get() as { items: string }).items).toMatch(/Photograph/)
    expect(rule('Safety talk every two years')!.interval_months).toBe(18)
    expect(column('Puppeteers', 'Phone').column_type).toBe('text')
    expect(column('Puppeteers', 'Member since').description).toBe('First day in the workshop')
    // Never deleted or renamed
    expect(column('Puppets', 'Workshop notes')).toBeTruthy()
    expect(db().prepare("SELECT 1 FROM columns WHERE name = 'Joined'").get()).toBeUndefined()
    // A new list, linked, with no sample data
    expect(db().prepare('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?').get(gridId('Shows'))).toEqual({ n: 0 })
    expect(db().prepare("SELECT 1 FROM link_types WHERE label_forward = 'Shows' AND from_grid_id = ? AND to_grid_id = ?").get(gridId('Puppets'), gridId('Shows'))).toBeTruthy()
    expect(db().prepare("SELECT 1 FROM activity_types WHERE key = 'rehearsal'").get()).toBeTruthy()
    expect(db().prepare("SELECT value FROM settings WHERE key = 'template_made_for'").get()).toEqual({ value: 'Hilltop Puppet Guild' })
    expect(db().prepare("SELECT version, updated_at IS NOT NULL AS updated FROM template_sources WHERE template_id = 'puppet-workshop'").get()).toEqual({ version: 2, updated: 1 })

    // Only setup tables the update was meant to touch changed
    const touched = Object.keys(setupAfter).filter(t => JSON.stringify(setupAfter[t]) !== JSON.stringify(setupBefore[t])).sort()
    for (const t of touched) expect(['activity_types', 'alert_rules', 'checklist_templates', 'columns', 'contact_requirements', 'forms', 'grids', 'letter_templates', 'link_types', 'report_definitions', 'settings', 'template_items', 'template_sources']).toContain(t)
    const settingsBefore = new Set(setupBefore.settings), settingsAfter = new Set(setupAfter.settings)
    const changedSettings = [...settingsAfter].filter(r => !settingsBefore.has(r)).map(r => (JSON.parse(r) as { key: string }).key)
    expect(changedSettings.sort()).toEqual(['template_made_for'])
    // Existing grid rows are untouched (only Shows is new)
    const gridsBefore = new Set(setupBefore.grids)
    expect(setupAfter.grids.filter(r => !gridsBefore.has(r)).map(r => (JSON.parse(r) as { name: string }).name)).toEqual(['Shows'])

    // Undo: the setup tables exactly as they were; the data still untouched
    revertSetupChange(out.undoToken, 'undo', db())
    expect(allTables('setup')).toEqual(setupBefore)
    expect(allTables('data')).toEqual(dataBefore)
    // Redo: exactly as after
    revertSetupChange(out.undoToken, 'redo', db())
    expect(allTables('setup')).toEqual(setupAfter)
    expect(allTables('data')).toEqual(dataBefore)
  })

  it("takes the template's version of a kept rule when asked", () => {
    applyV1()
    customise()
    applyStarterUpdate(loadStarter(V2), { take: ['rule:puppeteers/safety talk every two years'] })
    expect(rule('Safety talk every two years')!.interval_months).toBe(12)
  })

  it("can't be undone once a record is put in a list it added, and changes nothing trying", () => {
    applyV1()
    const out = applyStarterUpdate(loadStarter(V2), { take: [] })
    db().prepare('INSERT INTO rows (grid_id, position) VALUES (?, 0)').run(gridId('Shows'))
    const before = allTables('setup')
    expect(() => revertSetupChange(out.undoToken, 'undo', db())).toThrow(/added/)
    expect(allTables('setup')).toEqual(before)
  })

  it('adds a new letter as "Name 2" when a letter with that name is already here, and says so', () => {
    applyV1()
    // An older built-in letter, and one spelled with other capitals: neither is the template's to update
    db().prepare("INSERT INTO letter_templates (name, content, is_system) VALUES ('Show invitation', 'The old built-in one', 1)").run()
    db().prepare("INSERT INTO letter_templates (name, content, is_system) VALUES ('show invitation 2', 'Mine', 0)").run()
    expect(actionOf(planStarterUpdate(loadStarter(V2)), 'letter:show invitation')).toBe('add')
    const out = applyStarterUpdate(loadStarter(V2), { take: [] })
    expect(letter('Show invitation')).toBe('The old built-in one')
    expect(letter('show invitation 2')).toBe('Mine')
    expect(letter('Show invitation 3')).toMatch(/invited/)
    expect(out.warnings).toContain('You already have a letter called "Show invitation", so this file\'s was added as "Show invitation 3".')
    const claimed = db().prepare("SELECT item_id FROM template_items WHERE kind = 'letter' AND item_key = 'show invitation'").get() as { item_id: number }
    expect(db().prepare('SELECT name FROM letter_templates WHERE id = ?').get(claimed.item_id)).toEqual({ name: 'Show invitation 3' })
  })

  it("can't be undone once the customer changed something the update touched", () => {
    applyV1()
    const out = applyStarterUpdate(loadStarter(V2), { take: [] })
    db().prepare("UPDATE letter_templates SET content = 'Mine now' WHERE name = 'Show invitation'").run()
    expect(() => revertSetupChange(out.undoToken, 'undo', db())).toThrow(/changed since/)
    expect(letter('Show invitation')).toBe('Mine now')
  })

  it('leaves a list the customer removed alone, and a second update finds nothing more to do', () => {
    applyV1()
    applyStarterUpdate(loadStarter(V2), { take: [] })
    const again = planStarterUpdate(loadStarter(V2))
    expect(again.nothingToDo).toBe(true)
    db().prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(gridId('Puppeteers'))
    expect(actionOf(planStarterUpdate(loadStarter(V2)), 'list:puppeteers')).toBe('removed')
  })

  it('rolls everything back when a step fails', () => {
    applyV1()
    const before = allTables('setup')
    const data = allTables('data')
    db().exec("CREATE TRIGGER fail_forms BEFORE INSERT ON forms BEGIN SELECT RAISE(ABORT, 'boom'); END")
    expect(() => applyStarterUpdate(loadStarter(V2), { take: [] })).toThrow()
    db().exec('DROP TRIGGER fail_forms')
    expect(allTables('setup')).toEqual(before)
    expect(allTables('data')).toEqual(data)
  })
})

describe('updating a setup from before Pulse kept track (no provenance)', () => {
  function legacy(): void {
    applyV1()
    db().exec('DELETE FROM template_items; DELETE FROM template_sources;')
  }

  it('is offered by list name, matches by list and column names, and never overwrites without the switch', () => {
    legacy()
    fillWithData()
    customise()
    expect(updateOffer(db(), loadStarter(V2)).kind).toBe('byName')
    const plan = planStarterUpdate(loadStarter(V2))
    expect(plan.byName).toBe(true)
    expect(plan.fromVersion).toBeNull()
    expect(plan.groups.find(g => g.listName === 'Puppets')?.matchedByName).toBe(true)
    // Can't tell whether the customer changed these, so they're theirs unless switched
    expect(actionOf(plan, 'column:puppets/kind')).toBe('kept')
    expect(actionOf(plan, 'letter:late return notice')).toBe('copy')
    expect(actionOf(plan, 'letter:thank-you letter')).toBeUndefined()
    // Renamed by the customer, so it isn't found: added
    expect(actionOf(plan, 'column:puppeteers/joined')).toBe('add')
    expect(actionOf(plan, 'list:shows')).toBe('add')

    const dataBefore = allTables('data')
    const setupBefore = allTables('setup')
    const out = applyStarterUpdate(loadStarter(V2), { take: ['column:puppets/kind'] })
    expect(allTables('data')).toEqual(dataBefore)
    expect(options('Puppets', 'Kind')).toEqual(['Hand', 'String', 'Shadow', 'Rod'])
    expect(letter('Late return notice')).toMatch(/misses home/)
    expect(rule('Safety talk every two years')!.interval_months).toBe(18)
    // From now on it's tracked
    expect(db().prepare("SELECT version FROM template_sources WHERE template_id = 'puppet-workshop'").get()).toEqual({ version: 2 })
    expect((db().prepare("SELECT COUNT(*) AS n FROM template_items WHERE kind = 'column'").get() as { n: number }).n).toBeGreaterThan(5)

    revertSetupChange(out.undoToken, 'undo', db())
    expect(allTables('setup')).toEqual(setupBefore)
    expect(allTables('data')).toEqual(dataBefore)
  })

  it('leaves an ambiguous list alone', () => {
    legacy()
    db().prepare("INSERT INTO grids (name, position) VALUES ('Puppets', 99)").run()
    const plan = planStarterUpdate(loadStarter(V2))
    expect(actionOf(plan, 'list:puppets')).toBe('unmatched')
    const before = (db().prepare('SELECT COUNT(*) AS n FROM columns').get() as { n: number }).n
    applyStarterUpdate(loadStarter(V2), { take: [] })
    // Nothing added to either Puppets list
    for (const g of db().prepare("SELECT id FROM grids WHERE name = 'Puppets'").all() as Array<{ id: number }>) {
      expect(db().prepare("SELECT 1 FROM columns WHERE grid_id = ? AND name = 'Insurance value'").get(g.id)).toBeUndefined()
    }
    expect((db().prepare('SELECT COUNT(*) AS n FROM columns').get() as { n: number }).n).toBeGreaterThan(before)
  })
})
