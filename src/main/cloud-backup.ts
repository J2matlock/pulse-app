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
 *   - Nothing uploads until someone connects Google Drive in Settings: signing in
 *     only to download a backup for a restore keeps the tokens in memory and
 *     writes nothing here.
 *   - Direct Google Drive is switched off by DIRECT_DRIVE_BACKUP (false in 4.0):
 *     every function that would reach Google refuses, and a connection an
 *     earlier build stored is forgotten at the next unlock (checkCloudBackup).
 */
import { createHash, randomBytes } from 'crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, unlinkSync, writeSync } from 'fs'
import * as http from 'http'
import { homedir } from 'os'
import { join } from 'path'
import Store from 'electron-store'
import { app, net, safeStorage, shell } from 'electron'
import { getPortableDataDir } from './database'
import { privateStoreOptions, tightenStore, ensurePrivateDir } from './private-files'
import { getDbKey, isUnlocked } from './auth'
import { logger } from './logger'
import { maxBackupBytes, openBackupWithSecret, recordOffsiteBackup, verifyBackup, writePulseBackup } from './backup'
import { trustedPastMs } from './backup-own-copies'
import type { SecondPlaceTestResult } from '../shared/backupPlace'
import { BUILT_IN_GOOGLE_CLIENT_ID, DIRECT_DRIVE_BACKUP, DIRECT_DRIVE_OFF_MESSAGE } from '../shared/directDriveBackup'
import type {
  CloudBackupProvider,
  CloudBackupStatus,
  CloudDisconnectResult,
  ConnectGoogleInput,
  DetectedSyncFolder,
  DisconnectInput,
  DownloadRestoreInput,
} from '../shared/cloudBackup'

export class CloudBackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CloudBackupError'
  }
}

/** Pulse is locked (or closed) right now: not a failure to report, the next tick tries again */
class CloudBackupLockedError extends CloudBackupError {}

const DAILY_MS = 20 * 60 * 60 * 1000
const GOOGLE_DRIVE_FOLDER_NAME = 'Pulse Encrypted Backups'
const GOOGLE_DRIVE_KEEP = 5
const OAUTH_TIMEOUT_MS = 180_000
const MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024
const TEMP_DIR_NAME = 'tmp-cloud-backup'
const RESTORE_FILE = /^restore-.*\.pulse-backup$/
/** "Erase everything" waits at most this long for Google */
const ERASE_REVOKE_LIMIT_MS = 5_000

const UNREACHABLE = 'Pulse could not reach Google Drive. Check your internet connection and try again.'
const TOO_SLOW = 'Google Drive is taking too long to answer. Check your internet connection and try again.'
const UPLOAD_FAILED = 'Pulse could not upload the backup to Google Drive. Try again in a moment.'
const LOCKED = 'Cloud backup waits until Pulse is unlocked. It will try again then.'

/**
 * Network timing. A backup can be hundreds of megabytes on a slow home line, so
 * nothing that moves a backup has a whole-transfer limit: uploads go in chunks,
 * each with its own limit and retries, and downloads stop only when nothing has
 * arrived for a while. Small API calls keep a whole-request limit.
 */
interface CloudTuning {
  /** Small JSON calls (token, list, folder): whole request */
  requestTimeoutMs: number
  /** One upload chunk; Drive wants chunk sizes in multiples of 256 KiB */
  chunkBytes: number
  chunkTimeoutMs: number
  /** Retries per chunk before the upload gives up (it resumes where Drive says it got to) */
  chunkRetries: number
  retryDelayMs: number
  /** A download gives up after this long with no bytes arriving */
  downloadIdleMs: number
  /** Cancelling Google's access on sign-out or erase never holds those up for longer */
  revokeTimeoutMs: number
}

const DEFAULT_TUNING: CloudTuning = {
  requestTimeoutMs: 60_000,
  chunkBytes: 4 * 1024 * 1024,
  chunkTimeoutMs: 180_000,
  chunkRetries: 6,
  retryDelayMs: 2_000,
  downloadIdleMs: 60_000,
  revokeTimeoutMs: 8_000,
}
let tuning: CloudTuning = { ...DEFAULT_TUNING }

/** Test seam: shorter timeouts and smaller chunks; with no argument, back to the defaults */
export function setCloudTuningForTest(next?: Partial<CloudTuning>): void {
  tuning = { ...DEFAULT_TUNING, ...(next ?? {}) }
}

interface StoredCloudConfig {
  provider: CloudBackupProvider
  googleClientId?: string
  googleClientSecretEnc?: string
  googleRefreshTokenEnc?: string
  googleAccessTokenEnc?: string
  googleAccessExpiryMs?: number
  googleFolderId?: string
  googleAccountLabel?: string
  /** Names this computer's copies in Drive, so two computers on one account never prune each other's */
  installId?: string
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
  return (override?.trim() || getStore().get('googleClientId') || process.env.PULSE_GOOGLE_CLIENT_ID || BUILT_IN_GOOGLE_CLIENT_ID).trim()
}

function defaultGoogleClientSecret(override?: string): string {
  const stored = decryptSecret(getStore().get('googleClientSecretEnc'))
  return (override?.trim() || stored || process.env.PULSE_GOOGLE_CLIENT_SECRET || '').trim()
}

function isPackaged(): boolean {
  return app?.isPackaged === true
}

/**
 * Google's endpoints. The PULSE_GOOGLE_* overrides exist for tests against a
 * local mock server; a packaged build ignores them, so nothing in the
 * environment can send the bearer token or a backup somewhere else.
 */
function getGoogleApiBases(): { tokenUrl: string; revokeUrl: string; driveApiBase: string; driveUploadBase: string } {
  const env = (name: string): string | undefined => (isPackaged() ? undefined : process.env[name] || undefined)
  return {
    tokenUrl: env('PULSE_GOOGLE_TOKEN_URL') ?? 'https://oauth2.googleapis.com/token',
    revokeUrl: env('PULSE_GOOGLE_REVOKE_URL') ?? 'https://oauth2.googleapis.com/revoke',
    driveApiBase: (env('PULSE_GOOGLE_DRIVE_API_BASE') ?? 'https://www.googleapis.com/drive/v3').replace(/\/+$/, ''),
    driveUploadBase: (env('PULSE_GOOGLE_DRIVE_UPLOAD_BASE') ?? 'https://www.googleapis.com/upload/drive/v3').replace(/\/+$/, ''),
  }
}

/** Only https leaves a packaged build; plain http is for the local mock server in tests */
function endpointAllowed(u: URL): boolean {
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && !isPackaged()
}

interface HttpResult {
  status: number
  /** Lower-case header names */
  headers: Record<string, string>
  body: Buffer
}

interface RequestOptions {
  method: string
  headers?: Record<string, string>
  body?: Uint8Array | string
  /** Whole-request limit (small calls and upload chunks) */
  timeoutMs?: number
  /** Instead of a whole-request limit: give up only after this long with nothing arriving */
  idleTimeoutMs?: number
  maxBytes?: number
  /** Write the response body to this file (owner-only) instead of returning it */
  toFile?: string
}

function canUseChromiumNet(): boolean {
  return typeof app?.isReady === 'function' && app.isReady() === true && typeof net?.fetch === 'function'
}

/**
 * One HTTP request. Chromium's network stack (net.fetch) once Electron is ready,
 * so it uses Chromium's default TLS (which offers hybrid post-quantum key exchange
 * where the server supports it); Node's fetch before that and in tests.
 */
async function httpRequest(urlStr: string, options: RequestOptions): Promise<HttpResult> {
  const u = new URL(urlStr)
  if (!endpointAllowed(u)) throw new CloudBackupError(UNREACHABLE)
  const body = typeof options.body === 'string' ? new Uint8Array(Buffer.from(options.body, 'utf8')) : options.body
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    if (k.toLowerCase() !== 'content-length') headers[k] = v
  }
  const maxBytes = options.maxBytes ?? MAX_JSON_RESPONSE_BYTES
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const arm = (ms: number) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timedOut = true; controller.abort() }, ms)
  }
  arm(options.idleTimeoutMs ?? options.timeoutMs ?? tuning.requestTimeoutMs)
  let fd: number | null = null

  try {
    // Chromium's network stack: TLS 1.3, with a hybrid post-quantum key exchange when the server supports it
    const init: RequestInit = { method: options.method, headers, body, signal: controller.signal }
    // The limit holds even if a network layer were to ignore the abort signal
    const abandoned = new Promise<never>((_, rejectP) => {
      controller.signal.addEventListener('abort', () => rejectP(new Error('aborted')), { once: true })
    })
    abandoned.catch(() => { /* handled where it's raced */ })
    const res = await Promise.race([
      canUseChromiumNet()
        ? net.fetch(u.href, { ...init, bypassCustomProtocolHandlers: true })
        : globalThis.fetch(u.href, init),
      abandoned,
    ])
    if (options.idleTimeoutMs) arm(options.idleTimeoutMs)

    const declaredLength = Number(res.headers.get('content-length') ?? '0')
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await res.body?.cancel().catch(() => {})
      throw new CloudBackupError('The cloud backup file was larger than Pulse allows.')
    }

    if (options.toFile) fd = openSync(options.toFile, 'w', 0o600)
    const chunks: Buffer[] = []
    let totalBytes = 0
    if (res.body) {
      const reader = res.body.getReader()
      while (true) {
        const { done, value } = await Promise.race([reader.read(), abandoned])
        if (done) break
        if (!value) continue
        if (options.idleTimeoutMs) arm(options.idleTimeoutMs)
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new CloudBackupError('The cloud backup file was larger than Pulse allows.')
        }
        if (fd !== null) writeSync(fd, value)
        else chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      }
    }

    const outHeaders: Record<string, string> = {}
    res.headers.forEach((val, key) => { outHeaders[key.toLowerCase()] = val })
    return { status: res.status, headers: outHeaders, body: Buffer.concat(chunks) }
  } catch (err) {
    if (timedOut) throw new CloudBackupError(TOO_SLOW)
    if (err instanceof CloudBackupError) throw err
    throw new CloudBackupError(UNREACHABLE)
  } finally {
    if (timer) clearTimeout(timer)
    if (fd !== null) { try { closeSync(fd) } catch { /* already closed */ } }
  }
}

function readJson<T>(res: HttpResult): T {
  try {
    return JSON.parse(res.body.toString('utf8')) as T
  } catch {
    throw new CloudBackupError('Google Drive sent an answer Pulse could not read. Try again in a moment.')
  }
}

const delay = (ms: number) => new Promise<void>(resolveP => setTimeout(resolveP, ms))

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function tempDir(): string {
  const dir = join(getPortableDataDir(), TEMP_DIR_NAME)
  ensurePrivateDir(dir)
  return dir
}

function safeUnlink(p: string): void {
  try { if (existsSync(p)) unlinkSync(p) } catch { /* ignore */ }
}

/**
 * Called once at startup, before anything else runs: what an upload, test or
 * download cut short by a crash, power cut or quit left in the temp folder. Each
 * is a full encrypted copy with its key envelope, so none is kept. Returns how
 * many files were removed.
 */
export function wipeCloudBackupTemp(): number {
  let dir: string
  try { dir = join(getPortableDataDir(), TEMP_DIR_NAME) } catch { return 0 }
  if (!existsSync(dir)) return 0
  let removed = 0
  try {
    for (const name of readdirSync(dir)) {
      try { rmSync(join(dir, name), { recursive: true, force: true }); removed++ } catch (err) { logger.warn('cloud-backup', 'Could not remove a cloud backup temp file', err) }
    }
  } catch (err) { logger.warn('cloud-backup', 'Could not list the cloud backup temp folder', err) }
  if (removed) logger.info('cloud-backup', `Removed ${removed} cloud backup temp file(s)`)
  return removed
}

/**
 * Remove backups downloaded from Google Drive for a restore: after the restore,
 * when the restore form closes, and before a new download. Returns how many went.
 */
export function discardCloudRestoreDownloads(): number {
  let dir: string
  try { dir = join(getPortableDataDir(), TEMP_DIR_NAME) } catch { return 0 }
  if (!existsSync(dir)) return 0
  let removed = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!RESTORE_FILE.test(name)) continue
      safeUnlink(join(dir, name))
      removed++
    }
  } catch (err) { logger.warn('cloud-backup', 'Could not remove a downloaded cloud backup', err) }
  return removed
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

/** What the status says while direct Google Drive is switched off (the store isn't opened, so no file is made) */
const DRIVE_OFF_STATUS: CloudBackupStatus = {
  provider: 'none', accountLabel: null, googleClientConfigured: false, appKeySaved: false,
  autoDaily: false, lastUploadISO: null, lastUploadBytes: null, lastError: null,
}

/** Refuse anything that would reach Google while direct Google Drive is switched off */
function refuseWhileDriveOff(): void {
  if (!DIRECT_DRIVE_BACKUP) throw new CloudBackupError(DIRECT_DRIVE_OFF_MESSAGE)
}

export function getCloudBackupStatus(): CloudBackupStatus {
  if (!DIRECT_DRIVE_BACKUP) return { ...DRIVE_OFF_STATUS }
  const s = getStore()
  const provider = activeProvider(s)
  const accountLabel = provider === 'google_drive'
    ? (s.get('googleAccountLabel') || 'Google Drive')
    : null
  return {
    provider,
    accountLabel,
    googleClientConfigured: defaultGoogleClientId().length > 0,
    appKeySaved: !!s.get('googleClientId') || !!s.get('googleClientSecretEnc'),
    autoDaily: s.get('autoDaily') !== false,
    lastUploadISO: provider === 'google_drive' ? (s.get('lastUploadISO') ?? null) : null,
    lastUploadBytes: provider === 'google_drive' ? (s.get('lastUploadBytes') ?? null) : null,
    lastError: provider === 'google_drive' ? (s.get('lastError') ?? null) : null,
  }
}

/** This computer's copies are named `pulse-copy-<installId>-<time>.pulse-backup` */
function ownCopyPrefix(): string {
  const s = getStore()
  let id = s.get('installId')
  if (!id || !/^[0-9a-f]{12}$/.test(id)) {
    id = randomBytes(6).toString('hex')
    s.set('installId', id)
  }
  return `pulse-copy-${id}-`
}

/** A verified backup in the temp folder, ready to upload; the caller removes it */
async function buildVerifiedBackupFile(): Promise<{ file: string; sizeBytes: number }> {
  const closedAtStart = closedCount
  let keyHex: string
  try { keyHex = getDbKey().toString('hex') } catch { throw new CloudBackupLockedError(LOCKED) }
  const tmpFile = join(tempDir(), `upload-${Date.now()}-${randomBytes(4).toString('hex')}.pulse-backup`)
  try {
    await writePulseBackup(tmpFile, 'cloud-backup')
    if (closedCount !== closedAtStart) {
      throw new CloudBackupLockedError('Cloud backup stopped because Pulse locked or closed. It will try again next time Pulse is open.')
    }
    const check = await verifyBackup(tmpFile, keyHex)
    if (!check.valid || check.hasKeyEnvelope !== true) {
      throw new CloudBackupError('Pulse could not verify the backup before uploading it. Nothing was sent.')
    }
    return { file: tmpFile, sizeBytes: statSync(tmpFile).size }
  } catch (err) {
    safeUnlink(tmpFile)
    throw err
  }
}

/** A signed-in Google Drive: the stored connection, or a sign-in made only for one download */
interface DriveSession {
  accessToken: string
  /** Remember the folder id in the store (only for the connection made in Settings) */
  persist: boolean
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
  const parsed = readJson<{ access_token?: string; expires_in?: number }>(res)
  if (!parsed.access_token) {
    throw new CloudBackupError('Google Drive did not return a valid session token. Try connecting again.')
  }
  s.set('googleAccessTokenEnc', encryptSecret(parsed.access_token))
  s.set('googleAccessExpiryMs', Date.now() + ((parsed.expires_in ?? 3500) * 1000))
  return parsed.access_token
}

async function storedSession(): Promise<DriveSession> {
  return { accessToken: await refreshGoogleAccessToken(), persist: true }
}

/** The "Pulse Encrypted Backups" folder's id, or null when there isn't one */
async function findGoogleDriveFolder(session: DriveSession): Promise<string | null> {
  const s = getStore()
  const saved = session.persist ? s.get('googleFolderId') : undefined
  if (saved) return saved
  const { driveApiBase } = getGoogleApiBases()
  const q = encodeURIComponent(`name='${GOOGLE_DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`)
  const listRes = await httpRequest(`${driveApiBase}/files?q=${q}&fields=files(id,name)&pageSize=1`, {
    method: 'GET',
    headers: { authorization: `Bearer ${session.accessToken}` },
  })
  if (listRes.status < 200 || listRes.status >= 300) {
    throw new CloudBackupError('Pulse could not check your Google Drive backups. Try signing in again.')
  }
  const data = readJson<{ files?: Array<{ id: string }> }>(listRes)
  const id = data.files?.[0]?.id ?? null
  if (id && session.persist) s.set('googleFolderId', id)
  return id
}

async function ensureGoogleDriveFolder(session: DriveSession): Promise<string> {
  const found = await findGoogleDriveFolder(session)
  if (found) return found
  const { driveApiBase } = getGoogleApiBases()
  const createRes = await httpRequest(`${driveApiBase}/files?fields=id`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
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
  const created = readJson<{ id?: string }>(createRes)
  if (!created.id) throw new CloudBackupError('Google Drive did not finish creating the backup folder.')
  if (session.persist) getStore().set('googleFolderId', created.id)
  return created.id
}

/** Pulse backups in the folder, newest first */
async function listBackups(session: DriveSession, folderId: string): Promise<Array<{ id: string; name: string }>> {
  const { driveApiBase } = getGoogleApiBases()
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`)
  const listRes = await httpRequest(`${driveApiBase}/files?q=${q}&orderBy=createdTime desc&fields=files(id,name)&pageSize=100`, {
    method: 'GET',
    headers: { authorization: `Bearer ${session.accessToken}` },
  })
  if (listRes.status < 200 || listRes.status >= 300) {
    throw new CloudBackupError('Pulse could not check your Google Drive backups. Try signing in again.')
  }
  const parsed = readJson<{ files?: Array<{ id: string; name: string }> }>(listRes)
  return (parsed.files ?? []).filter(f => typeof f?.id === 'string' && typeof f?.name === 'string' && f.name.endsWith('.pulse-backup'))
}

/** Start a resumable upload; returns the session address Drive gives back */
async function startResumableUpload(session: DriveSession, folderId: string, name: string, size: number): Promise<{ status: number; sessionUrl: string | null }> {
  const { driveUploadBase } = getGoogleApiBases()
  const res = await httpRequest(`${driveUploadBase}/files?uploadType=resumable&fields=id,name`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-type': 'application/octet-stream',
      'x-upload-content-length': String(size),
    },
    body: JSON.stringify({ name, parents: [folderId] }),
  })
  if (res.status < 200 || res.status >= 300) return { status: res.status, sessionUrl: null }
  const location = res.headers['location']
  let sessionUrl: URL
  try { sessionUrl = new URL(location ?? '') } catch { throw new CloudBackupError(UPLOAD_FAILED) }
  // The backup goes only to the upload host Pulse asked, never wherever a header points
  if (sessionUrl.origin !== new URL(driveUploadBase).origin || !endpointAllowed(sessionUrl)) {
    throw new CloudBackupError(UPLOAD_FAILED)
  }
  return { status: res.status, sessionUrl: sessionUrl.href }
}

/** How many bytes Drive says it has, from a 308's `Range: bytes=0-N` (none yet: 0) */
function receivedFromRange(range: string | undefined, size: number): number | null {
  if (!range) return 0
  const m = /^bytes=0-(\d+)$/.exec(range.trim())
  if (!m) return null
  const next = Number(m[1]) + 1
  return Number.isSafeInteger(next) && next <= size ? next : null
}

function readChunk(file: string, offset: number, length: number): Uint8Array {
  const buf = Buffer.alloc(length)
  const fd = openSync(file, 'r')
  try {
    let read = 0
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, offset + read)
      if (n === 0) break
      read += n
    }
    if (read !== length) throw new CloudBackupError(UPLOAD_FAILED)
  } finally {
    closeSync(fd)
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/** Ask Drive how far an interrupted upload got: 'done', a byte offset, or null when the session is gone */
async function uploadProgress(sessionUrl: string, size: number): Promise<'done' | number | null> {
  const res = await httpRequest(sessionUrl, {
    method: 'PUT',
    headers: { 'content-range': `bytes */${size}` },
    timeoutMs: tuning.requestTimeoutMs,
  })
  if (res.status === 200 || res.status === 201) return 'done'
  if (res.status === 308) return receivedFromRange(res.headers['range'], size)
  return null
}

/**
 * Send the file in chunks. A chunk that times out, drops or gets a 5xx/429 is
 * retried after a pause, from wherever Drive says it got to, so a slow or
 * patchy line still finishes; only a run of failures on one chunk gives up.
 */
async function sendChunks(sessionUrl: string, file: string, size: number, lockedSince: () => boolean): Promise<void> {
  let offset = 0
  let failures = 0
  let lastError: CloudBackupError = new CloudBackupError(UPLOAD_FAILED)
  while (offset < size) {
    // Nothing uploads while Pulse is locked: stop at the next chunk, not when the file is done
    if (lockedSince()) throw new CloudBackupLockedError(LOCKED)
    const end = Math.min(offset + tuning.chunkBytes, size)
    let res: HttpResult | null = null
    try {
      res = await httpRequest(sessionUrl, {
        method: 'PUT',
        headers: { 'content-range': `bytes ${offset}-${end - 1}/${size}` },
        body: readChunk(file, offset, end - offset),
        timeoutMs: tuning.chunkTimeoutMs,
      })
    } catch (err) {
      if (!(err instanceof CloudBackupError)) throw err
      lastError = err
    }
    if (res && (res.status === 200 || res.status === 201)) return
    if (res && res.status === 308) {
      const got = receivedFromRange(res.headers['range'], size)
      if (got === null) throw new CloudBackupError(UPLOAD_FAILED)
      if (got > offset) {
        failures = 0
        offset = got
        continue
      }
      // Drive kept nothing of this chunk: counts as a failed try, so it can't go round for ever
      offset = got
    }
    if (res && res.status === 404) {
      throw new CloudBackupError('Google Drive stopped this upload part-way. Pulse will start it again next time.')
    }
    if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
      throw new CloudBackupError(UPLOAD_FAILED)
    }
    if (res) lastError = new CloudBackupError(UPLOAD_FAILED)
    failures++
    if (failures > tuning.chunkRetries) throw lastError
    await delay(tuning.retryDelayMs * Math.min(2 ** (failures - 1), 16))
    let progress: 'done' | number | null
    try { progress = await uploadProgress(sessionUrl, size) } catch { continue }
    if (progress === 'done') return
    if (progress === null) throw new CloudBackupError('Google Drive stopped this upload part-way. Pulse will start it again next time.')
    offset = progress
  }
  // Every byte was sent but Drive never said it finished: ask once
  if (await uploadProgress(sessionUrl, size).catch(() => null) !== 'done') throw lastError
}

async function uploadToGoogleDrive(file: string, size: number, lockedSince: () => boolean): Promise<void> {
  const session = await storedSession()
  const name = `${ownCopyPrefix()}${stamp()}.pulse-backup`
  let folderId = await ensureGoogleDriveFolder(session)
  let started = await startResumableUpload(session, folderId, name, size)
  if (started.status === 404) {
    // The folder was deleted in Drive since Pulse last used it
    getStore().delete('googleFolderId')
    folderId = await ensureGoogleDriveFolder(session)
    started = await startResumableUpload(session, folderId, name, size)
  }
  if (!started.sessionUrl) throw new CloudBackupError(UPLOAD_FAILED)
  await sendChunks(started.sessionUrl, file, size, lockedSince)

  // Keep this computer's newest GOOGLE_DRIVE_KEEP; another computer's copies are never touched
  try {
    const prefix = ownCopyPrefix()
    const own = (await listBackups(session, folderId)).filter(f => f.name.startsWith(prefix))
    const { driveApiBase } = getGoogleApiBases()
    for (const stale of own.slice(GOOGLE_DRIVE_KEEP)) {
      await httpRequest(`${driveApiBase}/files/${encodeURIComponent(stale.id)}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${session.accessToken}` },
      }).catch(() => { /* non-fatal prune */ })
    }
  } catch (err) {
    logger.warn('cloud-backup', 'Could not tidy older Google Drive copies', err)
  }
}

/**
 * Download the newest backup to `destFile`: this computer's own copies only
 * (testing), or the newest from any computer (restoring on a new one).
 */
async function downloadLatestFromGoogleDrive(destFile: string, session: DriveSession, which: 'own' | 'any'): Promise<void> {
  const folderId = await findGoogleDriveFolder(session)
  if (!folderId) throw new CloudBackupError('No Pulse backup was found on Google Drive yet.')
  const files = await listBackups(session, folderId)
  const prefix = which === 'own' ? ownCopyPrefix() : null
  const newest = files.find(f => !prefix || f.name.startsWith(prefix))
  if (!newest) {
    throw new CloudBackupError(which === 'own'
      ? 'No backup from this computer was found on Google Drive yet. Use "Back up to cloud now" first.'
      : 'No Pulse backup was found on Google Drive yet.')
  }
  const { driveApiBase } = getGoogleApiBases()
  try {
    const dlRes = await httpRequest(`${driveApiBase}/files/${encodeURIComponent(newest.id)}?alt=media`, {
      method: 'GET',
      headers: { authorization: `Bearer ${session.accessToken}` },
      // As large as any backup Pulse makes (and uploads), so every copy can come back
      maxBytes: maxBackupBytes(),
      idleTimeoutMs: tuning.downloadIdleMs,
      toFile: destFile,
    })
    if (dlRes.status < 200 || dlRes.status >= 300) {
      throw new CloudBackupError('Pulse could not download the backup from Google Drive.')
    }
  } catch (err) {
    safeUnlink(destFile)
    throw err
  }
}

interface GoogleTokens { accessToken: string; refreshToken: string | null; expiresIn: number }

/** The browser sign-in (PKCE loopback) and the code exchange; stores nothing */
async function signInToGoogle(clientId: string, clientSecret: string): Promise<GoogleTokens> {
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
  const tokens = readJson<{ access_token?: string; refresh_token?: string; expires_in?: number }>(tokenRes)
  if (!tokens.access_token) {
    throw new CloudBackupError('Google Drive did not return an access token.')
  }
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? null, expiresIn: tokens.expires_in ?? 3500 }
}

/**
 * Connect Google Drive from Settings: the only way automatic uploads get
 * switched on. Stores the tokens and the app key, then (unless asked not to)
 * uploads the first backup.
 */
export async function connectGoogleDrive(input: ConnectGoogleInput = {}): Promise<CloudBackupStatus> {
  refuseWhileDriveOff()
  const clientId = defaultGoogleClientId(input.clientId)
  const clientSecret = defaultGoogleClientSecret(input.clientSecret)
  if (!clientId) {
    throw new CloudBackupError('Direct Google Drive sign-in needs a Google desktop app key. Or pick your local Google Drive folder above for instant backup without signing in.')
  }
  const tokens = await signInToGoogle(clientId, clientSecret)
  const s = getStore()
  s.set('provider', 'google_drive')
  s.set('googleClientId', clientId)
  if (clientSecret) s.set('googleClientSecretEnc', encryptSecret(clientSecret))
  s.set('googleAccessTokenEnc', encryptSecret(tokens.accessToken))
  s.set('googleAccessExpiryMs', Date.now() + tokens.expiresIn * 1000)
  if (tokens.refreshToken) s.set('googleRefreshTokenEnc', encryptSecret(tokens.refreshToken))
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
  if (!DIRECT_DRIVE_BACKUP) return Promise.reject(new CloudBackupError(DIRECT_DRIVE_OFF_MESSAGE))
  if (inFlight) return inFlight
  inFlight = (async (): Promise<CloudBackupStatus> => {
    const s = getStore()
    const provider = activeProvider(s)
    if (provider !== 'google_drive') {
      throw new CloudBackupError('Connect Google Drive first.')
    }
    let tmp: string | null = null
    const closedAtStart = closedCount
    try {
      const built = await buildVerifiedBackupFile()
      tmp = built.file
      await uploadToGoogleDrive(built.file, built.sizeBytes, () => closedCount !== closedAtStart)
      const now = new Date().toISOString()
      s.set('lastUploadISO', now)
      s.set('lastUploadBytes', built.sizeBytes)
      s.set('lastError', null)
      recordOffsiteBackup('Google Drive')
      return getCloudBackupStatus()
    } catch (err) {
      if (err instanceof CloudBackupLockedError) {
        // Locking isn't a failure: the last real result stays, and the next tick tries again
        logger.info('cloud-backup', err.message)
        return getCloudBackupStatus()
      }
      const msg = err instanceof CloudBackupError ? err.message : 'Cloud backup did not finish. Check your internet connection and try again.'
      s.set('lastError', msg)
      logger.warn('cloud-backup', msg, err)
      return getCloudBackupStatus()
    } finally {
      if (tmp) safeUnlink(tmp)
    }
  })().finally(() => { inFlight = null })
  return inFlight
}

/** Daily automatic cloud backup tick while Pulse is open and unlocked (never throws). */
export async function checkCloudBackup(): Promise<void> {
  if (!DIRECT_DRIVE_BACKUP) {
    // Nothing uploads; a tester's connection from an earlier build goes at this unlock
    await forgetStoredDriveConnection()
    return
  }
  const s = getStore()
  if (activeProvider(s) === 'none' || s.get('autoDaily') === false) return
  // On the lock screen there is nothing to back up yet, and nothing to report
  if (!isUnlocked()) return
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
  if (!DIRECT_DRIVE_BACKUP) return { ok: false, atISO, backupPath: null, madeAt: null, contents: null, error: DIRECT_DRIVE_OFF_MESSAGE }
  const s = getStore()
  if (activeProvider(s) !== 'google_drive') {
    return { ok: false, atISO, backupPath: null, madeAt: null, contents: null, error: 'Connect Google Drive first.' }
  }
  const tmpFile = join(tempDir(), `test-${Date.now()}-${randomBytes(4).toString('hex')}.pulse-backup`)
  try {
    await downloadLatestFromGoogleDrive(tmpFile, await storedSession(), 'own')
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

/**
 * Download the newest backup in Google Drive for a restore. Uses the connection
 * made in Settings when there is one; otherwise signs in for this download only,
 * keeping the tokens in memory and storing nothing, so a restore (or a sign-in
 * followed by "Start blank") never switches on automatic uploads.
 */
export async function downloadCloudBackupForRestore(input: DownloadRestoreInput = {}): Promise<{ filePath: string }> {
  refuseWhileDriveOff()
  // One downloaded copy at a time: a retry replaces the last one
  discardCloudRestoreDownloads()
  const destFile = join(tempDir(), `restore-${Date.now()}-${randomBytes(4).toString('hex')}.pulse-backup`)
  let oneOffToken: string | null = null
  try {
    let session: DriveSession
    if (activeProvider(getStore()) === 'google_drive') {
      session = await storedSession()
    } else {
      const clientId = defaultGoogleClientId(input.googleClientId)
      if (!clientId) {
        throw new CloudBackupError('Downloading from Google Drive needs the Google desktop app key your backups were made with.')
      }
      const tokens = await signInToGoogle(clientId, defaultGoogleClientSecret(input.googleClientSecret))
      oneOffToken = tokens.refreshToken ?? tokens.accessToken
      session = { accessToken: tokens.accessToken, persist: false }
    }
    await downloadLatestFromGoogleDrive(destFile, session, 'any')
    return { filePath: destFile }
  } catch (err) {
    safeUnlink(destFile)
    throw err
  } finally {
    // A sign-in made only for this download leaves nothing signed in at Google either
    if (oneOffToken) await revokeGoogleToken(oneOffToken)
  }
}

/** Ask Google to cancel a token (best effort, short limit). True when Google confirmed it. */
async function revokeGoogleToken(token: string, timeoutMs = tuning.revokeTimeoutMs): Promise<boolean> {
  try {
    const res = await httpRequest(getGoogleApiBases().revokeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      timeoutMs,
    })
    // 400 invalid_token: already cancelled or expired, which is what was wanted
    return (res.status >= 200 && res.status < 300) || res.status === 400
  } catch (err) {
    logger.warn('cloud-backup', 'Could not reach Google to cancel its access', err)
    return false
  }
}

/** Cancel the stored sign-in at Google, if there is one. True when there was none or Google confirmed. */
async function revokeStoredTokens(timeoutMs?: number): Promise<boolean> {
  const s = getStore()
  const token = decryptSecret(s.get('googleRefreshTokenEnc')) ?? decryptSecret(s.get('googleAccessTokenEnc'))
  if (!token) return true
  return revokeGoogleToken(token, timeoutMs)
}

function forgetConnection(s: Store<StoredCloudConfig>): void {
  s.set('provider', 'none')
  s.delete('googleRefreshTokenEnc')
  s.delete('googleAccessTokenEnc')
  s.delete('googleAccessExpiryMs')
  s.delete('googleFolderId')
  s.delete('googleAccountLabel')
  s.set('lastUploadISO', null)
  s.set('lastUploadBytes', null)
  s.set('lastError', null)
}

/**
 * Turn Google Drive backup off: cancel Pulse's access at Google (best effort),
 * forget the sign-in, and the app key too when asked. Copies already in Drive
 * stay there; Pulse says so.
 */
export async function disconnectCloudBackup(input: DisconnectInput = {}): Promise<CloudDisconnectResult> {
  const s = getStore()
  const accessRevoked = await revokeStoredTokens()
  forgetConnection(s)
  if (input.forgetAppKey) {
    s.delete('googleClientId')
    s.delete('googleClientSecretEnc')
  }
  return { status: getCloudBackupStatus(), accessRevoked }
}

/**
 * While direct Google Drive is switched off, a connection an earlier build
 * stored is forgotten the way "Turn off" forgets it: Pulse's access is
 * cancelled at Google (best effort) and the tokens leave the store. The app key
 * stays, as it does after "Turn off"; copies already in Drive are left alone.
 * An install that never connected has no store file, and none is made.
 */
export async function forgetStoredDriveConnection(): Promise<void> {
  try {
    if (!cloudStore && !existsSync(join(getPortableDataDir(), 'pulse-cloud-backup.json'))) return
    const s = getStore()
    const connected = activeProvider(s) === 'google_drive' || !!s.get('googleRefreshTokenEnc') || !!s.get('googleAccessTokenEnc')
    if (!connected) return
    const revoked = await revokeStoredTokens()
    forgetConnection(s)
    logger.info('cloud-backup', `Forgot the stored Google Drive connection: this build has no direct Google Drive backup (access ${revoked ? 'cancelled' : 'not confirmed cancelled'} at Google)`)
  } catch (err) {
    logger.warn('cloud-backup', 'Could not forget the stored Google Drive connection', err)
  }
}

/**
 * "Erase everything": cancel Pulse's access at Google before the stores are
 * cleared. Never throws and never waits longer than the revoke limit, so the
 * erase goes ahead even offline.
 */
export async function forgetCloudBackupForErase(): Promise<void> {
  try {
    const s = getStore()
    await revokeStoredTokens(Math.min(tuning.revokeTimeoutMs, ERASE_REVOKE_LIMIT_MS))
    forgetConnection(s)
    s.delete('googleClientId')
    s.delete('googleClientSecretEnc')
  } catch (err) {
    logger.warn('cloud-backup', 'Could not sign out of Google Drive before erasing', err)
  }
}
