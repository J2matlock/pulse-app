/**
 * A setup's own guide in the built app (6e-2, 6e-4), with the invented kiln
 * studio template (tests/fixtures/templates/kiln-studio-guide.pulse):
 *   a. a question only the setup's guide answers finds it first; "Show me"
 *      points at the setup's own form; a section opens;
 *   b. "Write a help note for this setup…" writes one by hand, and "Save my
 *      setup as a template file…" puts it in the file;
 *   c. on a workspace with no lists, This setup is a where-to-begin path,
 *      and a topic that needs a list shows how to make one first.
 *
 * Run with `npm run build` first; on this machine
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/help-own-guide.spec.ts`.
 */
import { test, expect } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { launchApp, setupPassword, startSetup, startBlank, applyTemplateInSetup, cleanup, mockSaveDialog, unlockApp, type AppContext } from './helpers'

const PASSWORD = 'KilnStudioPassword123!'
const FIXTURE = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'kiln-studio-guide.pulse')
const OUT = mkdtempSync(join(tmpdir(), 'pulse-e2e-guide-'))

test.setTimeout(180_000)

let ctx: AppContext
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

test('a setup\'s own guide: found, shown, a section opened, a note written by hand and saved into the file', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, PASSWORD)
  await startSetup(page)
  await applyTemplateInSetup(ctx.electronApp, page, FIXTURE)
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })

  // a. Only the kiln guide answers this
  await page.keyboard.press('F1')
  const help = page.getByRole('dialog', { name: 'How do I…?' })
  await expect(help).toBeVisible()
  await expect(help.getByRole('region', { name: 'This setup' })).toContainText('Tips from your template')
  await help.getByLabel('What do you want to do?').fill('which cone for bisque')
  const best = help.getByRole('list', { name: 'Answers, best first' }).getByRole('button').first()
  await expect(best).toContainText('Firing a bisque load before glazing')
  await expect(best).toContainText('From your template')
  await best.click()
  await expect(help.getByRole('heading', { name: 'Firing a bisque load before glazing' })).toBeVisible()
  await expect(help).toContainText('Every day')

  // "Show me" points at the setup's own form, through "Use a form"
  await help.getByRole('button', { name: 'Show me', exact: true }).click()
  const bubble = page.getByRole('dialog', { name: /^Show me:/ })
  await expect(bubble).toContainText('Click "Use a form", then Book a firing.')
  await expect(page.getByTestId('guide-pointer')).toBeVisible({ timeout: 10000 })
  await bubble.getByRole('button', { name: 'Stop' }).click()
  await expect(help).toBeVisible()

  // A section of the setup's daily routine, closed until opened
  await help.getByRole('button', { name: 'Back to the answers' }).click()
  await help.getByLabel('What do you want to do?').fill('update the kiln board')
  await help.getByRole('list', { name: 'Answers, best first' }).getByRole('button').first().click()
  const mistakes = help.getByRole('button', { name: 'Common mistakes and how to undo them' })
  await expect(mistakes).toHaveAttribute('aria-expanded', 'false')
  await mistakes.click()
  await expect(help.getByRole('region', { name: 'Common mistakes and how to undo them' })).toContainText('Moved one too far')

  // b. A help note written by hand, pointing at the setup's own form
  await help.getByRole('button', { name: 'Back to the answers' }).click()
  await help.getByLabel('What do you want to do?').fill('')
  await help.getByRole('button', { name: 'Write a help note for this setup…' }).click()
  await help.getByLabel('Title', { exact: true }).fill('How we load the big kiln')
  await help.getByLabel('What it is', { exact: true }).fill('Heaviest pots on the bottom shelf, nothing touching.')
  await help.getByLabel('Questions people would ask').fill('load the big kiln\nwhich shelf for heavy pots\nhow to stack the kiln')
  const step = help.getByRole('group', { name: 'Step 1' })
  await step.getByLabel('What to do').fill('Click "Use a form", then Book a firing.')
  await step.getByLabel('What it is for').fill('Every load is booked first.')
  await step.getByLabel('What happens next').fill('The form opens.')
  await step.getByLabel('What it points at').selectOption({ label: 'The form Book a firing' })
  await help.getByRole('button', { name: 'Save the help note' }).click()
  await expect(help.getByRole('heading', { name: 'How we load the big kiln' })).toBeVisible()
  await help.getByRole('button', { name: 'Back to the answers' }).click()
  await help.getByLabel('What do you want to do?').fill('which shelf for heavy pots')
  await expect(help.getByRole('list', { name: 'Answers, best first' }).getByRole('button').first()).toContainText('Your help note')
  await help.getByRole('button', { name: 'Close help' }).click()

  // Save my setup as a template file: the note is in it, whole
  const out = join(OUT, 'kiln-saved.pulse')
  await mockSaveDialog(ctx.electronApp, out)
  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  await page.getByTestId('workspace-more').locator('summary').click()
  await page.getByRole('button', { name: 'Save my setup as a template file…' }).click()
  await expect.poll(() => { try { return readFileSync(out, 'utf8').length } catch { return 0 } }, { timeout: 15000 }).toBeGreaterThan(0)
  const saved = JSON.parse(readFileSync(out, 'utf8')) as { helpTips: Array<{ title: string; steps?: Array<{ target?: unknown }> }> }
  const note = saved.helpTips.find(t => t.title === 'How we load the big kiln')
  expect(note?.steps?.[0]?.target).toEqual({ list: 'Firings', form: 'Book a firing' })
  expect(saved.helpTips.map(t => t.title)).toContain('Firing a bisque load before glazing')
})

test('a workspace with no lists: where to begin, and a topic that needs a list shows how to make one first', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, PASSWORD)
  await startSetup(page)
  await startBlank(page)
  // Take the only list away, so nothing is set up
  await page.evaluate(async () => {
    const api = (window as unknown as { api: { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown }> } }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number }>
    for (const g of grids) await api.invoke('grid:delete', g.id)
  })
  await page.reload()
  await unlockApp(page, PASSWORD)
  await page.waitForSelector('nav, [class*="sidebar"]', { timeout: 20000 })

  await page.keyboard.press('F1')
  const help = page.getByRole('dialog', { name: 'How do I…?' })
  const setup = help.getByRole('region', { name: 'This setup' })
  await expect(setup).toContainText('Nothing is set up yet')
  await expect(setup.getByRole('button', { name: /^Show me:/ })).toHaveCount(3)

  await help.getByLabel('What do you want to do?').fill('add a column')
  await help.getByRole('list', { name: 'Answers, best first' }).getByRole('button').first().click()
  await expect(help).toContainText('Before this, you need')
  await help.getByRole('button', { name: 'Show me how to do that first' }).click()
  const bubble = page.getByRole('dialog', { name: /^Show me:/ })
  await expect(bubble).toHaveAttribute('aria-label', /Make a new/)
  await expect(bubble).toContainText('it is needed for “Add a column”')
})
