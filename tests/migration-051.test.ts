/** Migration 051 — the built-in note formats become a human-services workspace's own (Pulse 4.0 ships none). */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createEmptyEncryptedDb, cleanupTestDb, allMigrations, type TestDb } from './helpers'
import { up as migration051 } from '../src/main/migrations/051_keep_note_formats'
import { parseCustomFormats } from '../src/shared/noteFormats'

let t: TestDb
beforeEach(() => {
  t = createEmptyEncryptedDb()
  t.db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  for (const m of allMigrations) if (m.version < 51) m.up(t.db)
})
afterEach(() => cleanupTestDb(t))

const version = () => (t.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value
const set = (key: string, value: string) => t.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
const formats = () => (t.db.prepare("SELECT value FROM settings WHERE key = 'note_formats'").get() as { value: string } | undefined)?.value
const words = (one: string) => JSON.stringify({ record: { one, many: `${one}s`, article: 'a' } })

describe('migration 051', () => {
  it('a new install (no words saved) gets no formats', () => {
    migration051(t.db)
    expect(version()).toBe('51')
    expect(formats()).toBeUndefined()
  })

  it('a workspace with other words gets none', () => {
    set('workspace_vocab', words('vehicle'))
    migration051(t.db)
    expect(formats()).toBeUndefined()
  })

  it('a human-services workspace keeps DAP, SOAP, BIRP and contact notes, before its own, under the same ids', () => {
    set('workspace_vocab', words('client'))
    set('note_formats', JSON.stringify([{ id: 'custom-0', name: 'Home visit', fields: ['Seen', 'Next'] }, { id: 'x', name: 'soap', fields: ['S', 'O', 'A', 'P'] }]))
    migration051(t.db)
    const got = parseCustomFormats(formats())
    expect(got.map(f => f.id)).toEqual(['dap', 'birp', 'contact', 'custom-0', 'x'])
    expect(got.find(f => f.id === 'dap')!.fields).toEqual(['Data', 'Assessment', 'Plan'])
    // Its own "soap" wasn't replaced
    expect(got.find(f => f.id === 'x')!.fields).toEqual(['S', 'O', 'A', 'P'])
  })

  it('never pushes one of the workspace\'s own formats out', () => {
    set('workspace_vocab', words('client'))
    const own = Array.from({ length: 19 }, (_, i) => ({ id: `f${i}`, name: `Format ${i}`, fields: ['A'] }))
    set('note_formats', JSON.stringify(own))
    migration051(t.db)
    const got = parseCustomFormats(formats())
    expect(got).toHaveLength(20)
    expect(got[0]!.id).toBe('dap')
    expect(got.slice(1).map(f => f.id)).toEqual(own.map(f => f.id))
  })

  it('is safe to run twice', () => {
    set('workspace_vocab', words('Client'))
    migration051(t.db)
    const once = formats()
    migration051(t.db)
    expect(formats()).toBe(once)
    expect(parseCustomFormats(once)).toHaveLength(4)
  })

  it('unreadable saved words or formats don\'t stop it', () => {
    set('workspace_vocab', '{not json')
    expect(() => migration051(t.db)).not.toThrow()
    set('workspace_vocab', words('client'))
    set('note_formats', '{not json')
    migration051(t.db)
    expect(parseCustomFormats(formats())).toHaveLength(4)
  })
})
