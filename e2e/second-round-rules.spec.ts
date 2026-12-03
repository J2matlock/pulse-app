/**
 * Acceptance spec for "Due while this is empty" and the summary additions,
 * on a made-up setup (tests/fixtures/templates/second-round-rules.pulse):
 *   a. a blank required date shows "Missing" in the list, on its deadline
 *      card ("Missing: Comp policy", no Done, Extend… offered) and among the
 *      deadlines; entering it clears it everywhere;
 *   b. the rule editor offers "Due while this is empty" with its settings;
 *   c. summaries with two conditions, a period between the record's own
 *      dates, the most recent value and the record's own notes show in the
 *      list and follow an edit; "How it's worked out…" shows "And also where".
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/second-round-rules.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, type AppContext } from './helpers'

const PASSWORD = 'SecondRoundPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'second-round-rules.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'second-round-rules')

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
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).first().click()
  await page.waitForSelector('[role="grid"]', { timeout: 15000 })
  await page.waitForTimeout(500)
  return f
}

async function cell(listName: string, record: string, column: string) {
  const f = await list(listName)
  const loc = page.locator(`[data-row-id="${rowId(f, record)}"][data-col-id="${colId(f, column)}"]`)
  await loc.scrollIntoViewIfNeeded()
  return loc
}

interface Deadline { row_id: number; column_name: string; rule_kind: string; state: string }
async function deadlines(gridId: number): Promise<Deadline[]> {
  return call<Deadline[]>('deadlines:get', { gridId })
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  ctx = await launchApp()
  page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1600, 900)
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

test('a. a blank required date is overdue until it is entered', async () => {
  const crews = await openList('Crews')
  const ace = rowId(crews, 'Ace Roofing')
  const comp = await cell('Crews', 'Ace Roofing', 'Comp policy')
  await expect(comp.getByTestId('deadline-chip')).toHaveText('Missing · 26 days late')
  const before = await deadlines(crews.grid.id)
  expect(before.find(d => d.row_id === ace && d.column_name === 'Comp policy')).toMatchObject({ rule_kind: 'missing', state: 'overdue' })

  // Its card names what's missing, offers Extend… and no Done
  await comp.getByTestId('deadline-shape').click()
  const card = page.getByTestId('deadline-card')
  await expect(card.getByTestId('deadline-card-due')).toHaveText('Missing: Comp policy · 26 days overdue')
  await expect(card.getByTestId('deadline-card-missing')).toBeVisible()
  await expect(card.getByRole('button', { name: /^Mark .* done/ })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Extend…' })).toBeVisible()
  await snap('a1-missing-card')
  await page.keyboard.press('Escape')

  // Entered: gone from the deadlines, and the chip with it
  await call('cell:update', ace, colId(crews, 'Comp policy'), '2026-01-15')
  expect((await deadlines(crews.grid.id)).find(d => d.row_id === ace && d.column_name === 'Comp policy')).toBeUndefined()
  await openList('Crews')
  await expect((await cell('Crews', 'Ace Roofing', 'Comp policy')).getByTestId('deadline-chip')).toHaveCount(0)

  // A summary count with nothing linked is missing too
  expect((await deadlines(crews.grid.id)).find(d => d.row_id === rowId(crews, 'Birch Plumbing') && d.column_name === 'Policies held')).toMatchObject({ rule_kind: 'missing' })
})

test('b. the rule editor offers "Due while this is empty"', async () => {
  await page.evaluate(() => { window.location.hash = '#/settings?tab=alerts' })
  const row = page.locator('div', { has: page.getByText('Comp policy needed', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).last()
  await row.getByRole('button', { name: 'Edit' }).click()
  const editor = page.getByRole('dialog', { name: 'Edit deadline rule' })
  await expect(editor.getByRole('radio', { name: /Due while this is empty/ })).toHaveAttribute('aria-checked', 'true')
  await expect(editor.getByTestId('rule-missing')).toBeVisible()
  await expect(editor.getByLabel('Days allowed', { exact: true })).toHaveValue('14')
  await expect(editor.getByLabel('Days allowed are counted from')).toHaveValue(/\d+/)
  await expect(editor.getByTestId('rule-preview')).toContainText(/needed by|Nothing entered|nothing due/)
  await snap('b1-rule-editor')
  await editor.getByRole('button', { name: 'Cancel' }).click()
})

test('c. summaries: two conditions, between the record\'s own dates, the most recent value, its own notes', async () => {
  await openList('Crews')
  await expect(await cell('Crews', 'Ace Roofing', 'Policies held')).toHaveText('1')
  await expect(await cell('Crews', 'Ace Roofing', 'Checks in plan')).toHaveText('2')
  await expect(await cell('Crews', 'Ace Roofing', 'Last amount')).toHaveText('$1,100.00')
  await expect(await cell('Crews', 'Ace Roofing', 'Lessons taken')).toHaveText('2')
  await snap('c1-summaries')

  // The plan's end moved before the latest check: one check in the plan now
  const crews = await list('Crews')
  const tenDaysAgo = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 10); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })
  await call('cell:update', rowId(crews, 'Ace Roofing'), colId(crews, 'Plan end'), tenDaysAgo)
  await openList('Crews')
  await expect(await cell('Crews', 'Ace Roofing', 'Checks in plan')).toHaveText('1')
  await expect(await cell('Crews', 'Ace Roofing', 'Lessons taken')).toHaveText('1')

  // How it's worked out: the second condition is there
  const held = await cell('Crews', 'Ace Roofing', 'Policies held')
  await held.click({ button: 'right' })
  await page.getByRole('button', { name: 'How it\'s worked out…' }).click()
  const how = page.getByRole('dialog', { name: 'How “Policies held” is worked out' })
  await expect(how.getByText('And also where')).toBeVisible()
  await expect(how.getByTestId('summary-explained')).toContainText('“State” is not Replaced')
  await snap('c2-how-worked-out')
  await how.getByRole('button', { name: 'Cancel' }).click()
})
