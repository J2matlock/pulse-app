import { expect, test } from '@playwright/test'
import { cleanup, launchApp, waitForPasswordSetup, type AppContext } from './helpers'

const PASSWORD = 'Local recovery test only 52!'

let ctx: AppContext | undefined
test.afterEach(async () => {
  if (ctx) await cleanup(ctx)
  ctx = undefined
})

for (const trigger of ['Ctrl+L', 'suspend'] as const) {
  test(`first-run recovery stays private on ${trigger} and the password still works`, async () => {
    ctx = await launchApp()
    const { window: page, electronApp } = ctx
    await waitForPasswordSetup(page)
    await page.locator('#password-setup-password').fill(PASSWORD)
    await page.locator('#password-setup-confirm').fill(PASSWORD)
    await page.getByRole('checkbox').check()
    const hint = page.locator('#password-setup-hint')
    await hint.fill(PASSWORD.toLowerCase())
    await page.getByRole('button', { name: 'Create password & continue' }).click()
    await expect(hint).toBeFocused()
    await expect(page.getByRole('alert')).toContainText('leaves your password a secret')
    await hint.fill('A reminder')
    await page.getByRole('button', { name: 'Create password & continue' }).click()
    await page.getByRole('button', { name: 'Show my recovery key' }).click()
    const card = page.getByRole('dialog', { name: 'Your recovery key' })
    await expect(card).toBeVisible()

    // Exercise the readable card at the smallest supported window and high
    // zoom. Never log the generated secret, even on a failed assertion.
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.setSize(900, 600)
      win.webContents.setZoomFactor(2)
    })
    await expect.poll(() => card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const saved = card.getByRole('checkbox')
    await saved.scrollIntoViewIfNeeded()
    await expect(saved).toBeInViewport()
    if (trigger === 'Ctrl+L') {
      await page.keyboard.press('ControlOrMeta+l')
    } else {
      await electronApp.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend') })
    }
    await expect(card).toHaveCount(0)
    await expect(page.locator('iframe')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible()
    await expect(page.locator('input[type="password"]')).toHaveValue('')
    await page.locator('input[type="password"]').fill(PASSWORD)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await expect(page.getByRole('button', { name: /get started/i })).toBeVisible({ timeout: 15_000 })
  })
}
