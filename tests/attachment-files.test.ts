/** Opening and saving attachments (W09 commit 2): temp copies, wipe, exact bytes, picture previews. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync, chmodSync, statSync, symlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createHash } from 'crypto'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
const { closeHooks, openPath, sys, warn } = vi.hoisted(() => ({
  closeHooks: [] as Array<() => void>,
  openPath: vi.fn(async (_p?: string) => ''),
  // The computer's temp folder, and whether this is a packaged Pulse
  sys: { temp: '', packaged: false },
  warn: vi.fn(),
}))
vi.mock('electron', () => ({
  shell: { openPath: (p: string) => openPath(p) },
  app: { getPath: (name: string) => { if (name !== 'temp') throw new Error(name); return sys.temp }, get isPackaged() { return sys.packaged } },
}))
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), registerCloseHook: (fn: () => void) => closeHooks.push(fn) }))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn, error: () => {}, debug: () => {} } }))

import { addAttachments } from '../src/main/attachments'
import { writeOpenedCopy, wipeOpenedFiles, openedFilesDir, dataFolderOpenedFilesDir, eraseOpenedFiles, openedFilesLeftBehind, saveAttachmentCopy, previewAttachment, openAttachment, suggestedCopyName } from '../src/main/attachment-files'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9])
const PDF = Buffer.from('%PDF-1.7\nsecret contents')
let dir: string
let rowId: number
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

beforeEach(() => {
  t = createTestDb()
  dir = mkdtempSync(join(tmpdir(), 'pulse-files-'))
  process.env.PULSE_DATA_DIR = join(dir, 'data')
  sys.temp = join(dir, 'temp')
  mkdirSync(sys.temp)
  sys.packaged = false
  warn.mockClear()
  rowId = seedGrid(t.db, { rowCount: 1, columnCount: 1 }).rowIds[0]!
})
afterEach(() => {
  cleanupTestDb(t)
  try { chmodSync(sys.temp, 0o700) } catch { /* removed */ }
  rmSync(dir, { recursive: true, force: true })
  delete process.env.PULSE_DATA_DIR
  delete process.env.PULSE_TMP_OPEN_DIR
})

const add = (name: string, data: Buffer) => { const p = join(dir, name); writeFileSync(p, data); return addAttachments(rowId, [p]).added[0]! }

describe('opening files', () => {
  it('writes a randomly named copy with the right ending, and the wipe removes it', async () => {
    const a = add('court order.pdf', PDF)
    const path = writeOpenedCopy(a.id)
    expect(path.startsWith(openedFilesDir())).toBe(true)
    expect(path).toMatch(/[0-9a-f]{24}\.pdf$/)
    expect(path).not.toMatch(/court/)
    expect(readFileSync(path).equals(PDF)).toBe(true)
    await openAttachment(a.id)
    expect(openPath).toHaveBeenCalledWith(expect.stringMatching(/\.pdf$/))
    expect(readdirSync(openedFilesDir())).toHaveLength(2)
    // Locking (closing the database) wipes them
    closeHooks.forEach(fn => fn())
    expect(readdirSync(openedFilesDir())).toEqual([])
    expect(wipeOpenedFiles()).toBe(0)
  })

  it('go to a folder of their own in the computer\'s temp folder, never the data folder', () => {
    const a = add('x.pdf', PDF)
    const path = writeOpenedCopy(a.id)
    expect(openedFilesDir()).toMatch(new RegExp(`^${sys.temp}/pulse-open-[0-9a-f]{16}$`))
    expect(path.startsWith(openedFilesDir())).toBe(true)
    expect(existsSync(dataFolderOpenedFilesDir())).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it('two data folders (two copies of Pulse) get two folders, so neither wipes the other\'s', () => {
    const here = openedFilesDir()
    const copy = writeOpenedCopy(add('x.pdf', PDF).id)
    process.env.PULSE_DATA_DIR = join(dir, 'other data')
    expect(openedFilesDir()).not.toBe(here)
    wipeOpenedFiles()
    expect(existsSync(copy)).toBe(true)
    process.env.PULSE_DATA_DIR = join(dir, 'data')
    expect(openedFilesDir()).toBe(here)
  })

  it('a test or development run may name the folder; a packaged Pulse ignores that', () => {
    const own = join(dir, 'own')
    process.env.PULSE_TMP_OPEN_DIR = own
    expect(openedFilesDir()).toBe(own)
    expect(writeOpenedCopy(add('x.pdf', PDF).id).startsWith(own)).toBe(true)
    sys.packaged = true
    expect(openedFilesDir().startsWith(join(sys.temp, 'pulse-open-'))).toBe(true)
  })

  it.runIf(process.platform !== 'win32')('the folder is owner-only (0700) and each copy 0600', () => {
    const path = writeOpenedCopy(add('x.pdf', PDF).id)
    expect(statSync(openedFilesDir()).mode & 0o777).toBe(0o700)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('a lock, quit or start also removes the data folder\'s tmp-open an earlier build left, folder and all', () => {
    const old = dataFolderOpenedFilesDir()
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, '0123456789abcdef01234567.pdf'), PDF)
    const copy = writeOpenedCopy(add('x.pdf', PDF).id)
    expect(wipeOpenedFiles()).toBe(2)
    expect(existsSync(old)).toBe(false)
    expect(existsSync(copy)).toBe(false)
    // The new folder stays for the next copy
    expect(existsSync(openedFilesDir())).toBe(true)
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('when the temp folder can\'t be written, the copy goes to the data folder and it still opens', async () => {
    chmodSync(sys.temp, 0o500)
    const a = add('x.pdf', PDF)
    await openAttachment(a.id)
    const opened = openPath.mock.calls.at(-1)![0]!
    expect(opened.startsWith(dataFolderOpenedFilesDir())).toBe(true)
    expect(readFileSync(opened).equals(PDF)).toBe(true)
    expect(warn).toHaveBeenCalledWith('attachments', expect.stringMatching(/data folder/), expect.anything())
    // The usual wipe clears it
    wipeOpenedFiles()
    expect(existsSync(dataFolderOpenedFilesDir())).toBe(false)
  })

  it.runIf(process.platform !== 'win32')('a link put where the folder should be is never written through or wiped through', () => {
    // Someone else's folder, linked in under the name Pulse would use (a shared /tmp)
    const elsewhere = join(dir, 'elsewhere')
    mkdirSync(elsewhere)
    writeFileSync(join(elsewhere, 'keep.txt'), 'theirs')
    symlinkSync(elsewhere, openedFilesDir())
    const path = writeOpenedCopy(add('x.pdf', PDF).id)
    expect(path.startsWith(dataFolderOpenedFilesDir())).toBe(true)
    expect(readdirSync(elsewhere)).toEqual(['keep.txt'])
    wipeOpenedFiles()
    expect(readdirSync(elsewhere)).toEqual(['keep.txt'])
  })

  it('"Erase everything" removes both places and says when one is still there', () => {
    writeOpenedCopy(add('x.pdf', PDF).id)
    mkdirSync(dataFolderOpenedFilesDir(), { recursive: true })
    expect(openedFilesLeftBehind()).toEqual([openedFilesDir(), dataFolderOpenedFilesDir()])
    expect(eraseOpenedFiles()).toEqual([])
    expect(existsSync(openedFilesDir())).toBe(false)
  })

  it('says when nothing can open it', async () => {
    const a = add('x.pdf', PDF)
    openPath.mockResolvedValueOnce('No application')
    await expect(openAttachment(a.id)).rejects.toThrow(/Save a copy instead/)
  })
})

describe('saving a copy and previews', () => {
  it('saves the exact bytes', async () => {
    const a = add('x.pdf', PDF)
    const dest = join(dir, 'saved.pdf')
    await saveAttachmentCopy(a.id, dest)
    expect(sha(readFileSync(dest))).toBe(sha(PDF))
  })

  it('previews pictures only', () => {
    expect(previewAttachment(add('p.png', PNG).id)).toEqual({ dataUrl: `data:image/png;base64,${PNG.toString('base64')}` })
    expect(previewAttachment(add('x.pdf', PDF).id)).toBeNull()
    expect(existsSync(openedFilesDir())).toBe(false)
  })
})

describe('the name "Save a copy" suggests', () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  it('ends as the bytes really are, even after a rename to another kept ending', () => {
    expect(suggestedCopyName('Intake form.docx', DOCX)).toBe('Intake form.docx')
    // A Word file renamed "report.pdf" would open in a PDF reader and fail
    expect(suggestedCopyName('report.pdf', DOCX)).toBe('report.docx')
    expect(suggestedCopyName('photo.png', 'image/jpeg')).toBe('photo.jpg')
    // Either ending a kind is known by is fine
    expect(suggestedCopyName('photo.JPEG', 'image/jpeg')).toBe('photo.JPEG')
    expect(suggestedCopyName('scan.heif', 'image/heic')).toBe('scan.heif')
    // An ending that isn't a kept kind stays in the name, with the real one after it (D-021)
    expect(suggestedCopyName('run.bat', 'text/plain')).toBe('run.bat.txt')
    expect(suggestedCopyName('Intake scan', 'application/pdf')).toBe('Intake scan.pdf')
  })
})
