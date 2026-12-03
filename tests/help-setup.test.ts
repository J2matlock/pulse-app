/**
 * "This setup" read from a real workspace: a template file applied, then
 * described in plain words, with trashed lists left out. The topics made from
 * it point at things that are there.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { setupSummary } from '../src/main/help-setup'
import { listTemplateTips } from '../src/main/template-tips'
import { runtimeTopicProblems, setupTopics, tipTopic, TIP_TOPIC_PREFIX } from '../src/shared/help/setup'
import { HELP_TOPICS } from '../src/shared/help/topics'
import { buildIndex, rankTopics } from '../src/shared/help/rank'
import { topicDocs } from '../src/shared/help/search'

describe('this setup, from the workspace', () => {
  beforeEach(() => { t = createTestDb() })
  afterEach(() => { cleanupTestDb(t) })

  it('is empty with no lists', () => {
    t.db.prepare("UPDATE grids SET deleted_at = datetime('now'), is_active = 0").run()
    expect(setupSummary().lists).toEqual([])
  })

  it('describes the lists, board, rules, forms and reports a template brought', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter({ filePath: join(__dirname, 'fixtures/templates/puppet-workshop-v2.pulse') }, { lists: ['puppets', 'puppeteers', 'shows'], applyWords: false, applyFeatures: true, sampleData: false })
    expect(res.warnings).toEqual([])
    const s = setupSummary()
    const puppets = s.lists.find(l => l.name === 'Puppets')!
    expect(puppets.columns).toContain('Last repaint')
    // What a guide needs first: its date columns and how many live records it has
    expect(puppets.dates).toContain('Last repaint')
    expect(puppets.records).toBe(0)
    expect(puppets.stage?.stages.map(x => x.value)).toEqual(['Idea', 'Building', 'On stage', 'Touring', 'Retired'])
    expect(puppets.rules.length).toBeGreaterThan(0)
    expect(puppets.forms.map(f => f.name)).toEqual(expect.arrayContaining(['Log a repair', 'Retire a puppet']))
    expect(s.reports.map(r => r.name)).toEqual(expect.arrayContaining(['Puppets by stage', 'Puppets by kind']))
    // A list moved to the Trash is no longer described
    t.db.prepare("UPDATE grids SET deleted_at = datetime('now'), is_active = 0 WHERE name = 'Shows'").run()
    expect(setupSummary().lists.map(l => l.name)).not.toContain('Shows')
    const topics = setupTopics(s)
    expect(topics.flatMap(x => runtimeTopicProblems(x, s).map(p => `${x.id}: ${p}`))).toEqual([])
  })

  it("counts a template's sample records as records for a guide, but not as ones the person added", async () => {
    const { applyStarter } = await import('../src/main/starters')
    applyStarter({ filePath: join(__dirname, 'fixtures/templates/puppet-workshop-v2.pulse') }, { lists: ['puppets', 'puppeteers', 'shows'], applyWords: false, applyFeatures: true, sampleData: true })
    const withSamples = setupSummary().lists.filter(l => (l.records ?? 0) > 0)
    expect(withSamples.length).toBeGreaterThan(0)
    for (const l of withSamples) expect(l.ownRecords, l.name).toBe(0)
    const puppets = setupSummary().lists.find(l => l.name === 'Puppets')!
    const own = t.db.prepare('INSERT INTO rows (grid_id, position) VALUES ((SELECT id FROM grids WHERE name = ?), 999)').run('Puppets')
    expect(Number(own.lastInsertRowid)).toBeGreaterThan(0)
    const after = setupSummary().lists.find(l => l.name === 'Puppets')!
    expect(after.records).toBe((puppets.records ?? 0) + 1)
    expect(after.ownRecords).toBe(1)
  })

  it("shows a template's stored tips in This setup and finds them by search (library fixture)", async () => {
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter({ filePath: join(__dirname, 'fixtures/templates/library.pulse') }, { lists: ['books', 'members', 'desk-log'], applyWords: false, applyFeatures: true, sampleData: false })
    expect(res.warnings).toEqual([])
    // What the help box reads over starter:tips-list: the file's tips, from the database
    const tips = listTemplateTips()
    expect(tips.map(x => x.title)).toEqual(['Renewing a book'])
    // As the help store builds them: this setup's topics, then the tips
    const runtime = [...setupTopics(setupSummary()), ...tips.map(tipTopic)]
    const tip = runtime.find(x => x.id.startsWith(TIP_TOPIC_PREFIX))!
    expect(tip.title).toBe('Renewing a book')
    expect(tip.intro).toContain('Renew and pay')
    const index = buildIndex(topicDocs([...runtime, ...HELP_TOPICS]))
    expect(rankTopics(index, 'renewing a book')[0]?.id).toBe(tip.id)
    expect(rankTopics(index, 'how do I renew a book')[0]?.id).toBe(tip.id)
  })

  it("puts the second round of form settings into This setup's form sentences", async () => {
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter({ filePath: join(__dirname, 'fixtures/templates/forms-second-round.pulse') }, { lists: ['bikes', 'riders', 'trips'], applyWords: false, applyFeatures: true, sampleData: false })
    expect(res.warnings).toEqual([])
    const s = setupSummary()
    const forms = s.lists.flatMap(l => l.forms)
    const also = (name: string) => forms.find(f => f.name === name)!.also.join(' | ')
    expect(also('Check done')).toContain('Also moves this record to Docked when it is now in Needs a check, only when Passed is ticked')
    expect(also('Check done')).toContain('the first time it is saved on one')
    expect(also('Check done')).toContain('Also adds this on to Paid so far on this record')
    const ret = also('Return a bike')
    expect(ret).toContain('Always saved as Rental')
    expect(ret).toContain('Starts from Rate with tax on the linked record')
    expect(ret).toContain('only when Condition is Good')
    expect(ret).toContain('to Needs a check, only when Condition is Damaged')
    expect(ret).toContain('Also empties Rider and Checked out on on the linked record')
    expect(also('Take a payment')).toContain('Offers only Rental or Repair fee')
    expect(setupTopics(s).flatMap(x => runtimeTopicProblems(x, s).map(p => `${x.id}: ${p}`))).toEqual([])
  })

  it('names saved bookkeeper choices, "due while empty" rules and their "only when" in This setup', async () => {
    const { applyStarter } = await import('../src/main/starters')
    expect(applyStarter({ filePath: join(__dirname, 'fixtures/templates/club-ledger.pulse') }, { lists: ['members', 'ledger'], applyWords: false, applyFeatures: true, sampleData: false }).warnings).toEqual([])
    expect(applyStarter({ filePath: join(__dirname, 'fixtures/templates/second-round-rules.pulse') }, { lists: ['subs', 'policies'], applyWords: false, applyFeatures: true, sampleData: false }).warnings).toEqual([])
    const s = setupSummary()
    expect(s.lists.find(l => l.name === 'Ledger')!.exports).toEqual([{ name: 'Payments for the treasurer', destination: 'QuickBooks Online: bank transactions (3 columns)' }])
    const crews = s.lists.find(l => l.rules.some(r => r.missing))!
    const missing = crews.rules.find(r => r.missing && r.when)!
    expect(missing.summary).toMatch(/^Due while this is empty, 14 days allowed from /)
    expect(missing.when).toBe("only when Stage isn't Left")
    const topics = setupTopics(s)
    const rule = topics.find(x => x.id.includes(':rule:') && x.title.startsWith(`When ${missing.column} comes due`))!
    expect(rule.steps.join(' ')).toContain('There is no Done for it')
    expect(rule.related).not.toContain('dl-done')
    expect(topics.some(x => x.title === 'The Payments for the treasurer file for your bookkeeper (Ledger)')).toBe(true)
    expect(topics.flatMap(x => runtimeTopicProblems(x, s).map(p => `${x.id}: ${p}`))).toEqual([])
  })

  it("keeps a template's full guide whole, finds its own answers first, and saves it and a note written here into the file (kiln fixture)", async () => {
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    const { saveHelpNote } = await import('../src/main/template-tips')
    const res = applyStarter({ filePath: join(__dirname, 'fixtures/templates/kiln-studio-guide.pulse') }, { lists: ['firings'], applyWords: false, applyFeatures: true, sampleData: false })
    expect(res.warnings).toEqual([])
    const tips = listTemplateTips()
    expect(tips).toHaveLength(5)
    const s = setupSummary()
    const runtime = [...setupTopics(s), ...tips.map(tipTopic)]
    const bisque = runtime.find(x => x.title === 'Firing a bisque load before glazing')!
    expect(bisque.guide[0]?.target).toEqual({ list: 'Firings', form: 'Book a firing' })
    expect(runtimeTopicProblems(bisque, s)).toEqual([])
    // A question only the setup's own guide answers
    const index = buildIndex(topicDocs([...runtime, ...HELP_TOPICS]))
    expect(rankTopics(index, 'which cone for bisque')[0]?.id).toBe(bisque.id)
    expect(rankTopics(index, 'monthly kiln jobs')[0]?.id).toBe(runtime.find(x => x.when === 'each-month')!.id)
    // A note written here, and the template's guide, go into "Save my setup" whole
    saveHelpNote(null, { title: 'Who has the kiln key', body: 'The key hangs in the office.', asks: ['kiln key', 'where is the key', 'locked kiln'] })
    const file = exportWorkspaceStarter()
    expect(file.helpTips?.map(t => t.title)).toEqual([...tips.map(t => t.title), 'Who has the kiln key'])
    expect(file.helpTips?.find(t => t.title === 'Firing a bisque load before glazing')).toMatchObject({ when: 'every-day', steps: [{ target: { list: 'Firings', form: 'Book a firing' } }] })
  })
})
