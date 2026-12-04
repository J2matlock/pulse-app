/**
 * The cipher settings go before the key (security sweep N1), and moving them
 * there changed nothing a database needs to open: a database made the way
 * Pulse made them before (settings after the key, three under names this
 * driver ignores) opens with the new order, one made with the new order opens
 * the old way (an older Pulse restoring a newer backup), and what is pinned is
 * exactly the driver's default for the sqlcipher scheme.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import BetterSqlite3 from 'better-sqlite3-multiple-ciphers'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { CIPHER_SETTINGS, applyCipherSettings } from '../src/main/cipher-settings'

const KEY = '0123456789abcdef'.repeat(4)
const dir = mkdtempSync(join(tmpdir(), 'pulse-cipher-settings-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Exactly what openWithKey did until 4.0 */
function openTheOldWay(path: string): Database {
  const db = new BetterSqlite3(path) as Database
  db.pragma(`cipher='sqlcipher'`)
  db.pragma(`key='${KEY}'`)
  db.pragma('kdf_iter=256000')
  db.pragma('cipher_page_size=4096')
  db.pragma('cipher_hmac_algorithm=HMAC_SHA512')
  db.pragma('cipher_kdf_algorithm=PBKDF2_HMAC_SHA512')
  return db
}

function openTheNewWay(path: string, extraBeforeKey: string[] = []): Database {
  const db = new BetterSqlite3(path) as Database
  applyCipherSettings(db)
  for (const p of extraBeforeKey) db.pragma(p)
  db.pragma(`key='${KEY}'`)
  return db
}

function fill(db: Database): void {
  db.pragma('journal_mode = WAL')
  db.exec('CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT)')
  const insert = db.prepare('INSERT INTO people (name) VALUES (?)')
  for (let i = 0; i < 500; i++) insert.run(`Person ${i} ${'x'.repeat(200)}`)
}

const count = (db: Database) => (db.prepare('SELECT COUNT(*) AS n FROM people').get() as { n: number }).n

describe('cipher settings (N1)', () => {
  it('a database made before the change opens with the settings before the key', () => {
    const path = join(dir, 'made-before.db')
    const old = openTheOldWay(path)
    fill(old)
    old.close()
    const db = openTheNewWay(path)
    expect(count(db)).toBe(500)
    expect(db.pragma('quick_check', { simple: true })).toBe('ok')
    db.close()
  })

  it('a database made now opens the old way too', () => {
    const path = join(dir, 'made-now.db')
    const made = openTheNewWay(path)
    fill(made)
    made.close()
    const db = openTheOldWay(path)
    expect(count(db)).toBe(500)
    db.close()
  })

  it('settings before the key are the ones in force (so the order matters)', () => {
    const path = join(dir, 'order.db')
    const made = openTheNewWay(path)
    fill(made)
    made.close()
    expect(() => count(openTheNewWay(path, ['kdf_iter=64000']))).toThrow(/not a database/)
    expect(() => count(openTheNewWay(path, ['hmac_algorithm=1']))).toThrow(/not a database/)
  })

  it('pins exactly the driver\'s defaults for the sqlcipher scheme', () => {
    const fresh = new BetterSqlite3(':memory:') as Database
    fresh.pragma(`cipher='sqlcipher'`)
    for (const setting of CIPHER_SETTINGS.slice(1)) {
      const [name, value] = setting.split('=') as [string, string]
      expect(`${name}=${String(fresh.pragma(name, { simple: true }))}`).toBe(`${name}=${value}`)
    }
    fresh.close()
  })
})

describe('temporary files', () => {
  it('every connection opened with the shared settings keeps SQLite temporary data in memory', () => {
    // The cipher doesn't cover temp tables, big sorts or VACUUM's working copy;
    // on disk they would be readable. 2 = MEMORY. This covers the read-only
    // connections that check or preview a backup as well as the open database.
    const path = join(dir, 'temp-store.db')
    const db = openTheNewWay(path)
    expect(db.pragma('temp_store', { simple: true })).toBe(2)
    db.close()
  })
})
