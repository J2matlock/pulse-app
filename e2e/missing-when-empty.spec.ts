/**
 * Acceptance spec for "Also count it as missing while the date is empty", on
 * a made-up setup (tests/fixtures/templates/missing-when-empty.pulse): an
 * expiry rule with the tick; a record with the date empty shows "Missing" in
 * the list and on the dashboard; a record the rule's "only when" leaves out
 * doesn't; entering the date clears it.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/missing-when-empty.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, type AppContext } from './helpers'

const PASSWORD = 'MissingWhenEmpty123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'missing-when-empty.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'missing-when-empty')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

interface Full { grid: { id: number }; columns: Array<{ id: number; name: string; is_name_column: number }>; hiddenColumns: Array<{ id: number; name: string; is_name_column: number }>; rows: Array<Record<string, unknown>> }
async function list(name: string): Promise<Full> {
  const grids = await call<Array<{ id: number; name: string }>>('grid:get-all')
  const g = grids.find(x => x.name === name)
  if (!g) throw new Error(`No list ${name}`)
  return call<Full>('grid:get-full', g.id)
}
const colId = (f: Full, name: string) => [...f.columns, ...f.hiddenColumns].find(c => c.name === name)!.id
const rowId = (f: Full, name: string) => {
  const nameCol = [...f.columns, ...f.hiddenColumns].find(c => c.is_name_column === 1)!
  const row = f.rows.find(r => r.display_name === name || r[`col_${nameCol.id}`] === name)
  if (!row) throw new Error(`No record ${name}`)
  return row.row_id as number
}

async function openList(name: string): Promise<Full> {
  const f = await list(name)
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).first().click()
  await page.waitForSelector('[role="grid"]', { timeout: 15000 })
  await page.waitForTimeout(500)
  return f
}

async function cell(f: Full, record: string, column: string) {
  const loc = page.locator(`[data-row-id="${rowId(f, record)}"][data-col-id="${colId(f, column)}"]`)
  await loc.scrollIntoViewIfNeeded()
  return loc
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('an empty expiry date is missing in the list and on the dashboard until it is entered', async () => {
  const drivers = await openList('Drivers')
  // Ann has no date: "Missing"; Bo has one (no chip of missing); Cy has left, so the rule leaves Cy out
  await expect((await cell(drivers, 'Ann Ames', 'Licence expiry')).getByTestId('deadline-chip')).toHaveText(/^Missing/)
  await expect((await cell(drivers, 'Bo Burke', 'Licence expiry')).getByTestId('deadline-chip')).not.toHaveText(/Missing/)
  await expect((await cell(drivers, 'Cy Cole', 'Licence expiry')).getByTestId('deadline-chip')).toHaveCount(0)
  await page.screenshot({ path: join(SHOTS, 'list.png') })

  const ann = rowId(drivers, 'Ann Ames')
  const items = await call<Array<{ row_id: number; rule_kind: string; missing?: boolean }>>('deadlines:get', { gridId: drivers.grid.id })
  expect(items.filter(d => d.missing).map(d => d.row_id)).toEqual([ann])
  expect(items.find(d => d.row_id === ann)).toMatchObject({ rule_kind: 'missing' })

  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  await expect(page.getByText('Missing: Licence expiry').first()).toBeVisible({ timeout: 15000 })
  await page.screenshot({ path: join(SHOTS, 'dashboard.png') })

  // Entered: not missing any more, anywhere
  const inAYear = await page.evaluate(() => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })
  await call('cell:update', ann, colId(drivers, 'Licence expiry'), inAYear)
  const after = await call<Array<{ row_id: number; missing?: boolean }>>('deadlines:get', { gridId: drivers.grid.id })
  expect(after.filter(d => d.missing)).toEqual([])
  await openList('Drivers')
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  await page.waitForTimeout(1500)
  await expect(page.getByText('Missing: Licence expiry')).toHaveCount(0)
  const again = await openList('Drivers')
  await expect((await cell(again, 'Ann Ames', 'Licence expiry')).getByTestId('deadline-chip')).not.toHaveText(/Missing/)
})
