/**
 * Files on a record, in the built app: a list made with "Start blank" and
 * Files switched on. A text file with a made-up marker is added from the
 * record's page; the list's Files column counts it; it is renamed, opened (the
 * copy goes to a private folder in the computer's own temp folder, not the
 * data folder: a random name, owner-only, the same bytes; a lock removes it
 * even while a viewer still holds it),
 * saved as a copy (the same bytes), removed and brought back by the toast's
 * Undo (same id, same bytes), sent to the Trash with its record and restored,
 * kept across a lock and a quit. The marker and the file's names are never in
 * plain text anywhere in the data folder, open or closed. A second test kills
 * Pulse while a file is open and checks the copy, and an old <data>/tmp-open an
 * earlier build left, are gone before the next sign-in.
 *
 * Run after `npm run build`:
 *   env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/files-on-a-record.spec.ts --workers=1
 */
import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, rmSync, openSync, readSync, closeSync } from 'fs'
import { tmpdir } from 'os'
import { join, basename, dirname } from 'path'
import { launchApp, setupPassword, startSetup, startBlank, unlockApp, mockFileDialog, mockSaveDialog, cleanup, type AppContext } from './helpers'

const PASSWORD = 'FilesOnARecord123!'
const MARKER = `PULSE-FILE-MARKER-${Date.now()}-${Math.random().toString(36).slice(2)}`
const FILE_NAME = 'home-visit-summary-zq.txt'
const NEW_NAME = 'Visit summary zq'
const CONTENT = Buffer.from(`Home visit\n${MARKER}\n`.repeat(50))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

type Api = { api: { invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data?: unknown; error?: string }> } }
async function invoke<T>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(([c, a]) => (globalThis as unknown as Api).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

type FileRow = { id: number; file_name: string; sha256: string; size_bytes: number }

/** Every file under the data folder (Chromium's own folders too) holding one of the needles, in UTF-8 or UTF-16 */
function plaintextIn(dir: string, needles: string[], skip: (path: string) => boolean = () => false): string[] {
  const found: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (skip(p)) continue
      if (e.isDirectory()) { walk(p); continue }
      if (!e.isFile()) continue
      let bytes: Buffer
      try { bytes = readFileSync(p) } catch { continue }
      for (const n of needles) {
        if (bytes.includes(Buffer.from(n, 'utf8')) || bytes.includes(Buffer.from(n, 'utf16le'))) found.push(`${p.slice(dir.length)}: ${n}`)
      }
    }
  }
  walk(dir)
  return found
}

/** Make "Open" record where the copy went instead of starting a viewer */
async function stubOpen(ctx: AppContext): Promise<void> {
  await ctx.electronApp.evaluate(({ shell }) => {
    const g = globalThis as unknown as { openedPaths: string[] }
    g.openedPaths = []
    shell.openPath = async (p: string) => { g.openedPaths.push(p); return '' }
  })
}
const openedPaths = (ctx: AppContext) => ctx.electronApp.evaluate(() => (globalThis as unknown as { openedPaths: string[] }).openedPaths)

/** Password, Start blank (a "Members" list), Files switched on, a Files column, one record; returns its id */
async function toRecordWithFilesOn(ctx: AppContext): Promise<{ rowId: number; gridId: number }> {
  const page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await startBlank(page)
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })

  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  const files = page.getByRole('checkbox', { name: /^Files/ })
  await expect(files).toBeVisible({ timeout: 10000 })
  await files.check()
  await expect(files).toBeChecked()

  const grids = await invoke<Array<{ id: number; name: string }>>(page, 'grid:get-all')
  const gridId = grids.find(g => g.name === 'Members')!.id

  // A "Files (how many)" column, added the way a person does
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })
  await page.getByRole('button', { name: 'Add column', exact: true }).first().click()
  await page.locator('#new-col-name').fill('Files')
  await page.locator('#new-col-type').selectOption('file_count')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: /^Files/ })).toBeVisible({ timeout: 10000 })
  await page.getByRole('button', { name: 'Add member', exact: true }).click()
  const editor = page.locator('[role="grid"] input:focus, [role="grid"] textarea:focus')
  await expect(editor).toBeVisible({ timeout: 5000 })
  await editor.fill('Ada Zq')
  await editor.press('Enter')
  await expect(page.locator('[role="grid"]').getByText('Ada Zq', { exact: true })).toBeVisible({ timeout: 5000 })
  const { rows } = await invoke<{ rows: Array<Record<string, unknown> & { row_id: number }> }>(page, 'grid:get', gridId)
  return { rowId: rows.find(r => Object.values(r).includes('Ada Zq'))!.row_id, gridId }
}

async function openFilesOnPage(page: Page, rowId: number): Promise<void> {
  // From the list, by the record's own button, like a person would
  if (!page.url().includes('#/grid')) await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })
  await page.getByRole('button', { name: "Open member's page" }).first().click()
  await expect(page).toHaveURL(new RegExp(`/profile/${rowId}`), { timeout: 10000 })
  const section = page.getByRole('button', { name: /^Files/ }).first()
  await expect(section).toBeVisible({ timeout: 15000 })
  const inside = page.getByText(/They're stored encrypted inside Pulse/).first()
  // Closed when the record has no files yet; the page may still be settling its sections
  await expect(async () => {
    if (!await inside.isVisible()) await section.click()
    await expect(inside).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15000 })
}

/**
 * Drop real files on the Files section. Files picked through a file input are
 * backed by the files on disk, as dragged ones are, so the preload can tell
 * main their paths.
 */
async function dropFiles(page: Page, paths: string[]): Promise<void> {
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'; input.multiple = true; input.id = 'e2e-drop-source'; input.style.display = 'none'
    document.body.appendChild(input)
  })
  await page.setInputFiles('#e2e-drop-source', paths)
  await page.evaluate(() => {
    const input = document.getElementById('e2e-drop-source') as HTMLInputElement
    const dt = new DataTransfer()
    for (const f of Array.from(input.files ?? [])) dt.items.add(f)
    const zone = Array.from(document.querySelectorAll('p, div')).find(e => /Drop files here/.test(e.textContent ?? '') && e.closest('[class*="space-y-2"]'))!.closest('[class*="space-y-2"]')!
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    input.remove()
  })
}

let ctx: AppContext | undefined
let scratch: string
/** The opened-copies folder a test used in the computer's real temp folder, removed afterwards */
let realTempFolder: string | undefined
test.beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'pulse-files-e2e-')) })
test.afterEach(async () => {
  if (ctx) await cleanup(ctx)
  ctx = undefined
  rmSync(scratch, { recursive: true, force: true })
  if (realTempFolder) rmSync(realTempFolder, { recursive: true, force: true })
  realTempFolder = undefined
})

/** No override: Pulse's own choice, `<temp>/pulse-open-<hash of this test's data folder>` (its own folder, so a real Pulse's copies are never touched) */
const SYSTEM_TEMP = { PULSE_TMP_OPEN_DIR: '' }

test('a file on a record: add, count, rename, open, save a copy, Undo, Trash, lock, relaunch; never readable on disk', async () => {
  test.setTimeout(240_000)
  ctx = await launchApp({ env: SYSTEM_TEMP })
  const page = ctx.window
  const { rowId, gridId } = await toRecordWithFilesOn(ctx)
  const systemTemp = await ctx.electronApp.evaluate(({ app }) => app.getPath('temp'))
  const source = join(scratch, FILE_NAME)
  writeFileSync(source, CONTENT)

  // Add it from the record's page
  await openFilesOnPage(page, rowId)
  await mockFileDialog(ctx.electronApp, [source])
  await page.getByRole('button', { name: 'Add files…' }).first().click()
  await expect(page.getByText('Added 1 file')).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('button', { name: `Open ${FILE_NAME}` })).toBeVisible()
  const [added] = await invoke<FileRow[]>(page, 'attachments:list', rowId)
  expect(added!.sha256).toBe(sha(CONTENT))
  expect(added!.size_bytes).toBe(CONTENT.length)

  // The list's Files column counts it
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await expect(page.locator('[role="grid"]').getByText('1 file', { exact: true })).toBeVisible({ timeout: 10000 })

  // Rename: the ending stays
  await openFilesOnPage(page, rowId)
  await page.getByRole('button', { name: `Rename or describe ${FILE_NAME}` }).click()
  const nameBox = page.getByLabel('File name')
  await expect(nameBox).toBeFocused()
  await nameBox.fill(NEW_NAME)
  await nameBox.press('Enter')
  const shown = `${NEW_NAME}.txt`
  await expect(page.getByRole('button', { name: `Open ${shown}` })).toBeVisible({ timeout: 5000 })
  await expect(page.getByRole('button', { name: `Rename or describe ${shown}` })).toBeFocused()

  // Open: a copy with a random name in Pulse's own folder in the computer's temp folder
  // (tmpfs on many Linux systems, often another filesystem than the data folder), owner-only, the same bytes
  await stubOpen(ctx)
  await page.getByRole('button', { name: `Open ${shown}` }).click()
  await expect(page.getByText(/Opened a copy outside Pulse/)).toBeVisible({ timeout: 5000 })
  const [opened] = await openedPaths(ctx)
  const openedFolder = dirname(opened!)
  realTempFolder = openedFolder
  expect(dirname(openedFolder)).toBe(systemTemp)
  expect(basename(openedFolder)).toMatch(/^pulse-open-[0-9a-f]{16}$/)
  expect(existsSync(join(ctx.dataDir, 'tmp-open'))).toBe(false)
  expect(basename(opened!)).toMatch(/^[0-9a-f]{24}\.txt$/)
  expect(readFileSync(opened!).equals(CONTENT)).toBe(true)
  if (process.platform !== 'win32') {
    expect(statSync(opened!).mode & 0o777).toBe(0o600)
    expect(statSync(openedFolder).mode & 0o777).toBe(0o700)
  }

  // Save a copy: where the person chose, the same bytes, and nothing else written there
  const copyPath = join(scratch, 'saved', 'copy.txt')
  rmSync(join(scratch, 'saved'), { recursive: true, force: true })
  await import('fs').then(fs => fs.mkdirSync(join(scratch, 'saved')))
  await mockSaveDialog(ctx.electronApp, copyPath)
  await page.getByRole('button', { name: `Save a copy of ${shown}` }).click()
  await expect(page.getByText(/Saved a copy/)).toBeVisible({ timeout: 5000 })
  expect(readFileSync(copyPath).equals(CONTENT)).toBe(true)
  expect(readdirSync(join(scratch, 'saved'))).toEqual(['copy.txt'])

  // Remove, then the toast's Undo: the same file comes back (same id, same bytes)
  // Toasts sit bottom right, over this file's buttons in the usual window, and stay while the
  // pointer is on them: move off and let them go, as a person would
  await page.mouse.move(5, 5)
  await expect(page.getByText(/Saved a copy|Opened a copy outside Pulse/)).toHaveCount(0, { timeout: 20000 })
  await page.getByRole('button', { name: `Remove ${shown}` }).click()
  await expect(page.getByRole('button', { name: `Open ${shown}` })).toHaveCount(0, { timeout: 5000 })
  expect(await invoke<FileRow[]>(page, 'attachments:list', rowId)).toEqual([])
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('button', { name: `Open ${shown}` })).toBeVisible({ timeout: 5000 })
  const [back] = await invoke<FileRow[]>(page, 'attachments:list', rowId)
  expect(back!.id).toBe(added!.id)
  expect(back!.sha256).toBe(sha(CONTENT))

  // With Pulse open, the database and its write-ahead log hold nothing readable
  const needles = [MARKER, 'home-visit-summary-zq', 'Visit summary zq']
  expect(plaintextIn(ctx.dataDir, needles)).toEqual([])

  // The record to the Trash and back: its file comes with it
  await invoke(page, 'row:delete', rowId)
  await page.evaluate(() => { window.location.hash = '#/trash' })
  const trashed = page.getByRole('button', { name: /^Restore/ }).first()
  await expect(trashed).toBeVisible({ timeout: 10000 })
  await trashed.click()
  await expect(page.getByText(/Restored to Members/)).toBeVisible({ timeout: 5000 })
  expect((await invoke<FileRow[]>(page, 'attachments:list', rowId)).map(f => f.id)).toEqual([added!.id])
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await expect(page.locator('[role="grid"]').getByText('1 file', { exact: true })).toBeVisible({ timeout: 10000 })

  // Lock while a viewer still has the copy open: the copy is removed (on Linux and macOS the
  // viewer keeps what it already opened; on Windows the delete waits for the next lock, quit or start)
  const viewer = openSync(opened!, 'r')
  // "Lock", or "Lock app (Ctrl+L)" when the sidebar is narrow
  await page.getByRole('button', { name: /^Lock( app \(Ctrl\+L\))?$/ }).click()
  await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: 10000 })
  if (process.platform !== 'win32') {
    expect(existsSync(opened!)).toBe(false)
    const held = Buffer.alloc(CONTENT.length)
    expect(readSync(viewer, held, 0, held.length, 0)).toBe(CONTENT.length)
    expect(held.equals(CONTENT)).toBe(true)
  }
  closeSync(viewer)
  expect(readdirSync(openedFolder)).toEqual(process.platform === 'win32' ? [basename(opened!)] : [])
  await unlockApp(page, PASSWORD)
  expect((await invoke<FileRow[]>(page, 'attachments:list', rowId)).map(f => f.id)).toEqual([added!.id])

  // Quit and relaunch on the same data folder
  const dataDir = ctx.dataDir
  await ctx.electronApp.close()
  // Closed: nothing readable anywhere in the data folder, and no opened copies left
  expect(plaintextIn(dataDir, needles)).toEqual([])
  expect(existsSync(join(dataDir, 'tmp-open'))).toBe(false)
  expect(readdirSync(openedFolder)).toEqual([])

  ctx = await launchApp({ dataDir, env: SYSTEM_TEMP })
  const again = ctx.window
  await unlockApp(again, PASSWORD)
  const [kept] = await invoke<FileRow[]>(again, 'attachments:list', rowId)
  expect(kept).toMatchObject({ id: added!.id, file_name: shown, sha256: sha(CONTENT) })
  // Byte-identical, read back through "Save a copy"
  const second = join(scratch, 'after-relaunch.txt')
  await mockSaveDialog(ctx.electronApp, second)
  await openFilesOnPage(again, rowId)
  await again.getByRole('button', { name: `Save a copy of ${shown}` }).click()
  await expect(again.getByText(/Saved a copy/)).toBeVisible({ timeout: 5000 })
  expect(readFileSync(second).equals(CONTENT)).toBe(true)
  void gridId
})

test('a copy opened when Pulse is killed, and an earlier build\'s <data>/tmp-open, are removed at the next start, before anyone signs in', async () => {
  test.setTimeout(180_000)
  // The opened-copies folder named for the test, outside the data folder
  const openedCopies = join(scratch, 'temp', 'pulse-open-test')
  ctx = await launchApp({ env: { PULSE_TMP_OPEN_DIR: openedCopies } })
  const page = ctx.window
  const { rowId } = await toRecordWithFilesOn(ctx)
  const source = join(scratch, FILE_NAME)
  writeFileSync(source, CONTENT)
  await openFilesOnPage(page, rowId)
  await mockFileDialog(ctx.electronApp, [source])
  await page.getByRole('button', { name: 'Add files…' }).first().click()
  await expect(page.getByRole('button', { name: `Open ${FILE_NAME}` })).toBeVisible({ timeout: 10000 })
  // Dropped from the computer (real files, through the same path a drag from the desktop takes):
  // a program among them refuses the whole drop in plain words, then the PDF alone is added
  const pdf = join(scratch, 'Court_order scan.pdf')
  writeFileSync(pdf, Buffer.from('%PDF-1.7\nmade up\n%%EOF\n'))
  const exe = join(scratch, 'invoice.pdf.exe')
  writeFileSync(exe, Buffer.from('MZ\x90\x00not really a program'))
  await dropFiles(page, [pdf, exe])
  await expect(page.getByText('"invoice.pdf.exe" isn\'t a kind of file Pulse keeps.', { exact: false })).toBeVisible({ timeout: 5000 })
  await expect(page.getByRole('button', { name: 'Open Court_order scan.pdf' })).toHaveCount(0)
  await dropFiles(page, [pdf])
  await expect(page.getByRole('button', { name: 'Open Court_order scan.pdf' })).toBeVisible({ timeout: 5000 })

  await stubOpen(ctx)
  // By keyboard: the refusal's message may still sit over the list
  await page.getByRole('button', { name: `Open ${FILE_NAME}` }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await openedPaths(ctx!)).length).toBe(1)
  const [opened] = await openedPaths(ctx)
  expect(dirname(opened!)).toBe(openedCopies)
  expect(readFileSync(opened!).equals(CONTENT)).toBe(true)

  // No lock, no quit: the process is killed
  const dataDir = ctx.dataDir
  ctx.electronApp.process().kill('SIGKILL')
  await new Promise(r => setTimeout(r, 1500))
  expect(existsSync(opened!)).toBe(true)
  // A copy an earlier build left in the data folder
  const legacy = join(dataDir, 'tmp-open')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, '0123456789abcdef01234567.txt'), CONTENT)

  ctx = await launchApp({ dataDir, env: { PULSE_TMP_OPEN_DIR: openedCopies } })
  await expect(ctx.window.locator('input[type="password"]')).toBeVisible({ timeout: 15000 })
  expect(existsSync(opened!)).toBe(false)
  expect(readdirSync(openedCopies)).toEqual([])
  expect(existsSync(legacy)).toBe(false)
  // And the database itself came through the kill with the file in it
  await unlockApp(ctx.window, PASSWORD)
  expect((await invoke<FileRow[]>(ctx.window, 'attachments:list', rowId)).map(f => f.file_name).sort()).toEqual(['Court_order scan.pdf', FILE_NAME])
})
