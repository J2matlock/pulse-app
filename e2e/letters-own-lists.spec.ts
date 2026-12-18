/**
 * Letters that follow links, on lists somebody made themselves: no template
 * file, no built-in letters. Setup is "Start blank"; a second list, a link
 * between the two, the records and one letter are then added through the
 * app's own channels. `e2e/linked-forms-letters.spec.ts` covers the same
 * feature on a template file's lists; this one shows it doesn't depend on a
 * template's lists, words or letters.
 *
 * Run with `npm run test:e2e -- e2e/letters-own-lists.spec.ts` (needs a build).
 * Screenshots go to SHOTS_DIR (default: test-results/letters-own-lists).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { launchApp, setupPassword, startSetup, finishSetup, unlockApp, mockSaveDialog, cleanup, type AppContext } from './helpers'

const PASSWORD = 'KennelPassword123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'letters-own-lists')
const LETTER = 'Vaccine reminder'
const CONTENT = [
  'Dear {{linked:Owner.name}},',
  '',
  '{{name}} is due for a vaccine on {{field:Vaccine due}}. The fee still owed is {{field:Fee owed}}.',
  '',
  'We will call you on {{linked:Owner.Phone}}.',
].join('\n')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

let ctx: AppContext
let page: Page
/** Row ids by name */
const ids: Record<string, number> = {}

type Res = { ok: boolean; data: any; error?: string }
type Api = { invoke: (c: string, ...a: unknown[]) => Promise<Res> }

/** One call on the app's own channel; a refusal fails the test with the app's message */
async function call(channel: string, ...args: unknown[]): Promise<any> {
  const res = await page.evaluate(async ([c, a]) => {
    const api = (window as unknown as { api: Api }).api
    return api.invoke(c as string, ...(a as unknown[]))
  }, [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data
}

async function snap(name: string): Promise<void> {
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function openLetters(name: string) {
  await page.evaluate(h => { window.location.hash = h }, `#/profile/${ids[name]}`)
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: /Make a letter/ }).click()
  const dialog = page.getByRole('dialog', { name: /^Letter for/ })
  await expect(dialog).toBeVisible()
  return dialog
}

/** The picker's group headings, once the letters have loaded */
const expectGroups = (dialog: ReturnType<Page['getByRole']>, labels: string[]) =>
  expect.poll(() => dialog.getByLabel('Template').locator('optgroup').evaluateAll(g => g.map(x => x.getAttribute('label')))).toEqual(labels)

const close = async (dialog: ReturnType<Page['getByRole']>) => {
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(dialog).toBeHidden()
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

  // The first list, the way a person makes it: Start blank, their own name and words
  await page.getByRole('button', { name: /start blank/i }).click()
  await page.getByLabel('List name').fill('Dogs')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'What does it hold?' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('One', { exact: true }).fill('dog')
  await page.getByLabel('More than one').fill('dogs')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Just the name column' }).click()
  await expect(page.getByRole('heading', { name: 'A few quick questions' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Finish' }).click()
  await finishSetup(page)
  await call('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  // The rest of the workspace: two more columns, a second list with its own words, a link, records
  const grids = await call('grid:get-all') as Array<{ id: number; name: string }>
  const dogs = grids.find(g => g.name === 'Dogs')
  if (!dogs) throw new Error(`No Dogs list among ${grids.map(g => g.name).join(', ')}`)
  const nameColumn = async (gridId: number): Promise<number> => {
    const full = await call('grid:get-full', gridId) as { columns: Array<{ id: number; is_name_column?: number }> }
    const col = full.columns.find(c => c.is_name_column)
    if (!col) throw new Error('No name column')
    return col.id
  }
  const dogName = await nameColumn(dogs.id)
  const vaccine = await call('column:create', dogs.id, 'Vaccine due', 'date') as number
  const fee = await call('column:create', dogs.id, 'Fee owed', 'currency') as number

  const owners = await call('grid:create', 'Owners') as number
  await call('grid:settings-update', owners, { record_kind: 'person', vocab: { record: { one: 'owner', many: 'owners', article: 'an' } } })
  const ownerName = await nameColumn(owners)
  const phone = await call('column:create', owners, 'Phone', 'phone') as number

  // A dog has one owner; an owner can have several dogs
  await call('links:setup', { from_grid_id: dogs.id, to_grid_id: owners, label_forward: 'Owner', label_backward: 'Dogs', cardinality: 'many_to_one' }, { showOnOther: true })
  const types = await call('links:types-get-all', dogs.id) as Array<{ id: number; label_forward: string }>
  const link = types.find(t => t.label_forward === 'Owner')
  if (!link) throw new Error('The link was not made')

  const add = async (gridId: number, cells: Array<[number, string]>): Promise<number> => {
    const rowId = await call('row:create', gridId) as number
    for (const [columnId, value] of cells) await call('cell:update', rowId, columnId, value, null)
    return rowId
  }
  ids.Ana = await add(owners, [[ownerName, 'Ana Flores'], [phone, '555-0101']])
  ids.Tom = await add(owners, [[ownerName, 'Tom Reed'], [phone, '555-0102']])
  ids.Lee = await add(owners, [[ownerName, 'Lee Park'], [phone, '555-0103']])
  ids.Biscuit = await add(dogs.id, [[dogName, 'Biscuit'], [vaccine, '2027-03-05'], [fee, '45']])
  ids.Mango = await add(dogs.id, [[dogName, 'Mango'], [vaccine, '2027-04-10'], [fee, '0']])
  ids.Pepper = await add(dogs.id, [[dogName, 'Pepper'], [vaccine, '2027-05-20'], [fee, '30']])
  await call('links:add', link.id, ids.Biscuit, ids.Ana)
  await call('links:add', link.id, ids.Mango, ids.Tom)
  await call('links:add', link.id, ids.Pepper, ids.Tom)

  await call('letter-template:create', LETTER, null, CONTENT)

  // The window read its lists and words before these were made
  await page.reload()
  await page.waitForTimeout(1500)
  if (await page.getByRole('button', { name: 'Unlock' }).isVisible().catch(() => false)) await unlockApp(page, PASSWORD)
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})
})

test.afterAll(async () => { if (ctx) await cleanup(ctx) })

test('letters are off in a workspace started blank until they are turned on in Settings', async () => {
  // A template file can turn Letters on; "Start blank" leaves it off, and a record's page offers the way to it
  await page.evaluate(h => { window.location.hash = h }, `#/profile/${ids.Biscuit}`)
  await page.waitForTimeout(700)
  await expect(page.getByRole('button', { name: /Make a letter/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Turn on in Settings' }).click()
  await page.getByLabel(/^Letters and documents/).check()
  await snap('0-letters-turned-on')
  await page.evaluate(h => { window.location.hash = h }, `#/profile/${ids.Biscuit}`)
  await expect(page.getByRole('button', { name: /Make a letter/ })).toBeVisible()
})

test('a. from the record the letter is written for: filled in from it and from what it links to', async () => {
  const dialog = await openLetters('Biscuit')
  const template = dialog.getByLabel('Template')
  await expectGroups(dialog, ['Letters for this dog'])
  await expect(template.locator('option')).toHaveText([LETTER])
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  const letter = await dialog.getByLabel('The letter (you can change it here)').inputValue()
  expect(letter).toContain('Dear Ana Flores,')
  expect(letter).toContain('Biscuit is due for a vaccine on March 5, 2027')
  expect(letter).toContain('The fee still owed is $45.00')
  expect(letter).toContain('555-0101')
  expect(letter).not.toContain('{{')
  await snap('a-from-the-dog')
  await close(dialog)
})

test('b. from a linked record with one link: the letter follows the link without asking', async () => {
  const dialog = await openLetters('Ana')
  const template = dialog.getByLabel('Template')
  await expectGroups(dialog, ['Made for something linked to this owner'])
  await expect(template.locator('option')).toHaveText([`${LETTER} — for dog Biscuit`])
  await expect(dialog.getByRole('status')).toHaveText('This letter is written for dogs, so it is filled in from Biscuit.')
  const about = dialog.getByLabel('Which dog is it about?')
  await expect(about.locator('option')).toHaveText(['Biscuit'])
  await snap('b1-which-dog')
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  await expect(dialog.getByRole('heading', { name: 'Letter for Ana Flores' })).toBeVisible()
  await expect(dialog.getByText('Filled in from dog Biscuit.')).toBeVisible()
  const letter = await dialog.getByLabel('The letter (you can change it here)').inputValue()
  expect(letter).toContain('Dear Ana Flores,')
  expect(letter).toContain('Biscuit is due for a vaccine on March 5, 2027')
  expect(letter).toContain('The fee still owed is $45.00')
  expect(letter).toContain('555-0101')
  expect(letter).not.toContain('{{')
  await snap('b2-letter')
  await close(dialog)
})

test('c. from a linked record with two links: it asks which one, and fills in from the one picked', async () => {
  const dialog = await openLetters('Tom')
  await expect(dialog.getByLabel('Template').locator('option')).toHaveText([`${LETTER} — for one of 2 dogs`])
  const about = dialog.getByLabel('Which dog is it about?')
  await expect(about.locator('option')).toHaveText(['Choose one…', 'Mango', 'Pepper'])
  await expect(dialog.getByRole('button', { name: 'Fill in letter' })).toBeDisabled()
  await about.selectOption({ label: 'Pepper' })
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  await expect(dialog.getByText('Filled in from dog Pepper.')).toBeVisible()
  const letter = await dialog.getByLabel('The letter (you can change it here)').inputValue()
  expect(letter).toContain('Dear Tom Reed,')
  expect(letter).toContain('Pepper is due for a vaccine on May 20, 2027')
  expect(letter).toContain('The fee still owed is $30.00')
  expect(letter).not.toContain('Mango')
  expect(letter).not.toContain('{{')
  await close(dialog)
})

test('d. from a record with nothing linked: it says so before the letter is filled in', async () => {
  const dialog = await openLetters('Lee')
  await expectGroups(dialog, ['Written for another list'])
  await expect(dialog.getByRole('status')).toHaveText("This letter is written for dogs, and Lee Park isn't linked to one. What it takes from a dog will be left as placeholders.")
  await snap('d-nothing-linked')
  await close(dialog)
})

test('e. a linked letter selects manual parts and waits until they are completed or kept on purpose', async () => {
  const name = 'Visit instructions'
  const id = await call('letter-template:create', name, null, 'Hello {{linked:Owner.name}}.\nBring {{name}} at [time] to [place].\n[ ] Bring a leash.')
  const dialog = await openLetters('Biscuit')
  await dialog.getByLabel('Template').selectOption(String(id))
  await dialog.getByRole('button', { name: 'Fill in letter' }).click()
  const text = dialog.getByLabel('The letter (you can change it here)')
  const save = dialog.getByRole('button', { name: /Save as PDF/ })
  await expect(save).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Copy' })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: /Print/ })).toBeDisabled()
  const keep = dialog.getByLabel(/Keep these parts as written/)
  await keep.check()
  await expect(save).toBeEnabled()
  for (const [part, replacement] of [['[time]', 'noon'], ['[place]', 'the park']]) {
    await dialog.getByRole('button', { name: 'Select next part' }).click()
    await expect(text).toBeFocused()
    expect(await text.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(part)
    await page.keyboard.insertText(replacement)
    if (part === '[time]') {
      await expect(save).toBeDisabled()
      await expect(keep).not.toBeChecked()
    }
  }
  await expect(text).toHaveValue('Hello Ana Flores.\nBring Biscuit at noon to the park.\n[ ] Bring a leash.')
  await expect(save).toBeEnabled()
  const path = join(ctx.dataDir, 'completed.pdf')
  await mockSaveDialog(ctx.electronApp, path)
  await save.click()
  await expect.poll(() => existsSync(path)).toBe(true)
  expect(readFileSync(path, 'latin1')).toMatch(/^%PDF-/)
  await close(dialog)
})

test('f. saving many letters with manual parts requires explicit confirmation before a PDF is written', async () => {
  const path = join(ctx.dataDir, 'batch.pdf')
  await mockSaveDialog(ctx.electronApp, path)
  await page.evaluate(() => { window.location.hash = '#/letter-templates' })
  await page.getByRole('button', { name: 'Visit instructions' }).click()
  await page.getByRole('button', { name: /Make letters for many/ }).click()
  const make = page.getByRole('button', { name: 'Make PDF' })
  await make.click()
  const confirm = page.getByRole('dialog', { name: 'Save with unfinished text?' })
  await expect(confirm.getByText(/3 of 3 documents/)).toBeVisible()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  expect(existsSync(path)).toBe(false)
  await make.click()
  await confirm.getByRole('button', { name: 'Save PDF as written' }).click()
  await expect.poll(() => existsSync(path)).toBe(true)
  expect(readFileSync(path, 'latin1')).toMatch(/^%PDF-/)
})
