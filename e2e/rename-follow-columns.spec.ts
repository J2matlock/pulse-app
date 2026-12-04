/**
 * Renames that follow, and a column's description and starting value, in the
 * built app:
 *   a. rename a column three letters use (from its header): a toast says so,
 *      and every letter fills in with the same text;
 *   b. rename one that another list also has: the box lists the letter that
 *      could mean either, "Fix them" makes it follow, it fills in the same;
 *   c. "What this column is for" and "Start new units with" in the column's
 *      settings: the header says what it's for, a new unit starts with the
 *      value, and its page shows the description under the field.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/rename-follow-columns.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, finishSetup, cleanup, type AppContext } from './helpers'

const PASSWORD = 'RenamePassword123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'rename-follow-columns')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page
const ids: Record<string, number> = {}
const letters: Record<string, number> = {}
let unitsId = 0
let unitNameCol = 0

type Res = { ok: boolean; data: any; error?: string }
type Api = { invoke: (c: string, ...a: unknown[]) => Promise<Res> }

async function call(channel: string, ...args: unknown[]): Promise<any> {
  const res = await page.evaluate(async ([c, a]) => {
    const api = (window as unknown as { api: Api }).api
    return api.invoke(c as string, ...(a as unknown[]))
  }, [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data
}

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/** Each letter filled in for Unit 1, as "Make a letter…" fills it */
const filled = async (): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(Object.entries(letters).map(async ([n, id]) => [n, ((r: { text: string; unknown: string[] }) => r.unknown.length ? `${r.text} (not filled in: ${r.unknown.join(', ')})` : r.text)(await call('letter-template:generate', id, ids.unit1, unitsId))])))

const header = (name: string) => page.locator('[role="columnheader"]').filter({ has: page.getByRole('button', { name, exact: true }) })

async function renameColumn(from: string, to: string): Promise<void> {
  await header(from).getByRole('button', { name: from, exact: true }).dblclick()
  const box = page.getByLabel('Column name')
  await box.fill(to)
  await box.press('Enter')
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
  await page.getByRole('button', { name: /start blank/i }).click()
  await page.getByLabel('List name').fill('Units')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'What does it hold?' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('One', { exact: true }).fill('unit')
  await page.getByLabel('More than one').fill('units')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Just the name column' }).click()
  await expect(page.getByRole('heading', { name: 'A few quick questions' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Finish' }).click()
  await finishSetup(page)
  await call('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  const grids = await call('grid:get-all') as Array<{ id: number; name: string }>
  unitsId = grids.find(g => g.name === 'Units')!.id
  const nameColumn = async (gridId: number): Promise<number> =>
    ((await call('grid:get-full', gridId)) as { columns: Array<{ id: number; is_name_column?: number }> }).columns.find(c => c.is_name_column)!.id
  const unitName = await nameColumn(unitsId)
  unitNameCol = unitName
  const paid = await call('column:create', unitsId, 'Paid through', 'date') as number
  const status = await call('column:create', unitsId, 'Status', 'dropdown') as number
  await call('column:update', status, { config: JSON.stringify({ options: ['Vacant', 'Rented'] }) })
  // Another list with its own "Paid through"
  const leases = await call('grid:create', 'Leases') as number
  const leaseName = await nameColumn(leases)
  const leasePaid = await call('column:create', leases, 'Paid through', 'date') as number

  const add = async (gridId: number, cells: Array<[number, string]>): Promise<number> => {
    const rowId = await call('row:create', gridId) as number
    for (const [columnId, value] of cells) await call('cell:update', rowId, columnId, value, null)
    return rowId
  }
  ids.unit1 = await add(unitsId, [[unitName, 'Unit 1'], [paid, '2026-12-01'], [status, 'Rented']])
  ids.lease = await add(leases, [[leaseName, 'Lease A'], [leasePaid, '2026-09-01']])

  letters.reminder = await call('letter-template:create', 'Rent reminder', null, '{{name}} ({{field:Status}}) is paid through {{field:Paid through}}.')
  letters.receipt = await call('letter-template:create', 'Receipt', null, 'Receipt for {{name}}. Status: {{field:Status}}.')
  letters.older = await call('letter-template:create', 'Older notice', null, 'Unit {{name}} is {{status}}; paid through {{field:Paid through}}.')
  // Fills in for Units and Leases alike
  letters.either = await call('letter-template:create', 'Paid-through note', null, '{{name}}: paid through {{field:Paid through}}.')

  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.getByRole('button', { name: 'Units', exact: true }).first().click().catch(() => {})
  await expect(header('Status')).toBeVisible({ timeout: 20_000 })
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('a. a column three letters use: renamed from its header, the letters still fill in', async () => {
  const before = await filled()
  expect(before.reminder).toBe('Unit 1 (Rented) is paid through December 1, 2026.')
  await renameColumn('Status', 'Unit status')
  await expect(page.getByText('“Unit status” is now used in 3 letters too.')).toBeVisible()
  await snap('a-renamed-toast')
  expect(await filled()).toEqual(before)
})

test('b. a column another list also has: the letter that could mean either is listed, and "Fix them" fixes it', async () => {
  const before = await filled()
  await renameColumn('Paid through', 'Rent due date')
  const box = page.getByRole('dialog', { name: '1 letter may still mean “Paid through”' })
  await expect(box).toBeVisible()
  await expect(box.getByTestId('rename-left-list')).toContainText('Letter “Paid-through note”')
  await expect(box.getByTestId('rename-left-list')).toContainText('“Leases”')
  await snap('b-left-behind')
  await box.getByRole('button', { name: 'Fix them' }).click()
  await expect(box).toBeHidden()
  expect(await filled()).toEqual(before)
})

test('c. a description and a starting value, seen on a new unit', async () => {
  await header('Unit status').getByRole('button', { name: 'Column options' }).click()
  await page.getByRole('menuitem', { name: 'Column settings…' }).or(page.getByRole('button', { name: 'Column settings…' })).first().click()
  const settings = page.getByRole('dialog', { name: /“Unit status” settings/ })
  await expect(settings).toBeVisible()
  await settings.getByLabel('What this column is for').fill('Whether someone rents it now.')
  await settings.getByLabel('Start new units with').selectOption('Vacant')
  await snap('c-settings')
  await settings.getByRole('button', { name: 'Close' }).last().click()
  await expect(settings).toBeHidden()
  const cols = ((await call('grid:get-full', unitsId)) as { columns: Array<{ id: number; name: string; description: string | null; default_value: string | null }> }).columns
  const st = cols.find(c => c.name === 'Unit status')!
  expect([st.description, st.default_value]).toEqual(['Whether someone rents it now.', 'Vacant'])

  // The header says what it's for, to a mouse and to a screen reader
  const name = header('Unit status').getByRole('button', { name: 'Unit status', exact: true })
  await expect(name).toHaveAccessibleDescription(/Whether someone rents it now\./)

  // The toolbar's Add button (the list has records, so there's another under the grid)
  await page.getByRole('button', { name: 'Add unit' }).first().click()
  const nameBox = page.getByRole('textbox', { name: 'Name' })
  await nameBox.fill('Unit 2')
  await nameBox.press('Enter')
  await expect.poll(async () => {
    const full = (await call('grid:get-full', unitsId)) as { rows: Array<Record<string, unknown>> }
    return full.rows.filter(r => r[`col_${unitNameCol}`] === 'Unit 2').map(r => r[`col_${st.id}`])
  }).toEqual(['Vacant'])
  await snap('c-new-unit')
  const unit2 = ((await call('grid:get-full', unitsId)) as { rows: Array<Record<string, unknown>> }).rows.find(r => r[`col_${unitNameCol}`] === 'Unit 2')!.row_id as number
  await page.evaluate(h => { window.location.hash = h }, `#/profile/${unit2}?gridId=${unitsId}`)
  // Unit details starts open: the new unit already has a value (its starting status)
  await expect(page.getByRole('button', { name: /Unit details/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('field-description').filter({ hasText: 'Whether someone rents it now.' })).toBeVisible({ timeout: 10_000 })
  await snap('c-record-page')
})
