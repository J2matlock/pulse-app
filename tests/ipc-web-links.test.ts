/**
 * A web link clicked in the scratch notes (security sweep L2 follow-up): main
 * checks the address and asks with its own dialog, Cancel by default, before
 * the browser opens it. Pulse's own pages open without asking.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  answer: 1,
  asked: [] as Array<{ message?: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number }>,
  opened: [] as string[],
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', commandLine: { appendSwitch: () => {} } },
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn) } },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: async (o: (typeof h.asked)[number]) => { h.asked.push(o); return { response: h.answer } } },
  shell: { openExternal: async (u: string) => { h.opened.push(u) } },
  safeStorage: { isEncryptionAvailable: () => false },
}))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { checkWebLink, WEB_LINK_MAX } from '../src/main/external-links'
import { registerWebLinkHandlers } from '../src/main/ipc/ipc-web-links'
import { IPC } from '../src/shared/ipc-channels'

const appEvent = { senderFrame: { url: 'app://bundle/index.html', parent: null }, sender: { getURL: () => 'app://bundle/index.html' } }
async function click(url: unknown): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const fn = h.handlers.get(IPC.APP_OPEN_WEB_LINK)
  if (!fn) throw new Error('handler not registered')
  return fn(appEvent, url) as Promise<{ ok: boolean; data?: unknown; error?: string }>
}

beforeEach(() => {
  h.handlers.clear(); h.asked = []; h.opened = []; h.answer = 1
  registerWebLinkHandlers()
})

describe('checkWebLink', () => {
  it('takes plain http and https addresses', () => {
    expect(checkWebLink('https://county.example.gov/forms?id=3')).toEqual({ href: 'https://county.example.gov/forms?id=3', host: 'county.example.gov' })
    expect(checkWebLink('http://insurer.example/claims')?.host).toBe('insurer.example')
  })
  it('refuses everything else', () => {
    for (const url of [
      'mailto:ann@example.org', 'tel:5550199', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.org/',
      'https://user:pw@example.org/', 'https://user@example.org/', 'not a url', '', 42, null,
      'https://example.org/‮gnp.exe', 'https://exa​mple.org/', 'https://example.org/\u0007', 'https://example.org/⁦x',
      `https://example.org/${'a'.repeat(WEB_LINK_MAX)}`,
    ]) expect(checkWebLink(url)).toBeNull()
  })
  it('shows a look-alike host as the browser will reach it', () => {
    expect(checkWebLink('https://аpple.example/')?.host).toBe('xn--pple-43d.example')
  })
})

describe('opening a web link from a note', () => {
  it('asks first with the host on its own line and the full address, Cancel the default', async () => {
    const r = await click('https://county.example.gov/forms')
    expect(r).toEqual({ ok: true, data: false })
    expect(h.opened).toEqual([])
    const q = h.asked[0]!
    expect(q.message).toBe('Open this web page in your browser?')
    expect(q.detail).toBe('county.example.gov\n\nhttps://county.example.gov/forms')
    expect(q.buttons).toEqual(['Open', 'Cancel'])
    expect(q.defaultId).toBe(1)
    expect(q.cancelId).toBe(1)
  })
  it('opens it on "Open"', async () => {
    h.answer = 0
    expect(await click('https://county.example.gov/forms')).toEqual({ ok: true, data: true })
    expect(h.opened).toEqual(['https://county.example.gov/forms'])
  })
  it('opens Pulse\'s own pages without asking, and refuses anything that is not a web address', async () => {
    expect((await click('https://github.com/J2matlock/pulse-app/blob/main/TERMS.md')).ok).toBe(true)
    expect(h.asked).toEqual([])
    const r = await click('mailto:ann@example.org?body=secret')
    expect(r.ok).toBe(false)
    expect(h.asked).toEqual([])
    expect(h.opened).toEqual(['https://github.com/J2matlock/pulse-app/blob/main/TERMS.md'])
  })
})
