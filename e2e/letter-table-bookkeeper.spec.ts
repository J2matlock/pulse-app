/**
 * Acceptance spec for a statement letter with a table of linked records and
 * "Export for your bookkeeper…", driven with the made-up kite club template
 * (tests/fixtures/templates/club-ledger.pulse) and its sample data: Juniper
 * Ashdown has four ledger entries (a charge, a payment, a rental and its refund).
 *   a. Letters → New letter → "Insert a table…": choices in plain words, a live
 *      preview on a real member, the placeholder inserted and saved;
 *   b. from Juniper's page, "Make a letter…" fills the table in, and "Save as
 *      PDF…" writes a real table;
 *   c. the Ledger's "Export for your bookkeeper…" opens on the template's saved
 *      match, previews the file and saves it exactly as QuickBooks wants it.
 *
 * Run with `npm run build` then `npx playwright test e2e/letter-table-bookkeeper.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, readFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, mockSaveDialog, type AppContext } from './helpers'

const PASSWORD = 'KiteClubPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'club-ledger.pulse')
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'letter-table-bookkeeper')
const OUT = mkdtempSync(join(tmpdir(), 'pulse-e2e-bookkeeper-'))

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page
type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function rowId(name: string): Promise<number> {
  return page.evaluate(async (wanted) => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    for (const g of grids) {
      const full = (await api.invoke('grid:get-full', g.id)).data as { columns: Array<{ id: number; is_name_column: number }>; rows: Array<Record<string, unknown>> }
      const nameCol = full.columns.find(c => c.is_name_column === 1)
      const r = nameCol ? full.rows.find(x => x[`col_${nameCol.id}`] === wanted) : undefined
      if (r) return r.row_id as number
    }
    throw new Error(`No record ${wanted}`)
  }, name)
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
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('a. "Insert a table…" writes a statement table from plain-word choices, with a preview', async () => {
  await page.evaluate(() => { window.location.hash = '#/letter-templates' })
  await page.getByRole('button', { name: 'New letter' }).click()
  await page.getByLabel(/^Name/).fill('Quick statement')
  await page.getByLabel(/^Content/).fill('Dear {{name}},\n')
  const fromList = page.getByLabel(/Fields from which/)
  if (await fromList.count()) await fromList.selectOption({ label: 'Club members' })
  await page.getByRole('button', { name: 'Insert a table…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Insert a table' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel(/linked through/)).toHaveValue('Entries')
  await dialog.getByLabel('Payment').check()
  await dialog.getByText('Add a running total column').click()
  await dialog.getByLabel('Minus').selectOption({ label: 'minus Payment' })
  await dialog.getByText('Add a line').click()
  await dialog.getByLabel('Shown as').fill('Amount due')
  await expect(dialog.getByTestId('table-preview')).toContainText('Spring dues', { timeout: 10000 })
  await expect(dialog.getByText('Preview for Juniper Ashdown')).toBeVisible()
  await snap('a-insert-table')
  await dialog.getByRole('button', { name: 'Insert table' }).click()
  await expect(page.getByLabel(/^Content/)).toHaveValue(/\{\{table: Entries \| show Entry, Date, Charge, Payment \| sort Date oldest first \| total Charge \| running total Charge minus Payment \| then Dues owed as Amount due\}\}/)
  await page.getByRole('button', { name: 'Save template' }).click()
  await expect(page.getByRole('heading', { name: 'Quick statement' })).toBeVisible()
})

test('b. the letter fills in the table on screen and saves a PDF with a real table', async () => {
  const id = await rowId('Juniper Ashdown')
  await page.evaluate(h => { window.location.hash = h }, `#/profile/${id}`)
  await page.getByRole('button', { name: /Make a letter/ }).click()
  const dialog = page.getByRole('dialog', { name: /^Letter for/ })
  await dialog.getByLabel('Template').selectOption({ label: 'Club statement' })
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  const text = await dialog.getByLabel('The letter (you can change it here)').inputValue()
  expect(text).toContain('Spring dues')
  expect(text).toMatch(/Date\s+Entry\s+Charge\s+Payment\s+Balance/)
  expect(text).toMatch(/Amount due\s+\$30\.00/)
  expect(text).not.toContain('{{')
  const savePdf = dialog.getByRole('button', { name: 'Save as PDF…' })
  await expect(savePdf).toBeDisabled()
  await dialog.getByRole('button', { name: 'Select next part' }).click()
  await page.keyboard.insertText('Alex Lake')
  await expect(dialog.getByLabel('The letter (you can change it here)')).toHaveValue(/Thank you,\s+Alex Lake\s*$/)
  await expect(savePdf).toBeEnabled()
  await snap('b-letter')
  const pdf = join(OUT, 'statement.pdf')
  await mockSaveDialog(ctx.electronApp, pdf)
  await savePdf.click()
  await expect.poll(() => { try { return readFileSync(pdf, 'latin1').length } catch { return 0 } }, { timeout: 15000 }).toBeGreaterThan(1000)
  const body = readFileSync(pdf, 'latin1')
  // A table draws each cell on its own; the heading and the balance are runs of their own
  expect(body).toContain('(Balance) Tj')
  expect(body).toContain('(Amount due) Tj')
  expect(body).toContain('Alex Lake')
  expect(body).not.toContain('[your name]')
  await dialog.getByRole('button', { name: 'Close' }).last().click()
})

test('c. the Ledger exports for the bookkeeper with the template\'s saved match', async () => {
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Ledger', exact: true }).first().click()
  await page.waitForSelector('[role="grid"]', { timeout: 15000 })
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Export for your bookkeeper…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Export for your bookkeeper' })
  await expect(dialog.getByLabel("Where it's going")).toHaveValue('qbo_bank_3')
  await expect(dialog.getByLabel('Use choices you saved')).toHaveValue('Payments for the treasurer')
  await dialog.getByLabel('Which dates').selectOption('all')
  // The template's records are sample records, left out until asked for
  await expect(dialog.getByText(/There is nothing to export/)).toBeVisible()
  await dialog.getByLabel('Include sample records').check()
  await expect(dialog.getByTestId('bookkeeper-preview')).toContainText('Juniper Ashdown – Dues paid', { timeout: 10000 })
  await expect(dialog.getByText(/isn't a tax return or a set of books/)).toBeVisible()
  await snap('c-bookkeeper')
  const csv = join(OUT, 'payments.csv')
  await mockSaveDialog(ctx.electronApp, csv)
  await dialog.getByRole('button', { name: 'Save the file…' }).click()
  await expect.poll(() => { try { return readFileSync(csv, 'utf8') } catch { return '' } }, { timeout: 15000 }).toMatch(/^Date,Description,Amount\r\n/)
  const lines = readFileSync(csv, 'utf8').trim().split('\r\n')
  expect(lines).toHaveLength(2)
  expect(lines[1]).toMatch(/^\d\d\/\d\d\/\d{4},Juniper Ashdown – Dues paid,15\.00$/)
})
