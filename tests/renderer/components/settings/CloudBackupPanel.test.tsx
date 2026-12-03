/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), toastMock) }))

import { CloudBackupPanel } from '../../../../src/renderer/components/settings/CloudBackupPanel'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'
import type { CloudBackupStatus } from '../../../../src/shared/cloudBackup'

const off: CloudBackupStatus = {
  provider: 'none', accountLabel: null, googleClientConfigured: false, appKeySaved: false, autoDaily: true,
  lastUploadISO: null, lastUploadBytes: null, lastError: null,
}
const on: CloudBackupStatus = {
  ...off, provider: 'google_drive', accountLabel: 'Google Drive (Pulse Encrypted Backups)', googleClientConfigured: true, appKeySaved: true,
  lastUploadISO: '2026-12-01T09:00:00Z', lastUploadBytes: 4_000_000,
}
let current: CloudBackupStatus = on
let revoked = true

beforeEach(() => {
  setWords({
    record: { one: 'unit', many: 'units', article: 'a' },
    list: { one: 'site', many: 'sites', article: 'a' },
    activity: { one: 'visit', many: 'visits', article: 'a' },
  })
  current = on
  revoked = true
  toastMock.error.mockReset()
  toastMock.success.mockReset()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string, input?: { forgetAppKey?: boolean }) => {
    if (channel === IPC.CLOUD_BACKUP_STATUS) return Promise.resolve({ ok: true, data: current })
    if (channel === IPC.CLOUD_BACKUP_DETECT_FOLDERS) return Promise.resolve({ ok: true, data: [] })
    if (channel === IPC.CLOUD_BACKUP_TEST) return Promise.resolve({ ok: true, data: { ok: true, atISO: '2026-12-01T10:00:00Z', backupPath: 'Google Drive', madeAt: '2026-12-01T09:00:00Z', contents: { lists: 2, records: 41, notes: 1, files: 1 }, error: null } })
    if (channel === IPC.CLOUD_BACKUP_DISCONNECT) {
      current = { ...off, appKeySaved: !input?.forgetAppKey }
      return Promise.resolve({ ok: true, data: { status: current, accessRevoked: revoked } })
    }
    return Promise.resolve({ ok: true, data: null })
  })
})

describe('Cloud backup (Settings)', () => {
  it('names what a tested backup holds with the workspace words', async () => {
    render(<CloudBackupPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Test cloud backup' }))
    fireEvent.change(screen.getByLabelText(/Enter your Pulse password or recovery key/), { target: { value: 'A long pass phrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test it' }))
    const result = await screen.findByTestId('cloud-backup-test-result')
    expect(result.textContent).toContain('2 sites, 41 units, 1 visit, 1 file')
    expect(result.textContent).not.toMatch(/\b(lists|records|notes)\b/)
    expect(screen.getByText(/without your Pulse password or recovery key/).textContent).toContain('your units')
  })

  it('says before and after turning off that the copies in Google Drive stay there', async () => {
    render(<CloudBackupPanel />)
    expect(await screen.findByText(/Turning it off signs Pulse out of Google Drive\. The copies already in your Google Drive stay there/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled())
    expect(toastMock.success.mock.calls[0]![0]).toMatch(/can no longer reach your Google Drive\. The copies already in your Google Drive stay there/)
  })

  it('offline, it says how to cancel Pulse\'s access in the Google Account', async () => {
    revoked = false
    render(<CloudBackupPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled())
    expect(toastMock.success.mock.calls[0]![0]).toMatch(/couldn't reach Google .* under Security in your Google Account/)
  })

  it('says the app key is still kept after turning off, and forgets it on request', async () => {
    current = { ...off, appKeySaved: true, googleClientConfigured: true }
    render(<CloudBackupPanel />)
    expect((await screen.findByTestId('cloud-backup-key-kept')).textContent).toMatch(/still keeps the Google app key/)
    fireEvent.click(screen.getByRole('button', { name: 'Forget the app key' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.CLOUD_BACKUP_DISCONNECT, { forgetAppKey: true }))
    await waitFor(() => expect(screen.queryByTestId('cloud-backup-key-kept')).toBeNull())
  })
})
