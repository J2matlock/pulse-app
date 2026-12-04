/**
 * Pip as a system, driven live in the built app:
 *  1. A blank workspace: the "Build it yourself" launchpad and its "Do this
 *     step for me"; every creation guide from its first step to Done, with
 *     "Turn on …" and "Set up a starter one for me" where the help offers them
 *     and the guide's own "Do this step for me"; each step's spotlight must
 *     land on a control that is on screen.
 *  2. A workspace made from the made-up library file: the first step of every
 *     built-in topic that has a guide, "This setup" answers for a calculation,
 *     a rule, a form, a letter and a report, and a search with no answers.
 *  3. Everyday mode: the help hides every shortcut that changes setup, a
 *     setup guide says why it can't point, the tour skips the steps it hides,
 *     and nothing about the setup changes.
 *
 * Results are written to test-results/pip-sweep/*.json. Run with `npm run build`
 * first, then on this machine
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/help-pip-sweep.spec.ts --workers=1`.
 * PULSE_PIP_FULL=1 also walks every later step of every built-in guide (Next only).
 * The three tests take about 5 minutes together, so they run only with
 * PULSE_PIP_SWEEP=1 (like the speed spec's PULSE_PERF=1).
 */
import { test, expect, type Page, type Locator } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { launchApp, setupPassword, startSetup, startBlank, applyTemplateInSetup, unlockApp, cleanup, TEMPLATE_FIXTURES, type AppContext } from './helpers'

const PASSWORD = 'PipSweepPassword123!'
const OUT = join(__dirname, '..', 'test-results', 'pip-sweep')
const FULL = process.env.PULSE_PIP_FULL === '1'

test.setTimeout(FULL ? 1_200_000 : 360_000)
test.skip(process.env.PULSE_PIP_SWEEP !== '1' && !FULL, 'Set PULSE_PIP_SWEEP=1 to run the Pip sweep (about 5 minutes)')

let ctx: AppContext | undefined
test.afterEach(async () => { if (ctx) await cleanup(ctx); ctx = undefined })

function save(name: string, data: unknown): void {
  mkdirSync(OUT, { recursive: true })
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(data, null, 2))
}

type Invoke = (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data?: unknown; error?: string }>
async function invoke<T = unknown>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  const res = await page.evaluate(([c, a]) => ((globalThis as unknown as { api: { invoke: Invoke } }).api.invoke(c as string, ...(a as unknown[]))), [channel, args] as const)
  if (!res.ok) throw new Error(`${channel}: ${res.error}`)
  return res.data as T
}

interface SetupSummaryLite {
  lists: Array<{ name: string; columns: string[]; choices?: string[]; dates?: string[]; links?: string[]; rules: unknown[]; forms: unknown[]; stage: unknown; ownRecords?: number }>
  reports: Array<{ name: string }>
  checklists: unknown[]
  letters: unknown[]
}
const summary = (page: Page) => invoke<SetupSummaryLite>(page, 'help:setup-summary')

/** What the guide bubble shows right now */
async function bubbleState(page: Page) {
  return page.evaluate(() => {
    const b = document.querySelector('[data-help-bubble]')
    if (!b) return null
    const step = [...b.querySelectorAll('p')].map(p => p.textContent?.trim() ?? '').find(t => /^Step \d+ of \d+$/.test(t)) ?? ''
    const ptr = !!document.querySelector('[data-testid="guide-pointer"]')
    const hint = b.querySelector('[data-guide-hint]')?.textContent?.trim() ?? null
    const text = b.querySelector('#guide-step-text')?.textContent?.trim() ?? ''
    // The spotlight's hole is the target's box (GuideOverlay's cutout)
    const hole = document.querySelector('[data-help-guide] > div.rounded-lg[aria-hidden="true"]') as HTMLElement | null
    const r = hole?.getBoundingClientRect()
    const box = r ? { x: r.x + 6, y: r.y + 6, w: r.width - 12, h: r.height - 12 } : null
    const inView = !!r && r.width > 4 && r.height > 4 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight
    const quick = [...b.querySelectorAll('button')].some(x => /do this step for me|^turn on /i.test(x.textContent?.trim() ?? ''))
    return { step, ptr, hint, text, box, inView, quick, hash: location.hash }
  })
}

const MISSING_WORDS = /I can't see|This is switched off|This is on another screen|Open one first|has no .* yet|Everyday mode is on/i
const CALM_WORDS = /The Trash is empty|Nothing has moved|all caught up/i

type StepResult = { topic: string; step: string; status: 'OK' | 'FIRST' | 'MISS' | 'CALM' | 'NONE'; detail: string; hash: string }

/** Waits for the step's pointer (or the bubble's word that it can't point), and says which */
async function settleStep(page: Page, topic: string): Promise<StepResult> {
  const start = Date.now()
  let s = await bubbleState(page)
  while (Date.now() - start < 3500) {
    s = await bubbleState(page)
    if (!s) break
    if (s.ptr && s.inView) {
      await page.waitForTimeout(150)
      s = (await bubbleState(page)) ?? s
      break
    }
    if (MISSING_WORDS.test(s.text) || CALM_WORDS.test(s.text)) break
    await page.waitForTimeout(120)
  }
  if (!s) return { topic, step: '?', status: 'NONE', detail: 'no bubble', hash: '' }
  const status: StepResult['status'] = s.ptr && s.inView
    ? (s.hint?.startsWith('First:') ? 'FIRST' : 'OK')
    : CALM_WORDS.test(s.text) ? 'CALM' : 'MISS'
  return { topic, step: s.step, status, detail: (s.hint ? `${s.hint} | ` : '') + s.text.slice(0, 220), hash: s.hash }
}

async function closeHelp(page: Page): Promise<void> {
  const help = page.locator('[data-help-window]')
  if (await help.isVisible().catch(() => false)) await help.getByRole('button', { name: 'Close help' }).click().catch(() => {})
  const bar = page.getByRole('region', { name: 'Help, minimised' })
  if (await bar.isVisible().catch(() => false)) {
    await bar.getByRole('button', { name: 'Show the help window again' }).click().catch(() => {})
    await help.getByRole('button', { name: 'Close help' }).click().catch(() => {})
  }
}

async function stopGuide(page: Page): Promise<void> {
  const bubble = page.locator('[data-help-bubble]')
  if (await bubble.isVisible().catch(() => false)) await bubble.getByRole('button', { name: 'Stop', exact: true }).click().catch(() => {})
}

async function dismissAll(page: Page): Promise<void> {
  await stopGuide(page)
  for (let i = 0; i < 6; i++) {
    const open = await page.evaluate(() => !!document.querySelector('[data-dialog-backdrop], [role="menu"]'))
    if (!open) break
    if (i >= 2) {
      // Escape didn't close it: the top dialog's own Cancel or Close
      const top = page.locator('[data-dialog-backdrop]').last().getByRole('button', { name: /^(Cancel|Close|Close without saving|Discard)$/ }).first()
      if (await top.isVisible().catch(() => false)) await top.click().catch(() => {})
    } else {
      await page.keyboard.press('Escape')
    }
    await page.waitForTimeout(200)
  }
  await closeHelp(page)
}

/** Opens one topic in the help window from the Help page's list */
async function openTopic(page: Page, id: string): Promise<Locator> {
  await page.evaluate(() => { window.location.hash = '#/help' })
  const btn = page.locator(`[data-help-topic="${id}"]`).first()
  await btn.waitFor({ state: 'visible', timeout: 8000 })
  await btn.click()
  const help = page.locator('[data-help-window]')
  await help.locator(`#help-topic-${CSS.escape(id)}`).waitFor({ state: 'visible', timeout: 6000 })
  return help
}

/** CSS.escape for Node (topic ids are simple, but some have a colon) */
const CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) }

/**
 * Walks a running guide to its end: each step must point at something on screen
 * (directly, or at the opener of the step before with "First: …"). Clicking the
 * spotlighted control (not a box to type in) is what a person would do; when that
 * doesn't move the guide on, Next does.
 */
async function walkGuide(page: Page, topic: string, opts: { click: boolean }): Promise<StepResult[]> {
  const out: StepResult[] = []
  const bubble = page.locator('[data-help-bubble]')
  await bubble.waitFor({ state: 'visible', timeout: 8000 })
  for (let guard = 0; guard < 14; guard++) {
    if (!(await bubble.isVisible().catch(() => false))) break
    const res = await settleStep(page, topic)
    out.push(res)
    const s = await bubbleState(page)
    if (!s) break
    const before = s.step
    const [, n, of] = /Step (\d+) of (\d+)/.exec(before) ?? []
    const last = n !== undefined && n === of
    if (opts.click && !last && res.status === 'OK' && s.box) {
      const what = await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y) as HTMLElement | null
        if (!el) return 'none'
        if (el.closest('[data-help-layer], [data-help-bubble]')) return 'help'
        if (el.closest('input, textarea, select, [contenteditable="true"]')) return 'field'
        return 'click'
      }, { x: s.box.x + s.box.w / 2, y: s.box.y + s.box.h / 2 })
      if (what === 'click') {
        await page.mouse.click(s.box.x + s.box.w / 2, s.box.y + s.box.h / 2)
        await page.waitForTimeout(1000)
        const after = await bubbleState(page)
        if (!after || after.step !== before) continue
      }
    }
    const nextBtn = bubble.getByRole('button', { name: /^(Next|Done|Done, carry on)$/ })
    if (!(await nextBtn.isVisible().catch(() => false))) break
    await nextBtn.click()
    await page.waitForTimeout(200)
  }
  return out
}

test('Pip on a blank workspace: the launchpad and every creation guide to Done', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1440, 900) })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await startBlank(page)
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 1000 }).catch(() => {})

  // The list setup made goes to the Trash, so the workspace has none
  const grids = await invoke<Array<{ id: number }>>(page, 'grid:get-all')
  for (const g of grids) await invoke(page, 'grid:delete', g.id)
  await page.evaluate(() => { window.location.hash = '#/dashboard' })
  // A reload locks: unlocking on a page that isn't a list is one of the states Pip must cope with
  await page.reload()
  await unlockApp(page, PASSWORD)
  await page.waitForSelector('[data-help-button]', { timeout: 20000 })

  const results: Record<string, unknown> = {}
  const t0 = Date.now()
  const lap = (what: string) => console.log(`${what}: ${Math.round((Date.now() - t0) / 1000)} s`)

  // The launchpad starts at the first block and moves on when its shortcut has run
  await page.evaluate(() => { window.location.hash = '#/help' })
  const launchpad = page.getByTestId('diy-launchpad').first()
  await expect(launchpad).toBeVisible({ timeout: 8000 })
  await expect(launchpad).toContainText('Step 1 of 7')
  // Zero answers: Pip is puzzled and offers places to start
  const helpSearch = page.getByLabel('What do you want to do?').first()
  await helpSearch.fill('zxqjvblorp')
  await expect(page.getByTestId('help-empty-suggestions').first()).toBeVisible({ timeout: 5000 })
  results.zeroHitMood = await page.getByTestId('pip-mascot').first().getAttribute('data-pip-mood')
  await helpSearch.fill('')

  const launchSteps: string[] = []
  for (let i = 0; i < 7; i++) {
    const text = (await launchpad.innerText()).split('\n').find(l => /Step \d of 7|All 7/.test(l)) ?? ''
    launchSteps.push(text)
    const doIt = launchpad.getByRole('button', { name: /do this step for me/i })
    if (!(await doIt.isVisible().catch(() => false))) break
    await doIt.click()
    await page.waitForTimeout(1200)
    await dismissAll(page)
    await page.evaluate(() => { window.location.hash = '#/help' })
    await expect(launchpad).toBeVisible({ timeout: 8000 })
  }
  results.launchpad = launchSteps
  lap('launchpad')
  // A shortcut that only opens an editor makes nothing, so the launchpad stays on that block
  expect(launchSteps[0]).toContain('Step 1 of 7')
  expect(launchSteps[1]).toContain('Step 2 of 7')
  expect(launchSteps[2]).toContain('Step 3 of 7')
  expect(launchSteps[3]).toContain('Step 4 of 7')
  const s1 = await summary(page)
  results.afterLaunchpad = { lists: s1.lists.map(l => ({ name: l.name, columns: l.columns, stage: !!l.stage })) }
  expect(s1.lists.length).toBe(1)
  expect(s1.lists[0]!.stage).toBeTruthy()

  // Every creation guide, first step to Done
  const CREATION = ['list-new', 'col-add', 'col-dropdown', 'col-date', 'col-number', 'dl-add-rule', 'stage-setup', 'stage-board', 'link-setup', 'col-link', 'form-make', 'cl-template', 'letter-template', 'report-new', 'rec-add', 'rec-open']
  const walks: StepResult[] = []
  const offers: Array<{ topic: string; did: string }> = []
  for (const id of CREATION) {
    const help = await openTopic(page, id)
    const turnOn = help.getByRole('button', { name: /^Turn on / })
    if (await turnOn.isVisible().catch(() => false)) {
      offers.push({ topic: id, did: (await turnOn.innerText()).trim() })
      await turnOn.click()
      await expect(turnOn).toBeHidden({ timeout: 6000 })
    }
    const starter = help.locator('[data-help-needs]').getByRole('button', { name: 'Set up a starter one for me' })
    if (await starter.isVisible().catch(() => false)) {
      offers.push({ topic: id, did: 'Set up a starter one for me' })
      await starter.click()
      await expect(help.locator('[data-help-needs]')).toBeHidden({ timeout: 8000 })
    }
    await help.getByRole('button', { name: 'Show me', exact: true }).click()
    const steps = await walkGuide(page, id, { click: true })
    console.log(id, steps.map(x => `${x.step}:${x.status}`).join(' '))
    walks.push(...steps)
    await dismissAll(page)
  }
  results.offers = offers
  lap('creation guides')
  results.walks = walks
  save('blank', results)

  // The guide's own "Do this step for me" on the first step of each guide that has one
  const quick: Array<{ topic: string; message: string; ok: boolean }> = []
  for (const id of ['col-dropdown', 'col-number', 'stage-board', 'form-make', 'cl-template', 'letter-template', 'report-new', 'dl-add-rule', 'link-setup']) {
    const help = await openTopic(page, id)
    await help.getByRole('button', { name: 'Show me', exact: true }).click()
    const bubble = page.locator('[data-help-bubble]')
    await bubble.waitFor({ state: 'visible', timeout: 8000 })
    const doIt = bubble.getByRole('button', { name: /do this step for me/i })
    if (!(await doIt.isVisible().catch(() => false))) {
      quick.push({ topic: id, message: 'no shortcut on step 1', ok: false })
      await dismissAll(page)
      continue
    }
    await doIt.click()
    await page.waitForTimeout(1600)
    const err = await bubble.getByRole('alert').innerText({ timeout: 500 }).catch(() => '')
    // What it left on screen: the page it went to and the builder it opened
    const seen = await page.evaluate(() => ({
      hash: location.hash,
      dialog: [...document.querySelectorAll('[role="dialog"]')].filter(d => !d.closest('[data-help-guide], [data-help-window]')).map(d => d.getAttribute('aria-label') ?? d.querySelector('h2')?.textContent ?? '').join(' / '),
      board: !!document.querySelector('[data-testid="board-view"], [aria-label*="Board"]'),
    }))
    const expectSeen: Record<string, (x: typeof seen) => boolean> = {
      'form-make': x => /form/i.test(x.dialog),
      'cl-template': x => x.hash.startsWith('#/templates'),
      'letter-template': x => x.hash.startsWith('#/letter-templates'),
      'report-new': x => x.hash.startsWith('#/reports'),
      'dl-add-rule': x => /rule|deadline/i.test(x.dialog),
      'link-setup': x => /link/i.test(x.dialog),
    }
    const effect = expectSeen[id] ? expectSeen[id]!(seen) : true
    quick.push({ topic: id, message: `${err || 'ran'} | ${JSON.stringify(seen)}`, ok: !err && effect })
    await dismissAll(page)
  }
  results.quick = quick
  lap('quick actions')

  const s2 = await summary(page)
  results.finalSetup = s2
  save('blank', results)

  // The shortcuts that make something made it
  expect(s2.lists.some(l => (l.choices ?? []).includes('Category'))).toBe(true)
  expect(s2.lists.some(l => l.columns.includes('Amount'))).toBe(true)
  expect(s2.lists.length).toBeGreaterThanOrEqual(2)
  const bad = walks.filter(w => w.status === 'MISS' || w.status === 'NONE')
  expect(bad, JSON.stringify(bad, null, 2)).toEqual([])
  expect(quick.filter(q => !q.ok), JSON.stringify(quick, null, 2)).toEqual([])
})

test('Pip on a workspace from the library file: every guide\'s first step, This setup answers', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1440, 900) })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, TEMPLATE_FIXTURES.library)
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 1000 }).catch(() => {})

  // A calculation with brackets and a Deadline column, so This setup has one to explain
  const grids = await invoke<Array<{ id: number; name: string }>>(page, 'grid:get-all')
  const members = grids.find(g => g.name === 'Members')!
  await invoke(page, 'column:create', members.id, 'Days since check', 'formula', JSON.stringify({ formula: { expr: '1 + (today - [Card check])', result: 'number', decimals: 0 } }))

  const topicIds: string[] = await page.evaluate(async () => {
    window.location.hash = '#/help'
    await new Promise(r => setTimeout(r, 600))
    return [...document.querySelectorAll('[data-help-topic]')].map(b => b.getAttribute('data-help-topic')!).filter(Boolean)
  })
  const unique = [...new Set(topicIds)]
  const first: StepResult[] = []
  const full: StepResult[] = []
  for (const id of unique) {
    await dismissAll(page)
    const help = await openTopic(page, id)
    const showMe = help.getByRole('button', { name: 'Show me', exact: true })
    if (!(await showMe.isVisible().catch(() => false))) {
      first.push({ topic: id, step: '-', status: 'NONE', detail: 'no Show me (switched off, or no guide)', hash: '' })
      continue
    }
    await showMe.click()
    if (FULL) {
      const steps = await walkGuide(page, id, { click: false })
      first.push(steps[0] ?? { topic: id, step: '?', status: 'NONE', detail: 'no bubble', hash: '' })
      full.push(...steps)
    } else {
      await page.locator('[data-help-bubble]').waitFor({ state: 'visible', timeout: 8000 })
      first.push(await settleStep(page, id))
    }
  }
  await dismissAll(page)

  // This setup: one answer of each kind is found by a plain question and opens
  const qa: Array<{ query: string; found: string | null; text: string }> = []
  const asks = [
    { query: 'how is Days since check worked out', prefix: 'setup:calc:' },
    { query: 'when is Card check due', prefix: 'setup:rule:' },
    { query: 'Renew and pay form', prefix: 'setup:form:' },
    { query: 'Overdue notice letter', prefix: 'setup:letter:' },
    { query: 'Fines by shelf report', prefix: 'setup:report:' },
  ]
  await page.keyboard.press('F1')
  const help = page.getByRole('dialog', { name: 'How do I…?' })
  await expect(help).toBeVisible()
  for (const a of asks) {
    const back = help.getByRole('button', { name: 'Back to the answers' })
    if (await back.isVisible().catch(() => false)) await back.click()
    await help.getByLabel('What do you want to do?').fill(a.query)
    await page.waitForTimeout(300)
    const hit = help.locator(`[data-help-topic^="${a.prefix}"]`).first()
    const found = await hit.isVisible().catch(() => false) ? await hit.getAttribute('data-help-topic') : null
    let text = ''
    if (found) {
      await hit.click()
      text = (await help.locator('article').first().innerText()).slice(0, 600)
    }
    qa.push({ query: a.query, found, text })
  }
  await dismissAll(page)
  save('library', { first, full, qa })

  const missed = first.filter(r => r.status === 'MISS' || r.status === 'NONE' && !/no Show me/.test(r.detail))
  expect(missed, JSON.stringify(missed, null, 2)).toEqual([])
  expect(qa.filter(q => !q.found), JSON.stringify(qa, null, 2)).toEqual([])
})

/** Starts "Take the tour" from the Help page and walks it with Next; each step must point at something */
async function walkTour(page: Page, label: string): Promise<StepResult[]> {
  await dismissAll(page)
  await page.evaluate(() => { window.location.hash = '#/help' })
  // The page that is leaving can still hold its own button for a moment
  await page.getByRole('button', { name: 'Take the tour', exact: true }).first().click()
  return walkGuide(page, label, { click: false })
}

test('Pip in Everyday mode: no setup shortcuts, guides say why, the tour skips hidden steps, nothing changes', async () => {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1440, 900) })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await startBlank(page)
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 1000 }).catch(() => {})

  const tourOff = await walkTour(page, 'tour')
  await dismissAll(page)

  // Locking ends a guide and closes the window; after unlocking, This setup is read again
  let help = await openTopic(page, 'col-add')
  await help.getByRole('button', { name: 'Show me', exact: true }).click()
  await expect(page.locator('[data-help-bubble]')).toBeVisible()
  await page.keyboard.press('Control+l')
  await page.waitForSelector('input[type="password"]', { timeout: 15000 })
  await expect(page.locator('[data-help-bubble], [data-help-window]')).toHaveCount(0)
  await unlockApp(page, PASSWORD)
  await expect(page.locator('[data-help-bubble], [data-help-window]')).toHaveCount(0)
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'How do I…?' }).getByRole('region', { name: 'This setup' })).toContainText('The Members list', { timeout: 8000 })
  await dismissAll(page)

  await page.evaluate(() => { window.location.hash = '#/settings?tab=workspace' })
  const toggle = page.getByRole('switch', { name: 'Everyday mode (hide setup tools)' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  const before = await summary(page)

  // The launchpad keeps its steps but offers no shortcut that changes setup
  await page.evaluate(() => { window.location.hash = '#/help' })
  const launchpad = page.getByTestId('diy-launchpad').first()
  await expect(launchpad).toBeVisible({ timeout: 8000 })
  await expect(launchpad.getByRole('button', { name: /do this step for me/i })).toHaveCount(0)

  // A setup topic: the banner, no shortcut; its guide says why it can't point, with the way out
  help = await openTopic(page, 'col-add')
  await expect(help.getByText(/Everyday mode is on/).first()).toBeVisible()
  await expect(help.getByRole('button', { name: /do this step for me/i })).toHaveCount(0)
  await help.getByRole('button', { name: 'Show me', exact: true }).click()
  const bubble = page.locator('[data-help-bubble]')
  await expect(bubble).toContainText('Everyday mode is on', { timeout: 5000 })
  await expect(bubble.getByRole('button', { name: 'Turn off Everyday mode' })).toBeVisible()
  await expect(bubble.getByRole('button', { name: /do this step for me/i })).toHaveCount(0)
  await dismissAll(page)

  // A switched-off feature is said, with no "Turn on"
  help = await openTopic(page, 'link-setup')
  await expect(help.getByText('This is switched off right now.')).toBeVisible()
  await expect(help.getByRole('button', { name: /^Turn on / })).toHaveCount(0)
  await dismissAll(page)

  // Day-to-day work is still offered: a report is not setup
  help = await openTopic(page, 'report-new')
  await expect(help.getByRole('button', { name: /do this step for me/i })).toBeVisible()
  await dismissAll(page)

  // The tour leaves out the steps whose controls Everyday mode hides
  const tourOn = await walkTour(page, 'tour-everyday')
  await dismissAll(page)
  const after = await summary(page)
  save('everyday', { tourOff, tourOn })

  const count = (r: StepResult[]) => Number(/of (\d+)/.exec(r[0]?.step ?? '')?.[1] ?? 0)
  expect(count(tourOff) - count(tourOn)).toBe(2)
  expect(after).toEqual(before)
  for (const r of [...tourOff, ...tourOn]) expect(r.status, JSON.stringify(r)).not.toBe('MISS')
})
