/**
 * Batch letters with a table of linked records (`{{table: … }}`) on the
 * 5,000-record perf workspace: 200 letters for the linked list, each listing
 * its members with a running count. The loader reads each table's data for the
 * whole batch in a fixed number of queries, so the time is the PDF's, not one
 * query per letter. Run with `npm run perf`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from '../helpers'
import { seedWorkspace, type SeedResult } from '../seedWorkspace'

let t: TestDb
vi.mock('../../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))
vi.mock('../../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { buildBatchPdf } from '../../src/main/export-documents'

let seed: SeedResult

beforeAll(() => {
  t = createTestDb()
  seed = seedWorkspace(t.db, { records: 5000, customColumns: 40 })
})
afterAll(() => cleanupTestDb(t))

describe('batch letters with a table', () => {
  it('200 letters', () => {
    const content = 'Dear {{name}},\n\n{{table: Members | show Name, Last review, Field 2 (number) | sort Last review oldest first | total Field 2 (number) | if none Nobody is linked.}}\n\nThank you.'
    const id = Number(t.db.prepare("INSERT INTO letter_templates (name, content) VALUES ('Members', ?)").run(content).lastInsertRowid)
    const rowIds = seed.linkedRowIds.slice(0, 200)
    const start = performance.now()
    const made = buildBatchPdf(id, { gridId: seed.linkedGridId, rowIds }, 'letter')
    const ms = performance.now() - start
    const bytes = made.pdf.output('arraybuffer').byteLength
    process.stdout.write(`\n[perf] 200 letters with a table: ${ms.toFixed(0)} ms, ${made.pdf.getNumberOfPages()} pages, ${(bytes / 1024).toFixed(0)} KB, unknown ${JSON.stringify(made.unknown)}\n`)
    expect(made.count).toBe(200)
    expect(made.unknown).toEqual([])
  })
})
