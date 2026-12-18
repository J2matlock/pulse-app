/**
 * Template files at first run (Pulse ships no examples of its own): the
 * made-up library file (tests/fixtures/templates/library.pulse) opened from
 * setup's "Open a template file…" with the file chooser stubbed.
 *   a. sample data comes ticked, the lists arrive with sample records, and
 *      "Remove sample data" takes them away but keeps one the test edited;
 *   b. a copy that says who it was made for shows "Made for …" in the dialog
 *      and afterwards in Settings;
 *   c. a damaged file is refused with a plain message, back on the start step;
 *   d. the file's required columns are required here: a sample member with no
 *      phone shows "Missing" in the list and is on the missing-information card.
 *
 * Run with `npm run test:e2e -- e2e/template-files.spec.ts` (needs a build).
 * Screenshots go to SHOTS_DIR (default: test-results/template-files).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { launchApp, setupPassword, startSetup, finishSetup, openTemplateInSetup, mockFileDialog, cleanup, TEMPLATE_FIXTURES, type AppContext } from './helpers'

const PASSWORD = 'TemplatePassword123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'template-files')
const MADE_FOR = 'Riverside Branch Library'

test.setTimeout(120_000)

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx); ctx = undefined })
test.beforeAll(() => { mkdirSync(SHOTS, { recursive: true }) })

async function snap(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/** A fresh install at "How do you want to start?" */
async function toStart(): Promise<{ ctx: AppContext; page: Page }> {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  return { ctx, page }
}

/** A list's records as { column name: value }, read through the app's own channels */
async function records(page: Page, listName: string): Promise<Array<{ id: number; cells: Record<string, string> }>> {
  return page.evaluate(async (wanted) => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const g = grids.find(x => x.name === wanted)
    if (!g) throw new Error(`No list ${wanted}`)
    const full = (await api.invoke('grid:get-full', g.id)).data as { columns: Array<{ id: number; name: string }>; rows: Array<Record<string, unknown>> }
    return full.rows.map(r => ({ id: r.row_id as number, cells: Object.fromEntries(full.columns.map(c => [c.name, String(r[`col_${c.id}`] ?? '')])) }))
  }, listName)
}

async function quietReminders(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (window as unknown as { api: Api }).api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
}

test('a. first run: open the library file, sample data ticked, lists with sample records, then remove them but keep an edited one', async () => {
  const { ctx: c, page } = await toStart()
  await expect(page.getByRole('button', { name: /example/i })).toHaveCount(0)
  await snap(page, 'a1-setup-start')

  const dialog = await openTemplateInSetup(c.electronApp, page, TEMPLATE_FIXTURES.library)
  await expect(dialog.getByRole('heading', { name: 'Neighborhood library' })).toBeVisible()
  const sample = dialog.getByRole('checkbox', { name: /add sample data/i })
  await expect(sample).toBeChecked()
  for (const list of ['Books', 'Members', 'Desk log']) await expect(dialog.getByText(list, { exact: true })).toBeVisible()
  await expect(dialog.getByTestId('starter-made-for')).toHaveCount(0)
  await snap(page, 'a2-template-dialog')
  await dialog.getByRole('button', { name: /^add$/i }).click()
  await finishSetup(page)
  await quietReminders(page)

  // Every list is in the sidebar, with the file's sample records
  for (const list of ['Books', 'Members', 'Desk log']) await expect(page.getByRole('button', { name: list, exact: true }).first()).toBeVisible()
  expect((await records(page, 'Books')).map(r => r.cells.Title).sort()).toEqual(['A Short Atlas', 'Counting Clouds', 'Rivers of the North', 'The Lighthouse Keeper'])
  expect(await records(page, 'Members')).toHaveLength(3)
  // The file's three desk entries, plus the older ones Pulse makes up around them for the reports
  const desk = (await records(page, 'Desk log')).map(r => r.cells.Entry)
  for (const e of ['Renewed The Lighthouse Keeper', 'Atlas spine is loose', 'Lost card']) expect(desk).toContain(e)
  await page.getByRole('button', { name: 'Books', exact: true }).first().click()
  await expect(page.locator('[role="grid"]').getByText('Counting Clouds')).toBeVisible()
  await snap(page, 'a3-books-with-samples')

  // The person makes one sample book their own
  const clouds = (await records(page, 'Books')).find(r => r.cells.Title === 'Counting Clouds')!
  await page.evaluate(async (rowId) => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const books = grids.find(g => g.name === 'Books')!
    const full = (await api.invoke('grid:get-full', books.id)).data as { columns: Array<{ id: number; name: string }> }
    const title = full.columns.find(col => col.name === 'Title')!
    const res = await api.invoke('cell:update', rowId, title.id, 'Counting Clouds (our copy)', null)
    if (!res.ok) throw new Error(res.error)
  }, clouds.id)

  // Settings > Data > Remove sample data
  await page.evaluate(() => { window.location.hash = '#/settings?tab=data' })
  await page.getByRole('button', { name: 'Remove sample data' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Remove sample data?' })
  await expect(confirm).toBeVisible()
  await snap(page, 'a4-remove-sample-data')
  await confirm.getByRole('button', { name: 'Remove sample data' }).click()
  await expect(confirm).toBeHidden()

  await expect.poll(async () => (await records(page, 'Books')).map(r => r.cells.Title)).toEqual(['Counting Clouds (our copy)'])
  expect(await records(page, 'Members')).toHaveLength(0)
  expect(await records(page, 'Desk log')).toHaveLength(0)
  // Nothing is left to remove
  await expect(page.getByRole('button', { name: 'Remove sample data' })).toHaveCount(0)
})

test('b. a file made for someone says so in the dialog, and Settings shows it afterwards', async () => {
  const { ctx: c, page } = await toStart()
  const copy = join(c.dataDir, 'made-for.pulse')
  writeFileSync(copy, JSON.stringify({ ...JSON.parse(readFileSync(TEMPLATE_FIXTURES.library, 'utf8')), madeFor: `  ${MADE_FOR}  ` }))

  const dialog = await openTemplateInSetup(c.electronApp, page, copy)
  await expect(dialog.getByTestId('starter-made-for')).toHaveText(`Made for ${MADE_FOR}`)
  await snap(page, 'b1-made-for-dialog')
  await dialog.getByRole('button', { name: /^add$/i }).click()
  await finishSetup(page)
  await quietReminders(page)

  await page.evaluate(() => { window.location.hash = '#/settings?tab=about' })
  await expect(page.getByTestId('about-made-for')).toHaveText(`This setup was made for ${MADE_FOR}`)
  await snap(page, 'b2-about')
  await page.getByRole('tab', { name: 'Words & features' }).click()
  await expect(page.getByTestId('workspace-made-for')).toHaveText(`This setup was made for ${MADE_FOR}`)
  await page.getByTestId('workspace-made-for').scrollIntoViewIfNeeded()
  await snap(page, 'b3-words-and-features')
})

test('c. a damaged file is refused with a plain message, and setup stays at the start', async () => {
  const { ctx: c, page } = await toStart()
  const broken = join(c.dataDir, 'broken.pulse')
  writeFileSync(broken, readFileSync(TEMPLATE_FIXTURES.library, 'utf8').slice(0, 400))
  await mockFileDialog(c.electronApp, [broken])
  await page.getByRole('button', { name: /open a template file/i }).click()

  await expect(page.getByRole('alert')).toHaveText("This isn't a Pulse template file. Choose a file whose name ends in .pulse.")
  await expect(page.getByRole('heading', { name: /how do you want to start/i })).toBeVisible()
  await expect(page.locator('#starter-title')).toHaveCount(0)
  await snap(page, 'c1-refused')
  // The other ways to start are still there
  await expect(page.getByRole('button', { name: /start blank/i })).toBeVisible()
  await expect(page.getByRole('button', { name: /bring in a spreadsheet/i })).toBeVisible()
})

test('d. a required column the file marks shows "Missing" when blank, and the missing-information card lists it', async () => {
  const { ctx: c, page } = await toStart()
  const dialog = await openTemplateInSetup(c.electronApp, page, TEMPLATE_FIXTURES.library)
  await dialog.getByRole('button', { name: /^add$/i }).click()
  await finishSetup(page)
  await quietReminders(page)

  // Clover Marsh came without a phone, and the file says Phone must be filled in
  const clover = (await records(page, 'Members')).find(r => r.cells.Name === 'Clover Marsh')!
  expect(clover.cells.Phone).toBe('')
  await page.getByRole('button', { name: 'Members', exact: true }).first().click()
  const grid = page.locator('[role="grid"]')
  const row = grid.locator('[role="row"]', { hasText: 'Clover Marsh' })
  await expect(row).toBeVisible()
  await expect(row.getByText('Missing', { exact: true }).first()).toBeVisible()
  // Members who have a phone don't
  await expect(grid.locator('[role="row"]', { hasText: 'Ada Fernwood' }).getByText('Missing', { exact: true })).toHaveCount(0)
  await snap(page, 'd1-missing-in-list')

  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  const notice = page.getByText(/missing required information/)
  await expect(notice).toBeVisible()
  await page.getByRole('button', { name: 'Review' }).click()
  const report = page.getByRole('dialog', { name: 'Missing information' })
  await expect(report).toBeVisible()
  await expect(report.getByText('Clover Marsh')).toBeVisible()
  await expect(report.getByText(/missing Phone/)).toBeVisible()
  await snap(page, 'd2-missing-information')
})


test('an operating system open waits its turn, and a differently named update needs its own approval', async () => {
  const { ctx: c, page } = await toStart()
  const fixture = (version: number, madeFor: string, terms: string) => {
    const copy = join(c.dataDir, `review-v${version}.pulse`)
    const file = join(__dirname, '..', 'tests', 'fixtures', 'templates', `puppet-workshop-v${version}.pulse`)
    writeFileSync(copy, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), madeFor, terms }))
    return copy
  }
  const oldName = 'Creekside Workshop'
  const newName = 'Orchard Workshop'
  const first = fixture(1, oldName, 'Original setup terms')
  const second = fixture(2, newName, 'New setup terms')
  const openInOs = (path: string) => c.electronApp.evaluate(({ app }, file) => {
    app.emit('second-instance', {}, ['Pulse', file], process.cwd(), {})
  }, path)
  const preview = await openTemplateInSetup(c.electronApp, page, TEMPLATE_FIXTURES.library)
  await expect(preview.getByText('Books', { exact: true }).first()).toBeVisible()
  await openInOs(first)
  await expect(page.getByText(/Finish with this template first/).first()).toBeVisible()
  await expect(preview.getByText('Books', { exact: true }).first()).toBeVisible()
  await expect(preview.getByTestId('starter-made-for')).toHaveCount(0)
  await preview.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(preview.getByTestId('starter-made-for')).toContainText(oldName)
  await expect(preview.getByText('Puppets', { exact: true }).first()).toBeVisible()
  await expect(preview.getByText('Books', { exact: true })).toHaveCount(0)
  await preview.getByRole('button', { name: /^add$/i }).click()
  await finishSetup(page)
  await quietReminders(page)
  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  const name = page.getByTestId('workspace-made-for')
  await expect(name).toContainText(oldName)
  await openInOs(second)
  await expect(preview.getByTestId('starter-made-for')).toContainText(newName)
  await expect(preview.getByRole('button', { name: /Add as new/ })).toBeDisabled()
  await preview.getByRole('checkbox', { name: /I checked the name and terms/ }).check()
  await expect(preview.getByRole('button', { name: /Add as new/ })).toBeEnabled()
  await preview.getByRole('button', { name: 'Update this setup…' }).click()
  const plan = page.getByRole('dialog', { name: 'Update this setup' })
  const confirm = plan.getByRole('button', { name: 'Update', exact: true })
  await expect(confirm).toBeDisabled()
  const approval = plan.getByRole('checkbox', { name: /I checked the name and terms/ })
  await expect(approval).not.toBeChecked()
  await expect(approval).toHaveAccessibleDescription(/Creekside Workshop.*Orchard Workshop.*license terms.*whole workspace/i)
  await plan.getByText('Read your current terms').click()
  await expect(plan.getByText('Original setup terms')).toBeVisible()
  await approval.check()
  await expect(confirm).toBeEnabled()
  await confirm.click()
  const finished = page.getByRole('dialog', { name: 'Your setup is updated' })
  await expect(finished).toBeVisible({ timeout: 20000 })
  await expect(finished.getByTestId('update-backup-path')).toHaveText(/\.pulse-backup$/)
  await expect(name).toContainText(newName)
  await finished.getByRole('button', { name: 'Undo the update' }).click()
  await expect(page.getByRole('heading', { name: 'Update undone' })).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(name).toContainText(oldName)
  await expect(page.getByTestId('workspace-template-version')).toContainText('version 1')
})
