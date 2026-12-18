import { test, expect } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, renameSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, launchApp, setupPassword, skipOnboarding, unlockApp, waitForLockScreen, type AppContext } from './helpers'

const password = 'Invented workspace 9042'
let ctx: AppContext | undefined
test.setTimeout(120_000)
test.afterEach(async () => {
  if (ctx) await cleanup(ctx)
  ctx = undefined
})

test('a vault notice never blocks setup and a disconnected data file never becomes a blank list', async () => {
  ctx = await launchApp()
  const { window: page, dataDir } = ctx
  if (process.platform === 'linux') {
    await expect(page.getByText(/password vault is unavailable.*hint may be saved as plain text/i)).toBeVisible()
  }
  await setupPassword(page, password)
  await skipOnboarding(page)
  await page.getByRole('button', { name: 'Add member', exact: true }).click()
  const editor = page.locator('[role="grid"] input:focus, [role="grid"] textarea:focus')
  await editor.fill('Keep this work 9042')
  await editor.press('Enter')
  await expect(page.getByRole('grid').getByText('Keep this work 9042')).toBeVisible()
  await page.evaluate(() => { window.location.hash = '#/settings?tab=security' })
  const vault = page.getByRole('status').filter({ hasText: /password vault/i })
  await expect(vault).toBeVisible()
  if (process.platform === 'linux') await expect(vault).toContainText('check that your keyring is unlocked')
  await ctx.electronApp.close()

  const path = join(dataDir, 'pulse.db')
  const held = join(dataDir, 'detached.db')
  const backupDir = join(dataDir, 'backups')
  const copies = () => existsSync(backupDir) ? readdirSync(backupDir).sort() : []
  const prior = copies()
  renameSync(path, held)
  ctx = await launchApp({ dataDir })
  const second = ctx.window
  for (const empty of [false, true]) {
    if (empty) writeFileSync(path, '')
    await waitForLockScreen(second)
    await second.locator('input[type="password"]').fill(password)
    await second.getByRole('button', { name: 'Unlock' }).click()
    await expect(second.getByRole('alert')).toContainText('No new workspace was created')
    await expect(second.getByRole('button', { name: 'Restore from a backup' })).toBeVisible()
    expect(existsSync(path)).toBe(empty)
    if (empty) expect(readFileSync(path)).toHaveLength(0)
    expect(copies()).toEqual(prior)
    await second.getByRole('button', { name: 'Try again' }).click()
  }
  renameSync(held, path)
  await unlockApp(second, password)
  await second.evaluate(() => { window.location.hash = '#/grid' })
  await expect(second.getByRole('grid').getByText('Keep this work 9042')).toBeVisible()
})

test('an unavailable preferences file during a resize cannot quit Pulse', async () => {
  ctx = await launchApp()
  const { window: page, dataDir, electronApp } = ctx
  await expect(page.getByText('Create password & continue')).toBeVisible()
  const prefs = join(dataDir, 'pulse-prefs.json')
  const held = join(dataDir, 'saved-prefs.json')
  if (existsSync(prefs)) renameSync(prefs, held)
  mkdirSync(prefs)
  try {
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1140, 740))
    // Window position is written on a timer, half a second after the last resize.
    await page.waitForTimeout(850)
    await expect(page.getByText('Create password & continue')).toBeVisible()
  } finally {
    rmdirSync(prefs)
    if (existsSync(held)) renameSync(held, prefs)
  }
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1090, 700))
  await expect.poll(() => {
    if (!existsSync(prefs)) return undefined
    return JSON.parse(readFileSync(prefs, 'utf8')).windowState?.width
  }).toBe(1090)
})
