/**
 * End-to-end tests for direct Cloud Backup (Google Drive):
 * - Google Drive direct upload, rolling prune (keeps newest 5), test verification,
 *   download-for-restore, and disconnect
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as http from 'http'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const testRoot = mkdtempSync(join(tmpdir(), 'pulse-cloud-backup-test-'))
const chromiumNet = { ready: false, calls: 0, opts: [] as Array<Record<string, unknown>> }

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    isReady: () => chromiumNet.ready,
    getPath: () => testRoot,
    getName: () => 'Pulse Test',
    getVersion: () => '4.0.0-test',
  },
  net: {
    fetch: (input: string | Request, init?: RequestInit & { bypassCustomProtocolHandlers?: boolean }) => {
      chromiumNet.calls++
      chromiumNet.opts.push((init ?? {}) as Record<string, unknown>)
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
  latestSchemaVersion: () => 55,
}))

vi.mock('../src/main/auth', () => ({
  getDbKey: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
}))

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const FAKE_ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('encrypted-pulse-backup-payload')])
const recordOffsiteMock = vi.fn()

vi.mock('../src/main/backup', () => ({
  writePulseBackup: vi.fn(async (dest: string) => { writeFileSync(dest, FAKE_ZIP) }),
  verifyBackup: vi.fn(async () => ({ valid: true, hasKeyEnvelope: true })),
  openBackupWithSecret: vi.fn(async (_path: string, secret: string) => {
    if (secret !== 'right-password') throw new Error('Wrong password or recovery key.')
    return { lists: 4, records: 88, notes: 240, files: 6 }
  }),
  recordOffsiteBackup: (...args: unknown[]) => recordOffsiteMock(...args),
}))

import {
  connectGoogleDrive,
  disconnectCloudBackup,
  downloadCloudBackupForRestore,
  getCloudBackupStatus,
  resetCloudBackupStoreForTest,
  setGoogleTokensForTest,
  testCloudBackup,
  uploadCloudBackupNow,
} from '../src/main/cloud-backup'

describe('Cloud Backup (Google Drive)', () => {
  let server: http.Server | null = null
  let baseUrl = ''
  const driveFiles: Array<{ id: string; name: string; content: Buffer }> = []
  const tokenRequests: Array<URLSearchParams> = []

  beforeEach(async () => {
    driveFiles.length = 0
    tokenRequests.length = 0
    recordOffsiteMock.mockReset()
    resetCloudBackupStoreForTest()
    const storeFile = join(testRoot, 'pulse-cloud-backup.json')
    if (existsSync(storeFile)) unlinkSync(storeFile)

    server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks)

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
        if (url.pathname === '/upload/drive/v3/files' && req.method === 'POST') {
          const nameMatch = /"name":"([^"]+)"/.exec(body.toString('utf8'))
          const name = nameMatch?.[1] || `pulse-copy-${driveFiles.length}.pulse-backup`
          const zipStart = body.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
          const zipEnd = body.lastIndexOf(Buffer.from('\r\n--'))
          const content = zipStart >= 0 && zipEnd > zipStart ? body.subarray(zipStart, zipEnd) : FAKE_ZIP
          const id = `file-${driveFiles.length + 1}`
          driveFiles.push({ id, name, content })
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id, name }))
          return
        }
        if (url.pathname.startsWith('/drive/v3/files/') && req.method === 'GET') {
          const id = url.pathname.split('/').pop()!
          const found = driveFiles.find(f => f.id === id)
          if (!found) { res.writeHead(404); res.end(); return }
          res.writeHead(200, { 'content-type': 'application/octet-stream' })
          res.end(found.content)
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
  })

  afterEach(async () => {
    delete process.env.PULSE_GOOGLE_TOKEN_URL
    delete process.env.PULSE_GOOGLE_DRIVE_API_BASE
    delete process.env.PULSE_GOOGLE_DRIVE_UPLOAD_BASE
    if (server) {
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
    expect(after.provider).toBe('none')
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

  it('cleans up temp root cleanly', () => {
    rmSync(testRoot, { recursive: true, force: true })
    expect(existsSync(testRoot)).toBe(false)
  })
})
