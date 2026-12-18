/**
 * auth.ts — Password hashing, key derivation, and key wrapping.
 *
 * Key wrapping pattern (same as BitLocker/FileVault/LUKS):
 *   1. Random 256-bit DB encryption key is generated once.
 *   2. User's password derives a 256-bit wrapping key via memory-hard scrypt
 *      (N=65536, r=8, p=1 — 64 MiB; legacy v1–v3 PBKDF2-SHA256-600k slots still
 *      unwrap seamlessly and upgrade to scrypt on unlock).
 *   3. The wrapping key encrypts the DB key with AES-256-GCM → stored in electron-store.
 *   4. Optional recovery key does the same, stored as a second wrapped copy.
 *   5. On unlock: either password or recovery key unwraps the DB key.
 *   6. A plain password change only re-wraps the stored key. "Change password and
 *      re-encrypt" (P-001) gives the DB a new random key: the new key is first saved,
 *      wrapped by the new password, in a pending slot next to the current one; then
 *      the DB is rekeyed; then pending replaces current in one write. Unlock tries
 *      current, then pending, so a crash at any point leaves a DB that opens with
 *      the old or the new password (see key-switch.ts).
 */

import * as crypto from 'crypto'
import bcrypt from 'bcryptjs'
import Store from 'electron-store'
import { safeStorage, clipboard } from 'electron'
import { existsSync, renameSync, copyFileSync, chmodSync, constants, closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getPortableDataDir } from './data-dir'
import { ensurePrivateDir, privateStoreOptions, tightenStore, PRIVATE_FILE_MODE } from './private-files'
import { logger } from './logger'
import { logNonFatal } from './ipc/ipc-utils'
import { checkNewPassword, checkPasswordHint } from '../shared/passwordPolicy'
import { KEYRING_UNAVAILABLE, NEWER_SIGN_IN } from '../shared/authErrors'
import { isNewerWrapFormat, hasPasswordSlotShape } from './key-format'
import { cancelPendingSignIn, signInGuard } from './lockers'

/**
 * bcrypt silently truncates passwords at 72 bytes. Pre-hash with SHA-256 for longer
 * passwords. Standard "bcrypt + prehash" pattern (Dropbox et al.).
 */
export function normalizePassword(password: string): string {
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return crypto.createHash('sha256').update(password).digest('hex')
  }
  return password
}

/** Enforce the new-password policy (only when a password is being set, never on unlock). */
function assertNewPasswordOk(password: string, hint: string, previousPassword = ''): void {
  const check = checkNewPassword(password ?? '')
  if (!check.ok) throw new Error(check.message)
  const problem = checkPasswordHint(password, hint) ?? checkPasswordHint(previousPassword, hint)
  if (problem) throw new Error(problem)
}

/**
 * Forms of a user-typed password to try when verifying. Credentials created
 * before normalization existed (<= v1.1.6) used the raw >72-byte password, so
 * those users must still be able to unlock; they're migrated on success.
 */
function passwordCandidates(password: string): Array<{ value: string; legacy: boolean }> {
  const normalized = normalizePassword(password)
  return normalized === password
    ? [{ value: password, legacy: false }]
    : [{ value: normalized, legacy: false }, { value: password, legacy: true }]
}

// We store everything security-related in electron-store (outside the encrypted DB)
interface SecureStore {
  password_hash: string        // bcrypt hash for quick pre-validation
  password_hint: string        // user-set hint (optional)
  salt_password: string        // hex — salt for password PBKDF2
  wrapped_db_key_password: string  // hex — DB key encrypted by password-derived key
  salt_recovery: string        // hex — salt for recovery key PBKDF2 (if enabled)
  wrapped_db_key_recovery: string  // hex — DB key encrypted by recovery-derived key (if enabled)
  recovery_key_hash: string    // bcrypt hash of recovery key for pre-validation
  recovery_used_at: string     // ISO time the current recovery key last unlocked Pulse (not secret): Settings nudges for a new one
  // Pending slot (P-001): the new DB key wrapped by the new password, present only
  // while a re-encrypt is in progress or was cut short by a crash
  pending_password_hash: string
  pending_password_hint: string
  pending_salt_password: string
  pending_wrapped_db_key_password: string
  db_path: string
  // Present only from the first password write to the first successful database open.
  creating_workspace?: boolean
  failed_attempts?: number
  lockout_until?: number
}

const HEX64 = /^[0-9a-f]{64}$/

const PENDING_FIELDS = ['pending_password_hash', 'pending_password_hint', 'pending_salt_password', 'pending_wrapped_db_key_password'] as const
const RECOVERY_FIELDS = ['recovery_key_hash', 'salt_recovery', 'wrapped_db_key_recovery', 'recovery_used_at'] as const

const PASSWORD_FIELDS = ['password_hash', 'salt_password', 'wrapped_db_key_password', 'password_hint'] as const
const SLOT_FIELDS = [...PASSWORD_FIELDS, ...PENDING_FIELDS, ...RECOVERY_FIELDS, 'creating_workspace'] as const
const SLOT_KEYS = [
  ['password_hash', 'salt_password', 'wrapped_db_key_password'],
  ['pending_password_hash', 'pending_salt_password', 'pending_wrapped_db_key_password'],
  ['recovery_key_hash', 'salt_recovery', 'wrapped_db_key_recovery'],
] as const

const SECURE_STORE_NAME = 'pulse-secure'
let _dataDir: string | null = null
let _store: Store<SecureStore> | null = null

function getDataDir(): string {
  if (!_dataDir) {
    _dataDir = getPortableDataDir()
    ensurePrivateDir(_dataDir)
  }
  return _dataDir
}

function getSecureStorePath(): string {
  return join(getDataDir(), `${SECURE_STORE_NAME}.json`)
}

function getSecureStoreBackupPath(): string {
  return join(getDataDir(), `${SECURE_STORE_NAME}.backup.json`)
}

/** A moved-aside file may still be the only copy of a wrapped key. Never overwrite it. */
function quarantineSecureStore(path: string): string {
  const dest = join(getDataDir(), `${SECURE_STORE_NAME}.corrupt-${Date.now()}-${crypto.randomUUID()}.json`)
  renameSync(path, dest)
  return dest
}

/** Only a missing file means "no data". Propagate access errors to the startup error screen. */
function hasLocalDatabase(): boolean {
  const dir = getDataDir()
  for (const name of ['pulse.db', 'pulse.db-wal', 'pulse.db-journal']) {
    if (statSync(join(dir, name), { throwIfNoEntry: false })?.size) return true
  }
  return readdirSync(dir).some(name => /^pulse-moved-for-restore-.*\.db(?:-wal|-journal)?$/.test(name))
}

function hasSignInEntries(store: Store<SecureStore>): boolean {
  return SLOT_FIELDS.some(field => store.has(field))
}

function isStoredSecret(value: unknown, kind: 'hash' | 'wrap'): boolean {
  if (typeof value !== 'string' || !value) return false
  if (value.startsWith(ENC_PREFIX)) {
    const encoded = value.slice(ENC_PREFIX.length)
    return encoded.length >= 32 && Buffer.from(encoded, 'base64').toString('base64') === encoded
  }
  return kind === 'hash' ? /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value)
    : hasPasswordSlotShape(value) || isNewerWrapFormat(value)
}

function isCredentialSnapshot(value: unknown): value is SecureStore {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const snapshot = value as Partial<SecureStore>
  return SLOT_KEYS.every(([hash, salt, wrap], i) => {
    if (i > 0 && ![hash, salt, wrap].some(k => k in snapshot)) return true
    return isStoredSecret(snapshot[hash], 'hash') && typeof snapshot[salt] === 'string'
      && HEX64.test(snapshot[salt]) && isStoredSecret(snapshot[wrap], 'wrap')
  })
}

function getStore(): Store<SecureStore> {
  if (_store) return _store
  const dir = getDataDir()
  const storePath = getSecureStorePath()
  const backupPath = getSecureStoreBackupPath()
  const open = () => tightenStore(new Store<SecureStore>(privateStoreOptions(SECURE_STORE_NAME, dir)))
  let current: Store<SecureStore> | undefined
  try {
    current = open()
  } catch (err) {
    // A permission error must never move a working sign-in out of the way.
    if (!(err instanceof SyntaxError)) throw err
    logger.error('auth', 'The saved sign-in is damaged. Preserving it before trying the local copy.', err)
    quarantineSecureStore(storePath)
  }

  // electron-store silently reads a missing file as {}. A live workspace
  // with no sign-in is a recovery case, never permission to set a new key.
  if ((!current || Object.keys(current.store ?? {}).length === 0) && hasLocalDatabase()) {
    const info = lstatSync(backupPath, { throwIfNoEntry: false })
    if (info?.isFile() && info.size > 0 && info.size <= 1024 * 1024) {
      let snapshot: Partial<SecureStore> | null = null
      try {
        snapshot = JSON.parse(readFileSync(backupPath, 'utf8'))
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err
        logNonFatal('auth', 'The local sign-in copy is damaged too', err)
      }
      if (isCredentialSnapshot(snapshot)) {
        if (existsSync(storePath)) quarantineSecureStore(storePath)
        // Recover the wrapped slots only. Unlock still requires authentication
        // and opening the actual database, including interrupted key switches.
        copyFileSync(backupPath, storePath, constants.COPYFILE_EXCL)
        current = open()
        logger.warn('auth', 'Recovered the saved sign-in from its local copy')
      }
    }
  }
  _store = current ?? open()
  return _store
}

/** conf can replace a live file after a short write. For the sign-in, stage
 * the exact JSON in the same folder and verify its bytes before publication.
 * The file uses the normal, unencrypted electron-store JSON format. Individual
 * secrets inside it are already wrapped. The store reads the file on each get.
 * Keep the temporary name covered by Erase everything and the IPC path guard. */
function publishSignIn(path: string, bytes: Buffer, beforePublish?: () => void): void {
  const tmp = join(getDataDir(), `${SECURE_STORE_NAME}.snapshot-${crypto.randomUUID()}.json`)
  const fd = openSync(tmp, 'wx', PRIVATE_FILE_MODE)
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    if (!readFileSync(tmp).equals(bytes)) throw new Error('The drive could not save the complete sign-in file. Check the free space and try again.')
    beforePublish?.()
    renameSync(tmp, path)
  } catch (err) {
    try { unlinkSync(tmp) } catch (cleanup) { logNonFatal('auth', 'Remove incomplete sign-in file', cleanup) }
    throw err
  }
  // A rekey may start as soon as this returns. Flush the containing directory
  // on systems that permit it. A completed rename cannot be treated as failed.
  if (process.platform !== 'win32') {
    try {
      const dir = openSync(getDataDir(), 'r')
      try { fsyncSync(dir) } finally { closeSync(dir) }
    } catch (err) { logNonFatal('auth', 'Flush sign-in directory', err) }
  }
}

/** Slot changes retire the previous fallback before they take effect, so a
 * failure making a new fallback can never revive an old password. Counter
 * and path updates must protect the primary file just as carefully, but never
 * refresh a credential snapshot before a successful database open. */
function saveSignIn(values: Partial<SecureStore>, mode: 'slots' | 'replace' | 'metadata'): void {
  const store = getStore()
  if (!store.path) {
    // An in-memory store has no primary or fallback file to publish.
    if (mode === 'replace') store.store = values as SecureStore
    else store.set(values)
    return
  }
  const next = mode === 'replace' ? values : { ...store.store, ...values }
  const bytes = Buffer.from(JSON.stringify(next, null, '\t'))
  if (mode === 'metadata') {
    publishSignIn(store.path, bytes)
    return
  }
  rotateSignInCopy(bytes, retire => publishSignIn(store.path, bytes, retire))
}

function rotateSignInCopy(bytes: Buffer, publish: (retire: () => void) => void): void {
  const backupPath = getSecureStoreBackupPath()
  const info = lstatSync(backupPath, { throwIfNoEntry: false })
  if (info && !info.isFile()) throw new Error('The sign-in backup is not a regular file.')
  const duplicate = !!info && snapshotMatchesCurrent(false)
  let retired: string | undefined
  try {
    publish(() => { if (info) retired = quarantineSecureStore(backupPath) })
  } catch (err) {
    // Publication failed. The old sign-in is still current.
    if (retired && duplicate) {
      try { renameSync(retired, backupPath) } catch (restoreErr) { logNonFatal('auth', 'Restore previous sign-in copy', restoreErr) }
    }
    throw err
  }
  try {
    publishSignIn(backupPath, bytes)
    if (retired && duplicate) unlinkSync(retired)
  } catch (err) {
    // Never roll back the database after the new credentials are in place.
    logNonFatal('auth', 'Save the local sign-in copy', err)
  }
}

/** Paths and counters can change without a credential change. A different
 * set of wrapped keys may be irreplaceable, so keep it in quarantine. */
function snapshotMatchesCurrent(includeRecoveryUse: boolean): boolean {
  const path = getSecureStoreBackupPath()
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info?.isFile() || info.size > 1024 * 1024) return false
  try {
    const copy = JSON.parse(readFileSync(path, 'utf8'))
    const current = getStore().store
    return isCredentialSnapshot(copy) && SLOT_FIELDS.every(k =>
      (!includeRecoveryUse && k === 'recovery_used_at') || copy[k] === current[k])
  } catch (err) {
    if (err instanceof SyntaxError) return false
    throw err
  }
}

/** Only a key that opened the workspace can refresh an older or missing fallback. */
function refreshCredentialSnapshot(): void {
  if (!existsSync(getSecureStorePath()) || snapshotMatchesCurrent(true)) return
  const bytes = readFileSync(getSecureStorePath())
  if (isCredentialSnapshot(JSON.parse(bytes.toString('utf8')))) rotateSignInCopy(bytes, retire => retire())
}

// OS-level encryption helpers — encrypts sensitive values using the OS keychain
// (macOS Keychain, Windows DPAPI, Linux libsecret/kwallet).
// Backward-compatible: plaintext values are read as-is; only new writes are encrypted.
const ENC_PREFIX = 'enc:'

/** Prepare a value for secure storage (encrypt if available) without writing. */
function secureValue(value: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    // Don't retire a working slot unless the current OS account can read
    // what the vault just encrypted. A vault can become unavailable mid-save.
    try {
      const encrypted = safeStorage.encryptString(value)
      if (safeStorage.decryptString(encrypted) !== value) throw new Error('Vault check failed')
      return `${ENC_PREFIX}${encrypted.toString('base64')}`
    } catch {
      throw new Error("Pulse couldn't verify the new sign-in with this computer's password vault. Check that the vault is unlocked and try again.")
    }
  }
  return value
}

function secureGet(key: keyof SecureStore, fallback = ''): string {
  const raw = getStore().get(key, fallback as never) as string
  if (typeof raw !== 'string') throw new Error(CREDENTIALS_UNREADABLE)
  if (raw.startsWith(ENC_PREFIX)) {
    // The value was encrypted by the OS vault, which isn't available right now
    // (e.g. the Linux keyring isn't unlocked yet). Handing back the "enc:..." text
    // would make the right password look wrong and count toward lockout (AUDIT-021).
    if (!safeStorage.isEncryptionAvailable()) {
      logger.warn('auth', `OS password vault unavailable; can't read ${key}`)
      throw new Error(KEYRING_UNAVAILABLE)
    }
    try {
      const buf = Buffer.from(raw.slice(ENC_PREFIX.length), 'base64')
      return safeStorage.decryptString(buf)
    } catch (err) {
      logger.error('auth', 'safeStorage.decryptString failed', err)
      throw new Error(CREDENTIALS_UNREADABLE)
    }
  }
  return raw
}

export const CREDENTIALS_UNREADABLE =
  "This computer can't read Pulse's saved sign-in data. This happens when the data folder was copied from another computer or another computer account. Use \"Restore from a backup\" to open a .pulse-backup file with your password or recovery key."

/** Existing data with a missing sign-in or a sign-in protected by another account. */
export function areCredentialsUnreadable(): boolean {
  if (!isPasswordSetup()) return hasLocalDatabase()
  // A partial primary must never revive a different password from the fallback.
  // Keep the unlock page available if even one current, pending or recovery slot works.
  return !SLOT_KEYS.some(usableOrWaitingForVault)
}

function usableOrWaitingForVault([hash, salt, wrap]: typeof SLOT_KEYS[number]): boolean {
  try {
    return HEX64.test(secureGet(salt)) && isStoredSecret(secureGet(hash), 'hash') && isStoredSecret(secureGet(wrap), 'wrap')
  } catch (err) {
    if (err instanceof Error && err.message === KEYRING_UNAVAILABLE) return true
    if (err instanceof Error && err.message === CREDENTIALS_UNREADABLE) return false
    throw err
  }
}

// Keys that get OS-level encryption (password_hash, wrapped keys, recovery hash)
// Salts and hints don't need encryption (salts are public by design).

// The live DB key, held in memory only while the app is unlocked.
// Stored as a Buffer so it can be zeroed on lock (strings are immutable in JS).
let liveDbKey: Buffer | null = null
// Contains only already-wrapped values. Keep the old version's sign-in intact
// until the database upgrade has succeeded as well.
let preparedUpgrade: Partial<SecureStore> | null = null

/**
 * The only way to replace liveDbKey: the old Buffer is zeroed first, so an unlock
 * while already unlocked or a restore doesn't
 * leave an extra copy of the key for GC (AUDIT-098). Callers of getDbKey() turn it
 * into hex straight away and never keep the Buffer, so zeroing it is safe.
 */
function setLiveKey(next: Buffer | null): void {
  if (liveDbKey && liveDbKey !== next) liveDbKey.fill(0)
  liveDbKey = next
  preparedUpgrade = null
}

// Identity matters here. Locking and signing in again with the same password
// creates a different buffer, even though the database key has the same bytes.
function requireSameSession(key: Buffer): void {
  if (liveDbKey !== key) throw new Error('Pulse locked before the change finished. Sign in and try again.')
}

/**
 * Which stored slot the live key came from, and the other keys the typed password
 * unwrapped (P-001). After a re-encrypt cut short by a crash the password can open
 * both the current slot (old key) and the pending one (new key), and only opening
 * the database tells which key it has: the caller tries the live key, then
 * tryNextUnlockKey(), then settles with settleUnlockedKey().
 */
type KeySlot = 'current' | 'pending' | 'recovery'
let liveKeySlot: KeySlot | null = null
let spareUnlockKeys: Array<{ slot: KeySlot; key: Buffer }> = []

function clearSpareUnlockKeys(): void {
  for (const s of spareUnlockKeys) s.key.fill(0)
  spareUnlockKeys = []
}

// Set right after first-run setup or a recovery-key unlock, cleared on lock.
// Lets those flows create a recovery key / reset the password without asking
// for a password the user just typed (or has forgotten). Everywhere else,
// changing recovery credentials requires re-entering the current password.
// The setup grace only covers the setup step itself (A24-10): someone at the
// machine later in that first session can't revoke or replace the recovery key.
// The recovery grace ends once the new password is set.
let credentialGrace: 'setup' | 'recovery' | null = null
let setupGraceUntil = 0
export const SETUP_GRACE_MS = 10 * 60 * 1000

function hasCredentialGrace(): boolean {
  if (credentialGrace === 'recovery') return true
  return credentialGrace === 'setup' && Date.now() < setupGraceUntil
}

// Brute-force protection: persist failed attempt state across restarts
const MAX_LOCKOUT_MS = 30 * 60 * 1000 // 30 minutes max (prevents permanent lockout from corrupted state)
const LOCKOUT_THRESHOLDS = [
  { attempts: 5, delayMs: 30_000 },   // 30 seconds after 5 failures
  { attempts: 10, delayMs: 60_000 },  // 1 minute after 10
  { attempts: 15, delayMs: 300_000 }, // 5 minutes after 15
]

function _getFailedAttempts(): number {
  const count = getStore().get('failed_attempts', 0)
  return Number.isSafeInteger(count) && count >= 0 ? count : 0
}
function _getLockoutUntil(): number {
  const v = getStore().get('lockout_until', 0)
  if (!Number.isFinite(v) || v < 0) return 0
  // Safety cap: never lock out beyond 30 minutes from now
  return Math.min(v, Date.now() + MAX_LOCKOUT_MS)
}

export function getLoginLockoutRemaining(): number {
  const lockoutUntil = _getLockoutUntil()
  if (lockoutUntil <= Date.now()) return 0
  return Math.ceil((lockoutUntil - Date.now()) / 1000)
}

function checkAndApplyLockout(): string | null {
  const lockoutUntil = _getLockoutUntil()
  if (lockoutUntil > Date.now()) {
    const remaining = Math.ceil((lockoutUntil - Date.now()) / 1000)
    return `Too many failed attempts. Try again in ${remaining} second${remaining !== 1 ? 's' : ''}.`
  }
  return null
}

function recordFailedAttempt(): void {
  const failedAttempts = _getFailedAttempts() + 1
  let until = 0
  for (let i = LOCKOUT_THRESHOLDS.length - 1; i >= 0; i--) {
    const threshold = LOCKOUT_THRESHOLDS[i]!
    if (failedAttempts >= threshold.attempts) {
      until = Date.now() + threshold.delayMs
      break
    }
  }
  saveSignIn({ failed_attempts: failedAttempts, lockout_until: until }, 'metadata')
}

function resetFailedAttempts(): void {
  if (_getFailedAttempts() || _getLockoutUntil()) saveSignIn({ failed_attempts: 0, lockout_until: 0 }, 'metadata')
}

// NOTE: Callers convert the returned Buffer to a hex string for SQLCipher pragma.
// JS strings are immutable and cannot be zeroed from memory. The hex string will persist
// until GC. This is an inherent limitation of the JS runtime and is mitigated by:
// 1. The string is only created during unlock (not stored in a variable long-term)
// 2. Locking the app clears the Buffer reference (lockApp zeros liveDbKey)
// 3. Exploiting this requires local memory access (physical machine compromise)
export function isUnlocked(): boolean {
  return liveDbKey !== null
}

export function getDbKey(): Buffer {
  if (!liveDbKey) throw new Error('Database is locked')
  return liveDbKey
}

export function isPasswordSetup(): boolean {
  return hasSignInEntries(getStore())
}

export function workspaceCreationPending(): boolean {
  return getStore().get('creating_workspace') === true && !hasLocalDatabase()
}

export function hasRecoveryKey(): boolean {
  return usableOrWaitingForVault(SLOT_KEYS[2])
}

/** The current recovery key has unlocked Pulse once already: someone saw it, so make a new one (persona study #19) */
export function recoveryKeyWasUsed(): boolean {
  const s = getStore()
  return s.has('recovery_key_hash') && s.has('recovery_used_at')
}

// Known limitation: when safeStorage.isEncryptionAvailable() is false (e.g., Linux
// without gnome-keyring/kwallet), the password hint is stored as plaintext in the
// electron-store JSON file. Setup and Settings explain the additional OS protection.
export function getPasswordHint(): string {
  if (!safeStorage.isEncryptionAvailable()) {
    logger.warn('auth', 'Password hint retrieved without OS-level encryption — hint is stored in plaintext')
  }
  try {
    return secureGet('password_hint', '')
  } catch (err) {
    // Still encrypted: show no hint rather than "enc:..." or an error
    if (err instanceof Error && err.message === KEYRING_UNAVAILABLE) return ''
    throw err
  }
}


/**
 * First-time setup: create password, generate random DB key, wrap and store everything.
 * Returns the raw DB key so the caller can immediately open the database.
 */
export async function setupPassword(
  password: string,
  hint: string,
  dbPath: string
): Promise<void> {
  if (!password) {
    throw new Error('Password cannot be empty')
  }
  assertNewPasswordOk(password, hint)

  // Generate the random 256-bit DB encryption key
  const check = signInGuard()
  const dbKey = crypto.randomBytes(32)
  try {
    const values = await preparePasswordCredentials(dbKey, password, hint, dbPath)
    check()
    commitPasswordCredentials(dbKey, values)
  } finally { dbKey.fill(0) }
  logger.info('auth', 'Password setup complete')
}

/**
 * Work out every stored value for a credential set without writing anything.
 * The slow and fallible steps (bcrypt, PBKDF2, the OS vault) all happen here,
 * so a caller can finish them before it clears the credentials it replaces.
 */
async function preparePasswordCredentials(
  dbKey: Buffer,
  password: string,
  hint: string,
  dbPath: string,
  recovery?: { salt: string; wrapped: string; hash: string }
): Promise<Partial<SecureStore>> {
  const normalized = normalizePassword(password)
  // Hash password for quick validation (bcrypt, 12 rounds)
  const passwordHash = await bcrypt.hash(normalized, 12)
  // Derive wrapping key from password via memory-hard scrypt, then wrap the DB key
  const saltPassword = crypto.randomBytes(32)
  const wrappedDbKey = await wrapWithPassphrase(dbKey.toString('hex'), normalized, saltPassword)
  return {
    password_hash: secureValue(passwordHash),
    password_hint: secureValue(hint),
    salt_password: saltPassword.toString('hex'),
    wrapped_db_key_password: secureValue(wrappedDbKey),
    db_path: dbPath,
    ...(recovery ? {
      recovery_key_hash: secureValue(recovery.hash),
      salt_recovery: recovery.salt,
      wrapped_db_key_recovery: secureValue(recovery.wrapped),
    } : {}),
  }
}

function commitPasswordCredentials(dbKey: Buffer, values: Partial<SecureStore>, replace = false): void {
  // A restore replaces every field, including any previous recovery key,
  // pending slot and lockout, without first emptying the live credential file.
  if (replace) saveSignIn(values, 'replace')
  else saveSignIn({ ...values, creating_workspace: true }, 'slots')

  // Restrict file permissions so wrapped key material isn't world-readable (0600 = owner only)
  const storePath = getSecureStorePath()
  if (process.platform !== 'win32' && existsSync(storePath)) {
    try { chmodSync(storePath, 0o600) } catch (err) { logNonFatal('auth', 'chmod 0600 on secure store failed', err) }
  }

  setLiveKey(Buffer.from(dbKey))
  clearSpareUnlockKeys()
  liveKeySlot = 'current'
  // Restoring an existing workspace never starts the first-run key offer.
  credentialGrace = replace ? null : 'setup'
  setupGraceUntil = replace ? 0 : Date.now() + SETUP_GRACE_MS
}

/** Re-check the current password without touching liveDbKey (for sensitive settings changes). */
async function confirmCurrentPassword(password: unknown): Promise<void> {
  if (password === undefined && hasCredentialGrace()) return
  if (typeof password !== 'string' || password.length === 0) throw new Error('Enter your current password to continue')
  await reauthenticate(password)
}

/** A sensitive action checks the password even during setup grace. It can never unlock Pulse. */
export async function reauthenticate(password: string): Promise<void> {
  await unlockWithPassword(password, getDbKey())
}

/**
 * Verify password and unlock. Returns how many wrong attempts happened since the
 * last successful unlock, so the user can spot someone guessing their password.
 */
export async function verifyAndUnlock(password: string): Promise<{ failedAttempts: number }> {
  return unlockWithPassword(password)
}

async function unlockWithPassword(
  password: string,
  session?: Buffer,
): Promise<{ failedAttempts: number }> {
  const check = signInGuard()
  const lockoutMsg = checkAndApplyLockout()
  if (lockoutMsg) {
    logger.warn('auth', 'Account locked', { failedAttempts: _getFailedAttempts() })
    throw new Error(lockoutMsg)
  }

  let hash = ''
  try {
    hash = secureGet('password_hash')
  } catch (err) {
    if (!(err instanceof Error && err.message === CREDENTIALS_UNREADABLE && hasPendingKeySwitch())) throw err
  }
  if (!hash && !hasPendingKeySwitch()) {
    if (hasRecoveryKey()) throw new Error("Pulse can't read the saved password information. Use your recovery key to set a new password.")
    throw new Error('No password set')
  }

  let match: { value: string; legacy: boolean } | undefined
  for (const candidate of passwordCandidates(password)) {
    if (await bcrypt.compare(candidate.value, hash)) { match = candidate; break }
  }
  // A re-encrypt cut short (P-001): the new password opens the pending slot
  const pendingKey = hasPendingKeySwitch() ? await unwrapPendingSlot(password) : null
  if (!match && !pendingKey) {
    recordFailedAttempt()
    const attempts = _getFailedAttempts()
    logger.warn('auth', 'Unlock failed: invalid password', { failedAttempts: attempts })
    throw new Error('Incorrect password')
  }

  const failedAttempts = _getFailedAttempts()
  let currentKey: Buffer | null = null
  let upgrade: Partial<SecureStore> | null = null
  if (match) {
    try {
      currentKey = await unwrapCurrentSlot(match.value)
    } catch (err) {
      if (!pendingKey) {
        // A pre-1.1.7 hash is bcrypt over the raw password, which only looks at its
        // first 72 bytes: a different password sharing them passes bcrypt, and only
        // the key unwrap tells them apart. That's a wrong password, not an error (A24-09).
        if (!match.legacy || isSaltError(err) || (err instanceof Error && err.message === NEWER_SIGN_IN)) throw err
        recordFailedAttempt()
        logger.warn('auth', 'Unlock failed: invalid password', { failedAttempts: _getFailedAttempts() })
        throw new Error('Incorrect password')
      }
      logNonFatal('auth', 'current slot did not unwrap; trying the pending slot', err)
    }
  }
  try {
    check()
    resetFailedAttempts()
    if (session) {
      requireSameSession(session)
      if (!currentKey?.equals(session)) throw new Error('Incorrect password')
      currentKey.fill(0)
      pendingKey?.fill(0)
      return { failedAttempts }
    }
    // A legacy credential upgrade can take another second. Keep the key
    // private until sign-in finishes, including if the computer suspends.
    if (currentKey && !hasPendingKeySwitch()) {
      try {
        const storedWrapped = secureGet('wrapped_db_key_password')
        if (match?.legacy || !isScryptWrapped(storedWrapped)) {
          upgrade = await preparePasswordRewrap(password, secureGet('password_hint', ''), currentKey, check)
        }
      } catch (err) { logNonFatal('auth', 'credential format migration', err) }
      check()
    }
  } catch (err) {
    currentKey?.fill(0)
    pendingKey?.fill(0)
    throw err
  }

  // Current first: if the rekey never finished, opening with the old key also rolls back its journal
  const candidates: Array<{ slot: KeySlot; key: Buffer }> = []
  if (currentKey) candidates.push({ slot: 'current', key: currentKey })
  if (pendingKey) candidates.push({ slot: 'pending', key: pendingKey })
  const [first, ...rest] = candidates
  if (!first) throw new Error('Incorrect password')
  clearSpareUnlockKeys()
  setLiveKey(first.key)
  liveKeySlot = first.slot
  spareUnlockKeys = rest
  preparedUpgrade = upgrade
  logger.info('auth', 'Unlock successful')

  return { failedAttempts }
}

const SALT_CORRUPT = 'Stored password salt is missing or corrupted. Restore from backup or use your recovery key.'

function isSaltError(err: unknown): boolean {
  return err instanceof Error && err.message === SALT_CORRUPT
}

/** Unwrap the current slot's DB key with a password form that passed bcrypt. */
async function unwrapCurrentSlot(passwordForm: string): Promise<Buffer> {
  const saltHex = getStore().get('salt_password') as string
  if (!saltHex || !/^[0-9a-f]{64}$/.test(saltHex)) {
    logger.error('auth', 'Password salt missing or corrupted')
    throw new Error(SALT_CORRUPT)
  }
  const rawHex = await unwrapWithPassphrase(secureGet('wrapped_db_key_password'), passwordForm, Buffer.from(saltHex, 'hex'))
  return Buffer.from(rawHex, 'hex')
}

// ── Re-encrypt key switch (P-001) ────────────────────────────────────────────

/**
 * The password slot gets a fresh random salt on every restore, even if
 * the database key and password are unchanged. Identify the pre-restore
 * sign-in without including a key, password or recoverable salt in a name.
 */
export function restoreSlotTag(): string | null {
  const s = getStore()
  const salt = s.get('salt_password') || s.get('salt_recovery')
  if (typeof salt !== 'string' || !HEX64.test(salt)) return null
  return crypto.createHash('sha256').update('Pulse restore slot ' + salt).digest('hex').slice(0, 32)
}

export function hasPendingKeySwitch(): boolean {
  return getStore().has('pending_wrapped_db_key_password')
}

/** The pending slot's DB key if `password` opens it, else null (never counts as a failed attempt by itself). */
async function unwrapPendingSlot(password: string): Promise<Buffer | null> {
  try {
    // Written by this version only, so always the normalized form
    const normalized = normalizePassword(password)
    const hash = secureGet('pending_password_hash')
    if (!hash || !(await bcrypt.compare(normalized, hash))) return null
    const saltHex = getStore().get('pending_salt_password') as string
    if (!saltHex || !HEX64.test(saltHex)) return null
    const rawDbKey = await unwrapWithPassphrase(secureGet('pending_wrapped_db_key_password'), normalized, Buffer.from(saltHex, 'hex'))
    return HEX64.test(rawDbKey) ? Buffer.from(rawDbKey, 'hex') : null
  } catch (err) {
    if (err instanceof Error && (err.message === KEYRING_UNAVAILABLE || err.message === NEWER_SIGN_IN)) throw err
    logNonFatal('auth', 'unwrap pending credential slot', err)
    return null
  }
}

/**
 * Replace the whole credential file in one verified write,
 * so a crash can't leave half a slot: electron-store's delete() writes once per key.
 */
function replaceSecureStore(edit: (values: Record<string, unknown>) => void): void {
  const s = getStore()
  const next = { ...(s.store as unknown as Record<string, unknown>) }
  edit(next)
  saveSignIn(next, 'replace')
}

/** Before putting back any older file, give every other key a chance on today's data. */
export function spareKeyMatches(opens: (hexKey: string) => boolean): boolean {
  return spareUnlockKeys.some(({ key }) => opens(key.toString('hex')))
}

/**
 * The live key didn't open the database: switch to the next key the password
 * unwrapped. False when there is none left.
 */
export function tryNextUnlockKey(): boolean {
  const next = spareUnlockKeys.shift()
  if (!next) return false
  setLiveKey(next.key)
  liveKeySlot = next.slot
  return true
}

/**
 * The database is open with the live key: finish or drop a re-encrypt that a
 * crash cut short. Opened with the pending key → the rekey finished, so pending
 * becomes current (and the recovery slot, which wraps the old key, goes). Opened
 * with the current or recovery key → the rekey never happened (or was rolled
 * back), so the pending slot is dropped.
 */
export function settleUnlockedKey(): void {
  clearSpareUnlockKeys()
  if (!hasPendingKeySwitch()) {
    const upgrade = preparedUpgrade
    preparedUpgrade = null
    if (getStore().get('creating_workspace') === true) {
      replaceSecureStore(v => { delete v.creating_workspace })
    }
    // These improvements are optional. A full disk needn't prevent reading the data.
    try {
      if (upgrade) {
        saveSignIn(upgrade, 'slots')
        logger.info('auth', 'Upgraded stored password credentials to normalized scrypt format')
      } else refreshCredentialSnapshot()
    } catch (err) { logNonFatal('auth', 'refresh credentials after unlock', err) }
    return
  }
  if (liveKeySlot === 'pending') {
    promotePendingSlot()
    logger.warn('auth', 'Finished a re-encrypt that was cut short: the new password is now the one in use')
  } else {
    abandonKeySwitch()
    logger.warn('auth', 'Dropped a re-encrypt that was cut short before the data changed')
  }
}

/**
 * Step 1 of a re-encrypt: save `newKey` wrapped by `newPassword` in the pending
 * slot, next to the current one, in one write. All the slow and fallible work
 * (bcrypt, PBKDF2, the OS vault) happens before that write. The caller checks
 * the password policy (revoking with re-encrypt keeps the current password).
 */
export async function beginKeySwitch(newKey: Buffer, newPassword: string, newHint: string): Promise<void> {
  const session = getDbKey()
  if (newKey.length !== 32) throw new Error('Invalid database key format')
  const normalized = normalizePassword(newPassword)
  const passwordHash = await bcrypt.hash(normalized, 12)
  const saltPassword = crypto.randomBytes(32)
  const wrapped = await wrapWithPassphrase(newKey.toString('hex'), normalized, saltPassword)
  requireSameSession(session)
  const pending = {
    pending_password_hash: secureValue(passwordHash),
    pending_password_hint: secureValue(newHint),
    pending_salt_password: saltPassword.toString('hex'),
    pending_wrapped_db_key_password: secureValue(wrapped),
  }
  saveSignIn(pending, 'slots')
}

function promotePendingSlot(): void {
  replaceSecureStore(v => {
    v.password_hash = v.pending_password_hash
    v.password_hint = v.pending_password_hint
    v.salt_password = v.pending_salt_password
    v.wrapped_db_key_password = v.pending_wrapped_db_key_password
    for (const k of PENDING_FIELDS) delete v[k]
    // The recovery slot wraps the old key, which no longer opens anything
    for (const k of RECOVERY_FIELDS) delete v[k]
  })
  liveKeySlot = 'current'
}

/** Step 3: the database now has `newKey`; pending becomes current in one write. */
export function finishKeySwitch(newKey: Buffer): void {
  if (!hasPendingKeySwitch()) throw new Error('No re-encrypt in progress')
  promotePendingSlot()
  setLiveKey(Buffer.from(newKey))
  logger.info('auth', 'Database re-encrypted with a new key')
}

/** The database still has the current key: drop the pending slot (one write). */
export function abandonKeySwitch(): void {
  if (!hasPendingKeySwitch()) return
  replaceSecureStore(v => { for (const k of PENDING_FIELDS) delete v[k] })
}

/** Re-wrap the database key under a user-typed password. Recovery key unaffected. */
async function rewrapPassword(newPassword: string, newHint: string): Promise<void> {
  const key = getDbKey()
  const values = await preparePasswordRewrap(newPassword, newHint, key, () => requireSameSession(key))
  requireSameSession(key)
  saveSignIn(values, 'slots')
}

async function preparePasswordRewrap(newPassword: string, newHint: string, key: Buffer, check: () => void): Promise<Partial<SecureStore>> {
  const normalized = normalizePassword(newPassword)
  const passwordHash = await bcrypt.hash(normalized, 12)
  const saltPassword = crypto.randomBytes(32)
  check()
  const wrappedDbKey = await wrapWithPassphrase(key.toString('hex'), normalized, saltPassword)
  check()

  return {
    password_hash: secureValue(passwordHash),
    password_hint: secureValue(newHint),
    salt_password: saltPassword.toString('hex'),
    wrapped_db_key_password: secureValue(wrappedDbKey),
  }
}

/**
 * Generate a recovery key, wrap the DB key with it, and store.
 * Returns the recovery key string for display (never stored).
 */
export async function generateRecoveryKey(currentPassword?: string): Promise<string> {
  const session = getDbKey()
  await confirmCurrentPassword(currentPassword)

  const recoveryKey = generateRecoveryKeyString()
  const recoveryHash = await bcrypt.hash(recoveryKey, 12)

  const saltRecovery = crypto.randomBytes(32)
  requireSameSession(session)
  const wrappedDbKey = await wrapWithPassphrase(session.toString('hex'), recoveryKey, saltRecovery)
  requireSameSession(session)

  // If the write fails the old key must still work. A second write to
  // clear the used flag could fail after replacing the key but before display.
  replaceSecureStore(values => {
    values.recovery_key_hash = secureValue(recoveryHash)
    values.salt_recovery = saltRecovery.toString('hex')
    values.wrapped_db_key_recovery = secureValue(wrappedDbKey)
    delete values.recovery_used_at
  })

  logger.info('auth', 'Recovery key generated')
  return recoveryKey
}

/**
 * Unlock via recovery key. On success, prompts user for new password (caller's responsibility).
 * Returns the raw DB key.
 */
export async function verifyAndUnlockRecovery(recoveryKey: string): Promise<void> {
  const check = signInGuard()
  const lockoutMsg = checkAndApplyLockout()
  if (lockoutMsg) {
    logger.warn('auth', 'Account locked during recovery attempt', { failedAttempts: _getFailedAttempts() })
    throw new Error(lockoutMsg)
  }

  const hash = secureGet('recovery_key_hash')
  if (!hash) throw new Error('No recovery key configured')

  const valid = await bcrypt.compare(recoveryKey, hash)
  if (!valid) {
    recordFailedAttempt()
    logger.warn('auth', 'Recovery unlock failed: invalid recovery key', { failedAttempts: _getFailedAttempts() })
    throw new Error('Incorrect recovery key')
  }
  resetFailedAttempts()

  const saltHex = getStore().get('salt_recovery') as string
  if (!saltHex || !/^[0-9a-f]{64}$/.test(saltHex)) {
    logger.error('auth', 'Recovery salt missing or corrupted')
    throw new Error('Stored recovery salt is missing or corrupted. Contact support.')
  }
  const salt = Buffer.from(saltHex, 'hex')
  const wrapped = secureGet('wrapped_db_key_recovery')
  const rawDbKey = await unwrapWithPassphrase(wrapped, recoveryKey, salt)

  check()
  clearSpareUnlockKeys()
  setLiveKey(Buffer.from(rawDbKey, 'hex'))
  liveKeySlot = 'recovery'
  credentialGrace = 'recovery'
  // Not a secret, and it doesn't change how the key unlocks: Settings uses it to suggest a new key
  try {
    saveSignIn({ recovery_used_at: new Date().toISOString() }, 'metadata')
  } catch (err) { logNonFatal('auth', 'could not note that the recovery key was used', err) }
  logger.info('auth', 'Recovery unlock successful')
}

/**
 * Change password: unwrap with old, re-wrap with new. Recovery key unaffected.
 */
export async function changePassword(oldPassword: string, newPassword: string, newHint: string): Promise<void> {
  if (!liveDbKey) throw new Error('Database is locked')
  assertNewPasswordOk(newPassword, newHint, oldPassword)

  await reauthenticate(oldPassword)

  await rewrapPassword(newPassword, newHint)
  logger.info('auth', 'Password changed')
}

/**
 * Reset password after recovery unlock — re-wraps liveDbKey with new password
 * WITHOUT verifying the old password. Only safe because liveDbKey is already in
 * memory from verifyAndUnlockRecovery().
 */
export async function resetPasswordAfterRecovery(newPassword: string, newHint: string): Promise<void> {
  assertNewPasswordOk(newPassword, newHint)
  if (!liveDbKey) throw new Error('Database is locked — recovery unlock must happen first')
  // Without this, any unlocked session could replace the password without knowing it
  if (credentialGrace !== 'recovery') throw new Error('Password reset is only available after unlocking with your recovery key')

  await rewrapPassword(newPassword, newHint)
  // The person knows a password again, so later changes ask for it
  credentialGrace = null
  logger.info('auth', 'Password reset via recovery key')
}

/**
 * Revoke the recovery key — password-only access from here on.
 */
export async function revokeRecoveryKey(currentPassword?: string): Promise<void> {
  const session = getDbKey()
  await confirmCurrentPassword(currentPassword)
  requireSameSession(session)
  replaceSecureStore(v => { for (const k of RECOVERY_FIELDS) delete v[k] })
}

/**
 * Lock the app — wipe the in-memory DB key.
 */
export function lockApp(): void {
  cancelPendingSignIn()
  setLiveKey(null)
  clearSpareUnlockKeys()
  liveKeySlot = null
  credentialGrace = null
  try { clipboard.clear() } catch (err) { logNonFatal('auth', 'clear clipboard on lock', err) }
  logger.info('auth', 'App locked')
}

export function getStoredDbPath(): string {
  return getStore().get('db_path', '')
}

export function setStoredDbPath(dbPath: string): void {
  if (getStoredDbPath() !== dbPath) saveSignIn({ db_path: dbPath }, 'metadata')
}

// ── Portable key envelope (backups) ──────────────────────────────────────────
//
// Backups are encrypted with the DB key, so a backup alone is useless on a new
// computer. Each .pulse-backup therefore carries the DB key wrapped by the
// password and (if set) the recovery key — WITHOUT the OS keystore layer, which
// is tied to one machine/account. A stolen backup still requires the password
// or recovery key (scrypt + AES-256-GCM, or PBKDF2-600k for a slot written before
// 4.0 and not yet re-wrapped: the password slot is re-wrapped at the next password
// unlock, the recovery slot when a new recovery key is made), like any
// password-protected archive.

export interface KeyEnvelope {
  v: 1
  salt_password: string
  wrapped_db_key_password: string
  salt_recovery?: string
  wrapped_db_key_recovery?: string
  recovery_key_hash?: string
}

/** Current credentials as a portable envelope, or null if unavailable (locked-out keystore, no setup). */
export function getKeyEnvelope(): KeyEnvelope | null {
  try {
    const s = getStore()
    const saltPassword = s.get('salt_password', '') as string
    const wrappedPassword = secureGet('wrapped_db_key_password')
    if (!saltPassword || !wrappedPassword) return null
    const env: KeyEnvelope = { v: 1, salt_password: saltPassword, wrapped_db_key_password: wrappedPassword }
    // A damaged recovery slot must block a new portable backup. Omitting it
    // silently would replace the last copy that the printed key could open.
    if (RECOVERY_FIELDS.some(k => k !== 'recovery_used_at' && s.has(k))) {
      if (!hasRecoveryKey()) return null
      env.salt_recovery = s.get('salt_recovery', '') as string
      env.wrapped_db_key_recovery = secureGet('wrapped_db_key_recovery')
      env.recovery_key_hash = secureGet('recovery_key_hash')
    }
    return env
  } catch (err) {
    logNonFatal('auth', 'build key envelope', err)
    return null
  }
}

export function isValidKeyEnvelope(x: unknown): x is KeyEnvelope {
  if (!x || typeof x !== 'object') return false
  const e = x as Record<string, unknown>
  if (e.v !== 1 || typeof e.salt_password !== 'string' || !HEX64.test(e.salt_password)) return false
  if (typeof e.wrapped_db_key_password !== 'string' || e.wrapped_db_key_password.length > 512) return false
  if (e.salt_recovery !== undefined && (typeof e.salt_recovery !== 'string' || !HEX64.test(e.salt_recovery))) return false
  if (e.wrapped_db_key_recovery !== undefined && (typeof e.wrapped_db_key_recovery !== 'string' || e.wrapped_db_key_recovery.length > 512)) return false
  if (e.recovery_key_hash !== undefined && typeof e.recovery_key_hash !== 'string') return false
  return true
}

/**
 * Unwrap a backup's DB key with the user's old password or recovery key.
 * Tries each form of the password, then the recovery key. Throws 'Incorrect
 * password or recovery key' if nothing matches (GCM auth tag verifies).
 * `opened` is told which one it was, so a restore can note a used recovery key.
 */
export async function unwrapKeyEnvelope(env: KeyEnvelope, secret: string, opened?: (slot: 'password' | 'recovery') => void): Promise<Buffer> {
  const attempts: Array<{ salt: string; wrapped: string; value: string; slot: 'password' | 'recovery' }> = []
  for (const c of passwordCandidates(secret)) {
    attempts.push({ salt: env.salt_password, wrapped: env.wrapped_db_key_password, value: c.value, slot: 'password' })
  }
  if (env.salt_recovery && env.wrapped_db_key_recovery) {
    // Recovery keys are typed with or without dashes/lowercase
    const clean = secret.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    const formatted = clean.replace(/(.{4})(?=.)/g, '$1-')
    attempts.push({ salt: env.salt_recovery, wrapped: env.wrapped_db_key_recovery, value: formatted, slot: 'recovery' })
  }
  for (const a of attempts) {
    try {
      const hex = await unwrapWithPassphrase(a.wrapped, a.value, Buffer.from(a.salt, 'hex'))
      if (HEX64.test(hex)) { opened?.(a.slot); return Buffer.from(hex, 'hex') }
    } catch { /* wrong secret for this slot — try the next */ }
  }
  throw new Error('Incorrect password or recovery key')
}

/**
 * Adopt a DB key recovered from a backup as this install's key: wrap it with a
 * new password and carry over the old recovery key (so the printed key keeps
 * working). Any existing, unreadable credential file is quarantined, not deleted.
 * `beforeCommit` runs after the slow work, just before anything is written, and
 * may throw to stop (a lock went ahead of a restore meanwhile). `recoveryUsed`:
 * the backup was opened with the recovery key, which is then noted as used, as
 * at the lock screen, so Settings suggests a new one.
 */
export async function adoptRestoredDbKey(dbKey: Buffer, env: KeyEnvelope, newPassword: string, hint: string, dbPath: string,
  opts: { beforeCommit?: () => void; recoveryUsed?: boolean } = {}): Promise<void> {
  assertNewPasswordOk(newPassword, hint)
  const recovery = env.salt_recovery && env.wrapped_db_key_recovery && env.recovery_key_hash
    ? { salt: env.salt_recovery, wrapped: env.wrapped_db_key_recovery, hash: env.recovery_key_hash }
    : undefined
  // Everything that can fail runs before the working credentials are touched: the
  // restore puts the old database back on failure, and its password must still open it (A24-02)
  const values = await preparePasswordCredentials(dbKey, newPassword, hint, dbPath, recovery)
  // Not a secret; written with the rest, so it is never left behind for a recovery key it doesn't belong to
  if (recovery && opts.recoveryUsed) values.recovery_used_at = new Date().toISOString()
  opts.beforeCommit?.()
  const storePath = getSecureStorePath()
  getStore() // Preserve any damaged primary before replacing the whole sign-in.
  if (existsSync(storePath)) {
    // Leave the old sign-in in place until the atomic replacement succeeds.
    // A failed write must still unlock the database the restore puts back.
    copyFileSync(storePath, join(getDataDir(), `${SECURE_STORE_NAME}.corrupt-${Date.now()}-${crypto.randomUUID()}.json`), constants.COPYFILE_EXCL)
  }
  commitPasswordCredentials(dbKey, values, true)
  logger.info('auth', 'Credentials rebuilt from backup key envelope', { recoveryCarried: !!recovery })
}

// ── Key derivation & wrapping helpers ─────────────────────────────────────────
//
// New credentials & backups (v4.0+) use memory-hard scrypt (`s1:` prefix,
// N=65536, r=8, p=1 => 64 MiB working memory) to make GPU/ASIC offline
// guessing of human passwords costlier. Legacy v1–v3 credentials & backups
// (bare `iv:authTag:ciphertext` without prefix) unwrap via PBKDF2-HMAC-SHA256
// (600,000 iterations) so every existing vault, recovery key, and .pulse-backup
// continues opening seamlessly.

const SCRYPT_WRAPPED_PREFIX = 's1:'
const SCRYPT_PARAMS: crypto.ScryptOptions = {
  N: 65_536,
  r: 8,
  p: 1,
  maxmem: 128 * 1024 * 1024,
}

export function isScryptWrapped(wrapped: string): boolean {
  return typeof wrapped === 'string' && wrapped.startsWith(SCRYPT_WRAPPED_PREFIX)
}

function deriveScryptWrappingKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase, salt, 32, SCRYPT_PARAMS, (err, key) => {
      if (err) reject(err)
      else resolve(key)
    })
  })
}

function deriveLegacyPbkdf2Key(passphrase: string, salt: Buffer): Promise<Buffer> {
  // Legacy v1–v3 KDF: PBKDF2 with SHA-256, 600,000 iterations per NIST SP 800-132
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(passphrase, salt, 600_000, 32, 'sha256', (err, key) => {
      if (err) reject(err)
      else resolve(key)
    })
  })
}

async function wrapWithPassphrase(rawKey: string, passphrase: string, salt: Buffer): Promise<string> {
  const wrapKey = await deriveScryptWrappingKey(passphrase, salt)
  return `${SCRYPT_WRAPPED_PREFIX}${wrapKey256Payload(rawKey, wrapKey)}`
}

async function unwrapWithPassphrase(wrapped: string, passphrase: string, salt: Buffer): Promise<string> {
  // Read as a legacy slot it would fail like a wrong password
  if (isNewerWrapFormat(wrapped)) throw new Error(NEWER_SIGN_IN)
  if (isScryptWrapped(wrapped)) {
    const wrapKey = await deriveScryptWrappingKey(passphrase, salt)
    return unwrapKey256Payload(wrapped.slice(SCRYPT_WRAPPED_PREFIX.length), wrapKey)
  }
  const wrapKey = await deriveLegacyPbkdf2Key(passphrase, salt)
  return unwrapKey256Payload(wrapped, wrapKey)
}

function wrapKey256Payload(rawKey: string, wrapKey: Buffer): string {
  // AES-256-GCM encrypt: outputs iv:authTag:ciphertext as hex
  try {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, iv)
    const encrypted = Buffer.concat([cipher.update(rawKey, 'utf8'), cipher.final()])
    const authTag = cipher.getAuthTag()
    return [iv.toString('hex'), authTag.toString('hex'), encrypted.toString('hex')].join(':')
  } finally {
    // Zero the wrapping key from memory after use
    crypto.randomFillSync(wrapKey)
  }
}

function unwrapKey256Payload(payload: string, wrapKey: Buffer): string {
  try {
    const parts = payload.split(':')
    if (parts.length !== 3) throw new Error('Invalid wrapped key format')
    const ivHex = parts[0] ?? ''
    const authTagHex = parts[1] ?? ''
    const encryptedHex = parts[2] ?? ''
    const iv = Buffer.from(ivHex, 'hex')
    const authTag = Buffer.from(authTagHex, 'hex')
    const encrypted = Buffer.from(encryptedHex, 'hex')
    const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, iv)
    decipher.setAuthTag(authTag)
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()])
    return decrypted.toString('utf8')
  } finally {
    // Zero the wrapping key from memory after use
    crypto.randomFillSync(wrapKey)
  }
}

function generateRecoveryKeyString(): string {
  // 28 chars, grouped XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX (~134 bits entropy)
  // Unambiguous charset: no 0/O, 1/l/I
  const charset = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // length=31
  const limit = 31 * Math.floor(256 / 31) // = 248; reject bytes >= limit to eliminate modulo bias
  let key = ''
  let i = 0
  while (i < 28) {
    const byte = crypto.randomBytes(1)[0]!
    if (byte >= limit) continue
    if (i > 0 && i % 4 === 0) key += '-'
    key += charset[byte % 31]!
    i++
  }
  return key
}
