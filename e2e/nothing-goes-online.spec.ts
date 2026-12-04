/**
 * Pulse goes online by itself only for the update check, and an end-to-end run
 * has that switched off (NODE_ENV=test). So a fresh start must ask the network
 * for nothing at all: Chromium writes every request it makes to a log
 * (--log-net-log), and this reads it.
 *
 * Found on 2026-12-03: with the spellchecker "off", Chromium still fetched the
 * computer's language dictionary from Google's servers the moment the session
 * was made (redirector.gvt1.com, Dictionaries/en-US-10-1.bdic).
 *
 * Run with `npm run test:e2e -- e2e/nothing-goes-online.spec.ts` (needs a build).
 */
import { test, expect, _electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { setupPassword, startSetup, startBlank } from './helpers'

test.setTimeout(120_000)

test('a fresh start asks the network for nothing', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pulse-e2e-'))
  const netLog = join(dataDir, 'net-log.json')
  const app = await _electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(dataDir, 'electron')}`, `--log-net-log=${netLog}`],
    env: { ...process.env, PULSE_DATA_DIR: dataDir, NODE_ENV: 'test' },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await setupPassword(page, 'NothingGoesOnline123!')
    if (await startSetup(page)) await startBlank(page)
    // A text box in focus is when a spellchecker would want its dictionary
    await page.locator('input, textarea').first().focus().catch(() => {})
    // The dictionary request went out within the first seconds; leave room for a slow start
    await page.waitForTimeout(12_000)
  } finally {
    await app.close()
  }

  const log = readFileSync(netLog, 'utf8')
  const asked = new Set<string>()
  for (const m of log.matchAll(/"url":"([a-z][a-z0-9+.-]*:\/\/[^"/]+)/g)) asked.add(m[1]!)
  for (const m of log.matchAll(/"host":"([^"]+)"/g)) asked.add(m[1]!)
  // The app's own pages (app://) and files never touch the network
  const outside = [...asked].filter(a => !/^(app|file|devtools|chrome|blob|data):/.test(a))
  expect(outside).toEqual([])

  const dictionaries = join(dataDir, 'electron', 'Dictionaries')
  expect(existsSync(dictionaries) ? readdirSync(dictionaries) : []).toEqual([])
  rmSync(dataDir, { recursive: true, force: true })
})
