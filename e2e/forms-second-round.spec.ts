/**
 * Forms, second round, in the built app, with the made-up Bike share template
 * (tests/fixtures/templates/forms-second-round.pulse):
 *   a. the builder shows each setting in plain words (move only when, one
 *      answer to two places, start from a linked record, fixed answer,
 *      empty columns on a linked record);
 *   b. "Return a bike" from a bike's page: the rate starts from the bike's
 *      calculated rate, the fixed answer isn't asked, saving moves the bike
 *      when damaged, copies the reading and empties its rider and date;
 *      undo puts it all back;
 *   c. "Check done" on a bike already saved moves that bike the first time
 *      (only when Passed is ticked) and adds the deposit to its own total.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/forms-second-round.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, type AppContext } from './helpers'

const PASSWORD = 'FormsPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'forms-second-round.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'forms-second-round')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}
async function go(hash: string): Promise<void> {
  await page.evaluate(h => { window.location.hash = h }, hash)
  await page.waitForTimeout(700)
}
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}
/** A record by its name: its id and { column name: shown value } (links as their names) */
async function record(listName: string, name: string): Promise<{ id: number; cells: Record<string, string> }> {
  const grids = await invoke<Array<{ id: number; name: string }>>('grid:get-all')
  const g = grids.find(x => x.name === listName)!
  const full = await invoke<{ columns: Array<{ id: number; name: string; is_name_column: number }>; rows: Array<Record<string, unknown>> }>('grid:get-full', g.id)
  const nameCol = full.columns.find(c => c.is_name_column)!
  const r = full.rows.find(x => String(x[`col_${nameCol.id}`]) === name)!
  return { id: r.row_id as number, cells: Object.fromEntries(full.columns.map(c => [c.name, String(r[`col_${c.id}`] ?? '')])) }
}
const hasRider = (cells: Record<string, string>) => cells.Rider.includes('Ann')

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  await page.evaluate(async () => {
    await (window as unknown as { api: Api }).api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('a. the builder says what each setting does', async () => {
  await go('#/grid')
  await page.getByRole('button', { name: 'List options' }).nth(2).click()
  await page.getByRole('menuitem', { name: /^Forms/ }).click()
  const forms = page.getByRole('dialog', { name: /Forms for Trips/ })
  await forms.getByRole('button', { name: 'Edit' }).first().click()
  const builder = page.getByRole('dialog', { name: /Edit form: Return a bike/ })
  await expect(builder).toBeVisible()
  await expect(builder.getByTestId('form-move-sentence')).toContainText('to Needs a check, only when Condition is Damaged')
  await expect(builder.getByTestId('form-clear-sentence')).toContainText(/Also empties (Rider and Checked out on|Checked out on and Rider) on the linked/)
  await expect(builder.getByTestId('form-start-sentence')).toContainText('Starts from Rate with tax on the linked')
  await expect(builder.getByTestId('form-choice-sentence').first()).toHaveText("Always saved as Rental; the question isn't shown.")
  await expect(builder.getByTestId('form-also-sentence')).toHaveCount(2)
  await expect(builder.getByTestId('form-also-sentence').nth(1)).toContainText('Also copies this to Odometer at last check on the')
  await expect(builder.getByTestId('form-also-sentence').nth(1)).toContainText('only when Condition is Good')
  await snap('a-builder')
  await builder.getByRole('button', { name: 'Cancel' }).click()
  await forms.getByRole('button', { name: 'Close' }).click()
})

test('b. return a bike from its page: start value, fixed answer, move when damaged, copy, empty; undo', async () => {
  const blue = await record('Bikes', 'Blue 1')
  expect(blue.cells.Status).toBe('Out')
  expect(hasRider(blue.cells)).toBe(true)
  await go(`#/profile/${blue.id}`)
  const block = page.getByRole('region', { name: 'Trips', exact: true })
  await block.scrollIntoViewIfNeeded()
  await block.getByRole('button', { name: 'New', exact: true }).click()
  await block.getByRole('button', { name: 'Return a bike' }).click()
  const dialog = page.getByRole('dialog', { name: 'Return a bike' })
  // The rate starts from the bike's calculated rate; Kind is always Rental, so it isn't asked
  await expect(dialog.getByLabel('Rate')).toHaveValue('11')
  await expect(dialog.getByLabel('Kind')).toHaveCount(0)
  await expect(dialog.getByTestId('form-move-text')).toContainText('Also moves the linked')
  await expect(dialog.getByTestId('form-move-text')).toContainText(/Also empties (Rider and Checked out on|Checked out on and Rider) on the linked/)
  await dialog.getByLabel('Trip').fill('Afternoon ride')
  await dialog.getByLabel('Condition').selectOption('Damaged')
  await dialog.getByLabel('Odometer at return').fill('150')
  await snap('b1-fill')
  await dialog.getByRole('button', { name: /^Add / }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await record('Bikes', 'Blue 1')).cells.Status).toBe('Needs a check')
  const after = (await record('Bikes', 'Blue 1')).cells
  expect(after.Odometer).toBe('150')
  expect(after['Odometer at last check']).toBe('')
  expect(after['Checked out on']).toBe('')
  expect(hasRider(after)).toBe(false)
  expect((await record('Trips', 'Afternoon ride')).cells.Kind).toBe('Rental')
  await snap('b2-saved')

  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await record('Bikes', 'Blue 1')).cells.Status).toBe('Out')
  const back = (await record('Bikes', 'Blue 1')).cells
  expect(back.Odometer).toBe('120')
  expect(back['Checked out on']).toBe(blue.cells['Checked out on'])
  expect(hasRider(back)).toBe(true)
})

test('c. check done on a saved bike moves it the first time, only when passed, and adds the deposit to its own total', async () => {
  const red = await record('Bikes', 'Red 2')
  expect(red.cells.Status).toBe('Needs a check')
  await go(`#/profile/${red.id}`)
  // Record details starts open (it has filled-in values and the list's forms), with the form buttons in it
  await expect(page.getByRole('button', { name: /^Record details/ })).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('button', { name: 'Check done', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Check done' })
  await expect(dialog.getByTestId('form-move-text')).toHaveText(/Also moves this .* to Docked when it is now in Needs a check, only when Passed is ticked \(only the first time this form is saved on it\)\./)
  await expect(dialog.getByText('Also adds this on to Paid so far on this')).toBeVisible()
  await dialog.getByLabel('Checked on').fill('2026-11-25')
  await dialog.getByLabel('Passed').check()
  await dialog.getByLabel('Deposit').fill('50')
  await snap('c1-fill')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await record('Bikes', 'Red 2')).cells.Status).toBe('Docked')
  expect(Number((await record('Bikes', 'Red 2')).cells['Paid so far'])).toBe(50)
  await snap('c2-saved')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await record('Bikes', 'Red 2')).cells.Status).toBe('Needs a check')
  expect((await record('Bikes', 'Red 2')).cells['Paid so far']).toBe('')
})
