/**
 * Updating a setup from a newer version of its template file (6c), in the
 * built app: version 1 of the invented puppet workshop
 * (tests/fixtures/templates/puppet-workshop-v1.pulse) at first run, records,
 * notes and links entered and a letter reworded, then version 2 opened from
 * Settings > Words & features: "Update this setup…", the plan, "Update", the
 * backup's path, the records untouched, then "Undo the update".
 *
 * Run with `npm run build` then
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/template-update.spec.ts`.
 * Screenshots go to SHOTS_DIR (default: test-results/template-update).
 */
import { test, expect, type Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync } from 'fs'
import { launchApp, setupPassword, startSetup, finishSetup, openTemplateInSetup, mockFileDialog, cleanup, type AppContext } from './helpers'

const PASSWORD = 'TemplateUpdate123!'
const SHOTS = process.env.SHOTS_DIR || join(__dirname, '..', 'test-results', 'template-update')
const FIXTURES = join(__dirname, '..', 'tests', 'fixtures', 'templates')
const V1 = join(FIXTURES, 'puppet-workshop-v1.pulse')
const V2 = join(FIXTURES, 'puppet-workshop-v2.pulse')

test.setTimeout(180_000)

type Api = { invoke: (c: string, ...a: unknown[]) => Promise<{ ok: boolean; data: unknown; error?: string }> }

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx); ctx = undefined })
test.beforeAll(() => { mkdirSync(SHOTS, { recursive: true }) })

async function snap(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/** Everything a person entered that the app can show: every list's records and values, their notes and links */
async function entered(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = ((await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>).filter(g => g.name !== 'Shows')
    const out: unknown[] = []
    for (const g of grids.sort((a, b) => a.id - b.id)) {
      const full = (await api.invoke('grid:get-full', g.id)).data as { columns: Array<{ id: number; name: string; column_type: string }>; rows: Array<Record<string, unknown>> }
      // Columns an update may add are left out: only what was here before is compared
      const cols = full.columns.filter(c => !['Insurance value', 'Next check', 'Shows'].includes(c.name))
      for (const r of full.rows.sort((a, b) => Number(a.row_id) - Number(b.row_id))) {
        const notes = ((await api.invoke('case-log:get', r.row_id, true, true)).data as Array<{ id: number; content: string; log_type: string; created_at: string }>)
          .map(n => [n.id, n.content, n.log_type, n.created_at])
        // The links between records (a link type the update adds has none)
        const links = ((await api.invoke('links:get', r.row_id)).data as Array<{ type: { id: number }; direction: string; records: Array<{ row_id: number }> }>)
          .flatMap(l => l.records.map(x => [l.type.id, l.direction, x.row_id]))
        out.push([g.name, r.row_id, cols.map(c => [c.name, r[`col_${c.id}`] ?? null]), notes, links])
      }
    }
    return JSON.stringify(out)
  })
}

test('a newer version of the template updates the setup, leaves every record as it was, and undoes in one step', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.unmaximize()
    win?.setContentSize(1366, 900)
  })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')

  // Version 1 at first run, without its sample data
  const first = await openTemplateInSetup(ctx.electronApp, page, V1)
  await expect(first.getByRole('heading', { name: 'Puppet workshop' })).toBeVisible()
  const sample = first.getByRole('checkbox', { name: /add sample data/i })
  if (await sample.isChecked()) await sample.uncheck()
  await first.getByRole('button', { name: /^add$/i }).click()
  await finishSetup(page)
  await page.evaluate(async () => {
    await (window as unknown as { api: Api }).api.invoke('settings:update', 'onboarding_recovery_snooze_until', '2099-12-31')
  })
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 2000 }).catch(() => {})

  // Records, values, a note and a link; and the customer rewords a letter
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const must = async (c: string, ...a: unknown[]) => { const r = await api.invoke(c, ...a); if (!r.ok) throw new Error(`${c}: ${r.error}`); return r.data }
    const grids = await must('grid:get-all') as Array<{ id: number; name: string }>
    const colsOf = async (name: string) => ((await must('grid:get-full', grids.find(g => g.name === name)!.id)) as { columns: Array<{ id: number; name: string }> }).columns
    const puppets = grids.find(g => g.name === 'Puppets')!, people = grids.find(g => g.name === 'Puppeteers')!
    const pc = await colsOf('Puppets'), qc = await colsOf('Puppeteers')
    const col = (cs: Array<{ id: number; name: string }>, n: string) => cs.find(c => c.name === n)!.id
    const felt = Number(await must('row:create', puppets.id))
    const robin = Number(await must('row:create', people.id))
    await must('cell:update', felt, col(pc, 'Name'), 'Captain Felt', null)
    await must('cell:update', felt, col(pc, 'Kind'), 'String', null)
    await must('cell:update', felt, col(pc, 'Last repaint'), '2026-03-14', null)
    await must('cell:update', robin, col(qc, 'Name'), 'Robin Quill', null)
    await must('cell:update', robin, col(qc, 'Phone'), '555-0101', null)
    await must('case-log:create', felt, 'Repainted the hat', 'repair', null)
    const types = await must('links:types-get-all', puppets.id) as Array<{ id: number; label_forward: string }>
    await must('links:add', types.find(t => t.label_forward === 'Played by')!.id, felt, robin)
    const letters = await must('letter-template:get-all') as Array<{ id: number; name: string }>
    await must('letter-template:update', letters.find(l => l.name === 'Late return notice')!.id, { content: 'Dear {{field:Name}}, our puppet misses home.' })
  })
  const before = await entered(page)

  // Version 2 from Settings > Words & features
  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  await expect(page.getByTestId('workspace-template-version')).toHaveText('Set up from “Puppet workshop”, version 1')
  await mockFileDialog(ctx.electronApp, [V2])
  await page.getByRole('button', { name: 'Open a template file…' }).click()
  const offer = page.getByTestId('starter-update-offer')
  await expect(offer).toContainText('This is version 2 of the template your setup came from (yours is version 1).')
  await expect(page.getByRole('button', { name: 'Add as new lists' })).toBeVisible()
  await snap(page, '1-offer')
  await offer.getByRole('button', { name: 'Update this setup…' }).click()

  const plan = page.getByRole('dialog', { name: 'Update this setup' })
  await expect(plan.getByText('From version 1 to version 2 of “Puppet workshop”.')).toBeVisible()
  await expect(plan.getByRole('region', { name: 'Shows' })).toContainText('Will be added')
  await expect(plan.getByRole('region', { name: 'Puppets' })).toContainText('Column “Insurance value”')
  await expect(plan.getByText(/Late return notice \(updated\)/)).toBeVisible()
  await expect(plan.getByText('Stays as it is', { exact: true })).toBeVisible()
  await snap(page, '2-plan')
  await plan.getByRole('button', { name: 'Update' }).click()

  const done = page.getByRole('dialog', { name: 'Your setup is updated' })
  await expect(done).toBeVisible({ timeout: 20000 })
  const backupPath = (await done.getByTestId('update-backup-path').textContent()) ?? ''
  expect(backupPath).toMatch(/pulse-before-update-\d{8}-\d{6}\.pulse-backup$/)
  expect(existsSync(backupPath)).toBe(true)
  await snap(page, '3-done')

  // Every record, value, note and link as it was; the new list is there, empty
  expect(await entered(page)).toBe(before)
  const after = await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ id: number; name: string }>
    const letters = (await api.invoke('letter-template:get-all')).data as Array<{ name: string; content: string }>
    const shows = grids.find(g => g.name === 'Shows')
    const rows = shows ? ((await api.invoke('grid:get-full', shows.id)).data as { rows: unknown[] }).rows.length : -1
    return { lists: grids.map(g => g.name).sort(), showRows: rows, letters: letters.map(l => l.name).sort(), late: letters.find(l => l.name === 'Late return notice')?.content }
  })
  expect(after.lists).toEqual(['Puppeteers', 'Puppets', 'Shows'])
  expect(after.showRows).toBe(0)
  expect(after.letters).toEqual(expect.arrayContaining(['Late return notice', 'Late return notice (updated)', 'Show invitation']))
  expect(after.late).toMatch(/misses home/)

  // Undo the whole update in one step
  await done.getByRole('button', { name: 'Undo the update' }).click()
  await expect(page.getByRole('heading', { name: 'Update undone' })).toBeVisible()
  await snap(page, '4-undone')
  await page.getByRole('button', { name: 'Done' }).click()
  const undone = await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    const grids = (await api.invoke('grid:get-all')).data as Array<{ name: string }>
    const letters = (await api.invoke('letter-template:get-all')).data as Array<{ name: string }>
    return { lists: grids.map(g => g.name).sort(), letters: letters.map(l => l.name).sort() }
  })
  expect(undone.lists).toEqual(['Puppeteers', 'Puppets'])
  expect(undone.letters).not.toContain('Late return notice (updated)')
  expect(await entered(page)).toBe(before)
  await expect(page.getByTestId('workspace-template-version')).toHaveText('Set up from “Puppet workshop”, version 1')
})
