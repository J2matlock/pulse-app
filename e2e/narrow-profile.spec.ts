import { expect, test } from '@playwright/test'
import { cleanup, launchApp, setupPassword, skipOnboarding } from './helpers'

test('a short, zoomed record keeps its draft and both panes reachable by keyboard', async () => {
  test.setTimeout(120_000)
  const ctx = await launchApp()
  try {
    const { window: page, electronApp } = ctx
    await setupPassword(page, 'Only for a temporary profile 59!')
    await skipOnboarding(page)
    await page.getByRole('grid').waitFor()
    const { active, archived } = await page.evaluate(async () => {
      type Api = { invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }
      const { api } = window as unknown as { api: Api }
      async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
        const reply = await api.invoke(channel, ...args)
        if (!reply.ok) throw new Error(reply.error)
        return reply.data as T
      }
      await invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
      const [{ id }] = await invoke<[{ id: number }]>('grid:get-all')
      const { columns } = await invoke<{ columns: { id: number; is_name_column: number }[] }>('grid:get-full', id)
      const name = columns.find(c => c.is_name_column === 1)!.id
      const active = await invoke<number>('row:create', id)
      const archived = await invoke<number>('row:create', id)
      await invoke('cell:update', active, name, 'Avery Green')
      await invoke('case-log:create', active, 'Spoke with Avery about the new schedule. Send the updated timetable before the next meeting.', 'note', null)
      await invoke('cell:update', archived, name, 'Pat Wilson')
      await invoke('row:archive', archived, 'Moved away. '.repeat(12))
      return { active, archived }
    })
    await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
    const open = (id: number) => page.evaluate(row => { location.hash = '#/profile/' + row }, id)
    const resize = (zoom: number) => electronApp.evaluate(({ BrowserWindow }, factor) => {
      const win = BrowserWindow.getAllWindows()[0]!
      if (factor === 1) win.setSize(1280, 800)
      else win.setSize(900, 600)
      win.webContents.setZoomFactor(factor)
    }, zoom)
    await open(active)
    const heading = page.getByRole('heading', { name: 'Avery Green' })
    const scratch = page.locator('[data-tour="scratch-pad"]')
    const jump = page.getByRole('button', { name: /^Go to (checklist and )?scratch notes$/ })
    const note = page.locator('[data-tour="add-note"]')
    const editor = page.locator('#note-text-' + active)
    const entry = page.getByRole('article').filter({ hasText: 'Spoke with Avery' })
    await expect(heading).toBeVisible()
    await expect(entry).toBeVisible()
    await expect(entry.getByRole('button', { name: 'Show more' })).toHaveCount(0)
    await expect(jump).toBeHidden()
    expect((await scratch.boundingBox())!.x).toBeLessThan((await heading.boundingBox())!.x)
    await note.click()
    await editor.fill('A draft that stays put.')
    const original = await editor.elementHandle()
    for (const zoom of [1.5, 2]) {
      await resize(zoom)
      await expect(jump).toBeVisible()
      await jump.focus()
      await page.keyboard.press('Tab')
      await expect(page.locator('[data-testid="unsent-note-chip"]:focus, button[aria-label^="Star this "]:focus')).toBeInViewport()
      await jump.press('Enter')
      const top = page.getByRole('button', { name: 'Back to top' })
      await expect(top).toBeFocused()
      await expect(top).toBeInViewport()
      await page.keyboard.press('Tab')
      await expect(page.locator('[data-tour="checklist"] :focus, [data-tour="scratch-pad"] :focus')).toBeInViewport()
      await top.press('Enter')
      await expect(page.getByRole('button', { name: 'Back to Members', exact: true })).toBeFocused()
      await note.press('Enter')
      await expect(editor).toBeFocused()
      await expect(editor).toBeInViewport()
      expect((await editor.boundingBox())!.width).toBeGreaterThan(200)
    }
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    await expect.poll(() => entry.evaluate(el => el.clientWidth)).toBeLessThan(270)
    await expect.poll(() => entry.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await entry.getByRole('button', { name: 'Show more' }).click()
    await expect(entry.getByRole('button', { name: 'Show less' })).toBeVisible()
    await entry.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('article').getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Collapse sidebar' }).click()
    await resize(1)
    await expect(jump).toBeHidden()
    await expect(editor).toHaveValue('A draft that stays put.')
    expect(await original!.evaluate(el => el.isConnected)).toBe(true)
    await resize(2)
    await open(archived)
    await expect(page.getByRole('button', { name: 'Unarchive', exact: true })).toBeVisible()
    await note.press('Enter')
    await expect(page.locator('#note-text-' + archived)).toBeInViewport()
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    await page.evaluate(() => { location.hash = '#/help' })
    const write = page.getByRole('button', { name: 'Write a help note for this setup…' })
    await write.focus()
    await expect(write).toBeInViewport({ ratio: 1 })
    await expect.poll(() => write.evaluate(el => {
      const scroller = el.closest('.overflow-y-auto')!
      return scroller.scrollWidth - scroller.clientWidth
    })).toBeLessThanOrEqual(1)
  } finally {
    await cleanup(ctx)
  }
})
