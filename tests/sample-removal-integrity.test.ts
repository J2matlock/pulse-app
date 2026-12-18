/** Removing examples must leave people's work intact, including after a restore. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'
import { seedOldSampleList } from './oldSampleList'

let t: TestDb
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_k: string, sql: string) => t.db.prepare(sql),
  upsertCell: (rowId: number, columnId: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value`).run(rowId, columnId, value),
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

import { saveForm, submitForm } from '../src/main/forms'
import { addLink, setupLink } from '../src/main/links'
import { createAppointment, updateAppointment, restoreAppointments } from '../src/main/appointments'
import { addAttachments, attachmentBytes } from '../src/main/attachments'
import { addTag, createCategory, createCustomField, getCustomValues, linkClient, saveCustomValue } from '../src/main/contacts'
import { getDraft, putDraft } from '../src/main/note-drafts'
import {
  removeSampleData, planSampleRemoval, answerSampleRow, markSampleRows, getSampleGridId,
  getSampleRowIds, reviewSampleRemoval, SampleReviewChanged,
} from '../src/main/sample-data'
import { restoreRecord, trashRecord } from '../src/main/record-trash'
import { restoreList, trashList } from '../src/main/list-trash'
import { assignAutoNumbers } from '../src/main/auto-number'
import { localDateString } from '../src/shared/dates'

beforeEach(() => { t = createTestDb() })
afterEach(() => cleanupTestDb(t))

it('protects unsent notes, files and new notes even after a practice answer', () => {
  const { rowIds, columnIds } = seedGrid(t.db, { rowCount: 4 })
  const [draft, file, note, practice] = rowIds as [number, number, number, number]
  markSampleRows(rowIds)
  for (const id of rowIds) answerSampleRow(id, 'sample')
  const preview = reviewSampleRemoval()
  expect(preview.remove).toBe(4)

  putDraft(draft, { content: 'Call about new loan', fieldValues: [], followUp: '', minutes: '', miles: '', extra: {} })
  const path = join(t.tmpDir, 'loan.txt')
  writeFileSync(path, 'Loan receipt')
  const receipt = addAttachments(file, [path]).added[0]!
  t.db.prepare("INSERT INTO case_log (row_id, content) VALUES (?, 'Returned in person')").run(note)
  t.db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, 'Practice')").run(practice, columnIds[0])

  expect(() => removeSampleData(preview.token)).toThrow(SampleReviewChanged)
  const refreshed = reviewSampleRemoval()
  expect(refreshed).toMatchObject({ keep: 3, remove: 1 })
  expect(removeSampleData(refreshed.token)).toMatchObject({ kept: 3, removed: 1 })
  expect(getSampleRowIds()).toEqual([practice])
  expect(getDraft(draft)?.content).toBe('Call about new loan')
  expect(attachmentBytes(receipt.id).toString()).toBe('Loan receipt')
})

it('keeps an edited weekly appointment and its series, and recognises an undone edit', () => {
  const { rowIds } = seedGrid(t.db, { rowCount: 1 })
  const rowId = rowIds[0]!
  const series = createAppointment({ row_id: rowId, title: 'Visit', all_day: true, start_at: localDateString() },
    { freq: 'weekly', interval: 1, count: 5 })
  markSampleRows(rowIds)
  answerSampleRow(rowId, 'sample')
  const edit = updateAppointment(series.ids[0]!, { notes: 'Record serial number at pickup' })
  expect(planSampleRemoval().keep).toEqual([rowId])
  const redo = restoreAppointments(edit.snapshot)
  expect(planSampleRemoval().remove).toEqual([rowId])
  restoreAppointments(redo)
  expect(removeSampleData().kept).toBe(1)
  expect(t.db.prepare('SELECT notes, series_id FROM appointments WHERE id = ?').get(series.ids[0]))
    .toEqual({ notes: 'Record serial number at pickup', series_id: series.snapshot.createdSeriesIds[0] })
})

it('distinguishes a same-second one-off edit from original visit details and protects edits in older setups', () => {
  const { rowIds } = seedGrid(t.db, { rowCount: 3 })
  const [edited, original, legacy] = rowIds as [number, number, number]
  const input = { title: 'Visit', all_day: true, start_at: localDateString() }
  const appointment = createAppointment({ ...input, row_id: edited })
  createAppointment({ ...input, row_id: original, notes: 'Original visit details' })
  const prior = createAppointment({ ...input, row_id: legacy })
  markSampleRows(rowIds)
  t.db.prepare("UPDATE sample_rows SET marks = json_remove(marks, '$.visits') WHERE row_id = ?").run(legacy)
  updateAppointment(appointment.ids[0]!, { location: 'Workshop' })
  updateAppointment(prior.ids[0]!, { notes: 'Collect paperwork' })
  t.db.prepare('UPDATE appointments SET updated_at = created_at').run()
  expect(planSampleRemoval()).toMatchObject({ keep: [edited, legacy], remove: [original] })
})

it('keeps a contact link and its notes for a real record in the Trash', () => {
  const { providerIds } = seedOldSampleList(t.db, 1)
  const { gridId, rowIds } = seedGrid(t.db, { rowCount: 1 })
  const link = linkClient(providerIds[0]!, rowIds[0]!, gridId, 'Call every Monday')
  trashRecord(rowIds[0]!)
  removeSampleData()
  restoreRecord(rowIds[0]!)
  expect(t.db.prepare('SELECT * FROM provider_client_links WHERE id = ?').get(link.id)).toEqual(link)
})

it('keeps tags and custom details saved independently of the old sample contact', () => {
  const { providerIds } = seedOldSampleList(t.db, 1)
  const category = createCategory('Repair', '#666666')
  const field = createCustomField(category.id, 'Weekend line', 'phone')
  t.db.prepare('UPDATE providers SET category_id = ? WHERE id = ?').run(category.id, providerIds[1])
  addTag(providerIds[0]!, 'Weekends')
  saveCustomValue(providerIds[1]!, field.id, '555-0101')
  removeSampleData()
  expect(t.db.prepare('SELECT tag FROM provider_tags WHERE provider_id = ?').pluck().get(providerIds[0])).toBe('Weekends')
  expect(getCustomValues(providerIds[1]!)).toEqual([{ custom_field_id: field.id, value: '555-0101' }])
})

it('leaves a historical sample list already in the Trash alone when clearing a different setup', () => {
  const old = seedOldSampleList(t.db, 2)
  trashList(old.gridId)
  markSampleRows(seedGrid(t.db, { rowCount: 1 }).rowIds)
  expect(removeSampleData().removed).toBe(1)
  restoreList(old.gridId)
  expect(getSampleGridId()).toBe(old.gridId)
  expect(planSampleRemoval().remove).toEqual(old.rowIds)
  expect(t.db.prepare('SELECT id FROM providers ORDER BY id').pluck().all()).toEqual(old.providerIds)
  expect(t.db.prepare('SELECT id FROM alert_rules ORDER BY id').pluck().all()).toEqual(old.ruleIds)
})

it('preserves a rule another list will need when restored', () => {
  const old = seedOldSampleList(t.db, 1)
  const real = seedGrid(t.db, { columnCount: 2, columnTypes: ['text', 'date'] })
  t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: old.ruleIds[0] }), real.columnIds[1])
  trashList(real.gridId)
  removeSampleData()
  restoreList(real.gridId)
  expect(t.db.prepare(`SELECT ar.id FROM columns c JOIN alert_rules ar ON ar.id = json_extract(c.config, '$.alert_rule_id')
    WHERE c.id = ?`).pluck().get(real.columnIds[1])).toBe(old.ruleIds[0])
})

it('does not convert a restored sample to a real record just because Pulse assigned a new number', () => {
  const { gridId, rowIds, columnIds } = seedGrid(t.db, { rowCount: 2, columnCount: 2, columnTypes: ['text', 'auto_number'] })
  assignAutoNumbers(gridId, rowIds)
  markSampleRows(rowIds)
  // A fingerprint stored by a previous version included the number.
  t.db.prepare('UPDATE sample_rows SET fingerprint = ? WHERE row_id = ?').run(`${columnIds[1]}:0001\u001d\u001d`, rowIds[0])
  expect(removeSampleData().removed).toBe(2)
  const real = Number(t.db.prepare('INSERT INTO rows (grid_id) VALUES (?)').run(gridId).lastInsertRowid)
  assignAutoNumbers(gridId, [real])
  for (const id of rowIds) restoreRecord(id)
  expect(planSampleRemoval().remove).toEqual(rowIds)
  t.db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, 'Real book')").run(rowIds[0], columnIds[0])
  expect(removeSampleData()).toMatchObject({ kept: 1, removed: 1 })
  expect(t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').pluck().get(real, columnIds[1])).toBe('0001')
})

function loans(existingLink: boolean) {
  const desk = seedGrid(t.db, { name: 'Desk log', rowCount: 1, columnCount: 3, columnTypes: ['text', 'currency', 'date'] })
  const books = seedGrid(t.db, { name: 'Books', rowCount: 1, columnCount: 3, columnTypes: ['text', 'currency', 'date'] })
  const payment = desk.rowIds[0]!, book = books.rowIds[0]!
  const amount = desk.columnIds[1]!, through = desk.columnIds[2]!
  const balance = books.columnIds[1]!, due = books.columnIds[2]!
  const { type, columnIds } = setupLink({
    from_grid_id: desk.gridId, to_grid_id: books.gridId, label_forward: 'Book', label_backward: 'Desk log', cardinality: 'many_to_many',
  }, { showOnOther: false, logChanges: false })
  const linkColumnId = columnIds[0]!
  const form = saveForm({
    grid_id: desk.gridId, name: 'Renew and pay',
    fields: [
      { kind: 'column', columnId: linkColumnId },
      { kind: 'column', columnId: amount, also: { linkColumnId, columnId: balance, how: 'subtract' } },
      { kind: 'column', columnId: through, also: { linkColumnId, columnId: due, how: 'later' } },
    ],
  })
  t.db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, '100'), (?, ?, '2026-04-01')").run(book, balance, book, due)
  if (existingLink) addLink(type.id, payment, book, { quiet: true })
  markSampleRows([payment, book])
  answerSampleRow(book, 'keep')
  answerSampleRow(payment, 'sample')
  submitForm(form.id, payment, { [linkColumnId]: [book], [amount]: '25', [through]: '2026-05-01' })
  const values = () => t.db.prepare('SELECT value FROM cells WHERE row_id = ? ORDER BY column_id').pluck().all(book)
  return { payment, values }
}

it('keeps a new link to a real book together with its payment', () => {
  const { values } = loans(false)
  expect(removeSampleData()).toMatchObject({ removed: 0, kept: 1 })
  expect(getSampleRowIds()).toEqual([])
  expect(values()).toEqual(['75', '2026-05-01'])
})

it('reverses a practice payment and renewal over an existing sample link exactly once', () => {
  const { payment, values } = loans(true)
  expect(values()).toEqual(['75', '2026-05-01'])
  expect(removeSampleData().removed).toBe(1)
  expect(values()).toEqual(['100', '2026-04-01'])
  restoreRecord(payment)
  expect(values()).toEqual(['75', '2026-05-01'])
  trashRecord(payment)
  expect(values()).toEqual(['100', '2026-04-01'])
})
