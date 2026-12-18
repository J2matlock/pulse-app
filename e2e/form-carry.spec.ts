/**
 * An amount a form took off stays true, in the built app, with the made-up
 * template tests/fixtures/templates/balance-kept-in-step.pulse: take a
 * payment from a unit's page (the fill dialog says the amount is kept in
 * step), move the payment to the Trash, and the unit's balance comes back
 * with a note on the unit saying why.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/form-carry.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, type AppContext } from './helpers'

const PASSWORD = 'FormCarryPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'balance-kept-in-step.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'form-carry')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function go(hash: string): Promise<void> {
  await page.evaluate(h => { window.location.hash = h }, hash)
  await page.waitForTimeout(700)
}
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}
async function record(listName: string, name: string): Promise<{ id: number; cells: Record<string, string> }> {
  const grids = await invoke<Array<{ id: number; name: string }>>('grid:get-all')
  const g = grids.find(x => x.name === listName)!
  const full = await invoke<{ columns: Array<{ id: number; name: string; is_name_column: number }>; rows: Array<Record<string, unknown>> }>('grid:get-full', g.id)
  const nameCol = full.columns.find(c => c.is_name_column)!
  const r = full.rows.find(x => String(x[`col_${nameCol.id}`]) === name)!
  return { id: r.row_id as number, cells: Object.fromEntries(full.columns.map(c => [c.name, String(r[`col_${c.id}`] ?? '')])) }
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  await page.evaluate(async () => {
    await (window as unknown as { api: Api }).api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('take a payment, trash it: the balance comes back, with a note saying why', async () => {
  const unit = await record('Units', 'Unit 1')
  expect(Number(unit.cells['Balance owed'])).toBe(2000)
  // The fill dialog says which updates are kept in step
  const grids = await invoke<Array<{ id: number; name: string }>>('grid:get-all')
  const payments = grids.find(g => g.name === 'Payments')!
  await go('#/grid')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Payments', exact: true }).first().click()
  await page.waitForSelector('[role="grid"]', { timeout: 15000 })
  await page.getByRole('button', { name: 'Use a form' }).click()
  await page.getByRole('menuitem', { name: 'Take a payment' }).click()
  const dialog = page.getByRole('dialog', { name: 'Take a payment' })
  await expect(dialog.getByTestId('form-move-text')).toContainText('Pulse adjusts the totals if you change the amount here, change the link or move this record to the Trash.')
  await page.screenshot({ path: join(SHOTS, 'fill.png') })
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // Taken through the same form, from the unit
  const form = (await invoke<Array<{ id: number; name: string; fields: Array<{ kind: string; columnId?: number }> }>>('forms:list', payments.id)).find(f => f.name === 'Take a payment')!
  const full = await invoke<{ columns: Array<{ id: number; name: string }> }>('grid:get-full', payments.id)
  const colId = (n: string) => full.columns.find(c => c.name === n)!.id
  await invoke('forms:submit', form.id, null, { [colId('Receipt')]: 'R-1042', [colId('Unit')]: [unit.id], [colId('Amount')]: '105' }, {}, null)
  await expect.poll(async () => Number((await record('Units', 'Unit 1')).cells['Balance owed'])).toBe(1895)

  const payment = await record('Payments', 'R-1042')
  await invoke('row:delete', payment.id)
  await expect.poll(async () => Number((await record('Units', 'Unit 1')).cells['Balance owed'])).toBe(2000)
  await go(`#/profile/${unit.id}`)
  await page.getByRole('combobox', { name: 'What to show' }).selectOption('everything')
  await expect(page.getByText(/Balance owed went back up by \$105\.00: .*R-1042 was moved to the Trash/).first()).toBeVisible({ timeout: 15000 })
  await page.screenshot({ path: join(SHOTS, 'note.png') })
})
