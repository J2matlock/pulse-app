import { expect, test } from '@playwright/test'
import { cleanup, launchApp, setupPassword, skipOnboarding } from './helpers'

test('zoomed calendar keeps the month, hours, filters and appointment editor reachable', async () => {
  test.setTimeout(120_000)
  const ctx = await launchApp()
  try {
    const { window: page, electronApp } = ctx
    await setupPassword(page, 'Temporary calendar check 59!')
    await skipOnboarding(page)
    await page.getByRole('grid').waitFor()
    await page.evaluate(async () => {
      type Api = { invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }
      const { api } = window as unknown as { api: Api }
      async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
        const reply = await api.invoke(channel, ...args)
        if (!reply.ok) throw new Error(reply.error)
        return reply.data as T
      }
      await invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
      await invoke('workspace:update', { features: { appointments: true } })
      const [{ id }] = await invoke<[{ id: number }]>('grid:get-all')
      const { columns } = await invoke<{ columns: { id: number; is_name_column: number }[] }>('grid:get-full', id)
      const row = await invoke<number>('row:create', id)
      await invoke('cell:update', row, columns.find(c => c.is_name_column === 1)!.id, 'Morgan Lane')
      location.hash = '#/calendar'
    })
    await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
    const resize = (zoom: number) => electronApp.evaluate(({ BrowserWindow }, factor) => {
      const win = BrowserWindow.getAllWindows()[0]!
      if (factor === 1) win.setSize(1280, 800)
      else win.setSize(900, 600)
      win.webContents.setZoomFactor(factor)
    }, zoom)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const view = page.getByRole('combobox', { name: 'View', exact: true })
    const month = page.getByRole('grid')
    for (const zoom of [1.5, 2]) {
      await resize(zoom)
      await expect(view).toBeVisible()
      await expect(month).toBeInViewport()
      expect((await month.boundingBox())!.height).toBeGreaterThan(100)
      const day = month.locator('[data-day][tabindex="0"]')
      await day.press('ArrowRight')
      await expect(day).toBeFocused()
      await expect(day).toBeInViewport()
      await button('Today').click()
    }

    const filters = button('Filters & export')
    await filters.press('Enter')
    const deadlines = page.getByRole('button', { name: /^Which deadlines/ })
    await deadlines.click()
    const picker = page.getByRole('dialog', { name: 'Deadlines on the Calendar' })
    await expect(picker).toBeInViewport()
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(deadlines).toBeFocused()
    await filters.click()
    await button('Add…').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Appointment', exact: true }).press('Enter')
    const dialog = page.getByRole('dialog', { name: 'New appointment' })
    await dialog.getByLabel('What').fill('Intake meeting')
    await dialog.getByRole('searchbox').fill('Morgan')
    await dialog.getByRole('button', { name: /Morgan Lane/ }).press('Enter')
    await expect(dialog.getByRole('button', { name: 'Change' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByLabel('Date', { exact: true })).toBeFocused()
    await dialog.getByLabel('Time', { exact: true }).fill('09:00')
    await dialog.getByLabel('Notes', { exact: false }).fill('Confirm the room')
    await dialog.getByRole('button', { name: 'Schedule' }).click()
    await expect(dialog).toHaveCount(0)
    const undo = page.getByTestId('undo-toast-slot')
    await expect(undo.getByRole('button', { name: 'Undo', exact: true })).toBeInViewport()
    await expect.poll(() => page.evaluate(() => {
      const workspace = document.querySelector('[data-workspace-shell]')!.getBoundingClientRect()
      const message = document.querySelector('[data-undo-dock]')?.getBoundingClientRect()
      return !!message && workspace.bottom <= message.top + 1 && message.bottom <= innerHeight + 1
    })).toBe(true)

    for (const mode of ['week', 'day']) {
      await view.selectOption(mode)
      const hours = page.getByRole('region', { name: 'Hours' })
      await expect(hours).toBeVisible()
      expect((await hours.boundingBox())!.height).toBeGreaterThan(44)
      const event = hours.getByRole('button', { name: /Intake meeting/ })
      await event.focus()
      await expect(event).toBeInViewport()
      await event.press('Enter')
      const panel = page.getByRole('complementary', { name: 'Intake meeting' })
      await expect(panel.getByRole('button', { name: 'Close' })).toBeFocused()
      await panel.getByRole('button', { name: 'Close' }).press('Enter')
      await expect(event).toBeFocused()
    }
    await view.selectOption('agenda')
    await page.getByRole('button', { name: /Intake meeting with Morgan Lane, scheduled/ }).click()
    await page.getByRole('button', { name: /^Edit \(Intake meeting\)/ }).click()
    await expect(page.getByLabel('What', { exact: true })).toHaveValue('Intake meeting')
    await button('Cancel').click()
    await resize(1)
    await button('Month').click()
    await expect(month).toBeInViewport()
    await expect(filters).toBeHidden()
  } finally {
    await cleanup(ctx)
  }
})
