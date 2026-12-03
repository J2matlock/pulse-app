/** Migration 055 — full help tips and notes written in the app (template_tips.guide, written_here). */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createEmptyEncryptedDb, cleanupTestDb, allMigrations, type TestDb } from './helpers'
import { up as migration055 } from '../src/main/migrations/055_help_notes'

let t: TestDb
beforeEach(() => {
  t = createEmptyEncryptedDb()
  t.db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  for (const m of allMigrations) if (m.version < 55) m.up(t.db)
})
afterEach(() => cleanupTestDb(t))

const version = () => (t.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value

describe('migration 055', () => {
  it('adds the guide and written-here columns, keeps the tips there, and is safe to run twice', () => {
    t.db.prepare("INSERT INTO template_tips (template_id, title, body) VALUES ('kites', 'Wind', 'Fly below 20 mph.')").run()
    expect(version()).toBe('54')
    migration055(t.db)
    expect(version()).toBe('55')
    const cols = (t.db.prepare("SELECT name FROM pragma_table_info('template_tips')").all() as Array<{ name: string }>).map(c => c.name)
    expect(cols).toEqual(['id', 'template_id', 'title', 'body', 'position', 'created_at', 'guide', 'written_here'])
    expect(t.db.prepare('SELECT title, body, guide, written_here FROM template_tips').get()).toEqual({ title: 'Wind', body: 'Fly below 20 mph.', guide: null, written_here: 0 })
    expect(() => migration055(t.db)).not.toThrow()
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM template_tips').get()).toEqual({ n: 1 })
  })
})
