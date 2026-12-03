/** Migration 054 — "must be filled in" comes from the column's settings; is_required becomes a copy kept by triggers. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createEmptyEncryptedDb, cleanupTestDb, allMigrations, type TestDb } from './helpers'
import { up as migration054 } from '../src/main/migrations/054_required_from_settings'
import { COLUMN_TYPES } from '../src/shared/columnTraits'
import { canBeRequired, isRequiredColumn } from '../src/shared/requiredFields'

let t: TestDb
let gridId: number
beforeEach(() => {
  t = createEmptyEncryptedDb()
  t.db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  for (const m of allMigrations) if (m.version < 54) m.up(t.db)
  gridId = Number(t.db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('People', datetime('now'), datetime('now'))").run().lastInsertRowid)
})
afterEach(() => cleanupTestDb(t))

let pos = 0
const add = (name: string, type: string, isRequired: 0 | 1, config: string | null) =>
  Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_required, config, created_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))")
    .run(gridId, name, type, pos++, isRequired, config).lastInsertRowid)
const col = (id: number) => t.db.prepare('SELECT column_type, is_required, config FROM columns WHERE id = ?').get(id) as { column_type: string; is_required: number; config: string | null }
const version = () => (t.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value

describe('migration 054', () => {
  it('honours a template\'s mark nobody touched, and never clears what a person ticked', () => {
    const fromFile = add('Phone', 'phone', 1, '{"options":[]}')
    const fromFileNull = add('Email', 'email', 1, null)
    const fromFileEmpty = add('Town', 'text', 1, '')
    const unticked = add('Notes', 'text', 1, '{"required":false}')
    const ticked = add('Born', 'date', 0, '{"required":true}')
    const plain = add('Shelf', 'text', 0, '{}')
    const unreadable = add('Odd', 'text', 1, '{not json')
    const notAnObject = add('List', 'text', 1, '[1,2]')
    const checkbox = add('Agreed', 'checkbox', 1, '{}')
    const summary = add('Total', 'summary', 1, '{"summary":{}}')
    migration054(t.db)
    expect(version()).toBe('54')

    expect(JSON.parse(col(fromFile).config!)).toEqual({ options: [], required: true })
    expect(JSON.parse(col(fromFileNull).config!)).toEqual({ required: true })
    expect(JSON.parse(col(fromFileEmpty).config!)).toEqual({ required: true })
    expect(JSON.parse(col(unticked).config!)).toEqual({ required: false })
    expect(JSON.parse(col(ticked).config!)).toEqual({ required: true })
    expect(col(plain).config).toBe('{}')
    expect(col(unreadable).config).toBe('{not json')
    expect(col(notAnObject).config).toBe('[1,2]')
    // A type that can't be missing isn't made required
    expect(col(checkbox).config).toBe('{}')
    expect(col(summary).config).toBe('{"summary":{}}')

    // The copy now says what the app reads
    for (const id of [fromFile, fromFileNull, fromFileEmpty, unticked, ticked, plain, unreadable, notAnObject, checkbox, summary]) {
      expect(col(id).is_required, String(id)).toBe(isRequiredColumn(col(id)) ? 1 : 0)
    }
    expect([fromFile, fromFileNull, fromFileEmpty, ticked].map(id => col(id).is_required)).toEqual([1, 1, 1, 1])
    expect([unticked, plain, unreadable, notAnObject, checkbox, summary].map(id => col(id).is_required)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('keeps the copy in step from then on: inserts, settings, type changes and direct writes', () => {
    migration054(t.db)
    const id = add('Phone', 'phone', 1, '{}')
    expect(col(id).is_required).toBe(0)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run('{"required":true}', id)
    expect(col(id).is_required).toBe(1)
    t.db.prepare("UPDATE columns SET column_type = 'checkbox' WHERE id = ?").run(id)
    expect(col(id).is_required).toBe(0)
    t.db.prepare("UPDATE columns SET column_type = 'text' WHERE id = ?").run(id)
    expect(col(id).is_required).toBe(1)
    t.db.prepare('UPDATE columns SET is_required = 0 WHERE id = ?').run(id)
    expect(col(id).is_required).toBe(1)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run('{}', id)
    expect(col(id).is_required).toBe(0)
  })

  it('the triggers know every type that can\'t be missing (a new one needs a migration)', () => {
    migration054(t.db)
    for (const type of COLUMN_TYPES) {
      const id = add(`c-${type}`, type, 0, '{"required":true}')
      expect(col(id).is_required, type).toBe(canBeRequired(type) ? 1 : 0)
    }
  })

  it('is safe to run twice', () => {
    const id = add('Phone', 'phone', 1, '{}')
    migration054(t.db)
    const once = col(id)
    migration054(t.db)
    expect(col(id)).toEqual(once)
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_columns_required_%'").get() as { n: number }).n).toBe(2)
  })
})
