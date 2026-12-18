// @vitest-environment jsdom
/** Restore from a backup: says what's missing on submit, and shows the synced-folder advice (polish R5). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

const invoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
/** Pulse 4.0 ships with direct Google Drive off; the Drive tests switch it on, the 4.0 tests leave it off */
const drive = vi.hoisted(() => ({ on: true }))
vi.mock('../../../../src/shared/directDriveBackup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/shared/directDriveBackup')>()
  return { ...actual, get DIRECT_DRIVE_BACKUP() { return drive.on } }
})

import { RestoreFromBackupForm } from '../../../../src/renderer/components/shared/RestoreFromBackupForm'
import { useSettingsStore } from '../../../../src/renderer/stores/settingsStore'
import toast from 'react-hot-toast'

const PASSWORD = 'A-Strong-New-Pass-42'

beforeEach(() => {
  vi.clearAllMocks()
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'app:show-file-dialog') return { ok: true, data: { canceled: false, filePaths: ['/home/me/Documents/old.pulse-backup'] } }
    if (channel === 'auth:restore-from-backup') return { ok: true, data: { cloudWarning: 'OneDrive' } }
    if (channel === 'app:get-info') return { ok: true, data: { platform: 'win32' } }
    return { ok: false, error: 'not in this test' }
  })
})

describe('RestoreFromBackupForm', () => {
  it('returns to the lock screen with the new password after a committed restore fails to open', async () => {
    const lock = vi.spyOn(useSettingsStore.getState(), 'lock').mockResolvedValue()
    const onRestored = vi.fn()
    const onCancel = vi.fn()
    invoke.mockImplementation(async (channel: string) => channel === 'auth:restore-from-backup'
      ? { ok: false, error: 'DB_OPEN_FAILED:migration' }
      : { ok: true, data: { platform: 'linux' } })
    try {
      render(<RestoreFromBackupForm initialBackupPath="/backups/data.pulse-backup" onCancel={onCancel} onRestored={onRestored} />)
      fireEvent.change(screen.getByLabelText(/Password or recovery key for this backup/), { target: { value: 'old password' } })
      fireEvent.change(document.getElementById('restore-new-password')!, { target: { value: PASSWORD } })
      fireEvent.change(document.getElementById('restore-confirm')!, { target: { value: PASSWORD } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore backup' })) })
      expect(lock).toHaveBeenCalledWith('forced')
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/new password.*update didn't finish/), expect.objectContaining({ toasterId: 'locked' }))
      expect(onCancel).not.toHaveBeenCalled()
      expect(onRestored).not.toHaveBeenCalled()
      expect((document.getElementById('restore-secret') as HTMLInputElement).value).toBe('')
      expect((document.getElementById('restore-new-password') as HTMLInputElement).value).toBe('')
    } finally {
      lock.mockRestore()
    }
  })

  it('the Restore button says what is missing instead of sitting greyed out', async () => {
    render(<RestoreFromBackupForm onCancel={vi.fn()} onRestored={vi.fn()} />)
    const restore = screen.getByRole('button', { name: 'Restore backup' }) as HTMLButtonElement
    expect(restore.disabled).toBe(false)
    await act(async () => { fireEvent.click(restore) })
    expect(screen.getByRole('alert').textContent).toMatch(/Choose the backup file first/)
  })

  it('reads autofill and finishes signing in before showing synced-folder advice', async () => {
    const onRestored = vi.fn()
    render(<RestoreFromBackupForm onCancel={vi.fn()} onRestored={onRestored} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Choose a .pulse-backup file/ })) })
    expect(invoke).toHaveBeenCalledWith('app:show-file-dialog', expect.objectContaining({
      filters: [{ name: 'Pulse backup', extensions: ['pulse-backup'] }, { name: 'All files', extensions: ['*'] }],
    }))
    // Filled without change events, as a password manager can
    ;(document.getElementById('restore-secret') as HTMLInputElement).value = 'old password'
    ;(document.getElementById('restore-new-password') as HTMLInputElement).value = PASSWORD
    ;(document.getElementById('restore-confirm') as HTMLInputElement).value = PASSWORD
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore backup' })) })
    expect(invoke).toHaveBeenCalledWith('auth:restore-from-backup', '/home/me/Documents/old.pulse-backup', 'old password', PASSWORD, '')
    expect(onRestored).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/inside OneDrive/), expect.objectContaining({ duration: 20000 }))
    expect(onRestored).toHaveBeenCalledBefore(vi.mocked(toast))
  })

  it('explains a committed Settings restore on the lock screen even after the form unmounts', async () => {
    const reply = Promise.withResolvers<{ ok: false; error: string }>()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'app:show-file-dialog') return { ok: true, data: { canceled: false, filePaths: ['/home/me/Documents/old.pulse-backup'] } }
      if (channel === 'backup:restore-other') return reply.promise
      if (channel === 'app:get-info') return { ok: true, data: { platform: 'linux' } }
      return { ok: false, error: 'not in this test' }
    })
    const { unmount } = render(<RestoreFromBackupForm mode="replace" onCancel={vi.fn()} onRestored={vi.fn()} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Choose a .pulse-backup file/ })) })
    ;(document.getElementById('restore-secret') as HTMLInputElement).value = 'old password'
    ;(document.getElementById('restore-new-password') as HTMLInputElement).value = PASSWORD
    ;(document.getElementById('restore-confirm') as HTMLInputElement).value = PASSWORD
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore backup' })) })
    expect(invoke).toHaveBeenCalledWith('backup:restore-other', '/home/me/Documents/old.pulse-backup', 'old password', PASSWORD, '')
    // Main sends AUTH_FORCE_LOCK before answering the restore request.
    unmount()
    await act(async () => { reply.resolve({ ok: false, error: 'DB_OPEN_FAILED:migration' }) })
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/new password.*update didn't finish/), expect.objectContaining({ toasterId: 'locked' }))
    expect(vi.mocked(toast.error).mock.calls[0][0]).not.toContain('DB_OPEN_FAILED')
  })
  it('removes a backup downloaded from Google Drive when the form closes, and nothing otherwise', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:download-restore') return { ok: true, data: { filePath: '/data/tmp-cloud-backup/restore-1-aa.pulse-backup' } }
      if (channel === 'cloud-backup:discard-download') return { ok: true, data: 1 }
      if (channel === 'app:get-info') return { ok: true, data: { platform: 'linux' } }
      return { ok: false, error: 'not in this test' }
    })
    const plain = render(<RestoreFromBackupForm onCancel={vi.fn()} onRestored={vi.fn()} />)
    plain.unmount()
    expect(invoke).not.toHaveBeenCalledWith('cloud-backup:discard-download')

    const { unmount } = render(<RestoreFromBackupForm onCancel={vi.fn()} onRestored={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Download from Google Drive…' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Download from Google Drive' })) })
    expect(screen.getByText('restore-1-aa.pulse-backup')).toBeTruthy()
    unmount()
    expect(invoke).toHaveBeenCalledWith('cloud-backup:discard-download')
  })

  it('Pulse 4.0: no Google Drive download, only how to pick the copy a synced folder holds', async () => {
    drive.on = false
    try {
      const { unmount } = render(<RestoreFromBackupForm onCancel={vi.fn()} onRestored={vi.fn()} />)
      expect(screen.queryByRole('button', { name: /Google Drive/ })).toBeNull()
      expect(document.body.textContent).not.toMatch(/OAuth|app key/)
      expect(screen.getByTestId('restore-synced-folder-hint').textContent).toMatch(/Google Drive, OneDrive or Dropbox keeps in sync.*choose the newest \.pulse-backup file/)
      unmount()
      expect(invoke).not.toHaveBeenCalledWith('cloud-backup:discard-download')
    } finally {
      drive.on = true
    }
  })
})
