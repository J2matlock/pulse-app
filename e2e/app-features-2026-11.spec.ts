/**
 * Acceptance spec for four features template builders asked for (app
 * features 2026-11), driven with the made-up library template
 * (tests/fixtures/templates/library.pulse) and its sample data:
 *   a. a form adds an amount on to a linked book's fines ("Add this amount on");
 *   b. a form that adds a book also moves the linked desk entry along its
 *      board, with the stage's date, undo and redo;
 *   c. a deadline rule reads how often from a number on each book;
 *   d. reports: the next N days, "Match any of these", a column one link
 *      away, and deadlines over two lists.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/app-features-2026-11.spec.ts`.
 * Screenshots go to SHOTS_DIR (default: test-results/app-features-2026-11).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, TEMPLATE_FIXTURES, type AppContext } from './helpers'

const PASSWORD = 'FeaturesPassword123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'app-features-2026-11')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function go(hash: string): Promise<void> {
  await page.evaluate(h => { window.location.hash = h }, hash)
  await page.waitForTimeout(700)
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

/** A list's records as { column name: stored value }, with the row id and the column ids */
async function listRecords(listName: string): Promise<{ gridId: number; columns: Record<string, number>; rows: Array<{ id: number; cells: Record<string, string> }> }> {
  const grids = await invoke<Array<{ id: number; name: string }>>('grid:get-all')
  const g = grids.find(x => x.name === listName)
  if (!g) throw new Error(`No list ${listName}`)
  const full = await invoke<{ columns: Array<{ id: number; name: string }>; rows: Array<Record<string, unknown>> }>('grid:get-full', g.id)
  return {
    gridId: g.id,
    columns: Object.fromEntries(full.columns.map(c => [c.name, c.id])),
    rows: full.rows.map(r => ({ id: r.row_id as number, cells: Object.fromEntries(full.columns.map(c => [c.name, String(r[`col_${c.id}`] ?? '')])) })),
  }
}
async function record(listName: string, key: string, value: string) {
  const list = await listRecords(listName)
  const rec = list.rows.find(r => r.cells[key] === value)
  if (!rec) throw new Error(`No ${value} in ${listName}`)
  return { ...rec, gridId: list.gridId, columns: list.columns }
}

const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const todayIso = () => isoOf(new Date())
const plusMonths = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  const last = new Date(y, m - 1 + n + 1, 0).getDate()
  return isoOf(new Date(y, m - 1 + n, Math.min(d, last)))
}

/** The Forms dialog of a list, from its sidebar menu (Books, Members, Desk log in that order) */
async function openForms(index: number, name: RegExp) {
  await go('#/grid')
  await page.getByRole('button', { name: 'List options' }).nth(index).click()
  await page.getByRole('menuitem', { name: /^Forms/ }).click()
  const forms = page.getByRole('dialog', { name })
  await expect(forms).toBeVisible()
  return forms
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, TEMPLATE_FIXTURES.library)
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('a. a form adds an amount on to the linked book\'s fines, once, and undo takes it off', async () => {
  const forms = await openForms(2, /Forms for Desk log/)
  await forms.getByRole('button', { name: 'Edit' }).click()
  const builder = page.getByRole('dialog', { name: /Edit form: Renew and pay/ })
  await expect(builder).toBeVisible()
  const how = builder.getByLabel('What to do with this answer').nth(1)
  await how.selectOption({ label: 'Add this amount on' })
  await expect(builder.getByText('Also adds this on to Fines owed on the book, once, when the amount is first entered.')).toBeVisible()
  await snap('a1-builder-add-on')
  await builder.getByRole('button', { name: 'Save form' }).click()
  await forms.getByRole('button', { name: 'Close' }).click()

  const atlas = await record('Books', 'Title', 'A Short Atlas')
  expect(Number(atlas.cells['Fines owed'])).toBe(1.25)
  await go(`#/profile/${atlas.id}`)
  const block = page.getByRole('region', { name: 'Desk log', exact: true })
  await block.scrollIntoViewIfNeeded()
  await block.getByRole('button', { name: 'New', exact: true }).click()
  await block.getByRole('button', { name: 'Renew and pay' }).click()
  const dialog = page.getByRole('dialog', { name: 'Renew and pay' })
  await expect(dialog.getByText('Also adds this on to Fines owed on the book')).toBeVisible()
  await dialog.getByLabel('Entry').fill('Late fee')
  await dialog.getByLabel('Paid').fill('2.5')
  await dialog.getByRole('button', { name: /^Add / }).click()
  await expect(dialog).toBeHidden()
  expect(Number((await record('Books', 'Title', 'A Short Atlas')).cells['Fines owed'])).toBe(3.75)
  await snap('a2-added-on')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => Number((await record('Books', 'Title', 'A Short Atlas')).cells['Fines owed'])).toBe(1.25)
})

test('b. a form that adds a book moves the linked desk entry to Done, with its date; undo and redo', async () => {
  const forms = await openForms(0, /Forms for Books/)
  await forms.getByRole('button', { name: /New form/ }).click()
  const builder = page.getByRole('dialog', { name: /form/i }).last()
  await builder.getByLabel('Form name').fill('Shelve a new copy')
  await builder.getByRole('group', { name: 'Add to the form' }).getByRole('button', { name: 'Title' }).click()
  await builder.getByText(/^Also move a linked/).click()
  await builder.getByLabel('Link to follow for the move').selectOption({ label: 'Desk log' })
  await builder.getByRole('combobox', { name: /^Also move the linked .* to$/ }).selectOption('Done')
  await builder.getByRole('checkbox', { name: 'Open', exact: true }).check()
  await expect(builder.getByTestId('form-move-sentence')).toContainText('to Done when it is now in Open, as if it were dragged there on the board')
  await snap('b1-builder-move')
  await builder.getByRole('button', { name: 'Save form' }).click()
  await forms.getByRole('button', { name: 'Close' }).click()

  const entry = await record('Desk log', 'Entry', 'Atlas spine is loose')
  expect(entry.cells.Status).toBe('Open')
  expect(entry.cells['Closed on']).toBe('')
  // From the entry's page: a new book, linked back to this entry, moves it along its board
  await go(`#/profile/${entry.id}`)
  const block = page.getByRole('region', { name: 'Book', exact: true })
  await block.scrollIntoViewIfNeeded()
  await block.getByRole('button', { name: 'New', exact: true }).click()
  await block.getByRole('button', { name: 'Shelve a new copy' }).click()
  const dialog = page.getByRole('dialog', { name: 'Shelve a new copy' })
  await expect(dialog.getByTestId('form-move-text')).toHaveText(/Also moves the linked .* to Done when it is now in Open\./)
  await dialog.getByLabel('Title').fill('A Short Atlas (second copy)')
  await dialog.getByRole('button', { name: /^Add / }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await record('Desk log', 'Entry', 'Atlas spine is loose')).cells.Status).toBe('Done')
  expect((await record('Desk log', 'Entry', 'Atlas spine is loose')).cells['Closed on']).toBe(todayIso())
  await snap('b2-moved')

  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await record('Desk log', 'Entry', 'Atlas spine is loose')).cells.Status).toBe('Open')
  expect((await record('Desk log', 'Entry', 'Atlas spine is loose')).cells['Closed on']).toBe('')
  await page.locator('main').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(async () => (await record('Desk log', 'Entry', 'Atlas spine is loose')).cells.Status).toBe('Done')
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await record('Desk log', 'Entry', 'Atlas spine is loose')).cells.Status).toBe('Open')
})

test('c. a deadline rule reads how often from a number on each book, and a changed number re-times it', async () => {
  await go('#/settings?tab=alerts')
  const row = page.locator('div', { has: page.getByText('Yearly check', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).last()
  await row.getByRole('button', { name: 'Edit' }).click()
  const editor = page.getByRole('dialog', { name: 'Edit deadline rule' })
  await expect(editor).toBeVisible()
  await editor.getByLabel(/can say how often, in a number column/).check()
  await editor.getByLabel('How often comes from').selectOption({ label: 'Times lent' })
  await editor.getByLabel('How often is counted in').selectOption('months')
  await expect(editor.getByTestId('rule-preview')).toContainText('every')
  await snap('c1-rule-editor')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toBeHidden()
  await expect(page.getByText('Every Times lent months (12 when blank)')).toBeVisible()

  const clouds = await record('Books', 'Title', 'Counting Clouds')
  const checked = clouds.cells['Last checked']
  const due = async () => (await invoke<Array<{ column_id: number; due: string }>>('deadlines:get', { rowIds: [clouds.id] })).find(d => d.column_id === clouds.columns['Last checked'])?.due
  // Times lent is 5: due 5 months after it was last checked
  expect(await due()).toBe(plusMonths(checked, 5))
  await invoke('cell:update', clouds.id, clouds.columns['Times lent'], '2')
  expect(await due()).toBe(plusMonths(checked, 2))
  // Blank: the rule's own year
  await invoke('cell:update', clouds.id, clouds.columns['Times lent'], null)
  expect(await due()).toBe(plusMonths(checked, 12))
})

test('d. reports: next N days, match any, a column one link away and deadlines over two lists', async () => {
  await go('#/reports')
  await page.getByRole('button', { name: 'New report' }).click()
  const step1 = page.getByRole('region', { name: /Which list, and what to count/ })
  await step1.locator('select').first().selectOption({ label: 'Books' })
  await page.waitForTimeout(500)
  // The borrower's columns, one link away
  await expect(page.getByTestId('report-link-notes')).toContainText('Columns of the linked Members are offered below, under "Linked Borrower".')
  await page.getByLabel('Add a column').selectOption({ label: 'Title' })
  await page.getByLabel('Add a column').selectOption({ label: 'Borrower: Name' })
  const table = page.locator('table').first()
  await expect(table.getByRole('columnheader', { name: /Borrower: Name/ })).toBeVisible()
  await expect(table.getByText('Ada Fernwood').first()).toBeVisible()
  // Any of two filters
  await page.getByRole('button', { name: /Add a filter/ }).click()
  await page.getByLabel('Filter 1 field').selectOption({ label: 'Borrower: Name' })
  await page.getByLabel('Filter 1 condition').selectOption({ label: 'is empty' })
  await page.getByRole('button', { name: /Add a filter/ }).click()
  await page.getByLabel('Filter 2 field').selectOption({ label: 'Title' })
  await page.getByLabel('Filter 2 condition').selectOption({ label: 'contains' })
  await page.getByLabel('Filter 2 value').fill('Lighthouse')
  await page.getByRole('radio', { name: 'Match any of these' }).check()
  await expect(page.getByText(/\(any of these\)/)).toBeVisible()
  // Counting Clouds and A Short Atlas have no borrower... A Short Atlas only; plus the Lighthouse Keeper
  await expect(page.getByText(/· \d+ matched/)).toBeVisible()
  await snap('d1-linked-and-any')

  // Deadlines over Books and Members, in the next 400 days
  await page.getByRole('radio', { name: 'Deadlines' }).check()
  await page.getByRole('checkbox', { name: 'Members', exact: true }).check()
  await page.waitForTimeout(600)
  await page.getByLabel('Date range field').selectOption({ label: 'Due date' })
  await page.getByLabel('Date range', { exact: true }).selectOption({ label: 'Next … days (you choose)' })
  await page.getByLabel('How many days').fill('400')
  await expect(page.getByText(/in Books and Members, in the next 400 days/)).toBeVisible()
  await expect(table.getByRole('cell', { name: 'Members', exact: true }).first()).toBeVisible()
  await expect(table.getByRole('cell', { name: 'Books', exact: true }).first()).toBeVisible()
  await snap('d2-two-lists')
  await page.getByLabel('Report name').fill('Due in the next 400 days')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved "Due in the next 400 days"')).toBeVisible()
})
