/**
 * A second place for backups (6d), in the built app: offered on setup's last
 * screen once the first list exists; "Choose a folder…" (the folder chooser
 * stubbed) makes a first copy there; "Back up now" adds another; "Test my
 * backup" opens the newest and counts it; then the folder goes away (a USB
 * drive unplugged) and the dashboard says so, with one button.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/backup-second-place.spec.ts`.
 * Screenshots go to SHOTS_DIR (default: test-results/backup-second-place).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, readdirSync, rmSync } from 'fs'
import { launchApp, setupPassword, startSetup, finishSetup, mockFileDialog, cleanup, type AppContext } from './helpers'

const PASSWORD = 'SecondPlace123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'backup-second-place')

test.setTimeout(180_000)

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx); ctx = undefined })
test.beforeAll(() => { mkdirSync(SHOTS, { recursive: true }) })

async function snap(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

const copiesIn = (dir: string) => readdirSync(dir).filter(n => /^pulse-copy-\d{8}-\d{6}\.pulse-backup$/.test(n))

test('choose a second place, back up, see it there, test it, then unplug it and see the reminder', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  // "USB stick" with an apostrophe and an accent in the folder name
  const usb = join(ctx.dataDir, 'USB stick')
  const place = join(usb, "Sauvegardes d'Élodie")
  mkdirSync(place, { recursive: true })

  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  // Start blank with one list, up to "You're all set"
  await page.getByRole('button', { name: /start blank/i }).click()
  await page.getByLabel('List name').fill('Members')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('heading', { name: 'What does it hold?' }).waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('More than one').waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Just the name column' }).click()
  await page.getByRole('heading', { name: 'A few quick questions' }).waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: 'Finish' }).click()

  // Offered on the last screen, now that a list exists
  await expect(page.getByRole('heading', { name: "You're all set" })).toBeVisible({ timeout: 10000 })
  const offer = page.getByTestId('second-place')
  await expect(offer.getByRole('heading', { name: 'A second place for backups' })).toBeVisible()
  await expect(offer).toContainText('password or recovery key you had when the backup was made')
  await expect(offer).toContainText('Someone who has the file can keep guessing your password')
  await snap(page, '1-setup-offer')
  await mockFileDialog(ctx.electronApp, [place])
  await offer.getByRole('button', { name: 'Choose a folder…' }).click()
  await expect(offer.getByTestId('second-place-dir')).toHaveText(place, { timeout: 20000 })
  expect(copiesIn(place)).toHaveLength(1)
  await snap(page, '2-setup-chosen')
  await finishSetup(page)
  await page.evaluate(async () => {
    await (window as unknown as { api: Api }).api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  // Add a record, then back up again from Settings > Backup
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number }>
    const full = (await api.invoke('grid:get-full', grids[0]!.id)).data as { columns: Array<{ id: number }> }
    const row = Number((await api.invoke('row:create', grids[0]!.id)).data)
    await api.invoke('cell:update', row, full.columns[0]!.id, 'Ada Byron', null)
  })
  await page.evaluate(() => { window.location.hash = '#/settings?tab=backup' })
  const panel = page.getByTestId('second-place')
  await expect(panel.getByTestId('second-place-dir')).toHaveText(place)
  // One second apart, so the two copies get different names
  await page.waitForTimeout(1100)
  await panel.getByRole('button', { name: 'Back up now', exact: true }).click()
  await expect.poll(() => copiesIn(place).length, { timeout: 20000 }).toBe(2)

  // Tested the way a new computer opens it: with the password typed here
  await panel.getByRole('button', { name: 'Test my backup' }).click()
  await panel.getByLabel('Your Pulse password or recovery key').fill(PASSWORD)
  await panel.getByRole('button', { name: 'Test it' }).click()
  const result = panel.getByTestId('second-place-test')
  await expect(result).toContainText('A new computer could open your backup', { timeout: 30000 })
  await expect(result).toContainText('using nothing from this computer')
  await expect(result).toContainText('It holds 1 list, 1 member')
  await expect(result).toContainText('Nothing was restored or changed.')
  await snap(page, '3-settings-tested')

  // The dashboard says when and where the last outside copy was made
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  await expect(page.getByTestId('backup-place-ok')).toContainText(`Last backup outside this computer:`)
  await expect(page.getByTestId('backup-place-ok')).toContainText(place)

  // The USB stick is unplugged: the dashboard says so, with one button
  rmSync(usb, { recursive: true, force: true })
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  const reminder = page.getByTestId('backup-place-reminder')
  await expect(reminder).toContainText("can't find your second place for backups", { timeout: 10000 })
  await expect(reminder.getByRole('button', { name: 'Try again' })).toBeVisible()
  await snap(page, '4-dashboard-unplugged')
  await reminder.getByRole('button', { name: 'Remind me in 3 days' }).click()
  await expect(reminder).toBeHidden()
})
