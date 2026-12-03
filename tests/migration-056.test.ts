/** Migration 056 — the cell_history(column_id, changed_at) index joins the ladder. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createEmptyEncryptedDb, cleanupTestDb, allMigrations, type TestDb } from './helpers'
import { up as migration056 } from '../src/main/migrations/056_cell_history_changed_index'

let t: TestDb
beforeEach(() => {
  t = createEmptyEncryptedDb()
  t.db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  for (const m of allMigrations) if (m.version < 56) m.up(t.db)
})
afterEach(() => cleanupTestDb(t))

const version = () => (t.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value
const indexSql = () => (t.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_cell_history_col_changed'").get() as { sql: string } | undefined)?.sql

describe('migration 056', () => {
  it('adds the index and is safe to run twice', () => {
    expect(version()).toBe('55')
    expect(indexSql()).toBeUndefined()
    migration056(t.db)
    expect(version()).toBe('56')
    expect(indexSql()).toMatch(/cell_history\s*\(column_id, changed_at\)/)
    expect(() => migration056(t.db)).not.toThrow()
  })

  it('upgrades a database that already has the index from an earlier open', () => {
    // Pulse before 056 created it on every open, outside the ladder
    t.db.exec('CREATE INDEX IF NOT EXISTS idx_cell_history_col_changed ON cell_history(column_id, changed_at)')
    expect(() => migration056(t.db)).not.toThrow()
    expect(version()).toBe('56')
    expect(indexSql()).toBeDefined()
  })

  it('is part of the ladder, so the latest schema has the index', () => {
    const last = allMigrations[allMigrations.length - 1]!
    expect(last.version).toBe(56)
    last.up(t.db)
    expect(indexSql()).toBeDefined()
  })
})
