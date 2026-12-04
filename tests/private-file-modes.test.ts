/**
 * Q-001 / F-015: electron-store's conf writes its files 0o666 by default, so
 * the credential file (password hash, salts, wrapped keys) became readable and
 * writable by every local account after the first write. Real auth.ts, prefs,
 * backup and database stores over the real electron-store; only Electron is faked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs'), os = require('os'), path = require('path')
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-file-modes-'))
  // An older version left the data folder open to other accounts
  fs.chmodSync(d, 0o755)
  process.env.PULSE_DATA_DIR = d
  return d as string
})

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => dir, getVersion: () => '0.0.0-test' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  dialog: { showMessageBoxSync: () => 0 },
  clipboard: { clear: () => {} },
}))

vi.mock('../src/main/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// Opened copies: only the stored file's kind and bytes are needed (nothing else here imports attachments)
vi.mock('../src/main/attachments', () => ({
  getAttachment: () => ({ id: 1, mime_type: 'application/pdf', deleted_at: null }),
  attachmentBytes: () => Buffer.from('%PDF-1.7 opened copy'),
  AttachmentError: class extends Error {},
  cleanFileName: (s: string) => s,
  keepExtension: (s: string) => s,
  isKeptExtension: () => true,
}))

const posix = process.platform !== 'win32'
const mode = (p: string): number => statSync(p).mode & 0o777

afterAll(() => {
  delete process.env.PULSE_DATA_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe.runIf(posix)('Files Pulse keeps outside the database are owner-only', () => {
  beforeAll(() => {
    // An older version's prefs file, left world-writable
    writeFileSync(join(dir, 'pulse-prefs.json'), JSON.stringify({ trayMode: false }))
    chmodSync(join(dir, 'pulse-prefs.json'), 0o666)
  })

  it('the credential file stays 0600 through setup, unlock and a password change, and the data folder is 0700', async () => {
    const auth = await import('../src/main/auth')
    const secure = join(dir, 'pulse-secure.json')
    // The credential store opens on first use (the launch's "is a password set?"): the folder is
    // owner-only from then, before any credential is written to it
    expect(auth.isPasswordSetup()).toBe(false)
    expect(mode(dir)).toBe(0o700)
    expect(existsSync(secure) && JSON.stringify(JSON.parse(readFileSync(secure, 'utf8'))).includes('password_hash')).toBe(false)
    await auth.setupPassword('first-password-123', '', join(dir, 'pulse.db'))
    expect(mode(dir)).toBe(0o700)
    expect(mode(secure)).toBe(0o600)
    auth.lockApp()
    await expect(auth.verifyAndUnlock('wrong-password-123')).rejects.toThrow()
    expect(mode(secure)).toBe(0o600)
    await auth.verifyAndUnlock('first-password-123')
    expect(mode(secure)).toBe(0o600)
    await auth.changePassword('first-password-123', 'second-password-456', '')
    expect(mode(secure)).toBe(0o600)
    auth.lockApp()
  })

  it('prefs, backup settings, backup status and migration status are written 0600', async () => {
    const { prefs } = await import('../src/main/prefs')
    // Tightened on open, before anything changes
    prefs()
    expect(mode(join(dir, 'pulse-prefs.json'))).toBe(0o600)
    prefs().set('trayMode', true)
    expect(mode(join(dir, 'pulse-prefs.json'))).toBe(0o600)

    const backup = await import('../src/main/backup')
    backup.setScheduledConfig({ ...backup.getScheduledConfig() })
    backup.recordAutoBackupSuccess()
    expect(mode(join(dir, 'pulse-backup-config.json'))).toBe(0o600)
    expect(mode(join(dir, 'pulse-backup-status.json'))).toBe(0o600)

    const database = await import('../src/main/database')
    database.clearMigrationFailureFlag()
    expect(mode(join(dir, 'pulse-migration-status.json'))).toBe(0o600)
  })

  it('copies of files opened for viewing go to an owner-only folder (0700) as owner-only files (0600)', async () => {
    const files = await import('../src/main/attachment-files')
    const folder = files.openedFilesDir()
    // An earlier run left the folder open to other accounts
    mkdirSync(folder, { recursive: true })
    chmodSync(folder, 0o755)
    const copy = files.writeOpenedCopy(1)
    expect(copy.startsWith(folder)).toBe(true)
    expect(mode(folder)).toBe(0o700)
    expect(mode(copy)).toBe(0o600)
    files.wipeOpenedFiles()
    expect(existsSync(copy)).toBe(false)
  })

  it('the helpers tighten a folder and file an older version left open', async () => {
    const { ensurePrivateDir, makeFilePrivate } = await import('../src/main/private-files')
    const other = mkdtempSync(join(tmpdir(), 'pulse-file-modes-other-'))
    try {
      chmodSync(other, 0o777)
      ensurePrivateDir(other)
      expect(mode(other)).toBe(0o700)
      const f = join(other, 'x.json')
      writeFileSync(f, '{}')
      chmodSync(f, 0o666)
      makeFilePrivate(f)
      expect(mode(f)).toBe(0o600)
      makeFilePrivate(join(other, 'missing.json'))
      expect(existsSync(join(other, 'missing.json'))).toBe(false)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })
})

describe('Windows: the data folder is granted to the signed-in person by SID', () => {
  it('reads the SID from whoami and grants it with icacls\'s *SID form, never a bare user name', async () => {
    const { parseWhoamiSid, privateDirAclArgs } = await import('../src/main/private-files')
    const sid = parseWhoamiSid('"agency\\sam","S-1-5-21-1004336348-1177238915-682003330-512"\r\n')
    expect(sid).toBe('S-1-5-21-1004336348-1177238915-682003330-512')
    // Entra ID accounts have S-1-12-1-… SIDs
    expect(parseWhoamiSid('"azuread\\sam","S-1-12-1-111-222-333-444"')).toBe('S-1-12-1-111-222-333-444')
    expect(parseWhoamiSid('ERROR: Access is denied.')).toBeNull()
    const args = privateDirAclArgs('C:\\Users\\sam\\AppData\\Roaming\\Pulse', sid)!
    expect(args.slice(-3)).toEqual(['*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-21-1004336348-1177238915-682003330-512:(OI)(CI)F'])
    expect(args.slice(1, 3)).toEqual(['/inheritance:r', '/grant:r'])
  })

  it('leaves the folder\'s inheritance alone when the SID can\'t be read', async () => {
    const { privateDirAclArgs } = await import('../src/main/private-files')
    expect(privateDirAclArgs('C:\\Pulse', null)).toBeNull()
  })
})
