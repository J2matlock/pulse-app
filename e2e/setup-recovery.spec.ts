import { expect, test, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  cleanup, finishSetup, launchApp, mockFileDialog, setupPassword, startSetup,
  unlockApp, waitForLockScreen, type AppContext,
} from './helpers'

const PASSWORD = 'First list recovery test 25!'
const ROWS: Array<[string, string]> = [['Lio Quill', '2099-01-11'], ['Sam Grove', '2099-03-12'], ['Lee Tam', '2099-05-13']]

test.setTimeout(120_000)
let ctx: AppContext | undefined
test.afterEach(async () => {
  if (ctx) await cleanup(ctx)
  ctx = undefined
})

async function verifyImportedList(page: Page) {
  await page.evaluate(() => { window.location.hash = '#/grid' })
  const grid = page.getByRole('grid')
  for (const [name] of ROWS) {
    await expect(grid.getByText(name, { exact: true })).toBeVisible({ timeout: 15_000 })
  }
  // Check the stored dates, regardless of the date format set on this computer.
  const saved = await page.evaluate(async () => {
    type Api = { invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data: unknown }> }
    const { api } = window as unknown as { api: Api }
    const lists = await api.invoke('grid:get-all')
    const members = lists.data as Array<{ id: number; name: string }>
    if (!lists.ok || members.length !== 1 || members[0]?.name !== 'Members') throw new Error('Expected just the imported Members list')
    const result = await api.invoke('grid:get', members[0].id)
    if (!result.ok) throw new Error('Could not open Members')
    const { columns, rows } = result.data as {
      columns: Array<{ id: number; name: string; config: string; is_name_column: number }>
      rows: Array<Record<string, unknown>>
    }
    const name = columns.find(c => c.is_name_column)
    const date = columns.find(c => c.name === 'Due date')
    if (!name || !date) throw new Error('Missing name or date column')
    return {
      values: rows.map(r => [r[`col_${name.id}`], r[`col_${date.id}`]]),
      reminder: JSON.parse(date.config).alert_rule_id,
      ids: rows.map(r => r.row_id),
    }
  })
  expect(saved.values).toHaveLength(ROWS.length)
  expect(saved.values).toEqual(expect.arrayContaining(ROWS))
  expect(saved.reminder).toBeGreaterThan(0)
  return saved.ids
}

test('locking after Import and before Done keeps the saved rows through setup and relaunch', async () => {
  ctx = await launchApp()
  const { window: page, electronApp, dataDir } = ctx
  await setupPassword(page, PASSWORD)
  expect(await startSetup(page)).toBe(true)
  const path = join(dataDir, 'Members.csv')
  writeFileSync(path, ['Name,Due date', ...ROWS.map(row => row.join(','))].join('\n'))
  await mockFileDialog(electronApp, [path])
  await page.getByRole('button', { name: /Bring in a spreadsheet/ }).click()
  const wizard = page.getByRole('dialog')
  await wizard.getByRole('button', { name: /browse.*file|drop.*file/i }).click()
  await wizard.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(wizard.getByRole('button', { name: 'Undo this import' })).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('ControlOrMeta+l')
  await waitForLockScreen(page)
  // unlockApp waits for the main navigation, which does not exist until setup finishes.
  await page.locator('input[type="password"]').fill(PASSWORD)
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.getByRole('heading', { name: 'Your spreadsheet is already here' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/saved 3 rows in “Members”/)).toBeVisible()
  await expect(wizard).toHaveCount(0)
  await page.getByLabel('Due date', { exact: true }).selectOption('due')
  await page.getByRole('button', { name: 'Finish' }).click()
  await finishSetup(page)
  const ids = await verifyImportedList(page)

  await electronApp.close()
  ctx = await launchApp({ dataDir })
  await unlockApp(ctx.window, PASSWORD)
  expect(await verifyImportedList(ctx.window)).toEqual(ids)
})

test('Start blank sends the keyboard to a new column and back to a conflicting name', async () => {
  ctx = await launchApp()
  const { window: page } = ctx
  await setupPassword(page, PASSWORD)
  expect(await startSetup(page)).toBe(true)
  await page.getByRole('button', { name: /Start blank/ }).click()
  await page.getByLabel('List name').fill('Members')
  const next = page.getByRole('button', { name: 'Continue' })
  await next.click()
  await expect(page.getByRole('heading', { name: 'What does it hold?' })).toBeFocused()
  await next.click()
  await expect(page.getByLabel('More than one')).toBeVisible()
  await next.click()
  await page.getByRole('button', { name: 'Add a column' }).press('Enter')
  const column = page.getByRole('textbox', { name: 'Column name' })
  await expect(column).toBeFocused()
  await page.keyboard.type('Phone')
  await page.keyboard.press('Tab')
  const type = page.getByLabel('Kind of column')
  await expect(type).toBeFocused()
  await type.selectOption('date')
  const create = page.getByRole('button', { name: 'Create list' })
  await create.click()
  await expect(page.getByRole('alert')).toContainText('already a column')
  await expect(column).toBeFocused()
  await column.fill('Review due')
  await create.click()
  await expect(page.getByLabel('Review due')).toBeVisible()
})
