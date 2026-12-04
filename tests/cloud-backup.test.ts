/**
 * End-to-end tests for direct Cloud Backup (Google Drive):
 * - Google Drive direct upload, rolling prune (keeps newest 5), test verification,
 *   download-for-restore, and disconnect
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as http from 'http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const testRoot = mkdtempSync(join(tmpdir(), 'pulse-cloud-backup-test-'))
const chromiumNet = {
  ready: false, calls: 0, opts: [] as Array<Record<string, unknown>>, urls: [] as string[],
  /** Replaces the pass-through to the mock server (e.g. to prove nothing leaves for it) */
  impl: null as null | ((url: string) => Promise<Response>),
}
const appState = vi.hoisted(() => ({ packaged: false }))
/** Pulse 4.0 ships with direct Google Drive off; these tests keep the code working with it on, and check the off build too */
const drive = vi.hoisted(() => ({ on: true }))
vi.mock('../src/shared/directDriveBackup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/directDriveBackup')>()
  return { ...actual, get DIRECT_DRIVE_BACKUP() { return drive.on } }
})
const authState = vi.hoisted(() => ({ unlocked: true }))

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return appState.packaged },
    isReady: () => chromiumNet.ready,
    getPath: () => testRoot,
    getName: () => 'Pulse Test',
    getVersion: () => '4.0.0-test',
  },
  net: {
    fetch: (input: string | Request, init?: RequestInit & { bypassCustomProtocolHandlers?: boolean }) => {
      chromiumNet.calls++
      chromiumNet.opts.push((init ?? {}) as Record<string, unknown>)
      chromiumNet.urls.push(String(input))
      if (chromiumNet.impl) return chromiumNet.impl(String(input))
      return globalThis.fetch(input, init)
    },
  },
  shell: { openExternal: vi.fn(async () => {}) },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
}))

vi.mock('../src/main/database', () => ({
  getPortableDataDir: () => testRoot,
  resolveDatabasePath: () => join(testRoot, 'pulse.db'),
  setEncryptionKey: () => {},
  latestSchemaVersion: () => 56,
}))

vi.mock('../src/main/auth', () => ({
  getDbKey: () => {
    if (!authState.unlocked) throw new Error('Database is locked')
    return Buffer.from('0123456789abcdef0123456789abcdef', 'hex')
  },
  isUnlocked: () => authState.unlocked,
}))

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const FAKE_ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('encrypted-pulse-backup-payload')])
const recordOffsiteMock = vi.fn()
/** What the next backup holds */
const backupBytes = vi.hoisted(() => ({ current: null as Buffer | null }))
/** The largest backup Pulse makes or restores */
const backupLimit = vi.hoisted(() => ({ bytes: 4 * 1024 * 1024 * 1024 }))

vi.mock('../src/main/backup', () => ({
  writePulseBackup: vi.fn(async (dest: string) => { writeFileSync(dest, backupBytes.current ?? FAKE_ZIP) }),
  verifyBackup: vi.fn(async () => ({ valid: true, hasKeyEnvelope: true })),
  openBackupWithSecret: vi.fn(async (_path: string, secret: string) => {
    if (secret !== 'right-password') throw new Error('Wrong password or recovery key.')
    return { lists: 4, records: 88, notes: 240, files: 6 }
  }),
  recordOffsiteBackup: (...args: unknown[]) => recordOffsiteMock(...args),
  maxBackupBytes: () => backupLimit.bytes,
}))

import {
  checkCloudBackup,
  connectGoogleDrive,
  disconnectCloudBackup,
  discardCloudRestoreDownloads,
  downloadCloudBackupForRestore,
  forgetCloudBackupForErase,
  getCloudBackupStatus,
  noteCloudBackupDbClosed,
  resetCloudBackupStoreForTest,
  setCloudTuningForTest,
  setGoogleTokensForTest,
  testCloudBackup,
  uploadCloudBackupNow,
  wipeCloudBackupTemp,
} from '../src/main/cloud-backup'
import { DIRECT_DRIVE_OFF_MESSAGE } from '../src/shared/directDriveBackup'

const PAYLOAD_1MIB = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(1024 * 1024 - 4, 7)])
const CHUNK = 256 * 1024

/** Simulate the Google sign-in in the browser: the loopback gets a code back */
async function signInWithBrowser(): Promise<() => void> {
  const electron = await import('electron')
  const spy = vi.spyOn(electron.shell, 'openExternal').mockImplementationOnce(async (rawUrl: string) => {
    const authUrl = new URL(rawUrl)
    const cbUrl = new URL(authUrl.searchParams.get('redirect_uri')!)
    cbUrl.searchParams.set('code', 'oauth-code-123')
    cbUrl.searchParams.set('state', authUrl.searchParams.get('state')!)
    await globalThis.fetch(cbUrl.toString())
  })
  return () => spy.mockRestore()
}

describe('Cloud Backup (Google Drive)', () => {
  let server: http.Server | null = null
  let baseUrl = ''
  const driveFiles: Array<{ id: string; name: string; content: Buffer }> = []
  const tokenRequests: Array<URLSearchParams> = []
  const revokeRequests: string[] = []
  const chunkPuts: string[] = []
  const downloads: string[] = []
  let requestCount = 0
  const sessions = new Map<string, { name: string; total: number; data: Buffer; fileId?: string }>()
  /** Per chunk PUT: 'stall' never answers, a number answers after that many ms */
  let chunkHook: ((range: string, attempt: number) => 'stall' | 'drop' | number | undefined) | null = null
  /** Download: send the body in pieces this far apart, or stall after the first piece */
  let downloadPace: { pieces: number; gapMs: number; stallAfterFirst?: boolean } | null = null

  beforeEach(async () => {
    driveFiles.length = 0
    tokenRequests.length = 0
    revokeRequests.length = 0
    chunkPuts.length = 0
    downloads.length = 0
    requestCount = 0
    sessions.clear()
    chunkHook = null
    downloadPace = null
    backupBytes.current = null
    backupLimit.bytes = 4 * 1024 * 1024 * 1024
    authState.unlocked = true
    appState.packaged = false
    chromiumNet.impl = null
    chromiumNet.urls.length = 0
    setCloudTuningForTest({ retryDelayMs: 5 })
    recordOffsiteMock.mockReset()
    resetCloudBackupStoreForTest()
    const storeFile = join(testRoot, 'pulse-cloud-backup.json')
    if (existsSync(storeFile)) unlinkSync(storeFile)

    server = http.createServer((req, res) => {
      requestCount++
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks)

        if (url.pathname === '/revoke' && req.method === 'POST') {
          revokeRequests.push(new URLSearchParams(body.toString('utf8')).get('token') ?? '')
          res.writeHead(200)
          res.end()
          return
        }

        // Mock Google OAuth token endpoint (enforces RFC 6749 redirect_uri + PKCE)
        if (url.pathname === '/token' && req.method === 'POST') {
          const params = new URLSearchParams(body.toString('utf8'))
          tokenRequests.push(params)
          if (params.get('grant_type') === 'authorization_code' && !params.get('redirect_uri')) {
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: 'redirect_uri_mismatch' }))
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            access_token: 'exchanged-access-token',
            refresh_token: 'exchanged-refresh-token',
            expires_in: 3600,
          }))
          return
        }

        // Mock Google Drive REST v3 API
        if (url.pathname === '/drive/v3/files' && req.method === 'GET') {
          const q = url.searchParams.get('q') || ''
          if (q.includes('application/vnd.google-apps.folder')) {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ files: [{ id: 'folder-1', name: 'Pulse Encrypted Backups' }] }))
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ files: driveFiles.slice().reverse().map(f => ({ id: f.id, name: f.name })) }))
          return
        }
        // Resumable upload: start a session, then chunks with Content-Range
        if (url.pathname === '/upload/drive/v3/files' && req.method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
          const meta = JSON.parse(body.toString('utf8')) as { name: string }
          const id = `s${sessions.size + 1}`
          sessions.set(id, { name: meta.name, total: Number(req.headers['x-upload-content-length']), data: Buffer.alloc(0) })
          res.writeHead(200, { location: `${baseUrl}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` })
          res.end()
          return
        }
        if (url.pathname === '/upload/drive/v3/files' && req.method === 'PUT') {
          const sess = sessions.get(url.searchParams.get('upload_id') ?? '')
          if (!sess) { res.writeHead(404); res.end(); return }
          const range = String(req.headers['content-range'] ?? '')
          const reply = () => {
            if (sess.data.length === sess.total) {
              // Drive allows several files with one name; a session makes one file however often it's asked
              if (!sess.fileId) {
                sess.fileId = `file-${sessions.size}`
                driveFiles.push({ id: sess.fileId, name: sess.name, content: sess.data })
              }
              res.writeHead(200, { 'content-type': 'application/json' })
              res.end(JSON.stringify({ id: sess.fileId, name: sess.name }))
              return
            }
            res.writeHead(308, sess.data.length > 0 ? { range: `bytes=0-${sess.data.length - 1}` } : {})
            res.end()
          }
          if (range.startsWith('bytes */')) { reply(); return }
          chunkPuts.push(range)
          const hook = chunkHook?.(range, chunkPuts.filter(r => r === range).length)
          if (hook === 'stall') return
          if (hook === 'drop') { reply(); return }
          const start = Number(/^bytes (\d+)-/.exec(range)?.[1])
          if (start === sess.data.length) sess.data = Buffer.concat([sess.data, body])
          if (typeof hook === 'number') setTimeout(reply, hook)
          else reply()
          return
        }
        if (url.pathname.startsWith('/drive/v3/files/') && req.method === 'GET') {
          const id = url.pathname.split('/').pop()!
          const found = driveFiles.find(f => f.id === id)
          if (!found) { res.writeHead(404); res.end(); return }
          downloads.push(found.name)
          res.writeHead(200, { 'content-type': 'application/octet-stream' })
          if (!downloadPace) { res.end(found.content); return }
          const { pieces, gapMs, stallAfterFirst } = downloadPace
          const size = Math.ceil(found.content.length / pieces)
          let i = 0
          const next = () => {
            const piece = found.content.subarray(i * size, (i + 1) * size)
            i++
            if (i >= pieces) { res.end(piece); return }
            res.write(piece)
            if (stallAfterFirst) return
            setTimeout(next, gapMs)
          }
          next()
          return
        }
        if (url.pathname.startsWith('/drive/v3/files/') && req.method === 'DELETE') {
          const id = url.pathname.split('/').pop()!
          const idx = driveFiles.findIndex(f => f.id === id)
          if (idx >= 0) driveFiles.splice(idx, 1)
          res.writeHead(204)
          res.end()
          return
        }

        res.writeHead(404)
        res.end()
      })
    })

    await new Promise<void>(resolveP => {
      server!.listen(0, '127.0.0.1', () => {
        const addr = server!.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        baseUrl = `http://127.0.0.1:${port}`
        resolveP()
      })
    })
    process.env.PULSE_GOOGLE_TOKEN_URL = `${baseUrl}/token`
    process.env.PULSE_GOOGLE_DRIVE_API_BASE = `${baseUrl}/drive/v3`
    process.env.PULSE_GOOGLE_DRIVE_UPLOAD_BASE = `${baseUrl}/upload/drive/v3`
    process.env.PULSE_GOOGLE_REVOKE_URL = `${baseUrl}/revoke`
  })

  afterEach(async () => {
    delete process.env.PULSE_GOOGLE_TOKEN_URL
    delete process.env.PULSE_GOOGLE_DRIVE_API_BASE
    delete process.env.PULSE_GOOGLE_DRIVE_UPLOAD_BASE
    delete process.env.PULSE_GOOGLE_REVOKE_URL
    setCloudTuningForTest()
    if (server) {
      server.closeAllConnections()
      await new Promise<void>(resolveP => server!.close(() => resolveP()))
      server = null
    }
  })

  it('uploads encrypted backups to Google Drive, prunes old snapshots, verifies, restores, and disconnects', async () => {
    setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
    const st = await uploadCloudBackupNow()
    expect(st.provider).toBe('google_drive')
    expect(st.lastError).toBeNull()
    expect(st.lastUploadISO).toBeTruthy()
    expect(st.lastUploadBytes).toBe(FAKE_ZIP.byteLength)
    expect(recordOffsiteMock).toHaveBeenCalledWith('Google Drive')
    expect(driveFiles).toHaveLength(1)
    expect(driveFiles[0]!.name).toMatch(/^pulse-copy-.*\.pulse-backup$/)

    // Upload 6 more times and confirm rolling prune keeps newest 5
    for (let i = 0; i < 6; i++) {
      await uploadCloudBackupNow()
    }
    expect(driveFiles.length).toBeLessThanOrEqual(5)

    // Test backup verification (wrong password fails, right password passes)
    const bad = await testCloudBackup('wrong-password')
    expect(bad.ok).toBe(false)
    const good = await testCloudBackup('right-password')
    expect(good.ok).toBe(true)
    expect(good.backupPath).toBe('Google Drive')
    expect(good.contents).toEqual({ lists: 4, records: 88, notes: 240, files: 6 })

    // Download latest from Google Drive for restore
    const dl = await downloadCloudBackupForRestore({ provider: 'google_drive' })
    expect(readFileSync(dl.filePath)).toEqual(FAKE_ZIP)
    unlinkSync(dl.filePath)

    // Disconnect clears local Google Drive connection cleanly
    const after = await disconnectCloudBackup()
    expect(after.status.provider).toBe('none')
    expect(getCloudBackupStatus().provider).toBe('none')
  })

  it('routes Google Drive upload & download through Chromium net.fetch (PQ-TLS) when Electron is ready', async () => {
    chromiumNet.ready = true
    chromiumNet.calls = 0
    chromiumNet.opts.length = 0
    try {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      const st = await uploadCloudBackupNow()
      expect(st.lastError).toBeNull()
      expect(chromiumNet.calls).toBeGreaterThanOrEqual(3)
      expect(chromiumNet.opts.every(o => o.bypassCustomProtocolHandlers === true)).toBe(true)

      const dl = await downloadCloudBackupForRestore({ provider: 'google_drive' })
      expect(readFileSync(dl.filePath)).toEqual(FAKE_ZIP)
      unlinkSync(dl.filePath)
    } finally {
      chromiumNet.ready = false
    }
  })

  it('includes matching redirect_uri, PKCE code_verifier, and client_secret in OAuth token exchange', async () => {
    const electron = await import('electron')
    const openSpy = vi.spyOn(electron.shell, 'openExternal').mockImplementationOnce(async (rawUrl: string) => {
      const authUrl = new URL(rawUrl)
      const redirectUri = authUrl.searchParams.get('redirect_uri')!
      const state = authUrl.searchParams.get('state')!
      const cbUrl = new URL(redirectUri)
      cbUrl.searchParams.set('code', 'oauth-code-123')
      cbUrl.searchParams.set('state', state)
      await globalThis.fetch(cbUrl.toString())
    })
    try {
      const st = await connectGoogleDrive({
        clientId: 'custom-desktop-client-id',
        clientSecret: 'custom-desktop-secret',
        uploadNow: true,
      })
      expect(st.provider).toBe('google_drive')
      expect(st.lastError).toBeNull()
      expect(tokenRequests).toHaveLength(1)
      const tokenParams = tokenRequests[0]!
      expect(tokenParams.get('client_id')).toBe('custom-desktop-client-id')
      expect(tokenParams.get('client_secret')).toBe('custom-desktop-secret')
      expect(tokenParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/)
      expect(tokenParams.get('code_verifier')).toBeTruthy()
    } finally {
      openSpy.mockRestore()
    }
  })

  describe('large backups on slow connections', () => {
    it('uploads in chunks with a limit per chunk, so a transfer longer than any one limit still finishes', async () => {
      backupBytes.current = PAYLOAD_1MIB
      setCloudTuningForTest({ chunkBytes: CHUNK, chunkTimeoutMs: 400, retryDelayMs: 5 })
      chunkHook = () => 250 // each chunk takes 250 ms: 1 s in all, well past one chunk's 400 ms
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      const st = await uploadCloudBackupNow()
      expect(st.lastError).toBeNull()
      expect(chunkPuts).toEqual([
        `bytes 0-${CHUNK - 1}/${PAYLOAD_1MIB.length}`,
        `bytes ${CHUNK}-${2 * CHUNK - 1}/${PAYLOAD_1MIB.length}`,
        `bytes ${2 * CHUNK}-${3 * CHUNK - 1}/${PAYLOAD_1MIB.length}`,
        `bytes ${3 * CHUNK}-${4 * CHUNK - 1}/${PAYLOAD_1MIB.length}`,
      ])
      expect(driveFiles).toHaveLength(1)
      expect(driveFiles[0]!.content.equals(PAYLOAD_1MIB)).toBe(true)
    })

    it('a chunk that stalls is retried and the upload resumes where Drive says it got to', async () => {
      backupBytes.current = PAYLOAD_1MIB
      setCloudTuningForTest({ chunkBytes: CHUNK, chunkTimeoutMs: 300, retryDelayMs: 5 })
      const second = `bytes ${CHUNK}-${2 * CHUNK - 1}/${PAYLOAD_1MIB.length}`
      chunkHook = (range, attempt) => (range === second && attempt === 1 ? 'stall' : undefined)
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      const st = await uploadCloudBackupNow()
      expect(st.lastError).toBeNull()
      expect(chunkPuts.filter(r => r === second)).toHaveLength(2)
      expect(driveFiles[0]!.content.equals(PAYLOAD_1MIB)).toBe(true)
    })

    it('a chunk that never gets through ends with the "taking too long" message and nothing in Drive', async () => {
      backupBytes.current = PAYLOAD_1MIB
      setCloudTuningForTest({ chunkBytes: CHUNK, chunkTimeoutMs: 150, chunkRetries: 2, retryDelayMs: 5 })
      chunkHook = (range) => (range.startsWith(`bytes ${CHUNK}-`) ? 'stall' : undefined)
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      const st = await uploadCloudBackupNow()
      expect(st.lastError).toMatch(/taking too long/)
      expect(driveFiles).toHaveLength(0)
      expect(chunkPuts.filter(r => r.startsWith(`bytes ${CHUNK}-`))).toHaveLength(3)
    })

    it('a chunk Drive keeps answering without keeping counts as a failed try, so the upload ends instead of going round', async () => {
      backupBytes.current = PAYLOAD_1MIB
      setCloudTuningForTest({ chunkBytes: CHUNK, chunkRetries: 2, retryDelayMs: 5 })
      chunkHook = (range) => (range.startsWith(`bytes ${CHUNK}-`) ? 'drop' : undefined)
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      const st = await uploadCloudBackupNow()
      expect(st.lastError).toMatch(/could not upload the backup/)
      expect(chunkPuts.filter(r => r.startsWith(`bytes ${CHUNK}-`))).toHaveLength(3)
      expect(driveFiles).toHaveLength(0)
    })

    it('a download that keeps arriving finishes however long it takes; one that stops gives up and leaves no file', async () => {
      backupBytes.current = PAYLOAD_1MIB
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      await uploadCloudBackupNow()
      setCloudTuningForTest({ downloadIdleMs: 300, retryDelayMs: 5 })

      downloadPace = { pieces: 6, gapMs: 150 } // 750 ms in all, never 300 ms without data
      const dl = await downloadCloudBackupForRestore({ provider: 'google_drive' })
      expect(readFileSync(dl.filePath).equals(PAYLOAD_1MIB)).toBe(true)
      discardCloudRestoreDownloads()

      downloadPace = { pieces: 6, gapMs: 150, stallAfterFirst: true }
      await expect(downloadCloudBackupForRestore({ provider: 'google_drive' })).rejects.toThrow(/taking too long/)
      const temp = join(testRoot, 'tmp-cloud-backup')
      expect(readdirSync(temp).filter(n => n.startsWith('restore-'))).toEqual([])
    })
  })

  it('downloading for a restore without a connection signs in for that download only: nothing stored, nothing uploads, access cancelled', async () => {
    const restore = await signInWithBrowser()
    try {
      // A backup made by another computer is already in Drive
      driveFiles.push({ id: 'file-other', name: 'pulse-copy-bbbbbbbbbbbb-20261201-090000.pulse-backup', content: FAKE_ZIP })
      const dl = await downloadCloudBackupForRestore({ provider: 'google_drive', googleClientId: 'restore-client-id', googleClientSecret: 'restore-secret' })
      expect(readFileSync(dl.filePath)).toEqual(FAKE_ZIP)
    } finally {
      restore()
    }
    const st = getCloudBackupStatus()
    expect(st.provider).toBe('none')
    expect(st.appKeySaved).toBe(false)
    expect(revokeRequests).toEqual(['exchanged-refresh-token'])
    const storeText = readFileSync(join(testRoot, 'pulse-cloud-backup.json'), 'utf8')
    expect(storeText).not.toMatch(/googleRefreshTokenEnc|googleAccessTokenEnc|googleClientId/)

    // The person then starts blank: the daily tick has nothing to upload to
    requestCount = 0
    await checkCloudBackup()
    expect(requestCount).toBe(0)
    expect(driveFiles).toHaveLength(1)
  })

  describe('turning it off', () => {
    it('cancels Pulse\'s access at Google, keeps the app key unless asked, and says whether Google confirmed', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      const off = await disconnectCloudBackup()
      expect(revokeRequests).toEqual(['stored-refresh-token'])
      expect(off.accessRevoked).toBe(true)
      expect(off.status.provider).toBe('none')
      expect(off.status.appKeySaved).toBe(true)

      const forgotten = await disconnectCloudBackup({ forgetAppKey: true })
      expect(forgotten.status.appKeySaved).toBe(false)
      expect(revokeRequests).toHaveLength(1) // nothing left to cancel the second time
    })

    it('offline, it still turns off and reports that Google could not be reached', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      process.env.PULSE_GOOGLE_REVOKE_URL = 'http://127.0.0.1:9/revoke'
      const off = await disconnectCloudBackup()
      expect(off.accessRevoked).toBe(false)
      expect(off.status.provider).toBe('none')
    })

    it('"Erase everything" cancels the access and forgets the app key, and never waits long for Google', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      await forgetCloudBackupForErase()
      expect(revokeRequests).toEqual(['stored-refresh-token'])
      const st = getCloudBackupStatus()
      expect(st.provider).toBe('none')
      expect(st.appKeySaved).toBe(false)

      // A revoke that hangs is cut off by the short limit
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      setCloudTuningForTest({ revokeTimeoutMs: 100 })
      chromiumNet.ready = true
      chromiumNet.impl = () => new Promise<Response>(() => {})
      try {
        const started = Date.now()
        await forgetCloudBackupForErase()
        expect(Date.now() - started).toBeLessThan(2_000)
      } finally {
        chromiumNet.ready = false
      }
    })
  })

  it('a download may be as large as any backup Pulse makes, and no larger', async () => {
    backupBytes.current = PAYLOAD_1MIB
    setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
    await uploadCloudBackupNow()
    // The download limit follows the backup limit, not a smaller one of its own
    backupLimit.bytes = 2 * 1024 * 1024
    const dl = await downloadCloudBackupForRestore({ provider: 'google_drive' })
    expect(readFileSync(dl.filePath).equals(PAYLOAD_1MIB)).toBe(true)
    discardCloudRestoreDownloads()
    backupLimit.bytes = 512 * 1024
    await expect(downloadCloudBackupForRestore({ provider: 'google_drive' })).rejects.toThrow(/larger than Pulse allows/)
  })

  describe('while Pulse is locked', () => {
    it('an upload under way stops at the next chunk once Pulse locks, and reports no error', async () => {
      backupBytes.current = PAYLOAD_1MIB
      setCloudTuningForTest({ chunkBytes: CHUNK, retryDelayMs: 5 })
      chunkHook = (range) => {
        // Pulse locks while the first chunk is on its way
        if (range.startsWith('bytes 0-')) { authState.unlocked = false; noteCloudBackupDbClosed() }
        return undefined
      }
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      const st = await uploadCloudBackupNow()
      expect(chunkPuts).toHaveLength(1)
      expect(st.lastError).toBeNull()
      expect(driveFiles).toHaveLength(0)
    })

    it('the daily tick does nothing and reports nothing', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      authState.unlocked = false
      requestCount = 0
      await checkCloudBackup()
      expect(requestCount).toBe(0)
      expect(getCloudBackupStatus().lastError).toBeNull()
    })

    it('an upload that finds Pulse locked keeps the last real result instead of blaming the internet', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      authState.unlocked = false
      requestCount = 0
      const st = await uploadCloudBackupNow()
      expect(st.lastError).toBeNull()
      expect(requestCount).toBe(0)
    })
  })

  it('a packaged build ignores the endpoint overrides, so the token and backup only go to Google over https', async () => {
    appState.packaged = true
    chromiumNet.ready = true
    chromiumNet.impl = async () => { throw new TypeError('offline in tests') }
    try {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      requestCount = 0
      await uploadCloudBackupNow()
      expect(requestCount).toBe(0)
      expect(chromiumNet.urls.length).toBeGreaterThan(0)
      expect(chromiumNet.urls.every(u => u.startsWith('https://www.googleapis.com/'))).toBe(true)
    } finally {
      chromiumNet.ready = false
    }
  })

  it('two computers on one Google account keep and test only their own copies', async () => {
    const other = Array.from({ length: 3 }, (_, i) => ({ id: `other-${i}`, name: `pulse-copy-bbbbbbbbbbbb-2026120${i}-090000.pulse-backup`, content: FAKE_ZIP }))
    driveFiles.push(...other)
    setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
    for (let i = 0; i < 7; i++) await uploadCloudBackupNow()
    const own = driveFiles.filter(f => !f.id.startsWith('other-'))
    expect(own).toHaveLength(5)
    expect(own.every(f => /^pulse-copy-[0-9a-f]{12}-\d{8}-\d{6}\.pulse-backup$/.test(f.name))).toBe(true)
    expect(driveFiles.filter(f => f.id.startsWith('other-'))).toHaveLength(3)

    // The other computer uploads after this one: the test still opens this computer's copy
    driveFiles.push({ id: 'other-newest', name: 'pulse-copy-bbbbbbbbbbbb-20991231-235959.pulse-backup', content: FAKE_ZIP })
    downloads.length = 0
    const result = await testCloudBackup('right-password')
    expect(result.ok).toBe(true)
    expect(downloads).toHaveLength(1)
    expect(downloads[0]).not.toContain('bbbbbbbbbbbb')
  })

  describe('downloaded copies do not pile up', () => {
    it('a new download replaces the last one, and closing the restore form removes it', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token' })
      await uploadCloudBackupNow()
      const first = await downloadCloudBackupForRestore({ provider: 'google_drive' })
      const second = await downloadCloudBackupForRestore({ provider: 'google_drive' })
      expect(existsSync(first.filePath)).toBe(false)
      expect(existsSync(second.filePath)).toBe(true)
      expect(discardCloudRestoreDownloads()).toBe(1)
      expect(existsSync(second.filePath)).toBe(false)
    })

    it('startup removes whatever a crash or quit left in the temp folder', () => {
      const temp = join(testRoot, 'tmp-cloud-backup')
      mkdirSync(temp, { recursive: true })
      writeFileSync(join(temp, 'upload-1-aa.pulse-backup'), FAKE_ZIP)
      writeFileSync(join(temp, 'restore-1-bb.pulse-backup'), FAKE_ZIP)
      writeFileSync(join(temp, 'test-1-cc.pulse-backup'), FAKE_ZIP)
      expect(wipeCloudBackupTemp()).toBe(3)
      expect(readdirSync(temp)).toEqual([])
    })
  })

  describe('in a build without direct Google Drive (Pulse 4.0)', () => {
    const storeFile = join(testRoot, 'pulse-cloud-backup.json')
    beforeEach(() => { drive.on = false })
    afterEach(() => { drive.on = true })

    it('a stored connection is forgotten at the next unlock the way "Turn off" forgets it, and nothing uploads', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      await checkCloudBackup()
      expect(revokeRequests).toEqual(['stored-refresh-token'])
      expect(tokenRequests).toHaveLength(0)
      expect(sessions.size).toBe(0)
      expect(chunkPuts).toHaveLength(0)
      expect(driveFiles).toHaveLength(0)
      const stored = JSON.parse(readFileSync(storeFile, 'utf8')) as Record<string, unknown>
      expect(stored.provider).toBe('none')
      expect(stored.googleRefreshTokenEnc).toBeUndefined()
      expect(stored.googleAccessTokenEnc).toBeUndefined()
      expect(stored.googleAccountLabel).toBeUndefined()
      // As after "Turn off", the app key stays
      expect(stored.googleClientId).toBe('test-client-id')

      // Nothing left to cancel at the next tick
      await checkCloudBackup()
      expect(revokeRequests).toHaveLength(1)
    })

    it('offline, the stored sign-in is still forgotten', async () => {
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      process.env.PULSE_GOOGLE_REVOKE_URL = 'http://127.0.0.1:9/revoke'
      await checkCloudBackup()
      const stored = JSON.parse(readFileSync(storeFile, 'utf8')) as Record<string, unknown>
      expect(stored.provider).toBe('none')
      expect(stored.googleRefreshTokenEnc).toBeUndefined()
    })

    it('an install that never connected goes nowhere and gets no store file', async () => {
      requestCount = 0
      await checkCloudBackup()
      expect(requestCount).toBe(0)
      expect(existsSync(storeFile)).toBe(false)
      expect(getCloudBackupStatus().provider).toBe('none')
      expect(existsSync(storeFile)).toBe(false)
    })

    it('connecting, uploading, testing and downloading refuse without reaching Google', async () => {
      await expect(connectGoogleDrive({ clientId: 'someone-elses-app' })).rejects.toThrow(DIRECT_DRIVE_OFF_MESSAGE)
      setGoogleTokensForTest({ clientId: 'test-client-id', accessToken: 'test-access-token', refreshToken: 'stored-refresh-token' })
      requestCount = 0
      await expect(uploadCloudBackupNow()).rejects.toThrow(DIRECT_DRIVE_OFF_MESSAGE)
      expect((await testCloudBackup('right-password')).error).toBe(DIRECT_DRIVE_OFF_MESSAGE)
      await expect(downloadCloudBackupForRestore({ provider: 'google_drive', googleClientId: 'someone-elses-app' })).rejects.toThrow(DIRECT_DRIVE_OFF_MESSAGE)
      expect(requestCount).toBe(0)
      // The second place and its reminders see no Google Drive at all
      const st = getCloudBackupStatus()
      expect(st.provider).toBe('none')
      expect(st.lastError).toBeNull()
    })
  })

  it('cleans up temp root cleanly', () => {
    rmSync(testRoot, { recursive: true, force: true })
    expect(existsSync(testRoot)).toBe(false)
  })
})
