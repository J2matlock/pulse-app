/** Migration 053 — a template's help tips (template_tips). */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createEmptyEncryptedDb, cleanupTestDb, allMigrations, type TestDb } from './helpers'
import { up as migration053 } from '../src/main/migrations/053_template_tips'

let t: TestDb
beforeEach(() => {
  t = createEmptyEncryptedDb()
  t.db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  for (const m of allMigrations) if (m.version < 53) m.up(t.db)
})
afterEach(() => cleanupTestDb(t))

const version = () => (t.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value

describe('migration 053', () => {
  it('adds the tips table, keeps what was there, and is safe to run twice', () => {
    t.db.prepare("INSERT INTO template_sources (template_id, name, version) VALUES ('kites', 'Kites', 3)").run()
    expect(version()).toBe('52')
    migration053(t.db)
    expect(version()).toBe('53')
    expect((t.db.prepare("SELECT name FROM pragma_table_info('template_tips')").all() as Array<{ name: string }>).map(c => c.name))
      .toEqual(['id', 'template_id', 'title', 'body', 'position', 'created_at'])
    t.db.prepare("INSERT INTO template_tips (template_id, title, body) VALUES ('kites', 'Wind', 'Fly below 20 mph.')").run()
    expect(() => migration053(t.db)).not.toThrow()
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM template_tips').get()).toEqual({ n: 1 })
    expect(t.db.prepare('SELECT version FROM template_sources').get()).toEqual({ version: 3 })
  })
})
