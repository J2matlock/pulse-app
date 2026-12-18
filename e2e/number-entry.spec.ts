/** Chromium exposes both an unfinished number and a deliberate clear as ''. */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { cleanup, launchApp, setupPassword, skipOnboarding, type AppContext } from './helpers'

type Api = { invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }
async function invoke<T>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(([c, a]) => (window as unknown as { api: Api }).api.invoke(c, ...a), [channel, args] as const)
  if (!res.ok) throw new Error(res.error)
  return res.data as T
}

// Exercise the grid's paste handler without reading or replacing the user's clipboard.
async function paste(input: Locator, text: string): Promise<void> {
  const intercepted = await input.evaluate((el, raw) => {
    const data = new DataTransfer()
    data.setData('text/plain', raw)
    return !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
  expect(intercepted).toBe(true)
}

test.setTimeout(120_000)
let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

test('unfinished numbers and malformed pastes keep the saved amount, valid edits and a clear take effect', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, 'Invented number entry 9042')
  await skipOnboarding(page)
  const grid = page.getByRole('grid')
  await expect(grid).toBeVisible()
  await invoke(page, 'settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  await expect(grid).toBeHidden()
  const grids = await invoke<Array<{ id: number }>>(page, 'grid:get-all')
  const id = grids[0]!.id
  const col = await invoke<number>(page, 'column:create', id, 'Amount', 'currency')
  const row = await invoke<number>(page, 'row:create', id)
  const saved = async () => {
    const full = await invoke<{ rows: Array<Record<string, unknown>> }>(page, 'grid:get-full', id)
    return full.rows.find(r => r.row_id === row)?.[`col_${col}`] ?? null
  }
  await invoke(page, 'cell:update', row, col, '$1,200.50')
  // A return from the dashboard refreshes values. Pick the list in
  // navigation so it also reloads the column we created directly in main.
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Members', exact: true }).first().click()
  const cell = grid.locator(`[data-row-id="${row}"][data-col-id="${col}"]`)
  const input = cell.getByRole('spinbutton', { name: 'Amount' })
  await cell.dblclick()
  await expect(input).toHaveValue('1200.50')
  await input.blur()
  await expect(input).toBeHidden()
  expect(await saved()).toBe('$1,200.50')

  for (const partial of ['1e', '-']) {
    await cell.dblclick()
    await input.press('ControlOrMeta+a')
    await input.pressSequentially(partial)
    expect(await input.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true)
    await input.press('Enter')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await input.press('Tab')
    await expect(input).toBeFocused()
    await input.blur()
    await expect(input).toBeHidden()
    await expect(page.getByRole('alert').filter({ hasText: "That number wasn't saved" }).first()).toBeVisible()
    await expect(cell).toHaveText('$1,200.50')
    expect(await saved()).toBe('$1,200.50')
  }

  await cell.dblclick()
  for (const bad of ['12,50', '1,,23']) {
    await paste(input, bad)
    await expect(input).toHaveValue('1200.50')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
  }
  await paste(input, '$1,345.25')
  await expect(input).toHaveValue('1345.25')
  await input.press('Tab')
  await expect.poll(saved).toBe('1345.25')

  await expect(cell).toBeFocused()
  await page.keyboard.press('-')
  await expect(cell.locator('input')).toHaveValue('-')
  await page.keyboard.type('12.50')
  await page.keyboard.press('Enter')
  await expect.poll(saved).toBe('-12.50')

  await cell.dblclick()
  await input.press('ControlOrMeta+a')
  await input.press('Backspace')
  await input.press('Enter')
  await expect.poll(saved).toBeNull()
})
