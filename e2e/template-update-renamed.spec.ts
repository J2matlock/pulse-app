/**
 * Updating a setup whose column was renamed (6c-2), in the built app. The
 * invented lockers template (tests/fixtures/templates/hillside-lockers-v1)
 * is set up the way an old version left it, with nothing recorded about
 * where it came from (a copy under the shared "setup-file" id, which Pulse
 * never tracks); records are entered and "Paid through" is renamed "Rent Due
 * Date". Version 2 is opened from Settings > Words & features: the plan's
 * "Not found by name" shows "Paid through" with "This is the same as…" and
 * Pulse's guess; "Yes, it's “Rent Due Date”" pairs them, the update runs,
 * and no second column is added, the template's letters use the renamed
 * column, and every record is as it was.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/template-update-renamed.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { launchApp, setupPassword, startSetup, finishSetup, openTemplateInSetup, mockFileDialog, cleanup, type AppContext } from './helpers'

const PASSWORD = 'TemplateRenamed123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'template-update-renamed')
const FIXTURES = join(__dirname, '..', 'tests', 'fixtures', 'templates')
const V2 = join(FIXTURES, 'hillside-lockers-v2.pulse')

test.setTimeout(180_000)

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

let ctx: AppContext | undefined
let dir: string
test.beforeAll(() => { mkdirSync(SHOTS, { recursive: true }); dir = mkdtempSync(join(tmpdir(), 'pulse-e2e-renamed-')) })
test.afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
test.afterEach(async () => { if (ctx) await cleanup(ctx); ctx = undefined })

async function snap(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/** The Units records and every value in them, by column id (names change, ids don't) */
async function records(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const units = grids.find(g => g.name === 'Units')!
    const full = (await api.invoke('grid:get-full', units.id)).data as { columns: Array<{ id: number; name: string }>; rows: Array<Record<string, unknown>> }
    const cols = full.columns.filter(c => c.name !== 'Late fee')
    return JSON.stringify(full.rows.map(r => [r.row_id, cols.map(c => [c.id, r[`col_${c.id}`] ?? null])]))
  })
}

test('a renamed column is paired with "This is the same as…" and updated in place, with no second column', async () => {
  // Version 1 as an old version left it: nothing remembered about the template
  const old = JSON.parse(readFileSync(join(FIXTURES, 'hillside-lockers-v1.pulse'), 'utf8')) as Record<string, unknown>
  old.id = 'setup-file'
  delete old.version
  const oldPath = join(dir, 'hillside-lockers-old.pulse')
  writeFileSync(oldPath, JSON.stringify(old))

  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  const first = await openTemplateInSetup(ctx.electronApp, page, oldPath)
  await expect(first.getByRole('heading', { name: 'Hillside lockers' })).toBeVisible()
  await first.getByRole('button', { name: /^add$/i }).click()
  await finishSetup(page)
  await page.evaluate(async () => {
    await (window as unknown as { api: Api }).api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  // Records entered, then the column renamed
  const rentId = await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const must = async (c: string, ...a: unknown[]) => { const r = await api.invoke(c, ...a); if (!r.ok) throw new Error(`${c}: ${r.error}`); return r.data }
    const grids = await must('grid:get-all') as Array<{ id: number; name: string }>
    const units = grids.find(g => g.name === 'Units')!
    const cols = ((await must('grid:get-full', units.id)) as { columns: Array<{ id: number; name: string }> }).columns
    const col = (n: string) => cols.find(c => c.name === n)!.id
    for (const [unit, paid, rent] of [['A1', '2026-11-30', '85'], ['B4', '2026-10-31', '60']] as const) {
      const row = Number(await must('row:create', units.id))
      await must('cell:update', row, col('Unit'), unit, null)
      await must('cell:update', row, col('Paid through'), paid, null)
      await must('cell:update', row, col('Rent'), rent, null)
    }
    await must('column:update', col('Paid through'), { name: 'Rent Due Date' })
    return col('Paid through')
  })
  const before = await records(page)

  // Version 2 from Settings > Words & features
  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  await mockFileDialog(ctx.electronApp, [V2])
  await page.getByRole('button', { name: 'Open a template file…' }).click()
  const offer = page.getByTestId('starter-update-offer')
  await expect(offer).toContainText('Your setup looks like it came from this template')
  await offer.getByRole('button', { name: 'Update this setup…' }).click()

  const plan = page.getByRole('dialog', { name: 'Update this setup' })
  const pairs = plan.getByTestId('update-pairs')
  await expect(pairs.getByRole('heading', { name: 'Not found by name' })).toBeVisible()
  const row = pairs.getByTestId('update-pair').filter({ hasText: 'Column “Paid through” in Units' })
  await expect(row.getByLabel('This is the same as…')).toHaveValue('')
  await expect(row.getByTestId('update-pair-guess')).toContainText('Pulse thinks it may be “Rent Due Date”')
  await expect(plan.getByRole('region', { name: 'Units' })).toContainText('Column “Paid through” · Will be added')
  await snap(page, '1-not-found')

  await row.getByRole('button', { name: 'Yes, it\'s “Rent Due Date”' }).click()
  await expect(row.getByTestId('update-pair-done')).toContainText('“Rent Due Date” keeps its name')
  await expect(row.getByLabel('This is the same as…')).toHaveValue(String(rentId))
  await expect(plan.getByRole('region', { name: 'Units' })).toContainText('Column “Paid through” (yours: “Rent Due Date”)')
  const update = plan.getByRole('button', { name: 'Update', exact: true })
  await expect(update).toBeDisabled()
  await plan.getByRole('checkbox', { name: /I checked the matches/ }).check()
  await expect(update).toBeEnabled()
  await snap(page, '2-paired')
  await update.click()

  const done = page.getByRole('dialog', { name: 'Your setup is updated' })
  await expect(done).toBeVisible({ timeout: 20000 })
  await snap(page, '3-done')
  await done.getByRole('button', { name: 'Done' }).click()

  expect(await records(page)).toBe(before)
  const after = await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const units = grids.find(g => g.name === 'Units')!
    const cols = ((await api.invoke('grid:get-full', units.id)).data as { columns: Array<{ name: string }> }).columns.map(c => c.name)
    const letters = (await api.invoke('letter-template:get-all')).data as Array<{ name: string; content: string }>
    return { cols, updated: letters.find(l => l.name === 'Late notice (updated)')?.content ?? '', paid: letters.find(l => l.name === 'Paid in full')?.content ?? '' }
  })
  expect(after.cols.filter(c => c === 'Paid through')).toEqual([])
  expect(after.cols.filter(c => c === 'Rent Due Date')).toHaveLength(1)
  expect(after.cols).toContain('Late fee')
  expect(after.updated).toContain('{{field:Rent Due Date}}')
  expect(after.paid).toContain('{{field:Rent Due Date}}')
})
