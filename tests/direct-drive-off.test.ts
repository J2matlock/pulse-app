/**
 * Pulse 4.0 ships without direct Google Drive backup (DIRECT_DRIVE_BACKUP is
 * false): every direct-Drive IPC handler answers with one refusal and never
 * reaches the cloud-backup code, while the synced-folder handlers still work.
 * Uses the real constant, so it checks the build as shipped.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/pulse-test-direct-drive-off' },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
    removeHandler: () => {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBoxSync: () => 0 },
}))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('../src/main/database', () => ({ getDb: () => ({ prepare: () => ({ all: () => [] }) }) }))
vi.mock('../src/main/auth', () => ({ getDbKey: () => Buffer.from('00112233', 'hex') }))
vi.mock('../src/main/backup-second-place', () => ({
  chooseSecondPlace: vi.fn(async () => ({ error: null })),
  secondPlaceStatus: vi.fn(() => ({ reminder: null })),
}))

const cloud = vi.hoisted(() => ({
  connectGoogleDrive: vi.fn(),
  detectLocalSyncFolders: vi.fn(() => [{ service: 'Dropbox', path: '/home/me/Dropbox' }]),
  disconnectCloudBackup: vi.fn(),
  discardCloudRestoreDownloads: vi.fn(),
  downloadCloudBackupForRestore: vi.fn(),
  getCloudBackupStatus: vi.fn(),
  prepareSyncFolder: vi.fn((dir: string) => dir),
  testCloudBackup: vi.fn(),
  uploadCloudBackupNow: vi.fn(),
}))
vi.mock('../src/main/cloud-backup', () => cloud)

import { IPC } from '../src/shared/ipc-channels'
import { DIRECT_DRIVE_BACKUP, DIRECT_DRIVE_OFF_MESSAGE } from '../src/shared/directDriveBackup'
import { registerCloudBackupHandlers } from '../src/main/ipc/ipc-cloud-backup'

const event = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args)

describe('a build without direct Google Drive backup', () => {
  beforeAll(() => registerCloudBackupHandlers())
  beforeEach(() => { for (const fn of Object.values(cloud)) fn.mockClear() })

  it('is how Pulse 4.0 ships', () => {
    expect(DIRECT_DRIVE_BACKUP).toBe(false)
  })

  it('answers every direct-Drive request with one refusal and never reaches Google Drive code', async () => {
    const requests: Array<[string, unknown[]]> = [
      [IPC.CLOUD_BACKUP_STATUS, []],
      [IPC.CLOUD_BACKUP_CONNECT_GOOGLE, [{ clientId: 'someone-elses-app', uploadNow: true }]],
      [IPC.CLOUD_BACKUP_UPLOAD_NOW, []],
      [IPC.CLOUD_BACKUP_TEST, ['right-password']],
      [IPC.CLOUD_BACKUP_DOWNLOAD_RESTORE, [{ provider: 'google_drive', googleClientId: 'someone-elses-app' }]],
      [IPC.CLOUD_BACKUP_DISCARD_DOWNLOAD, []],
      [IPC.CLOUD_BACKUP_DISCONNECT, [{ forgetAppKey: true }]],
    ]
    for (const [channel, args] of requests) {
      expect(await call(channel, ...args), channel).toEqual({ ok: false, error: DIRECT_DRIVE_OFF_MESSAGE })
    }
    for (const name of ['connectGoogleDrive', 'disconnectCloudBackup', 'discardCloudRestoreDownloads', 'downloadCloudBackupForRestore', 'getCloudBackupStatus', 'testCloudBackup', 'uploadCloudBackupNow'] as const) {
      expect(cloud[name], name).not.toHaveBeenCalled()
    }
  })

  it('still finds synced cloud folders and uses one as the second place', async () => {
    expect(await call(IPC.CLOUD_BACKUP_DETECT_FOLDERS)).toEqual({ ok: true, data: [{ service: 'Dropbox', path: '/home/me/Dropbox' }] })
    const res = await call(IPC.CLOUD_BACKUP_USE_SYNC_FOLDER, '/home/me/Dropbox') as { ok: boolean }
    expect(res.ok).toBe(true)
    expect(cloud.prepareSyncFolder).toHaveBeenCalledWith('/home/me/Dropbox')
  })

  it('the refusal says what to do instead, in plain words', () => {
    expect(DIRECT_DRIVE_OFF_MESSAGE).toMatch(/keeps in sync/)
    expect(DIRECT_DRIVE_OFF_MESSAGE).toMatch(/A second place for backups/)
    expect(DIRECT_DRIVE_OFF_MESSAGE).not.toMatch(/OAuth|client ID|API/i)
  })
})
