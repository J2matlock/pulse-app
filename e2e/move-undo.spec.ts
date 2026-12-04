/**
 * Move a record to another list and Undo, in the built app, with the made-up
 * library template (tests/fixtures/templates/library.pulse). "The Lighthouse
 * Keeper" has a Borrower (a member), a Desk log entry pointing at it and a
 * priority level. Moved to Members, those links and the priority can't come
 * along (the dialog says which links go); the toast's Undo brings the book
 * back to Books with the same links and the same priority.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/move-undo.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, TEMPLATE_FIXTURES, type AppContext } from './helpers'

const PASSWORD = 'MoveUndoPassword123!'
const BOOK = 'The Lighthouse Keeper'

test.setTimeout(180_000)

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }
async function call<T>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

interface Full { columns: Array<{ id: number; is_name_column: number }>; rows: Array<Record<string, unknown>> }
interface RowLinks { label: string; records: Array<{ row_id: number }> }

/** The record's links as "label: ids", so before and after compare whole */
async function linksOf(page: Page, rowId: number): Promise<string[]> {
  const all = await call<RowLinks[]>(page, 'links:get', rowId)
  return all.filter(l => l.records.length).map(l => `${l.label}: ${l.records.map(r => r.row_id).sort().join(',')}`).sort()
}

async function rowsOf(page: Page, gridId: number): Promise<Array<{ id: number; name: string; level: unknown }>> {
  const full = await call<Full>(page, 'grid:get-full', gridId)
  const nameCol = full.columns.find(c => c.is_name_column === 1)
  return full.rows.map(r => ({ id: r.row_id as number, name: String(nameCol ? r[`col_${nameCol.id}`] ?? '' : ''), level: r.acuity_level_id ?? null }))
}

test('move a record to another list, then Undo: it is back with its links and its priority', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, TEMPLATE_FIXTURES.library)
  await call(page, 'settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  const grids = await call<Array<{ id: number; name: string }>>(page, 'grid:get-all')
  const books = grids.find(g => g.name === 'Books')!.id
  const members = grids.find(g => g.name === 'Members')!.id
  const book = (await rowsOf(page, books)).find(r => r.name === BOOK)!

  // A priority on the book (priorities belong to a list, so a move can't keep it)
  await call(page, 'workspace:update', { features: { priority: true } })
  await call(page, 'acuity:toggle', books, true)
  const level = await call<{ id: number }>(page, 'acuity:create-level', books, { name: 'Rush', abbreviation: 'R', points: 3, color: '#dc2626' })
  await call(page, 'acuity:set-row-level', book.id, level.id)

  const linksBefore = await linksOf(page, book.id)
  expect(linksBefore.length).toBe(2) // its Borrower and the Desk log entry about it
  expect((await rowsOf(page, books)).find(r => r.id === book.id)!.level).toBe(level.id)

  // Open Books and move the book from its row menu
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Books', exact: true }).first().click()
  await page.waitForSelector('[role="grid"]', { timeout: 15000 })
  await page.locator(`[role="grid"] [data-row-id="${book.id}"]`).first().click({ button: 'right' })
  await page.getByRole('button', { name: /^Move \/ Copy to another / }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('#move-dest-grid').selectOption(String(members))
  await expect(dialog.getByText(/These links don't apply in Members and will be removed/)).toBeVisible({ timeout: 10000 })
  await dialog.getByRole('button', { name: /^Move / }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })

  await expect.poll(async () => (await rowsOf(page, members)).some(r => r.id === book.id)).toBe(true)
  expect((await rowsOf(page, books)).some(r => r.id === book.id)).toBe(false)
  expect(await linksOf(page, book.id)).toEqual([])

  // The toast's Undo: back in Books, with its links and its priority
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await rowsOf(page, books)).some(r => r.id === book.id)).toBe(true)
  expect((await rowsOf(page, members)).some(r => r.id === book.id)).toBe(false)
  expect(await linksOf(page, book.id)).toEqual(linksBefore)
  expect((await rowsOf(page, books)).find(r => r.id === book.id)!.level).toBe(level.id)
  await expect(page.locator(`[role="grid"] [data-row-id="${book.id}"]`).first()).toBeVisible({ timeout: 10000 })
})
