/**
 * Acceptance spec for worked-out columns, built by hand in the app on a
 * made-up setup (tests/fixtures/templates/members-and-charges.pulse):
 * Members with meter readings, and Charges linked to them.
 *   a. a "Calculated" column typed in the formula box (with a mistake first,
 *      explained in plain words), shown as money;
 *   b. a "Summary of linked …" column: the total of the unpaid charges;
 *   c. an input edited in the list: the calculation follows;
 *   d. a linked record edited, archived (still counted by a total), trashed,
 *      and a link removed: the summary follows;
 *   e. a report and a letter read the same values;
 *   f. "How it's worked out…" from the cell's menu, and the header's warning
 *      when a column it uses is deleted (and Undo).
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/worked-out-columns.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, type AppContext } from './helpers'

const PASSWORD = 'WorkedOutPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'members-and-charges.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'worked-out-columns')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

interface Full { grid: { id: number }; columns: Array<{ id: number; name: string; is_name_column: number }>; hiddenColumns: Array<{ id: number; name: string; is_name_column: number }>; rows: Array<Record<string, unknown>> }
async function list(name: string): Promise<Full> {
  const grids = await call<Array<{ id: number; name: string }>>('grid:get-all')
  const g = grids.find(x => x.name === name)
  if (!g) throw new Error(`No list ${name}`)
  return call<Full>('grid:get-full', g.id)
}
const colId = (f: Full, name: string) => [...f.columns, ...f.hiddenColumns].find(c => c.name === name)!.id
const rowId = (f: Full, name: string) => {
  const nameCol = [...f.columns, ...f.hiddenColumns].find(c => c.is_name_column === 1)!
  const row = f.rows.find(r => r.display_name === name || r[`col_${nameCol.id}`] === name)
  if (!row) throw new Error(`No record ${name}`)
  return row.row_id as number
}

async function openList(name: string): Promise<Full> {
  const f = await list(name)
  await page.evaluate(() => { window.location.hash = '#/grid' })
  // The sidebar's button loads the list (again, when it's the open one)
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).first().click()
  await page.waitForSelector('[role="grid"]', { timeout: 15000 })
  await page.waitForTimeout(500)
  return f
}

/** A cell of the open list, by record and column name */
async function cell(listName: string, record: string, column: string) {
  const f = await list(listName)
  return page.locator(`[data-row-id="${rowId(f, record)}"][data-col-id="${colId(f, column)}"]`)
}

async function addColumnDialog(name: string, type: RegExp | string) {
  await page.getByRole('button', { name: /^Add column$/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a column' })
  await dialog.getByLabel('Column name').fill(name)
  const select = dialog.getByLabel('Type')
  const value = await select.locator('option').evaluateAll((opts, t) => {
    const re = typeof t === 'string' ? null : new RegExp(t.source)
    return (opts as HTMLOptionElement[]).find(o => re ? re.test(o.textContent ?? '') : o.textContent === t)?.value ?? ''
  }, typeof type === 'string' ? type : { source: type.source })
  await select.selectOption(value)
  return dialog
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1440, 900)
  })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('a. a calculated column, typed in the formula box, shown as money', async () => {
  await openList('Members')
  const dialog = await addColumnDialog('Bill', 'Calculated')
  const box = dialog.getByLabel('Work out')
  await box.fill('(This reading - Last readng) × Rate')
  await expect(dialog.getByTestId('formula-error')).toHaveText('We don\'t know a column called “Last readng”.')
  await box.fill('(This reading - Last reading) × Rate')
  await expect(dialog.getByTestId('formula-ok')).toBeVisible()
  await dialog.getByLabel('Show it as').selectOption('currency')
  await snap('a1-formula-box')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(await cell('Members', 'Ann Example', 'Bill')).toHaveText('$37.50')
  // A blank reading: nothing to work out
  await expect(await cell('Members', 'Ben Sample', 'Bill')).toHaveText('—')
  await snap('a2-bill-column')
})

test('b. a summary of linked charges: the total of the unpaid ones', async () => {
  const dialog = await addColumnDialog('Unpaid', /^Summary of linked /)
  await dialog.getByLabel('Linked through').selectOption({ label: 'Charges (Charges)' })
  await dialog.getByLabel('Show').selectOption('total')
  await dialog.getByLabel('Add up').selectOption({ label: 'Amount' })
  await dialog.getByRole('switch', { name: 'Count only some of them' }).click()
  await dialog.getByLabel('Where', { exact: true }).selectOption({ label: 'Paid' })
  await dialog.getByLabel('Is or is not').selectOption('is_not')
  await expect(dialog.getByTestId('summary-explained')).toContainText('The total of “Amount” on the')
  await expect(dialog.getByTestId('summary-explained')).toContainText('“Paid” is not ticked')
  await snap('b1-summary-editor')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(await cell('Members', 'Ann Example', 'Unpaid')).toHaveText('$40.00')
  await expect(await cell('Members', 'Ben Sample', 'Unpaid')).toHaveText('$15.00')
  // Nobody types into it: double-click opens no box
  await (await cell('Members', 'Ann Example', 'Unpaid')).dblclick()
  await expect((await cell('Members', 'Ann Example', 'Unpaid')).locator('input')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await snap('b2-unpaid-column')
})

test('c. editing an input in the list: the calculation follows', async () => {
  const reading = await cell('Members', 'Ann Example', 'This reading')
  await reading.dblclick()
  const input = page.locator('[role="grid"] input:focus')
  await input.fill('1300')
  await input.press('Enter')
  await expect(await cell('Members', 'Ann Example', 'Bill')).toHaveText('$45.00')
  // The first edit to a sample record asks whether it's real now
  await page.getByRole('button', { name: 'No, it\'s just a sample' }).click({ timeout: 3000 }).catch(() => {})
  // Undo puts the reading, and so the bill, back (focus is back on the cell after Enter)
  await page.keyboard.press('Control+z')
  await expect(await cell('Members', 'Ann Example', 'Bill')).toHaveText('$37.50')
})

test('d. editing, archiving and unlinking linked charges: the summary follows', async () => {
  // Locker paid, on the Charges list
  await openList('Charges')
  await (await cell('Charges', 'Locker', 'Paid')).click()
  await page.getByRole('button', { name: 'No, it\'s just a sample' }).click({ timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(300)
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Unpaid')).toHaveText('$0.00')
  // Not paid after all
  const charges = await list('Charges')
  await call('cell:update', rowId(charges, 'Locker'), colId(charges, 'Paid'), 'false', null)
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Unpaid')).toHaveText('$40.00')
  // A total counts archived charges by default ("Also count archived", so archiving an old
  // charge doesn't change a balance); only the Trash takes one out, and restoring puts it back
  await call('row:archive', rowId(charges, 'Locker'))
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Unpaid')).toHaveText('$40.00')
  await call('row:unarchive', rowId(charges, 'Locker'))
  await call('row:delete', rowId(charges, 'Locker'))
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Unpaid')).toHaveText('$0.00')
  await call('row:restore-deleted', rowId(charges, 'Locker'))
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Unpaid')).toHaveText('$40.00')
  // Ben's guest pass unlinked from his page: his total drops at once
  const members = await list('Members')
  await page.evaluate(id => { window.location.hash = `#/profile/${id}` }, rowId(members, 'Ben Sample'))
  await expect(page.getByText('$15.00').first()).toBeVisible({ timeout: 10000 })
  const linkType = (await call<Array<{ id: number; label_backward: string }>>('links:types-get-all')).find(t => t.label_backward === 'Charges')!
  await call('links:remove', linkType.id, rowId(charges, 'Guest pass'), rowId(members, 'Ben Sample'))
  await openList('Members')
  await expect(await cell('Members', 'Ben Sample', 'Unpaid')).toHaveText('$0.00')
  await snap('d1-after-linked-edits')
})

test('e. a report and a letter read the same values', async () => {
  const members = await list('Members')
  const unpaid = colId(members, 'Unpaid'), bill = colId(members, 'Bill')
  const report = await call<{ rows: Array<Record<string, unknown>>; totals: Record<string, unknown> }>('reports:run', members.grid.id, {
    source: 'records', filters: [{ field: `col:${unpaid}`, operator: 'gt', value: '0' }], groupBy: [], values: [{ fn: 'sum', field: `col:${unpaid}` }, { fn: 'sum', field: `col:${bill}` }],
  })
  expect(Object.values(report.totals)).toEqual(expect.arrayContaining([40, 37.5]))
  const letters = await call<Array<{ id: number; name: string }>>('letter-template:get-all')
  const statement = letters.find(l => l.name === 'Statement')!
  const letter = await call<{ text: string; unknown: string[] }>('letter-template:generate', statement.id, rowId(members, 'Ann Example'), members.grid.id)
  expect(letter.unknown).toEqual([])
  expect(letter.text).toContain('Ann Example owes $40.00. Electric: $37.50.')
  // The report on screen: Reports → New report is its own spec; here the saved one opens with the numbers
  const saved = await call<{ id: number }>('reports:save', { name: 'What members owe', gridId: members.grid.id, config: { source: 'records', filters: [], groupBy: [], values: [{ fn: 'sum', field: `col:${unpaid}` }] } })
  expect(saved.id).toBeGreaterThan(0)
  await page.evaluate(() => { window.location.hash = '#/reports' })
  await page.getByText('What members owe').first().click()
  await expect(page.getByText('$40.00').first()).toBeVisible({ timeout: 10000 })
  await snap('e1-report')
})

test('f. how it is worked out, and a warning when a column it uses is deleted', async () => {
  await openList('Members')
  const bill = await cell('Members', 'Ann Example', 'Bill')
  await expect(bill.getByTestId('worked-out-value')).toHaveAttribute('title', /Worked out from \(This reading − Last reading\) × Rate, as money/)
  await bill.click({ button: 'right' })
  await page.getByRole('button', { name: 'How it\'s worked out…' }).click()
  const how = page.getByRole('dialog', { name: 'How “Bill” is worked out' })
  await expect(how.getByLabel('Work out')).toHaveValue('(This reading − Last reading) × Rate')
  await how.getByRole('button', { name: 'Cancel' }).click()

  // Delete Rate: Bill shows nothing and its header says why
  const members = await list('Members')
  await call('column:delete', colId(members, 'Rate'))
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Bill')).toHaveText('—')
  await expect(page.getByTestId('worked-out-problem')).toHaveCount(1)
  await snap('f1-broken-recipe')
  // Back from the Trash: worked out again
  const deleted = await call<Array<{ id: number; name: string }>>('column:deleted-list', members.grid.id)
  await call('column:restore', deleted.find(d => d.name === 'Rate')!.id)
  await openList('Members')
  await expect(await cell('Members', 'Ann Example', 'Bill')).toHaveText('$37.50')
  await expect(page.getByTestId('worked-out-problem')).toHaveCount(0)
})
