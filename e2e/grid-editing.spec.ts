/** Keep a live draft and keep focus out of the list while asking Pip a question. */
import { expect, test } from '@playwright/test'
import { cleanup, launchApp, setupPassword, skipOnboarding, type AppContext } from './helpers'

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

type Api = { invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

test('a draft survives a long scroll and Help keeps the next keystrokes', async () => {
  test.setTimeout(120_000)
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, 'Invented draft test 9204')
  await skipOnboarding(page)
  const grid = page.getByRole('grid')
  await expect(grid).toBeVisible()
  // Use ordinary IPC for the long list, with the view away so it reloads once.
  const gridId = await page.evaluate(async () => {
    const { api } = window as unknown as { api: Api }
    const lists = await api.invoke('grid:get-all')
    if (!lists.ok) throw new Error(lists.error)
    const { id } = (lists.data as { id: number }[])[0]!
    await api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
    window.location.hash = '#/dashboard'
    for (let i = 0; i < 120; i++) {
      const made = await api.invoke('row:create', id)
      if (!made.ok) throw new Error(made.error)
    }
    return id
  })
  await expect(grid).toBeHidden()
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 1500 }).catch(() => {})
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Members', exact: true }).first().click()
  const first = grid.locator('[data-row-index="0"] [data-row-id][data-col-id]').first()
  await expect(first).toBeInViewport()
  const row = Number(await first.getAttribute('data-row-id'))
  const col = Number(await first.getAttribute('data-col-id'))
  const scroller = grid.locator('.overflow-auto').filter({ has: page.getByRole('rowgroup') }).first()
  const end = grid.locator('[data-row-index="119"] [data-row-id][data-col-id]').first()
  const stop = grid.locator('[data-row-id][data-col-id][tabindex="0"]')

  await first.press('Enter')
  const input = first.getByRole('textbox')
  const draft = 'River Example'
  await input.fill(draft)
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(end).toBeInViewport()
  await expect(input).not.toBeInViewport()
  await expect(input).toBeFocused()
  await scroller.evaluate(el => { el.scrollTop = 0 })
  await expect(input).toBeInViewport()
  await expect(input).toHaveValue(draft)

  await page.keyboard.press('F1')
  const help = page.getByRole('dialog', { name: 'How do I…?' })
  const search = help.getByLabel('What do you want to do?')
  await search.click()
  await expect(input).toBeHidden()
  await expect(first).toContainText(draft)
  // Type where focus actually is. fill() would focus the search box itself.
  await page.keyboard.type('make a backup', { delay: 25 })
  await expect(search).toHaveValue('make a backup')
  await expect(search).toBeFocused()
  await help.getByRole('button', { name: 'Close help' }).click()
  await expect(help).toBeHidden()
  await expect.poll(() => page.evaluate(async ({ id, rowId, colId }) => {
    const { api } = window as unknown as { api: Api }
    const data = await api.invoke('grid:get-full', id)
    if (!data.ok) throw new Error(data.error)
    const { rows } = data.data as { rows: Record<string, unknown>[] }
    return rows.find(r => r.row_id === rowId)?.[`col_${colId}`]
  }, { id: gridId, rowId: row, colId: col })).toBe(draft)

  // Once no editor is open, the distant row can be recycled. The next Tab
  // should land in the rows the user sees, without scrolling back to River.
  await first.focus()
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(end).toBeInViewport()
  await expect(first).toHaveCount(0)
  await expect(stop).toHaveCount(1)
  await expect(stop).toBeInViewport({ ratio: 0.95 })
  await page.keyboard.press('Tab')
  await expect(stop).toBeFocused()
  await expect(end).toBeInViewport()
})
