/**
 * Every "Show me" box lands on what it points at, in the built app. For each
 * step of a guide, one of two things must be true:
 *   - a box is shown, it is the box of a real control (within 2 px, clipped
 *     to the window and its scrollers), and that control is what is on top at
 *     the box's middle (not a dialog or menu over it); or
 *   - no box is shown and the bubble says why (a "First: …" hint, "That's it
 *     open", or what is missing).
 * A box over a dialog, or a box and no reason, is a mismatch.
 *
 * Default run (about 3 minutes):
 *   1. the kiln fixture (tests/fixtures/templates/kiln-studio-guide.pulse):
 *      every step of every guide in This setup, then the box follows its
 *      control through a resize, a zoom, the sidebar closing and a scroll;
 *   2. the library fixture with a made-up help note whose second step starts
 *      a form from a book's Linked block: each click is made, and once the
 *      form is open the box is not drawn over it;
 *   3. every sixth built-in guide and the tour, every step with Next; then 17
 *      guides that open menus and boxes, walked again clicking each box.
 * PULSE_PIP_WALK=1 does 3 for every built-in guide, both ways (about 17
 * minutes); PULSE_PIP_ONLY=<regex> limits 3 to the topics it matches. Results
 * are written to test-results/pip-walk/*.json.
 *
 * Run with `npm run build` first, then on this machine
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/help-highlight-walk.spec.ts --workers=1`.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { launchApp, setupPassword, startSetup, applyTemplateInSetup, cleanup, TEMPLATE_FIXTURES, type AppContext } from './helpers'

const PASSWORD = 'HighlightWalkPassword123!'
const OUT = join(__dirname, '..', 'test-results', 'pip-walk')
const KILN = join(__dirname, '..', 'tests', 'fixtures', 'templates', 'kiln-studio-guide.pulse')
const FULL = process.env.PULSE_PIP_WALK === '1'
// Clicks skip Playwright's wait for a still element: it counts animation frames, which come
// slowly to a window behind others, and made every click take two seconds
const FAST = { force: true } as const

test.setTimeout(FULL ? 3_600_000 : 240_000)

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

type Seen =
  | { kind: 'box'; step: string; on: string }
  | { kind: 'reason'; step: string; why: string }
  | { kind: 'bad'; step: string; why: string }
  | { kind: 'none'; step: string; why: string }

/** What the guide shows now, checked against the page under it */
function look(page: Page): Promise<Seen> {
  return page.evaluate(() => {
    const bubble = document.querySelector('[data-help-bubble]')
    if (!bubble) return { kind: 'none', step: '', why: 'no bubble' } as const
    const step = [...bubble.querySelectorAll('p')].map(p => p.textContent?.trim() ?? '').find(t => /^Step \d+ of \d+$/.test(t)) ?? ''
    const hint = bubble.querySelector('[data-guide-hint]')?.textContent?.trim() ?? ''
    const why = bubble.querySelector('[data-guide-why]')?.textContent?.trim() ?? ''
    const attr = document.querySelector('[data-guide-box]')?.getAttribute('data-guide-box')
    const pointer = !!document.querySelector('[data-testid="guide-pointer"]')
    if (!attr) {
      if (pointer) return { kind: 'bad', step, why: 'a pointer with no box' } as const
      if (hint || why) return { kind: 'reason', step, why: hint || why } as const
      return { kind: 'bad', step, why: 'no box and nothing said' } as const
    }
    if (!pointer) return { kind: 'bad', step, why: 'a box with no pointer' } as const
    const [x, y, w, h] = attr.split(',').map(Number) as [number, number, number, number]
    // The same clipping the guide uses: the window, then every scroller around it
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      let l = Math.max(0, r.left), t = Math.max(0, r.top), rt = Math.min(innerWidth, r.right), b = Math.min(innerHeight, r.bottom)
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p)
        const cx = /hidden|auto|scroll|clip/.test(cs.overflowX), cy = /hidden|auto|scroll|clip/.test(cs.overflowY)
        if (cx || cy) {
          const pr = p.getBoundingClientRect()
          if (cx) { l = Math.max(l, pr.left); rt = Math.min(rt, pr.right) }
          if (cy) { t = Math.max(t, pr.top); b = Math.min(b, pr.bottom) }
        }
      }
      return { x: l, y: t, w: rt - l, h: b - t }
    }
    const near = (a: { x: number; y: number; w: number; h: number }) => Math.abs(a.x - x) <= 2 && Math.abs(a.y - y) <= 2 && Math.abs(a.w - w) <= 2 && Math.abs(a.h - h) <= 2
    const own = '[data-help-layer], [data-help-guide], [data-help-bubble], [data-help-window]'
    const top = document.elementsFromPoint(x + w / 2, y + h / 2).find(e => !e.closest(own))
    const name = (e: Element | null | undefined) => e ? `${e.tagName.toLowerCase()}${e.getAttribute('role') ? `[role=${e.getAttribute('role')}]` : ''} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}"` : 'nothing'
    // The box is some element's box, and what is on top at its middle is that element or inside it
    for (let e: Element | null = top ?? null; e; e = e.parentElement) {
      if (near(visible(e))) return { kind: 'box', step, on: name(e) } as const
    }
    // pointer-events: none (a lane, a label) hides it from hit testing: then it must at least not be under a dialog
    const layer = top?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-guide-layer], [data-dialog-backdrop]')
    const matching = [...document.querySelectorAll('body *')].find(e => !e.closest(own) && near(visible(e)))
    if (matching && !layer) return { kind: 'box', step, on: `${name(matching)} (not hit-testable)` } as const
    if (matching && layer?.contains(matching)) return { kind: 'box', step, on: `${name(matching)} (in ${name(layer)})` } as const
    return { kind: 'bad', step, why: `box ${Math.round(x)},${Math.round(y)} ${Math.round(w)}x${Math.round(h)} is over ${name(top)}${layer ? ` in ${name(layer)}` : ''}${matching ? `, covering ${name(matching)}` : ''}` } as const
  })
}

/** Waits for the step to settle: a box that matches, or a reason; a mismatch only if it lasts */
async function settle(page: Page): Promise<Seen> {
  const start = Date.now()
  let s = await look(page)
  while (Date.now() - start < 2600) {
    if (s.kind === 'box') {
      // Give a scroll or a glide a moment, then look again
      await page.waitForTimeout(120)
      const again = await look(page)
      if (again.kind === 'box') return again
      s = again
      continue
    }
    if (s.kind === 'reason' && Date.now() - start > 300) return s
    if (s.kind === 'none') return s
    await page.waitForTimeout(100)
    s = await look(page)
  }
  return s
}

interface StepCheck { guide: string; step: string; kind: Seen['kind']; detail: string }

async function stopGuide(page: Page): Promise<void> {
  const bubble = page.locator('[data-help-bubble]')
  if (await bubble.isVisible().catch(() => false)) await bubble.getByRole('button', { name: 'Stop', exact: true }).click(FAST).catch(() => {})
}

async function dismissAll(page: Page): Promise<void> {
  await stopGuide(page)
  for (let i = 0; i < 6; i++) {
    const open = await page.evaluate(() => !!document.querySelector('[data-dialog-backdrop], [role="menu"]'))
    if (!open) break
    if (i >= 2) {
      const top = page.locator('[data-dialog-backdrop]').last().getByRole('button', { name: /^(Cancel|Close|Close without saving|Discard)$/ }).first()
      if (await top.isVisible().catch(() => false)) await top.click(FAST).catch(() => {})
    } else {
      await page.keyboard.press('Escape')
    }
    await page.waitForTimeout(150)
  }
  const help = page.locator('[data-help-window]')
  if (await help.isVisible().catch(() => false)) await help.getByRole('button', { name: 'Close help' }).click(FAST).catch(() => {})
  // Something a click opened that Escape and Cancel don't close: start the window again
  if (await page.evaluate(() => [...document.querySelectorAll('[data-dialog-backdrop], [role="menu"], [role="dialog"]')]
    .some(d => !d.closest('[data-help-layer], [data-help-guide], [data-help-bubble], [data-help-window]')))) {
    await page.reload()
    await page.locator('input[type="password"]').fill(PASSWORD, { timeout: 15000 })
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-help-button]', { timeout: 20000 })
  }
}

/** Every step of the running guide, moving on with Next; `all: false` checks the first only */
async function walk(page: Page, guide: string, all: boolean): Promise<StepCheck[]> {
  const out: StepCheck[] = []
  const bubble = page.locator('[data-help-bubble]')
  await bubble.waitFor({ state: 'visible', timeout: 8000 })
  for (let guard = 0; guard < 16; guard++) {
    const s = await settle(page)
    out.push({ guide, step: s.step, kind: s.kind, detail: s.kind === 'box' ? s.on : s.why })
    if (!all || s.kind === 'none') break
    const [, n, of] = /Step (\d+) of (\d+)/.exec(s.step) ?? []
    if (n === undefined || n === of) break
    const next = bubble.getByRole('button', { name: 'Next', exact: true })
    if (!(await next.isVisible().catch(() => false))) break
    await next.click(FAST)
    await page.waitForTimeout(150)
  }
  return out
}

const CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) }

/** Opens a topic from the Help page and starts its guide; false when it has none here */
async function showMe(page: Page, id: string): Promise<boolean> {
  await page.evaluate(() => { window.location.hash = '#/help' })
  const btn = page.locator(`[data-help-topic="${id}"]`).first()
  await btn.waitFor({ state: 'visible', timeout: 8000 })
  await btn.click(FAST)
  const help = page.locator('[data-help-window]')
  await help.locator(`#help-topic-${CSS.escape(id)}`).waitFor({ state: 'visible', timeout: 6000 })
  const show = help.getByRole('button', { name: 'Show me', exact: true })
  if (!(await show.isVisible().catch(() => false))) return false
  await show.click(FAST)
  // A forced click lands on whatever is on top at that spot; if the guide didn't start, click it properly
  if (!(await page.locator('[data-help-bubble]').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false))) {
    await page.screenshot({ path: join(OUT, `not-started-${id.replace(/\W/g, '_')}.png`) }).catch(() => {})
    await show.click({ timeout: 5000 }).catch(() => {})
  }
  return true
}

async function launchWith(fixture: string): Promise<Page> {
  ctx = await launchApp()
  const page = ctx.window
  await ctx.electronApp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1440, 900) })
  await setupPassword(page, PASSWORD)
  if (!await startSetup(page)) throw new Error('Expected first-run setup')
  await applyTemplateInSetup(ctx.electronApp, page, fixture)
  await page.getByRole('button', { name: 'Remind me later' }).click({ timeout: 1000 }).catch(() => {})
  await invoke(page, 'settings:update', 'onboarding_hints_seen', 'all')
  return page
}

/**
 * The running guide walked as a person would: each step's box is clicked (unless it is a box
 * to type in, or deletes something), then the step is checked again with whatever that opened
 * on screen, which is where a box drawn over a dialog would show.
 */
async function clickWalk(page: Page, guide: string): Promise<StepCheck[]> {
  const out: StepCheck[] = []
  const bubble = page.locator('[data-help-bubble]')
  if (!(await bubble.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false))) {
    return [{ guide, step: '', kind: 'none', detail: 'the guide did not start' }]
  }
  for (let guard = 0; guard < 16; guard++) {
    const s = await settle(page)
    out.push({ guide, step: s.step, kind: s.kind, detail: s.kind === 'box' ? s.on : s.why })
    if (s.kind === 'none') break
    if (s.kind === 'box') {
      const what = await page.evaluate(() => {
        const [x, y, w, h] = (document.querySelector('[data-guide-box]')?.getAttribute('data-guide-box') ?? '').split(',').map(Number) as [number, number, number, number]
        const own = '[data-help-layer], [data-help-guide], [data-help-bubble], [data-help-window]'
        // A control as big as the list has Pip's bubble over its middle; a click there would press the bubble
        if (document.elementFromPoint(x + w / 2, y + h / 2)?.closest(own)) return null
        const el = document.elementsFromPoint(x + w / 2, y + h / 2).find(e => !e.closest(own)) as HTMLElement | undefined
        if (!el) return null
        if (el.closest('input, textarea, select, [contenteditable="true"], [role="gridcell"]')) return null
        // Nothing that deletes, locks or goes online (Check for updates)
        if (/delete|trash|erase|remove|archive|empty|unlink|reset|start over|lock|update/i.test(`${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''}`)) return null
        return { x: x + w / 2, y: y + h / 2 }
      })
      if (what) {
        const before = s.step
        await page.mouse.click(what.x, what.y)
        await page.waitForTimeout(500)
        const after = await settle(page)
        out.push({ guide, step: `${after.step} (after a click)`, kind: after.kind, detail: after.kind === 'box' ? after.on : after.why })
        if (after.kind === 'none' || after.step !== before) continue
      }
    }
    const [, n, of] = /Step (\d+) of (\d+)/.exec(s.step) ?? []
    if (n === undefined || n === of) break
    const next = bubble.getByRole('button', { name: 'Next', exact: true })
    if (!(await next.isVisible().catch(() => false))) break
    await next.click(FAST)
    await page.waitForTimeout(150)
  }
  return out
}

/** Guides that open a menu, a dialog or a builder on the way, walked with clicks in the default run */
const CLICK_GUIDES = ['col-add', 'col-dropdown', 'dl-add-rule', 'link-setup', 'form-make', 'form-start', 'report-new', 'dash-print-due', 'dash-add-calendar', 'cal-columns', 'list-find-replace', 'link-page', 'link-page-long', 'rec-open', 'cl-template', 'letter-template', 'stage-setup']

/** Every guide listed in the help window's This setup, each walked step by step */
async function walkSetupGuides(page: Page): Promise<StepCheck[]> {
  await page.keyboard.press('F1')
  const help = page.getByRole('dialog', { name: 'How do I…?' })
  const region = help.getByRole('region', { name: 'This setup' })
  await expect(region).toBeVisible({ timeout: 8000 })
  const titles = await region.locator('li > button:first-child').allInnerTexts()
  await dismissAll(page)
  const out: StepCheck[] = []
  for (const title of titles) {
    await page.keyboard.press('F1')
    const win = page.getByRole('dialog', { name: 'How do I…?' })
    await win.getByRole('region', { name: 'This setup' }).locator('li > button:first-child', { hasText: title }).first().click(FAST)
    const show = win.getByRole('button', { name: 'Show me', exact: true })
    if (await show.isVisible({ timeout: 1500 }).catch(() => false)) {
      await show.click(FAST)
      out.push(...await walk(page, `setup: ${title}`, true))
    }
    await dismissAll(page)
  }
  return out
}

const bad = (r: StepCheck[]) => r.filter(x => x.kind === 'bad' || x.kind === 'none')

test('a setup\'s own guides, every step, and the box follows its control as the window changes', async () => {
  const page = await launchWith(KILN)
  await page.evaluate(() => { window.location.hash = '#/grid' })
  await page.waitForSelector('[role="grid"]', { timeout: 20000 })

  const t0 = Date.now()
  const steps = await walkSetupGuides(page)
  save('kiln-steps', { seconds: Math.round((Date.now() - t0) / 1000), steps })

  // The box follows: a step whose control is in the list's toolbar
  const follow: StepCheck[] = []
  expect(await showMe(page, 'rec-add')).toBe(true)
  const check = async (what: string) => {
    await page.waitForTimeout(250)
    const s = await settle(page)
    follow.push({ guide: 'rec-add', step: what, kind: s.kind, detail: s.kind === 'box' ? s.on : s.why })
  }
  await check('at first')
  await ctx!.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 760))
  await check('window made smaller')
  await ctx!.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.25))
  await check('zoomed to 125%')
  await ctx!.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1))
  await page.keyboard.press('Control+\\')
  await check('sidebar opened or closed')
  await page.keyboard.press('Control+\\')
  await check('sidebar back as it was')
  await ctx!.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900))
  await dismissAll(page)

  // A column header, then the grid scrolled sideways under it
  expect(await showMe(page, 'col-settings')).toBe(true)
  await check('column header')
  await page.locator('[role="grid"]').first().evaluate(g => {
    let s: HTMLElement | null = g as HTMLElement
    while (s && s.scrollWidth <= s.clientWidth) s = s.parentElement
    if (s) s.scrollLeft = s.scrollWidth
  })
  await check('grid scrolled sideways')
  await dismissAll(page)

  save('kiln', { steps, follow })
  expect(steps.length).toBeGreaterThan(4)
  expect(bad(steps), JSON.stringify(bad(steps), null, 2)).toEqual([])
  expect(bad(follow), JSON.stringify(follow, null, 2)).toEqual([])
})

test('a help note that starts a form from a record\'s Linked block: the box stays off the open form', async () => {
  const page = await launchWith(TEMPLATE_FIXTURES.library)
  // Made up for this test: a book's page, then the Desk log's form from its Linked block
  await invoke(page, 'help:note-save', null, {
    title: 'Take a renewal at the desk',
    body: 'From a book\'s page, start the renewal form for it.',
    asks: ['take a renewal at the desk'],
    steps: [
      { do: 'Click a book to open its page.', why: 'The renewal is about one book.', next: 'Its page opens.', target: { list: 'Books', firstRecord: true } },
      { do: 'In Desk log, press New and pick Renew and pay.', why: 'It starts the form with the book filled in.', next: 'The form opens.', target: { list: 'Desk log', form: 'Renew and pay' } },
    ],
  })
  await page.reload()
  await page.waitForSelector('input[type="password"]', { timeout: 15000 }).then(async () => {
    await page.locator('input[type="password"]').fill(PASSWORD)
    await page.keyboard.press('Enter')
  }).catch(() => {})
  await page.waitForSelector('[data-help-button]', { timeout: 20000 })

  const seen: StepCheck[] = []
  await page.keyboard.press('F1')
  const win = page.getByRole('dialog', { name: 'How do I…?' })
  await win.getByLabel('What do you want to do?').fill('take a renewal at the desk')
  await win.getByRole('list', { name: 'Answers, best first' }).getByRole('button').first().click(FAST)
  await win.getByRole('button', { name: 'Show me', exact: true }).click(FAST)
  const bubble = page.locator('[data-help-bubble]')

  // Each step: check, then click what the box is on, as a person would
  const clickBox = async () => {
    const box = await page.locator('[data-guide-box]').getAttribute('data-guide-box')
    const [x, y, w, h] = box!.split(',').map(Number) as [number, number, number, number]
    await page.mouse.click(x + w / 2, y + h / 2)
  }
  let s = await settle(page)
  seen.push({ guide: 'note', step: s.step, kind: s.kind, detail: s.kind === 'box' ? s.on : s.why })
  expect(s.kind).toBe('box')
  await clickBox()
  await expect(bubble).toContainText('Step 2 of 2', { timeout: 6000 })
  await page.waitForSelector('#\\/profile, [data-tour="profile-header"], h1', { timeout: 10000 }).catch(() => {})

  // Step 2: the box is on New in the Desk log block; New shows the form's button; that opens the form
  for (let i = 0; i < 2; i++) {
    s = await settle(page)
    seen.push({ guide: 'note', step: `${s.step} (${i ? 'the form\'s button' : 'New'})`, kind: s.kind, detail: s.kind === 'box' ? s.on : s.why })
    expect(s.kind, JSON.stringify(s)).toBe('box')
    await clickBox()
    await page.waitForTimeout(400)
  }
  // The form is open over the page: no box over it, and the bubble says the step is done
  await expect(page.getByRole('dialog', { name: /Renew and pay/ })).toBeVisible({ timeout: 6000 })
  s = await settle(page)
  seen.push({ guide: 'note', step: `${s.step} (form open)`, kind: s.kind, detail: s.kind === 'box' ? s.on : s.why })
  save('linked-form', seen)
  expect(s.kind, JSON.stringify(s)).not.toBe('bad')
  if (s.kind === 'box') expect(s.on).toMatch(/Renew and pay/)
  else expect(s.kind === 'reason' ? s.why : '').toMatch(/That's it open/)
  await dismissAll(page)
})

test('built-in guides and the tour: every box on its control, or a reason', async () => {
  const page = await launchWith(TEMPLATE_FIXTURES.library)
  const ids: string[] = await page.evaluate(async () => {
    window.location.hash = '#/help'
    await new Promise(r => setTimeout(r, 600))
    return [...new Set([...document.querySelectorAll('[data-help-topic]')].map(b => b.getAttribute('data-help-topic')!).filter(Boolean))]
  })
  const steps: StepCheck[] = []
  const t0 = Date.now()
  const name = FULL ? 'built-in-full' : 'built-in-sample'
  // The default run takes every sixth topic, first step to last; the full run takes them all
  const only = process.env.PULSE_PIP_ONLY ? new RegExp(process.env.PULSE_PIP_ONLY) : null
  const pick = only ? ids.filter(id => only.test(id)) : FULL ? ids : ids.filter((_, i) => i % 6 === 0)
  for (const [i, id] of pick.entries()) {
    await dismissAll(page)
    if (!(await showMe(page, id).catch(() => false))) continue
    steps.push(...await walk(page, id, true))
    if (i % 10 === 9) save(name, { done: i + 1, of: pick.length, seconds: Math.round((Date.now() - t0) / 1000), steps })
  }
  await dismissAll(page)
  await page.evaluate(() => { window.location.hash = '#/help' })
  await page.getByRole('button', { name: 'Take the tour', exact: true }).first().click(FAST)
  steps.push(...await walk(page, 'tour', true))
  await dismissAll(page)

  // Then with clicks, so menus and dialogs open over what the steps pointed at
  const clicked: StepCheck[] = []
  // Clicking through these would change the app for every guide after them: text size zooms
  // the page, and Everyday mode makes setup guides answer with a refusal instead of starting
  const changesEverything = new Set(['set-text-size', 'set-everyday-mode'])
  for (const [i, id] of (only ? pick : FULL ? ids : CLICK_GUIDES).filter(x => !changesEverything.has(x)).entries()) {
    await dismissAll(page)
    if (!(await showMe(page, id).catch(() => false))) continue
    clicked.push(...await clickWalk(page, `${id} (clicked)`))
    if (i % 10 === 9) save(`${name}-clicked`, { done: i + 1, steps: clicked })
  }
  await dismissAll(page)
  const all = [...steps, ...clicked]
  const guides = new Set(steps.map(s => s.guide)).size
  save(name, { guides, clickedGuides: new Set(clicked.map(s => s.guide)).size, seconds: Math.round((Date.now() - t0) / 1000), steps: all })
  expect(guides).toBeGreaterThan(only ? 0 : FULL ? 200 : 30)
  expect(bad(all), JSON.stringify(bad(all), null, 2)).toEqual([])
})
