/**
 * A template file's help tips are kept when it is applied (migration 053),
 * remembered with the rest of what came from it, and added and reworded by
 * an update like other setup; listTemplateTips() is what the help box
 * searches. Also: a setup installed from a file without a version is offered
 * the update by that template's first numbered files.
 *
 * Files: the invented puppet-workshop fixtures, with tips added here.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql), registerCloseHook: () => {} }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter, loadStarter, exportWorkspaceStarter } from '../src/main/starters'
import { planStarterUpdate, applyStarterUpdate, assertUpdatable } from '../src/main/starter-update'
import { revertSetupChange } from '../src/main/setup-change'
import { updateOffer } from '../src/main/template-items'
import { listTemplateTips, saveHelpNote, deleteHelpNote, restoreHelpNote } from '../src/main/template-tips'

const DIR = join(__dirname, 'fixtures', 'templates')
const fixture = (v: 1 | 2) => JSON.parse(readFileSync(join(DIR, `puppet-workshop-v${v}.pulse`), 'utf8')) as Record<string, unknown>
const OPTS = { lists: ['puppets', 'puppeteers'], applyWords: false, applyFeatures: false, sampleData: false }

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-tips-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

/** A puppet-workshop file: v1's or v2's lists, with this version (or none) and these tips */
function file(lists: 1 | 2, version: number | null, tips?: Array<Record<string, unknown>>): { filePath: string } {
  const data = fixture(lists)
  if (version === null) { delete data.version; delete data.changes } else data.version = version
  if (tips) data.helpTips = tips
  const filePath = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`)
  writeFileSync(filePath, JSON.stringify(data))
  return { filePath }
}

const GLUE = { title: 'Which glue to use', body: 'Hide glue for felt, wood glue for the frame.' }
const STRINGS = { title: 'Restringing', body: 'Measure twice before cutting the line.' }
/** The stored tips as a file has them (without their row ids) */
const tips = () => listTemplateTips().map(({ id: _id, changed: _changed, ...t }) => t)
const tipLines = (plan: ReturnType<typeof planStarterUpdate>) => plan.groups.flatMap(g => g.items).filter(i => i.kind === 'tip').map(i => `${i.name}:${i.action}`)

describe("a template's help tips", () => {
  it('are kept when the file is applied, once, and listed for the help box', () => {
    applyStarter(file(1, 1, [GLUE, STRINGS]), OPTS)
    expect(tips()).toEqual([GLUE, STRINGS])
    const kept = testDb.db.prepare("SELECT item_key FROM template_items WHERE kind = 'tip' ORDER BY item_key").all()
    expect(kept).toEqual([{ item_key: 'restringing' }, { item_key: 'which glue to use' }])
    // Applying the same file's other list again doesn't add them twice
    applyStarter(file(1, 1, [GLUE, STRINGS]), { ...OPTS, lists: ['puppeteers'] })
    expect(tips()).toEqual([GLUE, STRINGS])
  })

  it('are added and reworded by an update, kept when the file drops one, and Undo puts them back', () => {
    applyStarter(file(1, 1, [GLUE, STRINGS]), OPTS)
    const newer = loadStarter(file(2, 2, [{ ...GLUE, body: 'Hide glue for felt only.' }, { title: 'Storing for winter', body: 'Wrap each puppet in cotton.' }]))
    const plan = planStarterUpdate(newer)
    expect(tipLines(plan).sort()).toEqual(['Restringing:gone', 'Storing for winter:add', 'Which glue to use:change'])
    const res = applyStarterUpdate(newer, { take: [] })
    expect(tips()).toEqual([
      { ...GLUE, body: 'Hide glue for felt only.' }, STRINGS, { title: 'Storing for winter', body: 'Wrap each puppet in cotton.' },
    ])
    // A second update from the same file finds nothing more to do for them
    expect(tipLines(planStarterUpdate(newer)).filter(l => !l.endsWith(':gone'))).toEqual([])
    revertSetupChange(res.undoToken, 'undo')
    expect(tips()).toEqual([GLUE, STRINGS])
  })

  it('are brought by an update to a setup applied before tips were kept', () => {
    applyStarter(file(1, 1), OPTS)
    expect(tips()).toEqual([])
    applyStarterUpdate(loadStarter(file(2, 2, [GLUE])), { take: [] })
    expect(tips()).toEqual([GLUE])
  })

  it("are left out once the template's lists are all in the Trash, and travel in Save my setup", () => {
    applyStarter(file(1, 1, [GLUE, STRINGS]), OPTS)
    expect(exportWorkspaceStarter().helpTips).toEqual([GLUE, STRINGS])
    testDb.db.prepare("UPDATE grids SET is_active = 0, deleted_at = datetime('now')").run()
    expect(tips()).toEqual([])
  })
})

const DEPOSIT = {
  title: 'Taking a deposit', body: 'Half the price up front holds a puppet for a show.',
  asks: ['take a deposit', 'hold a puppet with a deposit', 'how much is the deposit'],
  steps: [{ do: 'Open Puppets.', why: 'The deposit goes on the puppet.', next: 'The list opens.', target: { list: 'Puppets' } }],
  when: 'every-day', sections: { not: ['It does not take card payments.'] }, covers: ['Puppets'],
}

describe('full help topics in a template file', () => {
  it('keep every part when applied, are listed whole, and travel whole in Save my setup', () => {
    applyStarter(file(1, 1, [GLUE, DEPOSIT]), OPTS)
    expect(tips()).toEqual([GLUE, DEPOSIT])
    expect(testDb.db.prepare("SELECT guide FROM template_tips WHERE title = 'Which glue to use'").get()).toEqual({ guide: null })
    expect(exportWorkspaceStarter().helpTips).toEqual([GLUE, DEPOSIT])
  })

  it('an update sees a changed step as a change, and gives the tip the new steps', () => {
    applyStarter(file(1, 1, [GLUE, DEPOSIT]), OPTS)
    const changed = { ...DEPOSIT, steps: [...DEPOSIT.steps, { do: 'Type it in Deposit.', why: 'So it is counted.', next: 'It is saved.' }] }
    const newer = loadStarter(file(2, 2, [GLUE, changed]))
    expect(tipLines(planStarterUpdate(newer)).filter(l => !l.endsWith(':gone'))).toEqual(['Taking a deposit:change'])
    applyStarterUpdate(newer, { take: [] })
    expect(tips()).toEqual([GLUE, changed])
    // A plain tip's fingerprint is what it was before tips had parts: unchanged, so not offered
    expect(tipLines(planStarterUpdate(newer)).filter(l => !l.endsWith(':gone'))).toEqual([])
  })

  it('a tip changed in the app is marked changed by you; an update keeps it and adds the new version beside it, as for a letter', () => {
    applyStarter(file(1, 1, [GLUE, DEPOSIT]), OPTS)
    const stored = listTemplateTips().find(t => t.title === 'Taking a deposit')!
    expect(stored.changed).toBeUndefined()
    const mine = { ...DEPOSIT, body: 'We take a third up front.', steps: [{ ...DEPOSIT.steps[0]!, do: 'Open Puppets first.' }] }
    const saved = saveHelpNote(stored.id!, mine)
    expect(saved).toMatchObject({ id: stored.id, changed: true, body: 'We take a third up front.' })
    expect(saved.own).toBeUndefined()
    expect(listTemplateTips().find(t => t.id === stored.id)!.changed).toBe(true)
    // An update whose file has the same tip as before keeps yours and says nothing
    expect(tipLines(planStarterUpdate(loadStarter(file(2, 2, [GLUE, DEPOSIT])))).filter(l => !l.endsWith(':gone'))).toEqual([])
    // The template's version changed too: yours stays, the new one is added beside it
    const newer = loadStarter(file(2, 2, [GLUE, { ...DEPOSIT, body: 'Half up front, the rest on the day.' }]))
    const plan = planStarterUpdate(newer)
    const line = plan.groups.flatMap(g => g.items).find(i => i.id === 'tip:taking a deposit')!
    expect(line).toMatchObject({ action: 'copy', detail: expect.stringContaining('"Taking a deposit (updated)"') })
    const res = applyStarterUpdate(newer, { take: [] })
    expect(res.copies).toBe(1)
    expect(listTemplateTips().map(t => [t.title, t.body])).toEqual([
      ['Which glue to use', GLUE.body], ['Taking a deposit', 'We take a third up front.'], ['Taking a deposit (updated)', 'Half up front, the rest on the day.'],
    ])
    revertSetupChange(res.undoToken, 'undo')
    expect(listTemplateTips().map(t => t.title)).toEqual(['Which glue to use', 'Taking a deposit'])
    expect(listTemplateTips().find(t => t.id === stored.id)!.body).toBe('We take a third up front.')
  })

  it('a stored tip whose parts cannot be read shows its title and body, and the parts that can be', () => {
    applyStarter(file(1, 1, [DEPOSIT]), OPTS)
    testDb.db.prepare("UPDATE template_tips SET guide = ? WHERE title = 'Taking a deposit'").run(JSON.stringify({ asks: 'not a list', when: 'every-day', steps: [{ do: '' }] }))
    expect(tips()).toEqual([{ title: DEPOSIT.title, body: DEPOSIT.body, when: 'every-day' }])
    testDb.db.prepare("UPDATE template_tips SET guide = '{not json' WHERE title = 'Taking a deposit'").run()
    expect(tips()).toEqual([{ title: DEPOSIT.title, body: DEPOSIT.body }])
  })
})

describe('help notes written in the app', () => {
  it('are saved, changed, deleted and put back with Undo, and written into Save my setup', () => {
    applyStarter(file(1, 1, [GLUE]), OPTS)
    const note = saveHelpNote(null, { title: 'How we take a deposit', body: 'Half up front.', asks: ['deposit', 'take a deposit', 'half up front'] })
    expect(note).toMatchObject({ own: true, title: 'How we take a deposit' })
    expect(tips().map(t => t.title)).toEqual(['Which glue to use', 'How we take a deposit'])
    expect(() => saveHelpNote(null, { title: 'how we take a deposit ', body: 'Again.' })).toThrow('already a help note called')
    expect(() => saveHelpNote(null, { title: '', body: 'No title.' })).toThrow('needs a title')
    saveHelpNote(note.id!, { title: 'How we take a deposit', body: 'Half up front, the rest on the day.' })
    expect(exportWorkspaceStarter().helpTips).toEqual([GLUE, { title: 'How we take a deposit', body: 'Half up front, the rest on the day.' }])
    const gone = deleteHelpNote(note.id!)
    expect(tips().map(t => t.title)).toEqual(['Which glue to use'])
    const back = restoreHelpNote(gone)
    expect(back.id).toBe(note.id)
    expect(tips().map(t => t.title)).toEqual(['Which glue to use', 'How we take a deposit'])
    // A note outlives the template's lists: it belongs to the workspace
    testDb.db.prepare("UPDATE grids SET is_active = 0, deleted_at = datetime('now')").run()
    expect(tips().map(t => t.title)).toEqual(['How we take a deposit'])
  })

  it('a note wins over a template tip of the same title', () => {
    applyStarter(file(1, 1, [GLUE]), OPTS)
    saveHelpNote(null, { title: 'Which glue to use', body: 'We only use hide glue.' })
    expect(tips()).toEqual([{ title: 'Which glue to use', body: 'We only use hide glue.', own: true }])
  })
})

describe('a setup installed from a file without a version', () => {
  it("is offered the update by the template's version 1 and version 2 files, not treated as another template", () => {
    applyStarter(file(1, null, [GLUE]), OPTS)
    expect(testDb.db.prepare('SELECT template_id, version FROM template_sources').all()).toEqual([{ template_id: 'puppet-workshop', version: null }])
    for (const v of [1, 2] as const) {
      const s = loadStarter(file(v, v))
      expect(updateOffer(testDb.db, s)).toEqual({ kind: 'update', installedVersion: null, fileVersion: v })
      expect(() => assertUpdatable(s)).not.toThrow()
      const plan = planStarterUpdate(s)
      // Matched through what was remembered, not by name, and its lists aren't added again (version 2 brings a new one, Shows)
      expect(plan.byName).toBe(false)
      expect(plan.groups.flatMap(g => g.items).filter(i => i.kind === 'list' && i.action === 'add').map(i => i.name)).toEqual(v === 2 ? ['Shows'] : [])
    }
    const lists = () => (testDb.db.prepare('SELECT COUNT(*) AS n FROM grids WHERE is_active = 1').get() as { n: number }).n
    const before = lists()
    applyStarterUpdate(loadStarter(file(2, 2)), { take: [] })
    expect(lists()).toBe(before + 1)
    expect(testDb.db.prepare('SELECT version FROM template_sources').get()).toEqual({ version: 2 })
    // The file without a version, opened again, is the same setup
    expect(updateOffer(testDb.db, loadStarter(file(1, null))).kind).toBe('same')
  })
})
