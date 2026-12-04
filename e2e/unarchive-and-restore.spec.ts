/**
 * Two ways a record comes back, in the built app:
 *  a. "Unarchive" on the dashboard's Recently archived takes the record off
 *     that list with an Undo toast, and Undo archives it again with the reason
 *     it had.
 *  b. A record restored from the Trash gets a number in an auto-number column
 *     that was added (and the others numbered) while it was in the Trash.
 *
 * Starts from "Start blank" (a "Members" list). Records and the column are made
 * through the app's own channels; the two actions are clicked.
 *
 * Run with `npm run test:e2e -- e2e/unarchive-and-restore.spec.ts` (needs a build).
 */
import { test, expect, type Page } from '@playwright/test'
import { launchApp, setupPassword, skipOnboarding, silenceHints, cleanup, type AppContext } from './helpers'

const PASSWORD = 'TestPassword123!'
type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

let ctx: AppContext | undefined
let page: Page
let gridId = 0
let nameColumn = 0
const ids: Record<string, number> = {}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

async function go(hash: string): Promise<void> {
  await page.evaluate(h => { window.location.hash = h }, hash)
}

async function values(columnId: number): Promise<Record<string, string>> {
  const full = await invoke<{ rows: Array<Record<string, unknown>> }>('grid:get-full', gridId)
  return Object.fromEntries(full.rows.map(r => [String(r[`col_${nameColumn}`] ?? ''), String(r[`col_${columnId}`] ?? '')]))
}

test.beforeAll(async () => {
  ctx = await launchApp()
  page = ctx.window
  await setupPassword(page, PASSWORD)
  await skipOnboarding(page)
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })
  await silenceHints(page)
  await invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  const grids = await invoke<Array<{ id: number; name: string }>>('grid:get-all')
  gridId = grids[0]!.id
  const full = await invoke<{ columns: Array<{ id: number; is_name_column: number }> }>('grid:get-full', gridId)
  nameColumn = full.columns.find(c => c.is_name_column === 1)!.id
  for (const name of ['Ada Quill', 'Ben Rook', 'Cy Marlow']) {
    const id = await invoke<number>('row:create', gridId)
    await invoke('cell:update', id, nameColumn, name)
    ids[name] = id
  }
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('a. Unarchive on the dashboard can be undone, and Undo keeps the reason', async () => {
  await invoke('row:archive', ids['Ada Quill'], 'Moved away')
  await go('#/dashboard')
  const archived = page.getByRole('region', { name: 'Recently archived' })
  await expect(archived.getByRole('button', { name: 'Ada Quill' })).toBeVisible({ timeout: 15000 })
  await expect(archived.getByText('Moved away')).toBeVisible()

  await archived.getByRole('button', { name: 'Unarchive this member' }).click()
  await expect(archived.getByRole('button', { name: 'Ada Quill' })).toHaveCount(0)
  // The toast's own Undo, not the toolbar's
  const toast = page.getByRole('status').filter({ hasText: '"Ada Quill" unarchived' })
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  // Archived again, with the reason it had
  await expect(archived.getByRole('button', { name: 'Ada Quill' })).toBeVisible({ timeout: 15000 })
  await expect(archived.getByText('Moved away')).toBeVisible()
})

test('b. a record restored from the Trash gets the number it missed', async () => {
  await invoke('row:delete', ids['Ben Rook'])
  const numberColumn = await invoke<number>('column:create', gridId, 'Number', 'auto_number')
  await invoke('column:number-existing', numberColumn)
  const before = await values(numberColumn)
  expect(before['Cy Marlow']).toMatch(/^\d+$/)
  expect(before['Ben Rook']).toBeUndefined() // in the Trash, so not in the list

  await go('#/trash')
  await page.getByRole('button', { name: 'Restore', exact: true }).first().click()
  await expect(page.getByText('Restored to Members.')).toBeVisible()

  const after = await values(numberColumn)
  expect(after['Ben Rook']).toMatch(/^\d+$/)
  expect(after['Cy Marlow']).toBe(before['Cy Marlow'])
  expect(new Set(Object.values(after).filter(Boolean)).size).toBe(Object.values(after).filter(Boolean).length)

  // And the list shows it on Ben's row. Opened from the sidebar, which reads the list again:
  // the column was made through the channel, so the open list hadn't heard of it
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Members', exact: true }).click()
  const row = page.locator('[role="grid"] [role="row"]', { hasText: 'Ben Rook' })
  await expect(row.getByText(after['Ben Rook']!, { exact: true })).toBeVisible({ timeout: 15000 })
})
