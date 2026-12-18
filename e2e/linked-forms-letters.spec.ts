/**
 * Acceptance spec for forms and letters that follow links, driven with the
 * made-up library template (tests/fixtures/templates/library.pulse) and its
 * sample data: Books (each with a Borrower, a member), Members, and a Desk log
 * whose entries link to a book and a member. Ada Fernwood has two books on
 * loan, Basil Quill one.
 *   a. "Renew and pay" started from a book's Linked block: links filled in,
 *      the later date and the amount taken off carried to the book, undo, redo;
 *   b. the same form from a member with two books: the person picks which;
 *   c. letters that follow links ("Which book is it about?", "Make it without
 *      a book", "Fill it in from a book instead");
 *   d. the form builder's "Also update a linked book" settings;
 *   e. the template's reports show data; f. each list opens with its columns.
 *
 * Run with `npm run test:e2e -- e2e/linked-forms-letters.spec.ts` (needs a build).
 * Screenshots go to SHOTS_DIR (default: test-results/linked-forms-letters).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, TEMPLATE_FIXTURES, type AppContext } from './helpers'

const PASSWORD = 'LibraryPassword123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'linked-forms-letters')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function go(hash: string): Promise<void> {
  await page.evaluate(h => { window.location.hash = h }, hash)
  await page.waitForTimeout(700)
}

/** A list's records as { column name: stored value } plus the row id, read through the app's own channels */
async function listRecords(listName: string): Promise<Array<{ id: number; name: string; cells: Record<string, string> }>> {
  return page.evaluate(async (wanted) => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const g = grids.find(x => x.name === wanted)
    if (!g) throw new Error(`No list ${wanted}`)
    const full = (await api.invoke('grid:get-full', g.id)).data as { columns: Array<{ id: number; name: string }>; rows: Array<Record<string, unknown>> }
    return full.rows.map(r => {
      const cells: Record<string, string> = {}
      for (const c of full.columns) cells[c.name] = String(r[`col_${c.id}`] ?? '')
      return { id: r.row_id as number, name: String(r.display_name ?? ''), cells }
    })
  }, listName)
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

const find = async (list: string, key: string, value: string) => {
  const rec = (await listRecords(list)).find(r => r.cells[key] === value)
  if (!rec) throw new Error(`No ${value} in ${list}`)
  return rec
}
const book = (title: string) => find('Books', 'Title', title)
const money = (v: string) => Number(v || 0)
const dateOf = (iso: string) => new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const shortDate = (iso: string) => dateOf(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const longDate = (iso: string) => dateOf(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
const plusDays = (iso: string, n: number) => { const d = dateOf(iso); d.setDate(d.getDate() + n); return isoOf(d) }
const todayIso = () => isoOf(new Date())
const deskEntries = async () => (await listRecords('Desk log')).length

/** The Linked block of a record's page, scrolled to */
async function linkedBlock(name: string) {
  const block = page.getByRole('region', { name, exact: true })
  await block.scrollIntoViewIfNeeded()
  return block
}

/** The value shown for a column in the record's details block (a <dt> label, then its <dd>) */
function detail(label: string) {
  return page.locator('dl dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]')
}

/** How many desk entries a record's Desk log block lists, from its heading */
async function blockCount(block: import('@playwright/test').Locator): Promise<number> {
  const text = await block.getByRole('heading', { name: /^Desk log \(\d+\)/ }).textContent()
  return Number(/\((\d+)\)/.exec(text ?? '')?.[1] ?? NaN)
}

/** Open the "Renew and pay" form from the Desk log block of a book's or a member's page */
async function openRenewAndPay(listName: string, key: string, value: string) {
  const rec = await find(listName, key, value)
  await go(`#/profile/${rec.id}`)
  const block = await linkedBlock('Desk log')
  await block.getByRole('button', { name: 'New', exact: true }).click()
  await expect(block.getByText('Or use a form:')).toBeVisible()
  await block.getByRole('button', { name: 'Renew and pay' }).click()
  const dialog = page.getByRole('dialog', { name: 'Renew and pay' })
  await expect(dialog).toBeVisible()
  return { rec, dialog, block }
}

test('a. renew and pay from a book: links filled in, the later date and the payment carried to the book, undo and redo', async () => {
  const before = await book('The Lighthouse Keeper')
  expect(before.cells.Borrower).toContain('Ada Fernwood')
  const dueBefore = before.cells['Due back']
  expect(money(before.cells['Fines owed'])).toBe(4.5)
  const entriesBefore = await deskEntries()

  const { dialog, block } = await openRenewAndPay('Books', 'Title', 'The Lighthouse Keeper')
  const inBlock = await blockCount(block)
  // Book and Member arrive filled in, with their real names
  await expect(dialog.getByText('The Lighthouse Keeper', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Ada Fernwood', { exact: true })).toBeVisible()
  await expect(dialog.getByText('(unnamed)')).toHaveCount(0)
  // The "Also" lines say what saving will carry to the book
  await expect(dialog.getByText('Also takes this off Fines owed on the book')).toBeVisible()
  await expect(dialog.getByText('Also moves Due back on the book when this date is later')).toBeVisible()

  const renewed = plusDays(todayIso(), 14)
  await dialog.getByLabel('Entry').fill('Renewed for two weeks')
  await dialog.getByLabel('Renewed until').fill(renewed)
  await dialog.getByLabel('Paid').fill('4')
  await snap('a1-form-filled')
  await dialog.getByRole('button', { name: /^Add / }).click()
  await expect(dialog).toBeHidden()

  // Without leaving the page: the new entry is in the block, and the book's own values changed
  await expect(block.getByRole('heading', { name: new RegExp(`^Desk log \\(${inBlock + 1}\\)`) })).toBeVisible()
  await snap('a2-block-after-save')
  const after = await book('The Lighthouse Keeper')
  expect(after.cells['Due back']).toBe(renewed)
  expect(money(after.cells['Fines owed'])).toBe(0.5)
  expect(await deskEntries()).toBe(entriesBefore + 1)
  await expect(detail('Fines owed')).toHaveText('$0.50')
  await expect(detail('Due back')).toContainText(shortDate(renewed))

  // Undo (the toast's button) puts the book and the block back
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(block.getByRole('heading', { name: new RegExp(`^Desk log \\(${inBlock}\\)`) })).toBeVisible()
  await expect(detail('Fines owed')).toHaveText('$4.50')
  const undone = await book('The Lighthouse Keeper')
  expect(undone.cells['Due back']).toBe(dueBefore)
  expect(money(undone.cells['Fines owed'])).toBe(4.5)
  expect(await deskEntries()).toBe(entriesBefore)
  await snap('a3-undone')

  // Redo brings the entry and the carried values back
  await page.locator('main').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+Shift+Z')
  await expect(block.getByRole('heading', { name: new RegExp(`^Desk log \\(${inBlock + 1}\\)`) })).toBeVisible()
  await expect(detail('Fines owed')).toHaveText('$0.50')
  const redone = await book('The Lighthouse Keeper')
  expect(redone.cells['Due back']).toBe(renewed)
  expect((await listRecords('Desk log')).filter(e => e.cells['Renewed until'] === renewed)).toHaveLength(1)

  // And undo once more, so the other flows start from the sample data
  await page.keyboard.press('Control+z')
  await expect(detail('Fines owed')).toHaveText('$4.50')
  expect((await book('The Lighthouse Keeper')).cells['Due back']).toBe(dueBefore)
})

test('b. renew and pay from a member with two books: the person picks the book, only that book changes', async () => {
  const keeper = await book('The Lighthouse Keeper')
  const clouds = await book('Counting Clouds')
  expect(keeper.cells.Borrower).toContain('Ada Fernwood')
  expect(clouds.cells.Borrower).toContain('Ada Fernwood')
  expect(clouds.cells['Due back']).toBe('')
  const { dialog } = await openRenewAndPay('Members', 'Name', 'Ada Fernwood')

  // The member arrives; the book is left for the person (there are two to choose from)
  await expect(dialog.getByText('Ada Fernwood', { exact: true })).toBeVisible()
  const bookBox = dialog.getByPlaceholder(/^Search/)
  await expect(bookBox).toBeVisible()
  await expect(dialog.getByText('The Lighthouse Keeper', { exact: true })).toHaveCount(0)
  await expect(dialog.getByText('Counting Clouds', { exact: true })).toHaveCount(0)
  await snap('b1-member-form')

  // Without a book the form won't save
  const renewed = plusDays(todayIso(), 21)
  await dialog.getByLabel('Entry').fill('Renewed the picture book')
  await dialog.getByLabel('Renewed until').fill(renewed)
  await dialog.getByRole('button', { name: /^Add / }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveText('Please fill in: Book.')
  await snap('b2-needs-a-book')

  await bookBox.fill('Counting')
  await dialog.getByRole('button', { name: 'Counting Clouds', exact: true }).click()
  await dialog.getByRole('button', { name: /^Add / }).click()
  await expect(dialog).toBeHidden()

  const afterClouds = await book('Counting Clouds')
  const afterKeeper = await book('The Lighthouse Keeper')
  // A book with no due date takes the renewal; nothing was paid, so its fines stay
  expect(afterClouds.cells['Due back']).toBe(renewed)
  expect(afterClouds.cells['Fines owed']).toBe(clouds.cells['Fines owed'])
  expect(afterKeeper.cells['Due back']).toBe(keeper.cells['Due back'])
  expect(afterKeeper.cells['Fines owed']).toBe(keeper.cells['Fines owed'])
  const entry = (await listRecords('Desk log')).find(e => e.cells['Renewed until'] === renewed)
  expect(entry?.cells.Book).toContain('Counting Clouds')
  expect(entry?.cells.Member).toContain('Ada Fernwood')
  await snap('b3-after')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await book('Counting Clouds')).cells['Due back']).toBe('')
})

/** The notes of a record, newest first, including Pulse's own entries */
async function notesOf(rowId: number): Promise<string[]> {
  return page.evaluate(async id => {
    const api = (window as unknown as { api: Api }).api
    const res = await api.invoke('case-log:get', id, true, false, 50, 0)
    const data = res.data as Array<{ content: string }> | { notes: Array<{ content: string }> }
    return (Array.isArray(data) ? data : data.notes).map(n => n.content)
  }, rowId)
}

async function openLetters(listName: string, key: string, value: string) {
  const rec = await find(listName, key, value)
  await go(`#/profile/${rec.id}`)
  await page.getByRole('button', { name: /Make a letter/ }).click()
  const dialog = page.getByRole('dialog', { name: /^Letter for/ })
  await expect(dialog).toBeVisible()
  return { rec, dialog }
}

test('c. letters that follow links: groups, the linked book\'s values, which book when there are two', async () => {
  const rivers = await book('Rivers of the North')
  const { rec: basil, dialog } = await openLetters('Members', 'Name', 'Basil Quill')
  const template = dialog.getByLabel('Template')
  // The picker's groups, and each letter says what it will be made for
  await expect.poll(() => template.locator('optgroup').evaluateAll(g => g.map(x => x.getAttribute('label'))))
    .toEqual(['Letters for this member', 'Made for something linked to this member'])
  const optionsIn = (label: string) => template.locator(`optgroup[label="${label}"] option`).allTextContents()
  expect(await optionsIn('Letters for this member')).toEqual(['Welcome to the library'])
  expect(await optionsIn('Made for something linked to this member')).toEqual(['Overdue notice — for book Rivers of the North'])
  await snap('c1-picker')

  await template.selectOption({ label: 'Overdue notice — for book Rivers of the North' })
  await expect(dialog.getByRole('status')).toHaveText('This letter is written for books, so it is filled in from Rivers of the North.')
  // It starts on the linked book, the only choice: the member is never offered as who it is "for"
  const about = dialog.getByLabel('Which book is it about?')
  expect(await about.locator('option').allTextContents()).toEqual(['Rivers of the North'])
  await expect(about).toHaveValue(String(rivers.id))
  // Made without the book, it says what that means, and one click comes back
  await dialog.getByRole('checkbox', { name: 'Make it without a book' }).check()
  await expect(dialog.getByRole('status')).toHaveText('What this letter takes from a book will be left as placeholders for you to fill in by hand.')
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  await expect(dialog.getByRole('heading', { name: 'Letter for Basil Quill' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Fill it in from a book instead' }).click()
  await expect(dialog.getByRole('status')).toHaveText('This letter is written for books, so it is filled in from Rivers of the North.')
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  const text = dialog.getByLabel('The letter (you can change it here)')
  await expect(dialog.getByRole('heading', { name: 'Letter for Basil Quill' })).toBeVisible()
  await expect(dialog.getByText('Filled in from book Rivers of the North.')).toBeVisible()
  const letter = await text.inputValue()
  expect(letter).toContain('Dear Basil Quill,')
  expect(letter).toContain(`The book Rivers of the North was due back on ${longDate(rivers.cells['Due back'])}`)
  expect(letter).not.toContain('{{')
  const copy = dialog.getByRole('button', { name: 'Copy' })
  await expect(copy).toBeDisabled()
  const keep = dialog.getByRole('checkbox', { name: /Keep these parts as written/ })
  await keep.check()
  await expect(copy).toBeEnabled()
  // Changing the draft invalidates approval for the previous text.
  await text.fill(letter + '\n')
  await expect(keep).not.toBeChecked()
  await expect(copy).toBeDisabled()
  await dialog.getByRole('button', { name: 'Select next part' }).click()
  await page.keyboard.insertText('Casey Rivers')
  await expect(text).toHaveValue(/Casey Rivers\s*$/)
  await expect(copy).toBeEnabled()
  await snap('c2-letter')

  // Copying notes it on the book and on the member
  // The clipboard is only written while the window has focus
  await ctx.electronApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.focus() })
  await copy.click()
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible()
  await expect.poll(() => notesOf(rivers.id)).toContain('Letter: Overdue notice')
  await expect.poll(() => notesOf(basil.id)).toContain('Letter: Overdue notice')
  await dialog.getByRole('button', { name: 'Close' }).last().click()

  // Ada has two books: it asks which, and won't fill in until one is picked
  const keeper = await book('The Lighthouse Keeper')
  const { dialog: ada } = await openLetters('Members', 'Name', 'Ada Fernwood')
  await ada.getByLabel('Template').selectOption({ label: 'Overdue notice — for one of 2 books' })
  const which = ada.getByLabel('Which book is it about?')
  await expect(which).toBeVisible()
  const choices = await which.locator('option').allTextContents()
  expect(choices[0]).toBe('Choose one…')
  expect(choices.slice(1).sort()).toEqual(['Counting Clouds', 'The Lighthouse Keeper'])
  await expect(ada.getByRole('button', { name: 'Fill in letter' })).toBeDisabled()
  await snap('c3-which-book')
  await which.selectOption({ label: 'The Lighthouse Keeper' })
  await ada.getByRole('button', { name: 'Fill in letter' }).click()
  await expect(ada.getByText('Filled in from book The Lighthouse Keeper.')).toBeVisible()
  const adaLetter = await ada.getByLabel('The letter (you can change it here)').inputValue()
  expect(adaLetter).toContain('Dear Ada Fernwood,')
  expect(adaLetter).toContain(`The book The Lighthouse Keeper was due back on ${longDate(keeper.cells['Due back'])}`)
  expect(adaLetter).toContain('Fines owed so far: $4.50')
  expect(adaLetter).not.toContain('Counting Clouds')
  expect(adaLetter).not.toContain('{{')
  await ada.getByRole('button', { name: 'Close' }).last().click()
  await expect(ada).toBeHidden()
})

test('d. the form builder: the "Also update a linked book" settings on Renewed until, Paid and Move to shelf', async () => {
  await go('#/grid')
  await page.getByRole('button', { name: 'List options' }).nth(2).click()   // Books, Members, Desk log
  await page.getByRole('menuitem', { name: /^Forms/ }).click()
  const forms = page.getByRole('dialog', { name: /Forms for Desk log/ })
  await expect(forms).toBeVisible()
  await expect(forms.getByRole('list', { name: 'Forms' }).getByText('Renew and pay')).toBeVisible()
  await forms.getByRole('button', { name: 'Edit' }).click()
  const builder = page.getByRole('dialog', { name: /Edit form: Renew and pay/ })
  await expect(builder).toBeVisible()
  await snap('d1-builder')

  // The questions that carry an answer to the book have the setting open, with the choices made
  const linkFor = (q: string) => builder.getByLabel(`Link to follow for ${q}`)
  for (const q of ['Renewed until', 'Paid', 'Move to shelf']) {
    await expect(linkFor(q)).toHaveValue(await optionValue(linkFor(q), 'Book'))
  }
  const columns = builder.getByLabel('Column to update on Books')
  const hows = builder.getByLabel('What to do with this answer')
  await expect(columns).toHaveCount(3)
  await expect(columns.nth(0).locator('option:checked')).toHaveText('Due back')
  await expect(hows.nth(0).locator('option:checked')).toHaveText('Keep the later date')
  await expect(columns.nth(1).locator('option:checked')).toHaveText('Fines owed')
  await expect(hows.nth(1).locator('option:checked')).toHaveText('Take this amount off')
  await expect(columns.nth(2).locator('option:checked')).toHaveText('Shelf')
  await expect(hows.nth(2).locator('option:checked')).toHaveText('Copy this answer there')
  // The choices make sense for the kind of answer: a date can be copied or kept if later, an amount copied or taken off
  expect(await hows.nth(0).locator('option').allTextContents()).toEqual(['Choose…', 'Copy this answer there', 'Keep the later date'])
  expect(await hows.nth(1).locator('option').allTextContents()).toEqual(['Choose…', 'Copy this answer there', 'Take this amount off', 'Add this amount on'])
  // Only the book's columns that can take the answer are offered: dates for a date, amounts and counts for an amount
  expect(await columns.nth(0).locator('option').allTextContents()).toEqual(['Choose a column…', 'Due back', 'Last checked', 'Last rebind', 'Bought on'])
  expect(await columns.nth(1).locator('option').allTextContents()).toEqual(['Choose a column…', 'Fines owed', 'Times lent', 'Lent at last rebind'])
  await linkFor('Paid').scrollIntoViewIfNeeded()
  await snap('d2-also-paid')
  await builder.getByRole('button', { name: 'Cancel' }).click()
  // Cancel goes back to the list of forms, which stays open over every page until it is closed
  await forms.getByRole('button', { name: 'Close' }).click()
  await expect(forms).toBeHidden()
})

async function optionValue(select: import('@playwright/test').Locator, label: string): Promise<string> {
  return select.locator('option', { hasText: label }).first().getAttribute('value').then(v => v ?? '')
}

test('e. the template\'s reports each show data, a title and a description', async () => {
  const reports: Array<{ name: string; about: RegExp; rows: RegExp[] }> = [
    { name: 'Books by shelf', about: /How many books sit on each shelf/, rows: [/^Fiction\s+1\b/, /^Repair cart\s+1\b/, /^Total\s+4\b/] },
    { name: 'Fines by shelf', about: /What is owed, shelf by shelf/, rows: [/^Fiction\s+\$4\.50/, /^Repair cart\s+\$1\.25/, /^Total\s+\$5\.75/] },
    // One row for this month (the letters in c. were noted today, so it is never empty)
    { name: 'Desk time this month', about: /Minutes and miles from this month/, rows: [/^[A-Z][a-z]{2} \d{4}\s+\d+/] },
  ]
  for (const r of reports) {
    await go('#/reports')
    await page.getByText('Working…').first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => {})
    await page.getByRole('button', { name: new RegExp(`^${r.name}`) }).first().click()
    await expect(page.getByLabel('Report name')).toHaveValue(r.name)
    await expect(page.getByText(r.about).first()).toBeVisible()
    const rows = page.locator('table tbody tr, table tfoot tr')
    await expect(rows.first()).toBeVisible()
    // The preview fills in a moment after the report opens: wait for the rows rather than read them once
    await expect.poll(async () => {
      const text = (await rows.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
      return r.rows.filter(want => !text.some(t => want.test(t))).map(String)
    }, { message: `${r.name}: rows still missing`, timeout: 15_000 }).toEqual([])
    await snap(`e-${r.name.toLowerCase().replace(/[^a-z]+/g, '-')}`)
  }
})

test('f. each list opens with its columns in the file\'s order and no header cut off', async () => {
  const lists: Array<[string, string[]]> = [
    ['Books', ['Title', 'Borrower', 'Due back', 'Fines owed', 'Shelf', 'Last checked']],
    ['Members', ['Name', 'Phone', 'Email', 'Joined', 'Last visit']],
    ['Desk log', ['Entry', 'Status', 'Renewed until', 'Paid', 'Move to shelf', 'Closed on', 'Book', 'Member']],
  ]
  const allCut: string[] = []
  const slug = (n: string) => n.toLowerCase().replace(/ /g, '-')
  for (const [name, headers] of lists) {
    await page.getByRole('button', { name, exact: true }).first().click()
    await page.waitForSelector('[role="grid"]')
    await page.waitForTimeout(400)
    // Every column's name fits in its header (the grid shows "…" for text that does not), scrolling across the list
    const seen = new Set<string>()
    const cut: string[] = []
    await snap(`f-${slug(name)}`)
    for (let step = 0; step < 6; step++) {
      const found = await page.evaluate(() => [...document.querySelectorAll('[role="columnheader"] button[data-header-stop]')]
        .map(b => ({ text: (b.textContent ?? '').trim(), cut: b.scrollWidth > b.clientWidth + 1 })))
      for (const f of found) { seen.add(f.text); if (f.cut && !cut.includes(f.text)) cut.push(f.text) }
      const more = await page.evaluate(() => {
        const sc = [...document.querySelectorAll('*')].find(e => e.scrollWidth > e.clientWidth + 5 && getComputedStyle(e).overflowX !== 'visible' && e.querySelector('[role="columnheader"]')) as HTMLElement | undefined
        if (!sc) return false
        const before = sc.scrollLeft
        sc.scrollLeft += sc.clientWidth * 0.8
        return sc.scrollLeft > before
      })
      await page.waitForTimeout(150)
      if (!more) break
    }
    for (const h of headers) expect([...seen], `${name}: ${h} column`).toContain(h)
    expect([...seen].filter(h => headers.includes(h))).toEqual(headers)
    allCut.push(...cut.filter(Boolean).map(c => `${name}: ${c}`))
    await page.evaluate(() => { for (const e of document.querySelectorAll('*')) if ((e as HTMLElement).scrollLeft) (e as HTMLElement).scrollLeft = 0 })
  }
  expect(allCut, 'headers cut off').toEqual([])
  await go('#/dashboard')
  await snap('f-dashboard')
})

test('switching lists from a record page keeps the list just chosen', async () => {
  for (const [from, to] of [['Books', 'Members'], ['Members', 'Books']] as const) {
    const first = (await listRecords(from))[0]!
    const target = (await listRecords(to))[0]!
    await go('#/profile/' + first.id)
    await expect(page.locator('main h1')).toContainText(first.name)
    const link = page.locator(`aside [data-help-list="${to}"]`)
    await link.click()
    await expect(page.getByRole('grid')).toBeVisible()
    await expect(page.locator('main h1')).toHaveText(to)
    await expect(page.locator(`[data-row-id="${target.id}"]`).first()).toBeVisible()
    await expect(link).toHaveAttribute('aria-current', 'page')
  }
})
