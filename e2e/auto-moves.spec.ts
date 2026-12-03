/**
 * Acceptance spec for records that move along their board by themselves
 * (6b-3), driven with the made-up lockers template
 * (tests/fixtures/templates/storage-auto-moves.pulse) and its sample data:
 * A1 is Rented with its rent due date long past, A2 Vacant with the same,
 * A3 Past due with 25 owed.
 *   1. On opening, A1 moves to Past due by itself (A2, being Vacant, doesn't),
 *      with a note saying why and the dashboard line;
 *   2. "See what moved" lists it; Undo puts it back, and it isn't moved again;
 *   3. A3's rent owed reaching 0 moves it back to Rented, a moment after the save.
 *
 * Run with `npm run build`, then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/auto-moves.spec.ts`.
 * Screenshots go to SHOTS_DIR (default: test-results/auto-moves).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, unlockApp, cleanup, type AppContext } from './helpers'

const PASSWORD = 'LockersPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'storage-auto-moves.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'auto-moves')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/** The lockers as { name, id, Status, Rent owed } through the app's own channels */
async function lockers(): Promise<Array<{ id: number; name: string; cells: Record<string, string>; columns: Record<string, number> }>> {
  return page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const g = grids.find(x => x.name === 'Lockers')!
    const full = (await api.invoke('grid:get-full', g.id)).data as { columns: Array<{ id: number; name: string }>; rows: Array<Record<string, unknown>> }
    const columns = Object.fromEntries(full.columns.map(c => [c.name, c.id]))
    return full.rows.map(r => {
      const cells: Record<string, string> = {}
      for (const c of full.columns) cells[c.name] = String(r[`col_${c.id}`] ?? '')
      return { id: r.row_id as number, name: cells.Locker ?? '', cells, columns }
    })
  })
}
const locker = async (name: string) => (await lockers()).find(l => l.name === name)!

async function notes(rowId: number): Promise<string[]> {
  return page.evaluate(async (id) => {
    const api = (window as unknown as { api: Api }).api
    return ((await api.invoke('case-log:get', id, true)).data as Array<{ content: string }>).map(n => n.content)
  }, rowId)
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  // Close and open again: the moves are made when the database is opened
  const dataDir = ctx.dataDir
  await ctx.electronApp.close()
  ctx = await launchApp({ dataDir })
  page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  await unlockApp(page, PASSWORD)
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('an overdue rented locker moved to Past due by itself, with a note and the dashboard line', async () => {
  await expect.poll(async () => (await locker('A1')).cells.Status, { timeout: 10_000 }).toBe('Past due')
  expect((await locker('A2')).cells.Status).toBe('Vacant')
  expect((await locker('A3')).cells.Status).toBe('Past due')
  expect(await notes((await locker('A1')).id)).toContain('Moved to Past due by itself: Rent due date passed on Jan 15, 2020')
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  const line = page.getByTestId('auto-moves-line')
  await expect(line).toContainText('moved by itself since you last looked', { timeout: 10_000 })
  await expect(line).toContainText('1 ')
  await snap('1-dashboard-line')
})

test('"See what moved" lists it; Undo puts it back, and it is not moved again', async () => {
  await page.getByRole('button', { name: 'See what moved' }).click()
  const dialog = page.getByRole('dialog', { name: 'Moved by itself' })
  await expect(dialog).toContainText('Rent due date passed on Jan 15, 2020')
  await expect(dialog).toContainText('Rented → Past due')
  await snap('2-what-moved')
  await dialog.getByRole('button', { name: 'Undo the move of A1' }).click()
  await expect.poll(async () => (await locker('A1')).cells.Status, { timeout: 10_000 }).toBe('Rented')
  // What entering Past due did is undone too: the date it filled in and the note
  expect((await locker('A1')).cells['Late since']).toBe('')
  expect(await notes((await locker('A1')).id)).not.toContain('Moved to Past due by itself: Rent due date passed on Jan 15, 2020')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByTestId('auto-moves-line')).toHaveCount(0)
  // The same cause doesn't move it again: not on a run, not after a save
  const run = await page.evaluate(async () => (await (window as unknown as { api: Api }).api.invoke('auto-moves:run')).data as { moved: number })
  expect(run.moved).toBe(0)
  expect((await locker('A1')).cells.Status).toBe('Rented')
})

test('rent owed reaching 0 moves a Past due locker back to Rented', async () => {
  const a3 = await locker('A3')
  const res = await page.evaluate(async ({ id, col }) => (await (window as unknown as { api: Api }).api.invoke('cell:update', id, col, '0')).ok, { id: a3.id, col: a3.columns['Rent owed']! })
  expect(res).toBe(true)
  await expect.poll(async () => (await locker('A3')).cells.Status, { timeout: 10_000 }).toBe('Rented')
  expect(await notes(a3.id)).toContain('Moved to Rented by itself: Rent owed reached 0 or less (now $0.00)')
  expect((await locker('A1')).cells.Status).toBe('Rented')
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  await expect(page.getByTestId('auto-moves-line')).toContainText('moved by itself since you last looked', { timeout: 10_000 })
  await snap('3-figure-moved-back')
})
