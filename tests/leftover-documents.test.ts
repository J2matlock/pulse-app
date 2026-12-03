/** Documents Pulse 1.x left on disk (security sweep M2): found and counted, removed only when asked. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const state = vi.hoisted(() => ({ dir: '' }))
vi.mock('../src/main/database', () => ({ getPortableDataDir: () => state.dir }))

import { findLeftoverDocuments, removeLeftoverDocuments, leftoverDocumentsDir } from '../src/main/leftover-documents'

beforeEach(() => { state.dir = mkdtempSync(join(tmpdir(), 'pulse-leftover-')) })
afterEach(() => rmSync(state.dir, { recursive: true, force: true }))

describe('leftover documents from Pulse 1.x', () => {
  it('is nothing when the folder is missing or empty', () => {
    expect(findLeftoverDocuments()).toBeNull()
    mkdirSync(join(leftoverDocumentsDir(), '12_Intake'), { recursive: true })
    expect(findLeftoverDocuments()).toBeNull()
  })

  it('counts every file in the record folders, and removes them only when asked', () => {
    const docs = leftoverDocumentsDir()
    mkdirSync(join(docs, '12_Intake'), { recursive: true })
    mkdirSync(join(docs, '40_Assessment'), { recursive: true })
    writeFileSync(join(docs, '12_Intake', 'scan.pdf'), 'not encrypted')
    writeFileSync(join(docs, '12_Intake', 'id.jpg'), 'not encrypted')
    writeFileSync(join(docs, '40_Assessment', 'plan.docx'), 'not encrypted')
    // Something else someone keeps in pulse-files stays
    writeFileSync(join(state.dir, 'pulse-files', 'mine.txt'), 'keep me')
    expect(findLeftoverDocuments()).toEqual({ dir: docs, count: 3, more: false })
    // Finding them changes nothing
    expect(existsSync(join(docs, '12_Intake', 'scan.pdf'))).toBe(true)
    removeLeftoverDocuments()
    expect(existsSync(docs)).toBe(false)
    expect(existsSync(join(state.dir, 'pulse-files', 'mine.txt'))).toBe(true)
    expect(findLeftoverDocuments()).toBeNull()
  })

  it('removes the old pulse-files folder too once nothing else is in it', () => {
    mkdirSync(join(leftoverDocumentsDir(), '1_A'), { recursive: true })
    writeFileSync(join(leftoverDocumentsDir(), '1_A', 'a.pdf'), 'x')
    removeLeftoverDocuments()
    expect(existsSync(join(state.dir, 'pulse-files'))).toBe(false)
  })
})
