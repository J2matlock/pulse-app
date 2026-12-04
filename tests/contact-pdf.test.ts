/**
 * Contact and directory PDFs: availability wording, wrapping of long details,
 * and category colors saved before colors were checked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { createTestDb, cleanupTestDb, setDbWords, type TestDb } from './helpers'

let testDb: TestDb
vi.mock('../src/main/database', () => ({
  getDb: () => testDb.db,
  cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/pulse-test-contact-pdf', commandLine: { appendSwitch: () => {} } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  dialog: { showMessageBoxSync: () => 0 },
}))

import { exportContactPdf, exportDirectoryPdf, exportLetterPdf } from '../src/main/export-pdf'
import { jsPDF } from '../src/main/export-shared'

/** Every string drawn while `run` ran, with the font size it was drawn at */
async function sizedText(run: () => Promise<unknown>): Promise<Array<{ text: string; size: number }>> {
  type Doc = Record<string, (...a: unknown[]) => unknown>
  type Hook = [string, (this: Doc) => void]
  const out: Array<{ text: string; size: number }> = []
  const events = (jsPDF.API as unknown as { events: Hook[] }).events
  const hook: Hook = ['initialized', function (this: Doc) {
    const text = this.text!
    this.text = (...args: unknown[]) => {
      const t = args[0]
      out.push({ text: Array.isArray(t) ? t.join(' ') : String(t), size: Number(this.getFontSize!()) })
      return text.apply(this, args)
    }
  }]
  events.push(hook)
  try { await run() } finally { events.splice(events.indexOf(hook), 1) }
  return out
}

beforeEach(() => {
  testDb = createTestDb()
  setDbWords(testDb.db)
})
afterEach(() => cleanupTestDb(testDb))

const dest = (name: string) => join(testDb.tmpDir, name)
/** The text runs jsPDF wrote: "(text) Tj" */
const runs = (path: string) => (readFileSync(path, 'latin1').match(/\((?:\\.|[^\\)])*\) Tj/g) ?? []).map(r => r.slice(1, -4))

function addProvider(data: Record<string, unknown>): number {
  const cols = Object.keys(data)
  const r = testDb.db.prepare(`INSERT INTO providers (${cols.join(', ')}, created_at, updated_at) VALUES (${cols.map(() => '?').join(', ')}, datetime('now'), datetime('now'))`)
    .run(...Object.values(data))
  return Number(r.lastInsertRowid)
}

describe('contact PDF', () => {
  it('prints availability the way the app says it, not the stored key', async () => {
    const id = addProvider({ name: 'Full Clinic', availability_status: 'full' })
    await exportContactPdf(id, dest('c.pdf'))
    const text = runs(dest('c.pdf')).join(' ')
    expect(text).toContain('Not Accepting')
    expect(text).not.toMatch(/\bfull\b/)
  })

  it('wraps a long address onto more lines instead of running off the page', async () => {
    const address = 'Suite 400, Building C, 1234 Long Industrial Parkway Extension, Northeast Business District, Springfield, Illinois 62701, United States'
    const id = addProvider({ name: 'Long Address', address })
    await exportContactPdf(id, dest('c.pdf'))
    const all = runs(dest('c.pdf'))
    expect(all.some(r => r === address)).toBe(false)
    expect(all.join(' ')).toContain('United States')
  })
})

describe('contact PDF type size', () => {
  it('prints its details, referral steps and linked records at 11 pt or larger; only the page footer is smaller', async () => {
    const id = addProvider({ name: 'Harbor Clinic', org_name: 'Harbor Health', phone_main: '555-0100', email: 'front@harbor.example', referral_process: 'Fax the referral form, then call to confirm.' })
    testDb.db.prepare("INSERT INTO provider_interactions (provider_id, contact_type, content) VALUES (?, 'call', 'Asked about the waiting list; they have two openings next month.')").run(id)
    const drawn = await sizedText(() => exportContactPdf(id, dest('size.pdf')))
    expect(drawn.some(d => d.text.includes('Fax the referral form'))).toBe(true)
    expect(drawn.filter(d => !/ — CONFIDENTIAL$|^Page \d+ of \d+$/.test(d.text) && d.size < 11)).toEqual([])
  })
})

describe('directory PDF', () => {
  it('prints every contact past 1,000, and the direct phone when there is no main one (Q-035)', async () => {
    const add = testDb.db.prepare("INSERT INTO providers (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))")
    testDb.db.transaction(() => { for (let i = 1; i <= 1001; i++) add.run(`Person ${String(i).padStart(4, '0')}`) })()
    testDb.db.prepare("UPDATE providers SET phone_direct = '555-0199' WHERE name = 'Person 0001'").run()
    await exportDirectoryPdf({}, dest('d.pdf'))
    const all = runs(dest('d.pdf'))
    expect(all.filter(r => /^Person \d{4}$/.test(r))).toHaveLength(1001)
    expect(all).toContain('555-0199')
  }, 30_000)

  it('prints a category whose color was typed as a word', async () => {
    const cat = testDb.db.prepare("INSERT INTO provider_categories (name, color, position) VALUES ('Old', 'red', 0)").run()
    addProvider({ name: 'In Old', category_id: Number(cat.lastInsertRowid), availability_status: 'full' })
    await expect(exportDirectoryPdf({}, dest('d.pdf'))).resolves.toBeUndefined()
    expect(runs(dest('d.pdf')).join(' ')).toContain('Not Accepting')
  })
})

describe('single letter PDF', () => {
  it('is US Letter, like batch letters and forms', async () => {
    await exportLetterPdf('Dear Jo,\n\nHello.', dest('l.pdf'))
    // MediaBox in points: Letter is 612 x 792 (A4 would be 595.28 x 841.89)
    const box = /MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(readFileSync(dest('l.pdf'), 'latin1'))
    expect(box).not.toBeNull()
    expect(Math.round(Number(box![1]))).toBe(612)
    expect(Math.round(Number(box![2]))).toBe(792)
  })
})
