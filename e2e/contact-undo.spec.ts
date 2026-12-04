/**
 * Deleting a contact acts at once with an Undo toast, and Undo is exact (main
 * keeps its own copy): in the built app, a contact with two history entries
 * and a link to a record is deleted from its page, then the toast's Undo
 * brings back the same contact, under the same id, with its history and its
 * link, and writes no new history.
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/contact-undo.spec.ts`.
 */
import { test, expect, type Page } from '@playwright/test'
import { launchApp, setupPassword, startSetup, startBlank, cleanup, type AppContext } from './helpers'

const PASSWORD = 'ContactUndoPassword123!'
const CONTACT = 'Dana Wexley'
const MEMBER = 'Owen Pike'

test.setTimeout(180_000)

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx) })

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }
async function call<T>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(async ([c, a]) => (window as unknown as { api: Api }).api.invoke(c as string, ...(a as unknown[])), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

test('delete a contact with history and a link, then Undo: the same contact comes back with both', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await startBlank(page)
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })

  // A member to link to
  await page.getByRole('button', { name: 'Add member', exact: true }).click()
  const editor = page.locator('[role="grid"] input:focus, [role="grid"] textarea:focus')
  await expect(editor).toBeVisible({ timeout: 5000 })
  await editor.fill(MEMBER)
  await editor.press('Enter')
  await expect(page.locator('[role="grid"]').getByText(MEMBER, { exact: true })).toBeVisible({ timeout: 5000 })
  const grid = (await call<Array<{ id: number; name: string }>>(page, 'grid:get-all')).find(g => g.name === 'Members')!
  const full = await call<{ rows: Array<Record<string, unknown>> }>(page, 'grid:get-full', grid.id)
  const memberId = full.rows[0]!.row_id as number

  // The directory is off in a blank workspace: turn it on, then a contact with history and a link
  await call(page, 'workspace:update', { features: { contactsDirectory: true } })
  const contact = await call<{ id: number }>(page, 'contacts:create', { name: CONTACT, org_name: 'Harbor Clinic', phone_main: '555-0199' })
  await call(page, 'contacts:add-interaction', contact.id, 'call', 'Asked about the spring schedule.')
  await call(page, 'contacts:add-interaction', contact.id, 'email', 'Sent the intake packet.')
  await call(page, 'contacts:link-client', contact.id, memberId, grid.id)
  const historyBefore = await call<Array<{ id: number; content: string }>>(page, 'contacts:get-interactions', contact.id)
  expect(historyBefore).toHaveLength(2)

  await page.evaluate(() => { window.location.hash = '#/contacts' })
  await page.getByText(CONTACT, { exact: true }).first().click()
  await expect(page.getByRole('tab', { name: /History \(2\)/ })).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('tab', { name: /Members \(1\)/ })).toBeVisible()

  // Delete: gone at once, no question first
  await page.getByRole('button', { name: 'Delete contact' }).click()
  await expect.poll(async () => (await call<Array<{ id: number }>>(page, 'contacts:get-all', {})).length).toBe(0)
  await expect(page.getByText(CONTACT, { exact: true })).toHaveCount(0)

  // The toast's Undo: the same contact, the same id, its history and its link
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await call<Array<{ id: number }>>(page, 'contacts:get-all', {})).map(c => c.id)).toEqual([contact.id])
  const historyAfter = await call<Array<{ id: number; content: string }>>(page, 'contacts:get-interactions', contact.id)
  expect(historyAfter.map(h => [h.id, h.content]).sort()).toEqual(historyBefore.map(h => [h.id, h.content]).sort())
  const links = await call<Array<{ row_id: number }>>(page, 'contacts:get-client-links', { providerId: contact.id })
  expect(links.map(l => l.row_id)).toEqual([memberId])

  await page.getByText(CONTACT, { exact: true }).first().click()
  await expect(page.getByRole('tab', { name: /History \(2\)/ })).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('tab', { name: /Members \(1\)/ })).toBeVisible()
})
