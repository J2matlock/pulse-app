/**
 * cloud-backup.ts — Opt-in zero-knowledge Cloud Backup supporting:
 *   1. Google Drive Direct Backup (OAuth 2.0 PKCE loopback + Drive REST v3 `drive.file`)
 *   2. Local synced cloud-folder auto-detection (Google Drive, OneDrive, Dropbox)
 *
 * Security model:
 *   - Every uploaded file is a locally verified `.pulse-backup` archive containing
 *     the AES-256 SQLCipher database + password/recovery-key envelope.
 *   - Google never sees plaintext records or encryption keys.
 *   - OAuth tokens are encrypted at rest via Electron `safeStorage` when available.
 */
import { createHash, randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs'
import * as http from 'http'
import * as https from 'https'
import { homedir } from 'os'
import { join } from 'path'
import Store from 'electron-store'
import { app, net, safeStorage, shell } from 'electron'
import { getPortableDataDir } from './database'
import { privateStoreOptions, tightenStore, ensurePrivateDir, makeFilePrivate } from './private-files'
import { getDbKey } from './auth'
import { logger } from './logger'
import { openBackupWithSecret, recordOffsiteBackup, verifyBackup, writePulseBackup } from './backup'
import { trustedPastMs } from './backup-own-copies'
import type { SecondPlaceTestResult } from '../shared/backupPlace'
import type {
  CloudBackupProvider,
  CloudBackupStatus,
  ConnectGoogleInput,
  DetectedSyncFolder,
  DownloadRestoreInput,
} from '../shared/cloudBackup'

export class CloudBackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CloudBackupError'
  }
}

const DAILY_MS = 20 * 60 * 60 * 1000
const GOOGLE_DRIVE_FOLDER_NAME = 'Pulse Encrypted Backups'
const GOOGLE_DRIVE_KEEP = 5
const REQUEST_TIMEOUT_MS = 60_000
const OAUTH_TIMEOUT_MS = 180_000
const MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_BACKUP_DOWNLOAD_BYTES = 512 * 1024 * 1024

interface StoredCloudConfig {
  provider: CloudBackupProvider
  googleClientId?: string
  googleClientSecretEnc?: string
  googleRefreshTokenEnc?: string
  googleAccessTokenEnc?: string
  googleAccessExpiryMs?: number
  googleFolderId?: string
  googleAccountLabel?: string
  autoDaily: boolean
  lastUploadISO: string | null
  lastUploadBytes: number | null
  lastError: string | null
}

let cloudStore: Store<StoredCloudConfig> | null = null
let closedCount = 0
let inFlight: Promise<CloudBackupStatus> | null = null

export function noteCloudBackupDbClosed(): void {
  closedCount++
}

export function resetCloudBackupStoreForTest(): void {
  cloudStore = null
}

function getStore(): Store<StoredCloudConfig> {
  if (cloudStore) return cloudStore
  const cwd = getPortableDataDir()
  cloudStore = tightenStore(new Store<StoredCloudConfig>({
    ...privateStoreOptions('pulse-cloud-backup', cwd),
    defaults: {
      provider: 'none',
      autoDaily: true,
      lastUploadISO: null,
      lastUploadBytes: null,
      lastError: null,
    },
  }))
  return cloudStore
}

/** Normalize stored provider so legacy/unknown values fall back cleanly to 'none'. */
function activeProvider(s: Store<StoredCloudConfig>): CloudBackupProvider {
  return s.get('provider') === 'google_drive' ? 'google_drive' : 'none'
}

function encryptSecret(raw: string): string {
  try {
    if (safeStorage?.isEncryptionAvailable?.()) {
      return `enc:${safeStorage.encryptString(raw).toString('base64')}`
    }
  } catch { /* fall back in headless environments */ }
  return `plain:${Buffer.from(raw, 'utf8').toString('base64')}`
}

function decryptSecret(encoded: string | undefined): string | null {
  if (!encoded) return null
  try {
    if (encoded.startsWith('enc:') && safeStorage?.isEncryptionAvailable?.()) {
      return safeStorage.decryptString(Buffer.from(encoded.slice(4), 'base64'))
    }
    if (encoded.startsWith('plain:')) {
      return Buffer.from(encoded.slice(6), 'base64').toString('utf8')
    }
  } catch (err) {
    logger.warn('cloud-backup', 'Could not decrypt stored cloud backup secret', err)
  }
  return null
}

function defaultGoogleClientId(override?: string): string {
  return (override?.trim() || getStore().get('googleClientId') || process.env.PULSE_GOOGLE_CLIENT_ID || '').trim()
}

function defaultGoogleClientSecret(override?: string): string {
  const stored = decryptSecret(getStore().get('googleClientSecretEnc'))
  return (override?.trim() || stored || process.env.PULSE_GOOGLE_CLIENT_SECRET || '').trim()
}

function getGoogleApiBases(): { tokenUrl: string; driveApiBase: string; driveUploadBase: string } {
  return {
    tokenUrl: process.env.PULSE_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    driveApiBase: (process.env.PULSE_GOOGLE_DRIVE_API_BASE || 'https://www.googleapis.com/drive/v3').replace(/\/+$/, ''),
    driveUploadBase: (process.env.PULSE_GOOGLE_DRIVE_UPLOAD_BASE || 'https://www.googleapis.com/upload/drive/v3').replace(/\/+$/, ''),
  }
}

interface HttpResult {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
}

function canUseChromiumNet(): boolean {
  return typeof app?.isReady === 'function' && app.isReady() === true && typeof net?.fetch === 'function'
}

async function chromiumHttpRequest(
  urlStr: string,
  options: { method: string; headers?: Record<string, string>; body?: Buffer | string; timeoutMs?: number; maxBytes?: number },
): Promise<HttpResult> {
  const u = new URL(urlStr)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new CloudBackupError('Pulse could not reach Google Drive. Check your internet connection and try again.')
  }
  const bodyBuf = typeof options.body === 'string' ? Buffer.from(options.body, 'utf8') : options.body
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    if (k.toLowerCase() !== 'content-length') headers[k] = v
  }
  const maxBytes = options.maxBytes ?? MAX_JSON_RESPONSE_BYTES
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    // Chromium/BoringSSL networking: TLS 1.3, with hybrid post-quantum X25519MLKEM768 when the server offers it
    const res = await net.fetch(u.href, {
      method: options.method,
      headers,
      body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
      signal: controller.signal,
      bypassCustomProtocolHandlers: true,
    })

    const declaredLength = Number(res.headers.get('content-length') ?? '0')
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await res.body?.cancel().catch(() => {})
      throw new CloudBackupError('The cloud backup file was larger than Pulse allows.')
    }

    const chunks: Buffer[] = []
    let totalBytes = 0
    if (res.body) {
      const reader = res.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          totalBytes += value.byteLength
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {})
            throw new CloudBackupError('The cloud backup file was larger than Pulse allows.')
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
        }
      }
    }

    const outHeaders: http.IncomingHttpHeaders = {}
    res.headers.forEach((val, key) => { outHeaders[key.toLowerCase()] = val })
    return { status: res.status, headers: outHeaders, body: Buffer.concat(chunks) }
  } catch (err) {
    if (timedOut) {
      throw new CloudBackupError('Google Drive is taking too long to answer. Check your internet connection and try again.')
    }
    if (err instanceof CloudBackupError) throw err
    throw new CloudBackupError('Pulse could not reach Google Drive. Check your internet connection and try again.')
  } finally {
    clearTimeout(timer)
  }
}

function httpRequest(
  urlStr: string,
  options: { method: string; headers?: Record<string, string>; body?: Buffer | string; timeoutMs?: number; maxBytes?: number },
): Promise<HttpResult> {
  if (canUseChromiumNet()) {
    return chromiumHttpRequest(urlStr, options)
  }
  return new Promise((resolveP, rejectP) => {
    const u = new URL(urlStr)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      rejectP(new CloudBackupError('Pulse could not reach Google Drive. Check your internet connection and try again.'))
      return
    }
    const mod = u.protocol === 'http:' ? http : https
    const bodyBuf = typeof options.body === 'string' ? Buffer.from(options.body, 'utf8') : options.body
    const headers: Record<string, string> = { ...(options.headers ?? {}) }
    if (bodyBuf && !headers['content-length'] && !headers['Content-Length']) {
      headers['content-length'] = String(bodyBuf.byteLength)
    }
    const maxBytes = options.maxBytes ?? MAX_JSON_RESPONSE_BYTES
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        method: options.method,
        headers,
        timeout: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      },
      res => {
        const chunks: Buffer[] = []
        let totalBytes = 0
        let aborted = false
        res.on('data', (c: Buffer) => {
          if (aborted) return
          totalBytes += c.byteLength
          if (totalBytes > maxBytes) {
            aborted = true
            res.destroy()
            req.destroy(new CloudBackupError('The cloud backup file was larger than Pulse allows.'))
            return
          }
          chunks.push(c)
        })
        res.on('end', () => {
          if (!aborted) resolveP({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })
        })
      },
    )
    req.on('timeout', () => { req.destroy(new CloudBackupError('Google Drive is taking too long to answer. Check your internet connection and try again.')) })
    req.on('error', err => rejectP(err instanceof CloudBackupError ? err : new CloudBackupError('Pulse could not reach Google Drive. Check your internet connection and try again.')))
    if (bodyBuf) req.write(bodyBuf)
    req.end()
  })
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function tempDir(): string {
  const dir = join(getPortableDataDir(), 'tmp-cloud-backup')
  ensurePrivateDir(dir)
  return dir
}

function safeUnlink(p: string): void {
  try { if (existsSync(p)) unlinkSync(p) } catch { /* ignore */ }
}

/** Detect common local cloud-sync folders so Google Drive Desktop / OneDrive / Dropbox / Mega can be chosen in 1 click. */
export function detectLocalSyncFolders(): DetectedSyncFolder[] {
  const home = homedir()
  const envOneDrive = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
  const candidates: Array<{ service: string; dir: string }> = [
    { service: 'Google Drive', dir: 'G:\\My Drive' },
    { service: 'Google Drive', dir: 'H:\\My Drive' },
    { service: 'Google Drive', dir: 'I:\\My Drive' },
    { service: 'Google Drive', dir: join(home, 'Google Drive', 'My Drive') },
    { service: 'Google Drive', dir: join(home, 'Google Drive') },
    { service: 'Google Drive', dir: join(home, 'Library', 'CloudStorage', 'GoogleDrive') },
    ...envOneDrive.map(dir => ({ service: 'OneDrive', dir })),
    { service: 'OneDrive', dir: join(home, 'OneDrive') },
    { service: 'Dropbox', dir: join(home, 'Dropbox') },
    { service: 'iCloud Drive', dir: join(home, 'iCloudDrive') },
    { service: 'Mega', dir: join(home, 'MEGAsync') },
  ]
  const found: DetectedSyncFolder[] = []
  const seen = new Set<string>()
  for (const c of candidates) {
    try {
      if (existsSync(c.dir) && statSync(c.dir).isDirectory() && !seen.has(c.service)) {
        seen.add(c.service)
        found.push({ service: c.service, path: join(c.dir, 'Pulse Backups') })
      }
    } catch { /* unreadable path */ }
  }
  return found
}

export function prepareSyncFolder(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export function getCloudBackupStatus(): CloudBackupStatus {
  const s = getStore()
  const provider = activeProvider(s)
  const accountLabel = provider === 'google_drive'
    ? (s.get('googleAccountLabel') || 'Google Drive')
    : null
  return {
    provider,
    accountLabel,
    googleClientConfigured: defaultGoogleClientId().length > 0,
    autoDaily: s.get('autoDaily') !== false,
    lastUploadISO: provider === 'google_drive' ? (s.get('lastUploadISO') ?? null) : null,
    lastUploadBytes: provider === 'google_drive' ? (s.get('lastUploadBytes') ?? null) : null,
    lastError: provider === 'google_drive' ? (s.get('lastError') ?? null) : null,
  }
}

async function buildVerifiedBackupBuffer(): Promise<{ buf: Buffer; sizeBytes: number }> {
  const closedAtStart = closedCount
  const keyHex = getDbKey().toString('hex')
  const tmpFile = join(tempDir(), `upload-${Date.now()}-${randomBytes(4).toString('hex')}.pulse-backup`)
  try {
    await writePulseBackup(tmpFile, 'cloud-backup')
    if (closedCount !== closedAtStart) {
      throw new CloudBackupError('Cloud backup stopped because Pulse locked or closed. It will try again next time Pulse is open.')
    }
    const check = await verifyBackup(tmpFile, keyHex)
    if (!check.valid || check.hasKeyEnvelope !== true) {
      throw new CloudBackupError('Pulse could not verify the backup before uploading it. Nothing was sent.')
    }
    const buf = readFileSync(tmpFile)
    return { buf, sizeBytes: buf.byteLength }
  } finally {
    safeUnlink(tmpFile)
  }
}

async function refreshGoogleAccessToken(): Promise<string> {
  const s = getStore()
  const existing = decryptSecret(s.get('googleAccessTokenEnc'))
  const expiry = s.get('googleAccessExpiryMs') ?? 0
  if (existing && expiry > Date.now() + 60_000) return existing

  const refreshToken = decryptSecret(s.get('googleRefreshTokenEnc'))
  const clientId = defaultGoogleClientId()
  const clientSecret = defaultGoogleClientSecret()
  if (!refreshToken || !clientId) {
    throw new CloudBackupError('Google Drive needs to be connected again before backing up.')
  }
  const { tokenUrl } = getGoogleApiBases()
  const body = new URLSearchParams({
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  }).toString()
  const res = await httpRequest(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (res.status < 200 || res.status >= 300) {
    throw new CloudBackupError('Google Drive sign-in expired. Click "Sign in to Google Drive" to reconnect.')
  }
  const parsed = JSON.parse(res.body.toString('utf8')) as { access_token?: string; expires_in?: number }
  if (!parsed.access_token) {
    throw new CloudBackupError('Google Drive did not return a valid session token. Try connecting again.')
  }
  s.set('googleAccessTokenEnc', encryptSecret(parsed.access_token))
  s.set('googleAccessExpiryMs', Date.now() + ((parsed.expires_in ?? 3500) * 1000))
  return parsed.access_token
}

async function ensureGoogleDriveFolder(accessToken: string): Promise<string> {
  const s = getStore()
  const saved = s.get('googleFolderId')
  if (saved) return saved
  const { driveApiBase } = getGoogleApiBases()
  const q = encodeURIComponent(`name='${GOOGLE_DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`)
  const listRes = await httpRequest(`${driveApiBase}/files?q=${q}&fields=files(id,name)&pageSize=1`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listRes.status >= 200 && listRes.status < 300) {
    const data = JSON.parse(listRes.body.toString('utf8')) as { files?: Array<{ id: string }> }
    if (data.files && data.files[0]?.id) {
      s.set('googleFolderId', data.files[0].id)
      return data.files[0].id
    }
  }
  const createRes = await httpRequest(`${driveApiBase}/files?fields=id`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: GOOGLE_DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  })
  if (createRes.status < 200 || createRes.status >= 300) {
    throw new CloudBackupError('Pulse could not create the "Pulse Encrypted Backups" folder on Google Drive.')
  }
  const created = JSON.parse(createRes.body.toString('utf8')) as { id?: string }
  if (!created.id) throw new CloudBackupError('Google Drive did not finish creating the backup folder.')
  s.set('googleFolderId', created.id)
  return created.id
}

async function uploadToGoogleDrive(buf: Buffer): Promise<void> {
  const accessToken = await refreshGoogleAccessToken()
  const folderId = await ensureGoogleDriveFolder(accessToken)
  const { driveApiBase, driveUploadBase } = getGoogleApiBases()
  const boundary = `pulse_${randomBytes(12).toString('hex')}`
  const filename = `pulse-copy-${stamp()}.pulse-backup`
  const metaJson = JSON.stringify({ name: filename, parents: [folderId] })
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8'),
    buf,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ])

  const uploadRes = await httpRequest(`${driveUploadBase}/files?uploadType=multipart&fields=id,name`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': `multipart/related; boundary=${boundary}`,
    },
    body,
  })
  if (uploadRes.status < 200 || uploadRes.status >= 300) {
    throw new CloudBackupError('Pulse could not upload the backup to Google Drive. Try again in a moment.')
  }

  // Prune older Pulse-created backups in that folder, keeping newest GOOGLE_DRIVE_KEEP
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`)
  const listRes = await httpRequest(`${driveApiBase}/files?q=${q}&orderBy=createdTime desc&fields=files(id,name)&pageSize=20`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listRes.status >= 200 && listRes.status < 300) {
    const parsed = JSON.parse(listRes.body.toString('utf8')) as { files?: Array<{ id: string; name: string }> }
    const pulseFiles = (parsed.files ?? []).filter(f => /^pulse-copy-.*\.pulse-backup$/.test(f.name))
    for (const stale of pulseFiles.slice(GOOGLE_DRIVE_KEEP)) {
      await httpRequest(`${driveApiBase}/files/${encodeURIComponent(stale.id)}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${accessToken}` },
      }).catch(() => { /* non-fatal prune */ })
    }
  }
}

async function downloadLatestFromGoogleDrive(destFile: string): Promise<void> {
  const accessToken = await refreshGoogleAccessToken()
  const folderId = await ensureGoogleDriveFolder(accessToken)
  const { driveApiBase } = getGoogleApiBases()
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`)
  const listRes = await httpRequest(`${driveApiBase}/files?q=${q}&orderBy=createdTime desc&fields=files(id,name)&pageSize=5`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listRes.status < 200 || listRes.status >= 300) {
    throw new CloudBackupError('Pulse could not check your Google Drive backups. Try signing in again.')
  }
  const parsed = JSON.parse(listRes.body.toString('utf8')) as { files?: Array<{ id: string; name: string }> }
  const newest = (parsed.files ?? []).find(f => f.name.endsWith('.pulse-backup'))
  if (!newest) {
    throw new CloudBackupError('No Pulse backup was found on Google Drive yet.')
  }
  const dlRes = await httpRequest(`${driveApiBase}/files/${encodeURIComponent(newest.id)}?alt=media`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
    maxBytes: MAX_BACKUP_DOWNLOAD_BYTES,
  })
  if (dlRes.status < 200 || dlRes.status >= 300) {
    throw new CloudBackupError('Pulse could not download the backup from Google Drive.')
  }
  writeFileSync(destFile, dlRes.body)
  makeFilePrivate(destFile)
}

export async function connectGoogleDrive(input: ConnectGoogleInput = {}): Promise<CloudBackupStatus> {
  const clientId = defaultGoogleClientId(input.clientId)
  const clientSecret = defaultGoogleClientSecret(input.clientSecret)
  if (!clientId) {
    throw new CloudBackupError('Direct Google Drive sign-in needs a Google desktop app key. Or pick your local Google Drive folder above for instant backup without signing in.')
  }
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')
  let redirectUri = ''

  const code = await new Promise<string>((resolveP, rejectP) => {
    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1')
        if (u.pathname !== '/oauth2callback') { res.writeHead(404); res.end(); return }
        const err = u.searchParams.get('error')
        const returnedState = u.searchParams.get('state')
        const authCode = u.searchParams.get('code')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><html><body style="font-family:sans-serif;padding:40px;text-align:center"><h2>Google Drive connected to Pulse</h2><p>You can close this browser tab and return to Pulse.</p></body></html>')
        clearTimeout(timer)
        server.close()
        if (err || !authCode || returnedState !== state) {
          rejectP(new CloudBackupError('Google Drive sign-in was cancelled.'))
          return
        }
        resolveP(authCode)
      } catch {
        clearTimeout(timer)
        server.close()
        rejectP(new CloudBackupError('Google Drive sign-in did not finish. Try again.'))
      }
    })
    const timer = setTimeout(() => {
      server.close()
      rejectP(new CloudBackupError('Google Drive sign-in timed out. Try again.'))
    }, OAUTH_TIMEOUT_MS)

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      redirectUri = `http://127.0.0.1:${port}/oauth2callback`
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      authUrl.searchParams.set('client_id', clientId)
      authUrl.searchParams.set('redirect_uri', redirectUri)
      authUrl.searchParams.set('response_type', 'code')
      authUrl.searchParams.set('scope', 'https://www.googleapis.com/auth/drive.file')
      authUrl.searchParams.set('code_challenge', challenge)
      authUrl.searchParams.set('code_challenge_method', 'S256')
      authUrl.searchParams.set('access_type', 'offline')
      authUrl.searchParams.set('prompt', 'consent')
      authUrl.searchParams.set('state', state)
      void shell.openExternal(authUrl.toString()).catch(() => {
        clearTimeout(timer)
        server.close()
        rejectP(new CloudBackupError('Pulse could not open your web browser for Google Drive sign-in.'))
      })
    })
  })

  // Exchange authorization code for refresh/access tokens (RFC 6749 requires matching redirect_uri;
  // Google Desktop OAuth clients also accept/require client_secret alongside PKCE)
  const { tokenUrl } = getGoogleApiBases()
  const tokenRes = await httpRequest(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
    }).toString(),
  })
  if (tokenRes.status < 200 || tokenRes.status >= 300) {
    throw new CloudBackupError('Google Drive did not finish signing in. Check your Google app key and try again.')
  }
  const tokens = JSON.parse(tokenRes.body.toString('utf8')) as { access_token?: string; refresh_token?: string; expires_in?: number }
  if (!tokens.access_token) {
    throw new CloudBackupError('Google Drive did not return an access token.')
  }
  const s = getStore()
  s.set('provider', 'google_drive')
  s.set('googleClientId', clientId)
  if (clientSecret) s.set('googleClientSecretEnc', encryptSecret(clientSecret))
  s.set('googleAccessTokenEnc', encryptSecret(tokens.access_token))
  s.set('googleAccessExpiryMs', Date.now() + ((tokens.expires_in ?? 3500) * 1000))
  if (tokens.refresh_token) s.set('googleRefreshTokenEnc', encryptSecret(tokens.refresh_token))
  s.set('googleAccountLabel', 'Google Drive (Pulse Encrypted Backups)')
  s.delete('googleFolderId')
  s.set('lastError', null)

  if (input.uploadNow !== false) {
    await uploadCloudBackupNow()
  }
  return getCloudBackupStatus()
}

/** Test-only helper to configure Google Drive tokens without interactive OAuth browser popup. */
export function setGoogleTokensForTest(opts: { clientId: string; accessToken: string; refreshToken?: string }): void {
  const s = getStore()
  s.set('provider', 'google_drive')
  s.set('googleClientId', opts.clientId)
  s.set('googleAccessTokenEnc', encryptSecret(opts.accessToken))
  s.set('googleAccessExpiryMs', Date.now() + 3_600_000)
  if (opts.refreshToken) s.set('googleRefreshTokenEnc', encryptSecret(opts.refreshToken))
  s.set('googleAccountLabel', 'Google Drive (Pulse Encrypted Backups)')
  s.delete('googleFolderId')
  s.set('lastError', null)
}

export function uploadCloudBackupNow(): Promise<CloudBackupStatus> {
  if (inFlight) return inFlight
  inFlight = (async (): Promise<CloudBackupStatus> => {
    const s = getStore()
    const provider = activeProvider(s)
    if (provider !== 'google_drive') {
      throw new CloudBackupError('Connect Google Drive first.')
    }
    try {
      const { buf, sizeBytes } = await buildVerifiedBackupBuffer()
      await uploadToGoogleDrive(buf)
      const now = new Date().toISOString()
      s.set('lastUploadISO', now)
      s.set('lastUploadBytes', sizeBytes)
      s.set('lastError', null)
      recordOffsiteBackup('Google Drive')
      return getCloudBackupStatus()
    } catch (err) {
      const msg = err instanceof CloudBackupError ? err.message : 'Cloud backup did not finish. Check your internet connection and try again.'
      s.set('lastError', msg)
      logger.warn('cloud-backup', msg, err)
      return getCloudBackupStatus()
    }
  })().finally(() => { inFlight = null })
  return inFlight
}

/** Daily automatic cloud backup tick while Pulse is open (never throws). */
export async function checkCloudBackup(): Promise<void> {
  const s = getStore()
  if (activeProvider(s) === 'none' || s.get('autoDaily') === false) return
  // An upload dated ahead of now (the clock was ahead, since put right) counts as never
  const last = trustedPastMs(s.get('lastUploadISO'))
  if (last !== null && Date.now() - last < DAILY_MS) return
  try {
    await uploadCloudBackupNow()
  } catch (err) {
    logger.warn('cloud-backup', 'Daily cloud backup failed', err)
  }
}

export async function testCloudBackup(secret: string): Promise<SecondPlaceTestResult> {
  const atISO = new Date().toISOString()
  const s = getStore()
  if (activeProvider(s) !== 'google_drive') {
    return { ok: false, atISO, backupPath: null, madeAt: null, contents: null, error: 'Connect Google Drive first.' }
  }
  const tmpFile = join(tempDir(), `test-${Date.now()}-${randomBytes(4).toString('hex')}.pulse-backup`)
  try {
    await downloadLatestFromGoogleDrive(tmpFile)
    const contents = await openBackupWithSecret(tmpFile, secret)
    return {
      ok: true,
      atISO,
      backupPath: 'Google Drive',
      madeAt: s.get('lastUploadISO') ?? atISO,
      contents,
      error: null,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Cloud backup could not be tested.'
    return { ok: false, atISO, backupPath: null, madeAt: null, contents: null, error: msg }
  } finally {
    safeUnlink(tmpFile)
  }
}

export async function downloadCloudBackupForRestore(input: DownloadRestoreInput = {}): Promise<{ filePath: string }> {
  const destFile = join(tempDir(), `restore-${Date.now()}-${randomBytes(4).toString('hex')}.pulse-backup`)
  try {
    if (input.googleClientId && !decryptSecret(getStore().get('googleAccessTokenEnc'))) {
      await connectGoogleDrive({
        clientId: input.googleClientId,
        ...(input.googleClientSecret ? { clientSecret: input.googleClientSecret } : {}),
        uploadNow: false,
      })
    }
    await downloadLatestFromGoogleDrive(destFile)
    return { filePath: destFile }
  } catch (err) {
    safeUnlink(destFile)
    throw err
  }
}

export async function disconnectCloudBackup(): Promise<CloudBackupStatus> {
  const s = getStore()
  s.set('provider', 'none')
  s.delete('googleRefreshTokenEnc')
  s.delete('googleAccessTokenEnc')
  s.delete('googleAccessExpiryMs')
  s.delete('googleFolderId')
  s.delete('googleAccountLabel')
  s.set('lastUploadISO', null)
  s.set('lastUploadBytes', null)
  s.set('lastError', null)
  return getCloudBackupStatus()
}
