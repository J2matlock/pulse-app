/**
 * "Undo this import" in the built app: a list started blank with one record of
 * its own, a CSV import that makes new records and new columns, then "Undo
 * this import" on the summary. The imported records and the columns the import
 * made go to the Trash (restorable), and the record that was already there is
 * untouched, with its value.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/import-undo.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { launchApp, setupPassword, startSetup, startBlank, mockFileDialog, createTestCsv, cleanup, type AppContext } from './helpers'

const PASSWORD = 'ImportUndoPassword123!'
const OWN = 'Zed Keeper'

test.setTimeout(180_000)

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }
async function call<T>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}
interface Col { id: number; name: string }
interface Full { grid: { id: number }; columns: Col[]; hiddenColumns: Col[]; rows: Array<Record<string, unknown>> }

test('import a spreadsheet, then "Undo this import": its records and the columns it made go to the Trash, nothing else changes', async () => {
  ctx = await launchApp()
  const { window: page, electronApp, dataDir } = ctx
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await startBlank(page)
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })

  // One record of the list's own, typed in before the import
  await page.getByRole('button', { name: 'Add member', exact: true }).click()
  const editor = page.locator('[role="grid"] input:focus, [role="grid"] textarea:focus')
  await expect(editor).toBeVisible({ timeout: 5000 })
  await editor.fill(OWN)
  await editor.press('Enter')
  await expect(page.locator('[role="grid"]').getByText(OWN, { exact: true })).toBeVisible({ timeout: 5000 })

  const grids = await call<Array<{ id: number; name: string }>>(page, 'grid:get-all')
  const gridId = grids.find(g => g.name === 'Members')!.id
  const before = await call<Full>(page, 'grid:get-full', gridId)
  const columnsBefore = [...before.columns, ...before.hiddenColumns].map(c => c.id).sort()
  expect(before.rows).toHaveLength(1)
  const ownId = before.rows[0]!.row_id as number

  // Import the three-person CSV (First Name, Last Name, Phone, Status)
  await mockFileDialog(electronApp, [createTestCsv(dataDir)])
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: /Import from CSV or Excel/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible({ timeout: 5000 })
  await dialog.getByRole('button', { name: /browse.*file|drop.*file/i }).click()
  const importBtn = dialog.getByRole('button', { name: /^\s*import\s*$/i })
  await importBtn.waitFor({ state: 'visible', timeout: 10000 })
  await expect(importBtn).toBeEnabled({ timeout: 10000 })
  await importBtn.click()

  // The summary: the records came in, and the import made columns for Phone and Status
  const undo = dialog.getByRole('button', { name: 'Undo this import' })
  await undo.waitFor({ state: 'visible', timeout: 20000 })
  const imported = await call<Full>(page, 'grid:get-full', gridId)
  expect(imported.rows).toHaveLength(4)
  const made = [...imported.columns, ...imported.hiddenColumns].filter(c => !columnsBefore.includes(c.id))
  expect(made.map(c => c.name)).toEqual(expect.arrayContaining(['Phone', 'Status']))
  const importedIds = imported.rows.map(r => r.row_id as number).filter(id => id !== ownId)
  expect(importedIds).toHaveLength(3)

  await undo.click()
  await expect(dialog.getByText(/Undone: the 3 imported members are in the Trash/)).toBeVisible({ timeout: 10000 })
  await dialog.getByRole('button', { name: /^\s*done\s*$/i }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })

  // The list is as it was: its own record with its value, and its own columns only
  const after = await call<Full>(page, 'grid:get-full', gridId)
  expect(after.rows.map(r => r.row_id)).toEqual([ownId])
  expect([...after.columns, ...after.hiddenColumns].map(c => c.id).sort()).toEqual(columnsBefore)
  await expect(page.locator('[role="grid"]').getByText(OWN, { exact: true })).toBeVisible({ timeout: 10000 })
  await expect(page.locator('[role="grid"]').getByText('Alice')).toHaveCount(0)

  // In the Trash, restorable: the three records and the two columns
  const trashed = await call<Array<{ id: number }>>(page, 'row:get-deleted')
  expect(trashed.map(r => r.id).sort()).toEqual([...importedIds].sort())
  const trashedCols = await call<Array<{ name: string }>>(page, 'column:deleted-list', gridId)
  expect(trashedCols.map(c => c.name).sort()).toEqual(made.map(c => c.name).sort())
  await page.evaluate(() => { window.location.hash = '#/trash' })
  await expect(page.getByText('Alice').first()).toBeVisible({ timeout: 10000 })
  await expect(page.getByText('Phone').first()).toBeVisible()
})
