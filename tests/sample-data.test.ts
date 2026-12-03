import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, setDbWords, type TestDb } from './helpers'

let testDb: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql) }))

import { removeSampleData, planSampleRemoval, getSampleGridId, getSampleRowIds, countSampleRows, answerSampleRow, isSampleGridName } from '../src/main/sample-data'
import { seedOldSampleList, OLD_SAMPLE_LIST_NAME } from './oldSampleList'

const createSampleCaseload = () => seedOldSampleList(testDb.db).gridId

const count = (sql: string, ...args: unknown[]) => (testDb.db.prepare(sql).get(...args) as { n: number }).n
const live = (gridId: number) => count('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ? AND deleted_at IS NULL', gridId)

beforeEach(() => { testDb = createTestDb() })
afterEach(() => cleanupTestDb(testDb))

// Pulse no longer adds a sample list; an install may still hold one from an older version
describe('an old sample list', () => {
  it('is recognised by its name and counted as sample data', () => {
    const gridId = createSampleCaseload()
    expect(getSampleGridId()).toBe(gridId)
    expect(count('SELECT COUNT(*) AS n FROM grids WHERE id = ? AND name = ?', gridId, OLD_SAMPLE_LIST_NAME)).toBe(1)
    expect(getSampleRowIds()).toHaveLength(25)
    expect(countSampleRows()).toBe(25)
  })

  it('recognises the names older versions gave it, in whatever words', () => {
    expect(isSampleGridName('Sample caseload (not real clients)')).toBe(true)
    expect(isSampleGridName('Sample Caseload (not real clients)')).toBe(true)
    expect(isSampleGridName('Sample garage (not real vehicles)')).toBe(true)
    expect(isSampleGridName('My caseload')).toBe(false)
  })

  it('Pulse itself has no way to add one any more', async () => {
    const mod: Record<string, unknown> = await import('../src/main/sample-data')
    expect(mod.createSampleCaseload).toBeUndefined()
  })

  it('removal of an untouched sample list deletes only sample data', () => {
    const real = seedGrid(testDb.db, { rowCount: 3 })
    testDb.db.prepare("INSERT INTO providers (name) VALUES ('Real Provider')").run()
    const gridId = createSampleCaseload()
    expect(planSampleRemoval()).toMatchObject({ keep: [], ownInSampleList: 0 })
    expect(removeSampleData()).toEqual({ removed: 25, kept: 0, keptListName: null })
    expect(getSampleGridId()).toBeNull()
    // The list and its entries are in the Trash, as the dialog promises, not deleted for good
    expect(count('SELECT COUNT(*) AS n FROM grids WHERE id = ? AND is_active = 0 AND deleted_at IS NOT NULL', gridId)).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?', gridId)).toBe(25)
    expect(count('SELECT COUNT(*) AS n FROM caseload_tasks WHERE grid_id = ?', gridId)).toBe(0)
    expect(countSampleRows()).toBe(0)
    // No column is left pointing at a removed rule
    expect(count("SELECT COUNT(*) AS n FROM columns WHERE json_extract(config, '$.alert_rule_id') IS NOT NULL AND grid_id = ?", gridId)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?', real.gridId)).toBe(3)
    expect(count('SELECT COUNT(*) AS n FROM providers')).toBe(1)
    expect(count("SELECT COUNT(*) AS n FROM alert_rules WHERE name LIKE 'Sample:%'")).toBe(0)
    expect(removeSampleData()).toEqual({ removed: 0, kept: 0, keptListName: null })
  })

  it('keeps entries the user added to the sample list, and the list with them', () => {
    const gridId = createSampleCaseload()
    const mine = Number(testDb.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 99)').run(gridId).lastInsertRowid)
    testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Real visit', 'visit')").run(mine)
    expect(planSampleRemoval().ownInSampleList).toBe(1)
    setDbWords(testDb.db, { record: { one: 'member', many: 'members', article: 'a' } })
    const res = removeSampleData()
    expect(res.removed).toBe(25)
    expect(res.keptListName).toMatch(/^My /)
    expect(count('SELECT COUNT(*) AS n FROM grids WHERE id = ? AND name = ?', gridId, res.keptListName)).toBe(1)
    expect(live(gridId)).toBe(1)
    expect(count("SELECT COUNT(*) AS n FROM case_log WHERE content = 'Real visit'")).toBe(1)
    // The sample entries are in the Trash, not gone
    expect(count('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ? AND deleted_at IS NOT NULL', gridId)).toBe(25)
    // A renamed list keeps the user's words
    expect(res.keptListName).toBe('My Members')
    // The sample's rules stay while its columns use them
    expect(count("SELECT COUNT(*) AS n FROM alert_rules WHERE name LIKE 'Sample:%'")).toBe(2)
  })

  it('keeps sample entries the user changed, added a note to, or moved, as real entries', () => {
    const gridId = createSampleCaseload()
    const other = seedGrid(testDb.db, { rowCount: 0 })
    const [edited, noted, moved, untouched] = getSampleRowIds() as [number, number, number, number]
    testDb.db.prepare("UPDATE cells SET value = 'Real Person' WHERE row_id = ? AND column_id = (SELECT id FROM columns WHERE grid_id = ? AND name = 'Name')").run(edited, gridId)
    testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Called back', 'phone')").run(noted)
    testDb.db.prepare('UPDATE rows SET grid_id = ? WHERE id = ?').run(other.gridId, moved)
    // A system line ("moved to trash") isn't the user's own work
    testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Restored from trash', 'system')").run(untouched)

    const plan = planSampleRemoval()
    expect(plan.keep.sort()).toEqual([edited, noted, moved].sort())
    expect(plan.remove).toContain(untouched)
    const res = removeSampleData()
    expect(res).toMatchObject({ removed: 22, kept: 3 })
    expect(count('SELECT COUNT(*) AS n FROM rows WHERE id IN (?, ?, ?) AND deleted_at IS NULL', edited, noted, moved)).toBe(3)
    expect(count('SELECT COUNT(*) AS n FROM rows WHERE id = ? AND deleted_at IS NOT NULL', untouched)).toBe(1)
    // Kept ones aren't samples any more; the list stays for them under a plain name
    expect(getSampleRowIds()).not.toContain(edited)
    expect(res.keptListName).toMatch(/^My /)
    expect(live(other.gridId)).toBe(1)
  })

  it('removes an edited entry the user said was just a sample', () => {
    createSampleCaseload()
    const [first] = getSampleRowIds() as [number]
    testDb.db.prepare("UPDATE cells SET value = 'Practice' WHERE row_id = ? AND value LIKE '(555)%'").run(first)
    expect(planSampleRemoval().keep).toEqual([first])
    testDb.db.prepare('UPDATE sample_rows SET asked = 1 WHERE row_id = ?').run(first)
    expect(planSampleRemoval().keep).toEqual([])
    // Dismissing the question (2) leaves edits as the user's
    testDb.db.prepare('UPDATE sample_rows SET asked = 2 WHERE row_id = ?').run(first)
    expect(planSampleRemoval().keep).toEqual([first])
  })

  it('keeps contacts the user linked to a real entry', () => {
    createSampleCaseload()
    const real = seedGrid(testDb.db, { rowCount: 1 })
    const provider = (testDb.db.prepare("SELECT id FROM providers WHERE name = 'Sample contact one'").get() as { id: number }).id
    testDb.db.prepare('INSERT INTO provider_client_links (provider_id, row_id, grid_id) VALUES (?, ?, ?)').run(provider, real.rowIds[0], real.gridId)
    removeSampleData()
    expect(count('SELECT COUNT(*) AS n FROM providers')).toBe(1)
  })

  it('"Keep this as a real entry?" answers', () => {
    createSampleCaseload()
    const [a, b] = getSampleRowIds() as [number, number]
    answerSampleRow(a, 'keep')
    answerSampleRow(b, 'later')
    expect(getSampleRowIds()).not.toContain(a)
    expect(count('SELECT asked AS n FROM sample_rows WHERE row_id = ?', b)).toBe(2)
  })

  it('a sample list moved to the Trash no longer counts as sample data that is out', () => {
    const gridId = createSampleCaseload()
    testDb.db.prepare("UPDATE grids SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(gridId)
    expect(countSampleRows()).toBe(0)
    expect(planSampleRemoval().remove).toEqual([])
  })

  it('deleting, retyping or renaming choices in a column doesn\'t make the entries look edited', async () => {
    const { saveColumnOptions } = await import('../src/main/column-options')
    const { changeColumnType } = await import('../src/main/column-type')
    const gridId = createSampleCaseload()
    const [first] = getSampleRowIds() as [number]
    const colId = (name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId, name) as { id: number }).id
    // A column deleted before this was handled: its values are simply left out of the comparison
    testDb.db.prepare('DELETE FROM columns WHERE id = ?').run(colId('Phone'))
    expect(planSampleRemoval().keep).toEqual([])
    // Group as a dropdown, then a choice renamed everywhere
    changeColumnType(colId('Group'), 'dropdown')
    saveColumnOptions(colId('Group'), { options: ['North side', 'South', 'East', 'West'], renames: { North: 'North side' }, updateRecords: true })
    expect(planSampleRemoval().keep).toEqual([])
    // A real edit still counts
    testDb.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('Real Person', first, colId('Name'))
    expect(planSampleRemoval().keep).toEqual([first])
    expect(removeSampleData()).toMatchObject({ removed: 24, kept: 1 })
  })

  it('a sample entry restored from the Trash is still a sample', () => {
    createSampleCaseload()
    const real = seedGrid(testDb.db, { rowCount: 1 })
    const [first] = getSampleRowIds() as [number]
    // Something of the user's in the sample list keeps the list, so the Trash can restore into it
    const gridId = getSampleGridId()!
    testDb.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 99)').run(gridId)
    removeSampleData()
    testDb.db.prepare('UPDATE rows SET is_active = 1, deleted_at = NULL WHERE id = ?').run(first)
    expect(countSampleRows()).toBe(1)
    expect(planSampleRemoval().remove).toEqual([first])
    expect(live(real.gridId)).toBe(1)
  })
})
