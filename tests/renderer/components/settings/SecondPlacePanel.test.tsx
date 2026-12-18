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
/** Pulse 4.0 ships with direct Google Drive off; the Drive tests switch it on, the 4.0 tests leave it off */
const drive = vi.hoisted(() => ({ on: true }))
vi.mock('../../../../src/shared/directDriveBackup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/shared/directDriveBackup')>()
  return { ...actual, get DIRECT_DRIVE_BACKUP() { return drive.on } }
})

import { SecondPlacePanel } from '../../../../src/renderer/components/settings/SecondPlacePanel'
import { BackupPlaceLine } from '../../../../src/renderer/components/dashboard/BackupPlaceLine'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'
import type { SecondPlaceStatus } from '../../../../src/shared/backupPlace'

const DIR = "/media/sam/KINGSTON/Sauvegardes d'Élodie"
const base: SecondPlaceStatus = {
  dir: null, reachable: false, keep: 10, lastCopyISO: null, lastCopyPath: null, lastError: null, lastOffsiteISO: null, lastOffsitePath: null,
  remindAfterDays: 7, snoozeUntilISO: null, lastTest: null, lastPrune: null, reminder: 'none',
}
const chosen: SecondPlaceStatus = {
  ...base, dir: DIR, reachable: true, lastCopyISO: '2026-11-27T14:03:00Z', lastCopyPath: `${DIR}/pulse-copy-20261127-140300.pulse-backup`,
  lastOffsiteISO: '2026-11-27T14:03:00Z', lastOffsitePath: `${DIR}/pulse-copy-20261127-140300.pulse-backup`, reminder: null,
}
let current: SecondPlaceStatus = base

beforeEach(() => {
  setWords({})
  current = base
  toastMock.error.mockReset()
  toastMock.success.mockReset()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.BACKUP_PLACE_STATUS) return Promise.resolve({ ok: true, data: current })
    if (channel === IPC.BACKUP_PLACE_CHOOSE) { current = chosen; return Promise.resolve({ ok: true, data: { error: null, status: chosen } }) }
    if (channel === IPC.BACKUP_PLACE_COPY_NOW) return Promise.resolve({ ok: true, data: current })
    if (channel === IPC.BACKUP_PLACE_SNOOZE) { current = { ...current, reminder: null, snoozeUntilISO: '2026-11-30T12:00:00Z' }; return Promise.resolve({ ok: true, data: current }) }
    if (channel === IPC.BACKUP_PLACE_TEST) return Promise.resolve({ ok: true, data: { ok: true, atISO: '2026-11-27T15:00:00Z', backupPath: chosen.lastCopyPath, madeAt: '2026-11-27T14:03:00Z', contents: { lists: 3, records: 212, notes: 1034, files: 18 }, error: null } })
    if (channel === IPC.BACKUP_PLAN_PDF) return Promise.resolve({ ok: true, data: { filePath: '/home/sam/backup-plan-2026-11-27.pdf' } })
    return Promise.resolve({ ok: true, data: null })
  })
})

describe('A second place for backups (Settings)', () => {
  it('explains encryption, which secret to test and who handles syncing, then chooses a folder', async () => {
    render(<SecondPlacePanel mode="settings" />)
    expect(screen.getByRole('heading', { name: 'A second place for backups' })).toBeTruthy()
    expect(screen.getByText(/Mega, Dropbox, Google Drive or OneDrive/)).toBeTruthy()
    expect(screen.getByText(/encrypted backup.*password or recovery key you had when the backup was made/)).toBeTruthy()
    expect(screen.getByText(/your sync service handles the upload/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder…' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.BACKUP_PLACE_CHOOSE))
    expect((await screen.findByTestId('second-place-dir')).textContent).toBe(DIR)
    expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/first copy is there and opens/))
    expect(screen.getByTestId('second-place-last').textContent).toMatch(/Last copy there: .*keeps the newest 10/)
  })

  it('"Test my backup" asks for the password or recovery key, then says what it proved and what is inside', async () => {
    current = chosen
    render(<SecondPlacePanel mode="settings" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Test my backup' }))
    const field = screen.getByLabelText('Your Pulse password or recovery key') as HTMLInputElement
    expect(field.type).toBe('password')
    expect((screen.getByRole('button', { name: 'Test it' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'A long pass phrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test it' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.BACKUP_PLACE_TEST, 'A long pass phrase'))
    const result = await screen.findByTestId('second-place-test')
    expect(result.textContent).toMatch(/A new computer could open your backup from .* with the password or recovery key you typed: Pulse opened it that way, using nothing from this computer\./)
    expect(result.textContent).toMatch(/It holds 3 lists, 212 records, 1034 notes and 18 files\. Nothing was restored or changed\./)
    // What was typed isn't kept on screen
    expect(screen.queryByLabelText('Your Pulse password or recovery key')).toBeNull()
  })

  it('says when files named like its copies were left alone, and never counts them (security sweep M1)', async () => {
    current = { ...chosen, lastPrune: { leftAlone: 3, couldNotRemove: 0 } }
    render(<SecondPlacePanel mode="settings" />)
    expect((await screen.findByTestId('second-place-prune')).textContent)
      .toMatch(/3 files in this folder have names like Pulse's copies, but Pulse didn't make them here .* left them alone and doesn't count them as your backups/)
  })

  it('warns that someone holding a backup can keep guessing the password', () => {
    render(<SecondPlacePanel mode="setup" />)
    expect(screen.getByTestId('second-place-password-caveat').textContent).toMatch(/keep guessing your password.*use a long one.*recovery key on paper, somewhere other than next to the computer/)
  })

  it('shows a folder that can\'t be found and a copy that failed', async () => {
    current = { ...chosen, reachable: false }
    const { unmount } = render(<SecondPlacePanel mode="settings" />)
    expect(await screen.findByText(/can't find this folder right now/)).toBeTruthy()
    unmount()
    current = { ...chosen, lastError: 'The backup drive is full. Free up space or choose a different folder.' }
    render(<SecondPlacePanel mode="settings" />)
    expect(await screen.findByText(/The last copy didn't work: The backup drive is full/)).toBeTruthy()
  })

  it('saves the backup plan page', async () => {
    render(<SecondPlacePanel mode="settings" />)
    fireEvent.click(screen.getByRole('button', { name: 'Print the backup plan' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(expect.stringMatching(/backup-plan-2026-11-27\.pdf/)))
  })

  it('at first run offers only the choice, not the tests and the plan', async () => {
    render(<SecondPlacePanel mode="setup" />)
    expect(screen.getByText(/In Settings > Backup, use "Test my backup"/)).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Choose a folder…' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Print the backup plan' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Test my backup' })).toBeNull()
  })
})

describe('the dashboard line', () => {
  it('with no second place: one button that chooses one, and a snooze', async () => {
    render(<BackupPlaceLine />)
    const line = await screen.findByTestId('backup-place-reminder')
    expect(line.textContent).toMatch(/Your records are only on this computer/)
    fireEvent.click(screen.getByRole('button', { name: 'Remind me in 3 days' }))
    await waitFor(() => expect(screen.queryByTestId('backup-place-reminder')).toBeNull())
    expect(mockInvoke).toHaveBeenCalledWith(IPC.BACKUP_PLACE_SNOOZE)
  })

  it('a drive that is not plugged in: "Try again"', async () => {
    current = { ...chosen, reachable: false, reminder: 'unreachable' }
    render(<BackupPlaceLine />)
    expect((await screen.findByTestId('backup-place-reminder')).textContent).toMatch(/can't find your second place for backups \("Sauvegardes d'Élodie"\)/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.BACKUP_PLACE_COPY_NOW))
  })

  it('an old outside copy: "Back up now"', async () => {
    current = { ...chosen, lastOffsiteISO: new Date(Date.now() - 9 * 86_400_000).toISOString(), reminder: 'stale' }
    render(<BackupPlaceLine />)
    expect((await screen.findByTestId('backup-place-reminder')).textContent).toMatch(/last backup outside this computer was 9 days ago/)
    expect(screen.getByRole('button', { name: 'Back up now' })).toBeTruthy()
  })

  it('all well: says quietly when and where the last outside copy was made', async () => {
    current = chosen
    render(<BackupPlaceLine />)
    expect((await screen.findByTestId('backup-place-ok')).textContent).toMatch(new RegExp(`Last backup outside this computer: .* in ${DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    expect(screen.queryByTestId('backup-place-reminder')).toBeNull()
  })
})

describe('The dashboard line and Google Drive', () => {
  it('says a failed Google Drive upload in its own words and tries Google Drive again', async () => {
    const failed: SecondPlaceStatus = { ...base, reminder: 'failed', cloudError: 'Google Drive sign-in expired. Click "Sign in to Google Drive" to reconnect.' }
    current = failed
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.BACKUP_PLACE_STATUS) return Promise.resolve({ ok: true, data: current })
      if (channel === IPC.CLOUD_BACKUP_UPLOAD_NOW) { current = { ...base, reminder: null, lastOffsiteISO: '2026-11-27T15:00:00Z', lastOffsitePath: 'Google Drive' }; return Promise.resolve({ ok: true, data: { lastError: null } }) }
      return Promise.resolve({ ok: true, data: null })
    })
    render(<BackupPlaceLine />)
    const line = await screen.findByTestId('backup-place-reminder')
    expect(line.textContent).toMatch(/The last backup to Google Drive didn't work\. Google Drive sign-in expired/)
    expect(line.textContent).not.toMatch(/second place/)
    fireEvent.click(screen.getByRole('button', { name: 'Try Google Drive again' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.CLOUD_BACKUP_UPLOAD_NOW))
    await waitFor(() => expect(screen.queryByTestId('backup-place-reminder')).toBeNull())
    expect(toastMock.success).toHaveBeenCalledWith('A new encrypted backup is in your Google Drive.')
  })

  it('Pulse 4.0: never offers "Try Google Drive again", even if an old Drive error came through', async () => {
    drive.on = false
    try {
      current = { ...chosen, reminder: 'failed', cloudError: 'Google Drive sign-in expired.' }
      render(<BackupPlaceLine />)
      const line = await screen.findByTestId('backup-place-reminder')
      expect(line.textContent).not.toMatch(/Google Drive/)
      expect(screen.queryByRole('button', { name: 'Try Google Drive again' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    } finally {
      drive.on = true
    }
  })
})

