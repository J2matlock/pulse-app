import { expect, test } from '@playwright/test'
import { cleanup, launchApp, setupPassword, skipOnboarding } from './helpers'

test('zoomed Settings keeps every tab and panel reachable', async () => {
  test.setTimeout(120_000)
  const ctx = await launchApp()
  try {
    const { window: page, electronApp } = ctx
    await setupPassword(page, 'Only for temporary settings 32!')
    await skipOnboarding(page)
    await page.getByRole('grid').waitFor()
    await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
    await page.evaluate(() => { location.hash = '#/settings?tab=about' })
    const tabs = page.getByRole('tablist', { name: 'Settings tabs' })
    const selected = tabs.getByRole('tab', { selected: true })
    const panel = page.locator('[role="tabpanel"][id^="settings-panel-"]')
    const resize = (zoom: number) => electronApp.evaluate(({ BrowserWindow }, factor) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.setSize(factor === 1 ? 1280 : 900, factor === 1 ? 800 : 600)
      win.webContents.setZoomFactor(factor)
    }, zoom)
    await resize(1)
    await expect(tabs).toHaveAttribute('aria-orientation', 'vertical')
    await expect(selected).toHaveAccessibleName('About')
    for (const zoom of [1.5, 2]) {
      await resize(zoom)
      await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(Math.ceil(900 / zoom))
      await expect(tabs).toHaveAttribute('aria-orientation', 'horizontal')
      await expect(selected).toBeInViewport({ ratio: 0.99 })
      await selected.focus()
      const count = await tabs.getByRole('tab').count()
      for (let i = 0; i < count; i++) {
        await page.keyboard.press('ArrowRight')
        const target = tabs.getByRole('tab').nth(i)
        await expect(target).toBeFocused()
        await expect(target).toHaveAttribute('aria-selected', 'true')
        await expect(target).toBeInViewport({ ratio: 0.99 })
        const id = await target.getAttribute('data-settings-tab')
        await expect(panel).toHaveAttribute('id', 'settings-panel-' + id)
        expect(await panel.evaluate(el => el.scrollTop), id).toBe(0)
        expect(await panel.evaluate(el => el.clientWidth), id).toBeGreaterThan(340)
        expect(await panel.evaluate(el => el.clientHeight), id).toBeGreaterThan(90)
        expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth), id).toBeLessThanOrEqual(1)
        await panel.evaluate(el => { el.scrollTop = el.scrollHeight })
      }
    }
    await page.getByRole('button', { name: 'Next settings section' }).click()
    await expect(selected).toHaveAccessibleName('Words & features')
    await resize(1)
    await expect(tabs).toHaveAttribute('aria-orientation', 'vertical')
    await expect(selected).toBeInViewport()
  } finally {
    await cleanup(ctx)
  }
})
