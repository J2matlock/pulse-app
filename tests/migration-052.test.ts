/** Migration 052 — where a workspace's setup came from (template_sources, template_items) for updates (6c). */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createEmptyEncryptedDb, cleanupTestDb, allMigrations, type TestDb } from './helpers'
import { up as migration052 } from '../src/main/migrations/052_template_provenance'

let t: TestDb
beforeEach(() => {
  t = createEmptyEncryptedDb()
  t.db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  for (const m of allMigrations) if (m.version < 52) m.up(t.db)
})
afterEach(() => cleanupTestDb(t))

const version = () => (t.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value
const columns = (table: string) => (t.db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(c => c.name)

describe('migration 052', () => {
  it('adds the two tables and keeps everything already there', () => {
    const gridId = Number(t.db.prepare("INSERT INTO grids (name) VALUES ('Kept list')").run().lastInsertRowid)
    expect(version()).toBe('51')

    migration052(t.db)

    expect(version()).toBe('52')
    expect(columns('template_sources')).toEqual(['template_id', 'name', 'version', 'variant', 'applied_at', 'updated_at'])
    expect(columns('template_items')).toEqual(['id', 'template_id', 'kind', 'item_key', 'list_key', 'file_name', 'item_id', 'fingerprint', 'file_fingerprint'])
    // An older workspace has nothing remembered: an update matches it by name
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM template_sources').get()).toEqual({ n: 0 })
    expect(t.db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId)).toEqual({ name: 'Kept list' })
  })

  it('removes a template\'s items with it, and allows each item once', () => {
    migration052(t.db)
    t.db.prepare("INSERT INTO template_sources (template_id, name, version) VALUES ('kites', 'Kites', 3)").run()
    const add = t.db.prepare("INSERT INTO template_items (template_id, kind, item_key, file_name, item_id) VALUES ('kites', 'list', 'kites', 'Kites', 1)")
    add.run()
    expect(() => add.run()).toThrow(/UNIQUE/)
    t.db.prepare("DELETE FROM template_sources WHERE template_id = 'kites'").run()
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM template_items').get()).toEqual({ n: 0 })
  })

  it('is safe to run twice', () => {
    migration052(t.db)
    t.db.prepare("INSERT INTO template_sources (template_id, name) VALUES ('kites', 'Kites')").run()
    expect(() => migration052(t.db)).not.toThrow()
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM template_sources').get()).toEqual({ n: 1 })
    expect(version()).toBe('52')
  })
})
