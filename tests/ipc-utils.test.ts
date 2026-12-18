/**
 * ipc-utils.ts — unit tests for secureHandle sender validation.
 * Pure logic tests, no Electron or DB dependencies.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockHandle = vi.hoisted(() => vi.fn())
const mockApp = vi.hoisted(() => ({ isPackaged: true, getPath: vi.fn(() => '/tmp') }))
const mockLogger = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle },
  app: mockApp,
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}))

// Mock logger to avoid file system side effects
vi.mock('../src/main/logger', () => ({
  logger: mockLogger,
}))

import { secureHandle, secureWrap, fail, ok, isTrustedSenderUrl } from '../src/main/ipc/ipc-utils'

describe('secureHandle', () => {
  beforeEach(() => {
    mockHandle.mockClear()
  })

  it('rejects when senderFrame is null/undefined (detached or destroyed frame)', async () => {
    const listener = vi.fn(() => ({ ok: true, data: 'success' }))
    secureHandle('test-channel', listener)

    const registeredHandler = mockHandle.mock.calls[0][1]

    // null senderFrame — explicitly rejected as potential detached frame
    const result = await registeredHandler({ senderFrame: null })
    expect(result).toEqual({ ok: false, error: 'Unauthorized IPC sender' })
    expect(listener).not.toHaveBeenCalled()

    // undefined senderFrame — same rejection
    const result2 = await registeredHandler({ senderFrame: undefined })
    expect(result2).toEqual({ ok: false, error: 'Unauthorized IPC sender' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('rejects when senderFrame has a parent (subframe)', async () => {
    const listener = vi.fn(() => ({ ok: true, data: 'success' }))
    secureHandle('test-channel-2', listener)

    const registeredHandler = mockHandle.mock.calls[0][1]
    const result = await registeredHandler({ senderFrame: { parent: {}, url: 'app://bundle/index.html' } })

    expect(result).toEqual(fail('Unauthorized IPC sender'))
    expect(listener).not.toHaveBeenCalled()
  })

  it('allows the main frame of the Pulse page', async () => {
    const listener = vi.fn(() => ({ ok: true, data: 'allowed' }))
    secureHandle('test-channel-3', listener)

    const registeredHandler = mockHandle.mock.calls[0][1]
    const result = await registeredHandler({ senderFrame: { parent: null, url: 'app://bundle/index.html' } }, 'arg1')

    expect(result).toEqual({ ok: true, data: 'allowed' })
    expect(listener).toHaveBeenCalled()
  })

  it('rejects a detached or incomplete frame before calling the handler', async () => {
    const listener = vi.fn()
    secureHandle('test-channel-incomplete', listener)
    const registeredHandler = mockHandle.mock.calls[0][1]
    const url = 'app://bundle/index.html'
    for (const senderFrame of [{ url }, { parent: null, detached: true, url }, { parent: null }]) {
      expect(await registeredHandler({ senderFrame })).toEqual(fail('Unauthorized IPC sender'))
    }
    expect(listener).not.toHaveBeenCalled()
  })
})

// ── secureWrap integration tests ──────────────────────────────────────────

describe('secureWrap', () => {
  beforeEach(() => {
    mockHandle.mockClear()
    mockLogger.error.mockClear()
  })

  it('rejects when senderFrame is null (explicitly rejected as potential detached frame)', async () => {
    secureWrap('sw-channel-1', 'test-comp', async () => ok('data'))

    const registeredHandler = mockHandle.mock.calls[0][1]
    // null senderFrame = destroyed/detached frame, must be rejected
    const result = await registeredHandler({ senderFrame: null })
    expect(result).toEqual({ ok: false, error: 'Unauthorized IPC sender' })
  })

  it('rejects subframe (senderFrame has parent)', async () => {
    secureWrap('sw-channel-2', 'test-comp', async () => ok('data'))

    const registeredHandler = mockHandle.mock.calls[0][1]
    const result = await registeredHandler({ senderFrame: { parent: {}, url: 'app://bundle/index.html' } })
    expect(result).toEqual(fail('Unauthorized IPC sender'))
  })

  it('catches handler errors and returns humanized fail', async () => {
    secureWrap('sw-channel-3', 'test-comp', async () => {
      throw new Error('SQLITE_BUSY: database is locked')
    })

    const registeredHandler = mockHandle.mock.calls[0][1]
    const result = await registeredHandler({ senderFrame: { parent: null, url: 'app://bundle/index.html' } })
    expect(result).toEqual({ ok: false, error: 'Pulse is busy for a moment. Please try again.' })
  })

  it('passes through successful results from handler', async () => {
    secureWrap('sw-channel-4', 'test-comp', async () => ok({ name: 'Alice' }))

    const registeredHandler = mockHandle.mock.calls[0][1]
    const result = await registeredHandler({ senderFrame: { parent: null, url: 'app://bundle/index.html' } })
    expect(result).toEqual({ ok: true, data: { name: 'Alice' } })
  })

  it('logs errors via logger.error on handler failure', async () => {
    secureWrap('sw-channel-5', 'my-component', async () => {
      throw new Error('test error for logging')
    })

    const registeredHandler = mockHandle.mock.calls[0][1]
    await registeredHandler({ senderFrame: { parent: null, url: 'app://bundle/index.html' } })
    expect(mockLogger.error).toHaveBeenCalledWith(
      'my-component',
      'IPC handler failed',
      { error: 'test error for logging', channel: 'sw-channel-5' }
    )
  })
})

describe('isTrustedSenderUrl', () => {
  afterEach(() => {
    mockApp.isPackaged = true
    vi.unstubAllEnvs()
  })

  it('trusts only the entry page and its routes in packaged builds', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
    expect(isTrustedSenderUrl('app://bundle/index.html')).toBe(true)
    expect(isTrustedSenderUrl('app://bundle/index.html#/grid')).toBe(true)
    for (const url of [
      'https://evil.example/index.html', 'file:///etc/passwd', 'http://localhost:5173/',
      'app://bundle.evil/index.html', 'app://user@bundle/index.html', 'app://bundle:80/index.html',
      'app://bundle/index.html.bak', 'app://bundle/assets/script.js', 'app://bundle/index.html/other',
      'app://bundle/index.html#\0', 'app://bundle/index.html?\n',
    ]) expect(isTrustedSenderUrl(url), url).toBe(false)
  })

  it.each(['http://localhost:5173', 'https://127.0.0.1:4173', 'http://[::1]:5273'])('allows Vite on %s', origin => {
    mockApp.isPackaged = false
    vi.stubEnv('ELECTRON_RENDERER_URL', origin)
    expect(isTrustedSenderUrl(origin)).toBe(true)
    expect(isTrustedSenderUrl(origin + '/#/grid')).toBe(true)
    expect(isTrustedSenderUrl(origin + '/index.html')).toBe(true)
    expect(isTrustedSenderUrl(origin + '/other.html')).toBe(false)
    expect(isTrustedSenderUrl(origin + '/other/../index.html')).toBe(false)
    expect(isTrustedSenderUrl('blob:' + origin + '/id')).toBe(false)
    expect(isTrustedSenderUrl('http://localhost:5678/')).toBe(false)
  })

  it('never authorizes invalid, opaque or remote development origins', () => {
    mockApp.isPackaged = false
    for (const value of [
      'invalid', 'about:blank', 'file:///index.html', 'data:text/plain,hello', 'https://example.com/',
      'http://localhost:99999/', 'http://user@localhost/', 'http://localhost.example/', 'ws://localhost:5173/',
    ]) {
      vi.stubEnv('ELECTRON_RENDERER_URL', value)
      expect(isTrustedSenderUrl(value), value).toBe(false)
      expect(isTrustedSenderUrl('file:///page.html')).toBe(false)
      expect(isTrustedSenderUrl('')).toBe(false)
    }
  })
})
