/**
 * Everyday mode in the built app: a guard against accidental setup changes,
 * not a lock. Turned on in Settings → Words & features, it hides the setup
 * tools on the list (Add column, Import), while day-to-day work (Add member)
 * stays. A way into setup that is still on screen ("Bring in a spreadsheet" on
 * an empty list) says so in a toast whose "Turn off Everyday mode" switches it
 * off, and the setup tools are back.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/everyday-mode.spec.ts`.
 */
import { test, expect } from '@playwright/test'
import { launchApp, setupPassword, startSetup, startBlank, cleanup, type AppContext } from './helpers'

const PASSWORD = 'EverydayModePassword123!'

test.setTimeout(180_000)

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

test('Everyday mode hides setup tools, and the refusal toast turns it off', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await startBlank(page)
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })

  const addColumn = page.getByRole('button', { name: 'Add column', exact: true })
  await expect(addColumn.first()).toBeVisible({ timeout: 10000 })

  // Turn it on in Settings → Words & features; it says it isn't a lock
  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  const toggle = page.getByRole('switch', { name: 'Everyday mode (hide setup tools)' })
  await expect(toggle).toBeVisible({ timeout: 10000 })
  await expect(page.getByText('It isn\'t a lock: anyone using Pulse can switch it off again.')).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Words, features and template files are hidden while Everyday mode is on.')).toBeVisible()

  // On the list: no Add column and no Import, but adding a record stays
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })
  await expect(page.getByRole('button', { name: 'Add member', exact: true }).first()).toBeVisible({ timeout: 10000 })
  await expect(addColumn).toHaveCount(0)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /Import from CSV or Excel/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // A way into setup still on screen: the refusal, with the way out
  await page.getByRole('button', { name: 'Bring in a spreadsheet', exact: true }).click()
  await expect(page.getByRole('dialog', { name: /^Import / })).toHaveCount(0)
  const turnOff = page.getByRole('button', { name: 'Turn off Everyday mode', exact: true })
  await expect(turnOff).toBeVisible({ timeout: 5000 })
  await turnOff.click()
  await expect(page.getByText('Everyday mode is off — setup tools are showing again.')).toBeVisible({ timeout: 5000 })
  await expect(addColumn.first()).toBeVisible({ timeout: 10000 })

  // And it stays off in Settings
  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  await expect(page.getByRole('switch', { name: 'Everyday mode (hide setup tools)' })).toHaveAttribute('aria-checked', 'false', { timeout: 10000 })
})
