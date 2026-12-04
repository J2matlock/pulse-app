/**
 * 1.19: the profile PDF and handoff packet show the same deadlines as the app,
 * leave private and system entries out, and include extra contact info.
 * jsPDF writes text uncompressed, so the PDF bytes can be searched for it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { createTestDb, cleanupTestDb, seedGrid, setDbWords, type TestDb } from './helpers'
import { localDateFromToday } from '../src/shared/dates'
import { HUMAN_SERVICES_VOCAB } from '../src/shared/vocab'

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql) }
})
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/pulse-test-profile-pdf', commandLine: { appendSwitch: () => {} } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  dialog: { showMessageBoxSync: () => 0 },
}))

import { exportPdfProfile, deadlineSummary } from '../src/main/export-pdf'
import { exportHandoffPacket, drawFiles } from '../src/main/export-handoff'
import { exportAuditReport } from '../src/main/export-audit'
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

const ALL = { deadlines: true, checklist: true, caseLog: true, scratchPad: true, contactInfo: true, gridData: true }

beforeEach(() => { testDb = createTestDb(); setDbWords(testDb.db) })
afterEach(() => cleanupTestDb(testDb))

function seedRecord() {
  const g = seedGrid(testDb.db, { rowCount: 1, columnCount: 3 })
  const rowId = g.rowIds[0]!
  const db = testDb.db
  db.prepare("UPDATE rows SET display_name = 'Maria' WHERE id = ?").run(rowId)
  db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, g.columnIds[0], 'Maria')
  // "Every 30 days" from a visit 20 days ago: due in 10 days, not overdue
  const every30 = Number(db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Monthly', '[]', 30)").run().lastInsertRowid)
  db.prepare("UPDATE columns SET name = 'Last visit', column_type = 'date', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: every30 }), g.columnIds[1])
  db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, g.columnIds[1], localDateFromToday(-20))
  // A plain due date of today: "Due today" all day long
  const plain = Number(db.prepare("INSERT INTO alert_rules (name, thresholds) VALUES ('Due', '[]')").run().lastInsertRowid)
  db.prepare("UPDATE columns SET name = 'Renewal', column_type = 'date', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: plain }), g.columnIds[2])
  db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, g.columnIds[2], localDateFromToday(0))
  db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Home visit went well', 'visit')").run(rowId)
  db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Stage changed to Active', 'system')").run(rowId)
  db.prepare("INSERT INTO scrap_notes (row_id, content) VALUES (?, 'check with mom re drinking')").run(rowId)
  db.prepare('UPDATE rows SET manual_contacts = ? WHERE id = ?').run(JSON.stringify([{ type: 'phone', label: 'Guardian cell', value: '555-0199' }]), rowId)
  return { gridId: g.gridId, rowId }
}

const text = (path: string) => readFileSync(path).toString('latin1')

function seedComputed(db: TestDb['db']) {
  const g = seedGrid(db, { rowCount: 1, columnTypes: ['text', 'date', 'date', 'age_from_dob', 'calculated_days'] })
  const [name, dob, next, age, days] = g.columnIds as [number, number, number, number, number]
  const rename = db.prepare('UPDATE columns SET name = ?, config = ? WHERE id = ?')
  rename.run('Name', '{}', name)
  rename.run('Birth date', '{}', dob)
  rename.run('Next visit', '{}', next)
  rename.run('Age', JSON.stringify({ source_column_id: dob }), age)
  rename.run('Days to visit', JSON.stringify({ source_column_id: next }), days)
  db.prepare('UPDATE columns SET is_name_column = 1 WHERE id = ?').run(name)
  const insert = db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
  const [rowId = 0] = g.rowIds
  insert.run(rowId, name, 'Test Person')
  insert.run(rowId, dob, `${new Date().getFullYear() - 10}-01-01`)
  insert.run(rowId, next, localDateFromToday(5))
  return { gridId: g.gridId, rowId }
}

describe('profile PDF', () => {
  it('prints deadlines from the deadline engine', async () => {
    const { gridId, rowId } = seedRecord()
    const dest = join(testDb.tmpDir, 'p.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: ALL })
    const pdf = text(dest)
    expect(pdf).toContain('Due in 10 days')
    expect(pdf).toContain('Due today')
    expect(pdf).not.toContain('OVERDUE')
  })

  it("prints an archived record's deadlines too (F-020)", async () => {
    const { gridId, rowId } = seedRecord()
    testDb.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(rowId)
    const dest = join(testDb.tmpDir, 'p.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: ALL })
    const pdf = text(dest)
    expect(pdf).toContain('Due in 10 days')
    expect(pdf).toContain('Due today')
  })

  it('leaves system entries out of recent notes and prints extra contact info', async () => {
    const { gridId, rowId } = seedRecord()
    const dest = join(testDb.tmpDir, 'p.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: { ...ALL, scratchPad: false } })
    const pdf = text(dest)
    expect(pdf).toContain('Home visit went well')
    expect(pdf).not.toContain('Stage changed to Active')
    expect(pdf).toContain('Guardian cell')
    expect(pdf).toContain('555-0199')
    expect(pdf).not.toContain('check with mom')
  })

  it('prints scrap-note paragraphs on their own lines (AUDIT-069)', async () => {
    const { gridId, rowId } = seedRecord()
    testDb.db.prepare("UPDATE scrap_notes SET content = '<p>Call Mom</p><p>Bring forms</p>' WHERE row_id = ?").run(rowId)
    const dest = join(testDb.tmpDir, 'p.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: ALL })
    const pdf = text(dest)
    expect(pdf).toContain('(Call Mom)')
    expect(pdf).toContain('(Bring forms)')
    expect(pdf).not.toContain('Call MomBring forms')
  })

  it('shows Age and Days-until as the table does, not blank (AUDIT-036)', async () => {
    const { gridId, rowId } = seedComputed(testDb.db)
    const dest = join(testDb.tmpDir, 'computed.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: { ...ALL, deadlines: false } })
    const pdf = text(dest)
    expect(pdf).toContain('(10 yrs)')
    expect(pdf).toContain('(5 days)')
  })

  it('prints the details the record page shows, in its order, whatever the grid hides', async () => {
    const { gridId, rowId } = seedComputed(testDb.db)
    const db = testDb.db
    const col = (name: string) => (db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId, name) as { id: number }).id
    // The grid hides the birth date and a Medicaid ID; the record page hides Shoe size and lists Medicaid ID first
    const medicaid = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_visible) VALUES (?, 'Medicaid ID', 'text', 9, 0)").run(gridId).lastInsertRowid)
    const shoe = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Shoe size', 'text', 10)").run(gridId).lastInsertRowid)
    db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, medicaid, 'MC-4471')
    db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, shoe, '9')
    db.prepare('UPDATE columns SET is_visible = 0 WHERE id = ?').run(col('Birth date'))
    const setting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
    setting.run(`client_details_hidden_${gridId}`, JSON.stringify([shoe]))
    setting.run(`client_details_order_${gridId}`, JSON.stringify([medicaid, col('Age')]))
    const dest = join(testDb.tmpDir, 'page.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: { ...ALL, deadlines: false } })
    const pdf = text(dest)
    expect(pdf).toContain('(MC-4471)')
    expect(pdf).not.toContain('Shoe size')
    // Age still works out from the birth date the grid hides
    expect(pdf).toContain('(10 yrs)')
    expect(pdf).toContain('Birth date')
    expect(pdf.indexOf('Medicaid ID')).toBeLessThan(pdf.indexOf('(10 yrs)'))
    expect(pdf.indexOf('(10 yrs)')).toBeLessThan(pdf.indexOf('Next visit'))
  })

  it('prints its body at 11 pt or larger; only the page footer is smaller (persona study R7)', async () => {
    const { gridId, rowId } = seedRecord()
    testDb.db.prepare("INSERT INTO checklist_items (row_id, title, position) VALUES (?, 'Call landlord', 0)").run(rowId)
    const drawn = await sizedText(() => exportPdfProfile({ rowId, gridId, destPath: join(testDb.tmpDir, 'size.pdf'), includeSections: ALL }))
    const body = drawn.filter(d => !/^Printed |^Page \d+ of \d+$/.test(d.text))
    expect(body.some(d => d.text.includes('Home visit went well'))).toBe(true)
    expect(body.filter(d => d.size < 11)).toEqual([])
  })

  it('prints the handoff packet, its file list and the audit trail at 11 pt or larger; only page footers are smaller', async () => {
    const { gridId, rowId } = seedRecord()
    const packet = await sizedText(() => exportHandoffPacket({ rowId, gridId }, join(testDb.tmpDir, 'packet.pdf')))
    const body = (d: Array<{ text: string; size: number }>) => d.filter(x => !/^Handoff packet: |^Printed |^Page \d+ of \d+$/.test(x.text))
    expect(packet.some(d => d.text.startsWith('Contents:'))).toBe(true)
    expect(packet.some(d => d.text === 'Audit trail')).toBe(true)
    expect(body(packet).filter(d => d.size < 11)).toEqual([])

    // The file list, with a long name that wraps
    const att = Number(testDb.db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256) VALUES (?, ?, 'application/pdf', 2048, 'ab')").run(rowId, `${'Signed release of information '.repeat(4)}.pdf`).lastInsertRowid)
    testDb.db.prepare('INSERT INTO attachment_blobs (attachment_id, data) VALUES (?, ?)').run(att, Buffer.from([1, 2]))
    const files = await sizedText(async () => drawFiles(new jsPDF({ unit: 'mm', format: 'a4' }), rowId, {}))
    expect(files.some(d => d.text.includes('not part of this PDF'))).toBe(true)
    expect(files.filter(d => d.size < 11)).toEqual([])

    const audit = await sizedText(() => exportAuditReport({ rowId }, join(testDb.tmpDir, 'audit.pdf'), 'Maria'))
    expect(audit.some(d => d.text.includes('Times are local'))).toBe(true)
    expect(body(audit).filter(d => d.size < 11)).toEqual([])
  })

  it('prints open checklist items with a drawn box, not a garbled line (AUDIT-035)', async () => {
    const { gridId, rowId } = seedRecord()
    testDb.db.prepare("INSERT INTO checklist_items (row_id, title, position) VALUES (?, 'Call landlord', 0)").run(rowId)
    const dest = join(testDb.tmpDir, 'checklist.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: ALL })
    const pdf = text(dest)
    expect(pdf).toContain('(Call landlord)')
    expect(pdf).not.toContain('C\u0000a\u0000l\u0000l')
  })

  it('prints a Polish name in the header with the Unicode font (AUDIT-009)', async () => {
    const { gridId, rowId } = seedRecord()
    testDb.db.prepare("UPDATE rows SET display_name = 'Łukasz Wójcik' WHERE id = ?").run(rowId)
    testDb.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND value = ?').run('Łukasz Wójcik', rowId, 'Maria')
    const dest = join(testDb.tmpDir, 'polish.pdf')
    await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: ALL })
    const pdf = text(dest)
    expect(pdf).toContain('/FontName /LiberationSans')
    expect(pdf).not.toMatch(/u\x00k\x00a\x00s\x00z/)
  })

  describe('the last 10 notes or all of them (C-21)', () => {
    function seedNotes(rowId: number, n: number) {
      const insert = testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type, occurred_at) VALUES (?, ?, 'note', ?)")
      // Note 1 is the oldest, a day apart, so "the last 10" is notes 3–12 plus the seeded visit's day
      for (let i = 1; i <= n; i++) insert.run(rowId, `Numbered note ${String(i).padStart(2, '0')}`, `${localDateFromToday(i - 40)} 12:00:00`)
    }
    const notesIn = (pdf: string) => (pdf.match(/Numbered note \d\d/g) ?? []).length

    it('prints the 10 most recent by default, titled "(last 10)"', async () => {
      const { gridId, rowId } = seedRecord()
      seedNotes(rowId, 12)
      const dest = join(testDb.tmpDir, 'last10.pdf')
      await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: { ...ALL, scratchPad: false } })
      const pdf = text(dest)
      expect(pdf).toContain('Recent case notes \\(last 10\\)')
      // The seeded visit is today, so it's one of the 10, leaving 9 numbered ones
      expect(notesIn(pdf)).toBe(9)
      expect(pdf).not.toContain('Numbered note 01')
    })

    it('prints every note with allNotes, titled with the count, in the workspace\'s words', async () => {
      setDbWords(testDb.db, { ...HUMAN_SERVICES_VOCAB, activity: { one: 'visit', many: 'visits', article: 'a' } })
      const { gridId, rowId } = seedRecord()
      seedNotes(rowId, 12)
      const dest = join(testDb.tmpDir, 'all.pdf')
      await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: { ...ALL, scratchPad: false, allNotes: true } })
      const pdf = text(dest)
      expect(pdf).toContain('Visits \\(all 13\\)')
      expect(notesIn(pdf)).toBe(12)
      expect(pdf).toContain('Home visit went well')
    })

    it('the custom word is in the "last 10" title too', async () => {
      setDbWords(testDb.db, { ...HUMAN_SERVICES_VOCAB, activity: { one: 'visit', many: 'visits', article: 'a' } })
      const { gridId, rowId } = seedRecord()
      const dest = join(testDb.tmpDir, 'words.pdf')
      await exportPdfProfile({ rowId, gridId, destPath: dest, includeSections: ALL })
      expect(text(dest)).toContain('Recent visits \\(last 10\\)')
    })

    it('the handoff packet still prints the last 10', async () => {
      const { gridId, rowId } = seedRecord()
      seedNotes(rowId, 12)
      const dest = join(testDb.tmpDir, 'handoff.pdf')
      await exportHandoffPacket({ rowId, gridId }, dest)
      // (The packet lists notes in its other sections too, so check the profile part's title)
      expect(text(dest)).toContain('Recent case notes \\(last 10\\)')
      expect(text(dest)).not.toContain('\\(all 13\\)')
    })
  })

  it('describes overdue, step and extended deadlines', () => {
    expect(deadlineSummary({ due: '2026-10-01', state: 'overdue', daysUntil: -3, estimated: false })).toBe('Next due Oct 1, 2026  ·  OVERDUE by 3 days')
    expect(deadlineSummary({ due: '2026-10-20', state: 'ok', daysUntil: 1, estimated: true, label: 'Step 2', extended: { from: '2026-10-10', reason: 'Client in hospital' } }))
      .toBe('Next due Oct 20, 2026 (estimated)  ·  Due tomorrow  ·  Step 2  ·  Extended from Oct 10, 2026: Client in hospital')
  })

  it('says a used-up allowance is used up, not "OVERDUE by 0 days"', () => {
    expect(deadlineSummary({ due: '2026-12-31', state: 'overdue', daysUntil: 0, estimated: false, label: 'All 12 used' })).toBe('All 12 used  ·  ends Dec 31, 2026')
  })
})

describe('handoff packet', () => {
  it('leaves scrap notes out unless asked', async () => {
    const { gridId, rowId } = seedRecord()
    const without = join(testDb.tmpDir, 'h1.pdf')
    await exportHandoffPacket({ rowId, gridId }, without)
    expect(text(without)).not.toContain('check with mom')
    expect(text(without)).toContain('Due in 10 days')
    const withPad = join(testDb.tmpDir, 'h2.pdf')
    await exportHandoffPacket({ rowId, gridId, includeScratchPad: true }, withPad)
    expect(text(withPad)).toContain('check with mom')
  })
})
