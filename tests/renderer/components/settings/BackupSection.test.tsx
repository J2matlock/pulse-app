// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, copyToClipboard: vi.fn() }, writable: true })

const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), toastFns) }))
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('../../../../src/renderer/components/settings/MoveComputerWizard', () => ({ MoveComputerWizard: () => null }))

import { BackupSection } from '../../../../src/renderer/components/settings/BackupSection'
import { setWords } from '../../vocabFixture'

let scheduled: { enabled: boolean; intervalHours: number; destinationDir: string; lastRunISO: string | null; lastError?: string | null } = { enabled: false, intervalHours: 24, destinationDir: '/backups', lastRunISO: null }
let settings: Record<string, string> = {}
let lastOffsiteISO: string | null = null
let verify: { valid: boolean; otherPulse?: boolean } = { valid: true }
let folder: { backupFolderBytes?: number; backupDriveFreeBytes?: number | null } = {}

function respond(channel: string, ...args: unknown[]) {
  switch (channel) {
    case 'backup:get-info': return { ok: true, data: { dbSize: 1000, totalClients: 3, dbPath: '/data/pulse.db', lastAutoBackup: null, autoBackupCount: 0, ...folder } }
    case 'backup:auto-list': return { ok: true, data: [] }
    case 'backup:scheduled-get-config': return { ok: true, data: scheduled }
    case 'backup:scheduled-set-config': return { ok: true, data: true }
    case 'backup:scheduled-run-now': return { ok: true, data: { ran: true, destPath: '/backups/pulse-scheduled-1.pulse-backup', lastRunISO: '2026-10-10T12:00:00.000Z' } }
    case 'settings:get-all': return { ok: true, data: settings }
    case 'backup:get-status': return { ok: true, data: { lastOffsiteISO, trackingSinceISO: '2026-01-01T00:00:00.000Z', scheduled: { enabled: scheduled.enabled, intervalHours: 24, lastRunISO: null, lastError: null, overdue: false }, reminderEnabled: true, remindAfterDays: 7, offsiteOverdue: false } }
    case 'app:show-save-dialog': return { ok: true, data: { canceled: false, filePath: '/usb/my.pulse-backup' } }
    case 'backup:manual-create': return { ok: true, data: { destPath: args[0], sizeBytes: 10 } }
    case 'app:show-file-dialog': return { ok: true, data: { canceled: false, filePaths: ['/usb/old-laptop.pulse-backup'] } }
    case 'backup:verify': return { ok: true, data: verify }
    case 'backup:preview': return { ok: true, data: { gridCount: 2, rowCount: 40, schemaVersion: 43, madeAt: '2026-10-09T08:00:00.000Z', appVersion: '2.2.0' } }
    case 'backup:restore-other': return { ok: true, data: { safetyPath: '/data/backups/pulse-pre-restore-1.pulse-backup' } }
    default: return { ok: false, error: 'unexpected' }
  }
}

describe('BackupSection', () => {
  beforeEach(() => {
    setWords()
    scheduled = { enabled: false, intervalHours: 24, destinationDir: '/backups', lastRunISO: null }
    settings = {}
    lastOffsiteISO = null
    verify = { valid: true }
    folder = {}
    mockInvoke.mockReset()
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => Promise.resolve(respond(channel, ...args)))
    toastFns.success.mockReset(); toastFns.error.mockReset()
  })

  it('offers "Back up now" even when scheduled backups are off', async () => {
    render(<BackupSection saveSetting={vi.fn()} />)
    const btn = await screen.findByRole('button', { name: 'Back up now…' })
    fireEvent.click(btn)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('backup:manual-create', '/usb/my.pulse-backup'))
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled())
  })

  it('"Run now" uses the main-process run and shows the new last-run time', async () => {
    scheduled = { ...scheduled, enabled: true }
    render(<BackupSection saveSetting={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('backup:scheduled-run-now'))
    expect(mockInvoke).not.toHaveBeenCalledWith('backup:scheduled-run', expect.anything())
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled())
    expect(screen.getByText(/^Last run:/)).toBeTruthy()
  })

  it('saves the scheduled-backup switch straight away', async () => {
    render(<BackupSection saveSetting={vi.fn()} />)
    const box = await screen.findByLabelText('Enable scheduled backups')
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('backup:scheduled-get-config'))
    fireEvent.click(box)
    // No debounce: the save is sent before the user can switch tabs
    expect(mockInvoke).toHaveBeenCalledWith('backup:scheduled-set-config', expect.objectContaining({ enabled: true }))
  })

  // E-11: copies kept in the data folder defeat the point, so turning the schedule on asks where they should go
  it('turning the schedule on with the default folder opens the folder picker and warns until it changes', async () => {
    scheduled = { enabled: false, intervalHours: 24, destinationDir: '', lastRunISO: null }
    render(<BackupSection saveSetting={vi.fn()} />)
    const box = await screen.findByLabelText('Enable scheduled backups')
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('backup:scheduled-get-config'))
    fireEvent.click(box)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('app:show-file-dialog', expect.objectContaining({ properties: ['openDirectory'] })))
    expect(mockInvoke).toHaveBeenCalledWith('backup:scheduled-set-config', expect.objectContaining({ enabled: true }))
    expect(await screen.findByText(/same folder as your data/)).toBeTruthy()
  })

  it('a folder inside the data folder gets the same warning; another drive does not', async () => {
    scheduled = { enabled: true, intervalHours: 24, destinationDir: '/data/backups', lastRunISO: null }
    const { unmount } = render(<BackupSection saveSetting={vi.fn()} />)
    expect(await screen.findByText(/same folder as your data/)).toBeTruthy()
    expect(mockInvoke).not.toHaveBeenCalledWith('app:show-file-dialog', expect.anything())
    unmount()
    scheduled = { enabled: true, intervalHours: 24, destinationDir: '/usb/backups', lastRunISO: null }
    render(<BackupSection saveSetting={vi.fn()} />)
    await screen.findByText('/usb/backups')
    expect(screen.queryByText(/same folder as your data/)).toBeNull()
  })

  it('shows when scheduled backups keep failing, with the reason', async () => {
    scheduled = { ...scheduled, enabled: true, lastRunISO: '2026-09-01T10:00:00.000Z', lastError: 'The backup folder can\'t be found.' }
    render(<BackupSection saveSetting={vi.fn()} />)
    expect(await screen.findByText(/Scheduled backup hasn't worked since/)).toBeTruthy()
    expect(screen.getByText('The backup folder can\'t be found.')).toBeTruthy()
  })

  it('says how much room Pulse\'s own backups take and what is free on that drive', async () => {
    folder = { backupFolderBytes: 23.5 * 1024 ** 3, backupDriveFreeBytes: 4 * 1024 ** 3 }
    render(<BackupSection saveSetting={vi.fn()} />)
    expect(await screen.findByText(/Pulse's own backups on this computer use 23\.5 GB, and 4\.0 GB is free on that drive\./)).toBeTruthy()
  })

  it('shows the last backup saved to another place', async () => {
    lastOffsiteISO = '2026-10-01T10:00:00.000Z'
    render(<BackupSection saveSetting={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('last-offsite').textContent).toMatch(/^Last backup saved to another place:/))
  })

  it('has backup reminders on unless the user switched them off', async () => {
    render(<BackupSection saveSetting={vi.fn()} />)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('settings:get-all'))
    expect((screen.getByLabelText('Enable backup reminders') as HTMLInputElement).checked).toBe(true)
  })

  it('previews when the backup was made, not a schema number', async () => {
    render(<BackupSection saveSetting={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore from file…' }))
    expect(await screen.findByText('Backup made')).toBeTruthy()
    expect(screen.getByText('Pulse 2.2.0')).toBeTruthy()
    expect(screen.queryByText('Schema version')).toBeNull()
  })

  it('directs someone who picked a ZIP to the original backup', async () => {
    verify = { valid: false }
    mockInvoke.mockImplementation(async (channel: string, ...args: unknown[]) =>
      channel === 'app:show-file-dialog' ? { ok: true, data: { canceled: false, filePaths: ['/usb/files.zip'] } } : respond(channel, ...args))
    render(<BackupSection saveSetting={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore from file…' }))
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith(expect.stringContaining('original .pulse-backup file'), expect.anything()))
    expect(mockInvoke).not.toHaveBeenCalledWith('backup:preview', expect.anything())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('only verifies one backup at a time and returns focus after cancel', async () => {
    let finish!: (result: unknown) => void
    const pending = new Promise(resolve => { finish = resolve })
    mockInvoke.mockImplementation(async (name: string, ...args: unknown[]) => {
      if (name === 'backup:verify') return pending
      if (name === 'backup:auto-list') return { ok: true, data: [{ path: '/data/copy.db', timestamp: new Date(), sizeBytes: 1000 }] }
      return respond(name, ...args)
    })
    render(<BackupSection saveSetting={vi.fn()} />)
    const automatic = await screen.findByRole('button', { name: 'Restore' })
    const file = screen.getByRole('button', { name: 'Restore from file…' })
    fireEvent.click(automatic)
    expect(screen.getByText('Checking backup…')).toBeTruthy()
    expect(file.matches(':disabled')).toBe(true)
    fireEvent.click(file)
    expect(mockInvoke).not.toHaveBeenCalledWith('app:show-file-dialog', expect.anything())
    await act(async () => { finish({ ok: true, data: { valid: true } }) })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.activeElement).toBe(automatic)
    expect(file.matches(':enabled')).toBe(true)
  })

  async function beginRestore(other: boolean) {
    if (other) verify = { valid: false, otherPulse: true }
    const channel = other ? 'backup:restore-other' : 'backup:restore-file'
    let finish!: (result: unknown) => void
    const pending = new Promise(resolve => { finish = resolve })
    const path = other ? '/usb/old-laptop.pulse-backup' : 'E:\\Backups\\My copy.PULSE-BACKUP'
    mockInvoke.mockImplementation(async (name: string, ...args: unknown[]) => {
      if (name === 'app:show-file-dialog') return { ok: true, data: { canceled: false, filePaths: [path] } }
      return name === channel ? pending : respond(name, ...args)
    })
    const outside = vi.fn()
    const view = render(<><button onClick={outside}>Go elsewhere</button><BackupSection saveSetting={vi.fn()} /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore from file…' }))
    if (other) {
      fireEvent.change(await screen.findByLabelText(/Password or recovery key for this backup/), { target: { value: 'old laptop pass' } })
      fireEvent.change(screen.getByLabelText(/Your Pulse password from now on/), { target: { value: 'A-Strong-New-Pass-42' } })
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'A-Strong-New-Pass-42' } })
      fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }))
    } else {
      const phrase = await screen.findByLabelText(/Type RESTORE to confirm/)
      const replace = screen.getByRole('button', { name: 'Replace my data with this backup' })
      // The dialog resets its phrase on opening. Wait for it to take focus before typing.
      await waitFor(() => expect(document.activeElement).toBe(phrase))
      expect(replace.matches(':disabled')).toBe(true)
      fireEvent.change(phrase, { target: { value: 'RESTORE' } })
      expect(replace.matches(':enabled')).toBe(true)
      fireEvent.click(replace)
      expect(mockInvoke).toHaveBeenCalledWith(channel, path)
    }
    await waitFor(() => expect(mockInvoke.mock.calls.filter(c => c[0] === channel)).toHaveLength(1))
    return { finish, outside, view }
  }

  it.each([true, false])('keeps restore and restart modal, with manual lock still available (other Pulse %s)', async other => {
    const { finish, outside, view } = await beginRestore(other)
    const busy = screen.getByRole('dialog')
    expect(within(busy).queryByRole('button', { name: 'Close' })).toBeNull()
    expect(document.activeElement).toBe(busy)
    if (other) {
      expect(busy.querySelectorAll('button:enabled, input:enabled')).toHaveLength(0)
      expect(within(busy).getByRole('button', { name: 'old-laptop.pulse-backup' }).matches(':disabled')).toBe(true)
    }
    expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(false)
    fireEvent.click(document.querySelector('[data-dialog-backdrop]')!)
    expect(screen.getByRole('dialog')).toBe(busy)
    expect(fireEvent.keyDown(window, { key: 'd', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(fireEvent.keyDown(window, { key: 'l', ctrlKey: true })).toBe(true)
    expect(fireEvent.mouseUp(window, { button: 3 })).toBe(false)
    const url = window.location.href
    window.history.replaceState({}, '', '#/grid')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(window.location.href).toBe(url)
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }))
    expect(outside).not.toHaveBeenCalled()

    await act(async () => { finish({ ok: true, data: { safetyPath: '/data/safety.pulse-backup' } }) })
    const restart = screen.getByRole('button', { name: 'Restart now' })
    expect(document.activeElement).toBe(restart)
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(window, { key: 'l', ctrlKey: true })).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }))
    expect(outside).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(restart) })
    expect(mockInvoke).toHaveBeenCalledWith('app:relaunch')
    expect(toastFns.error).toHaveBeenCalledWith(expect.stringContaining('Close and reopen Pulse'))
    expect(document.activeElement).toBe(restart)
    view.unmount()
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(true)
  })

  it.each([true, false])('allows recovery after a failed restore (other Pulse %s)', async other => {
    const { finish, outside } = await beginRestore(other)
    await act(async () => { finish({ ok: false, error: 'Incorrect password' }) })
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(true)
    if (other) {
      const form = screen.getByRole('dialog')
      expect(within(form).getByRole('button', { name: 'Restore backup' }).matches(':enabled')).toBe(true)
      fireEvent.click(within(form).getByRole('button', { name: 'Close' }))
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Go elsewhere' }))
    expect(outside).toHaveBeenCalledOnce()
  })

  it('offers to unlock a backup from another Pulse instead of calling it invalid', async () => {
    verify = { valid: false, otherPulse: true }
    render(<BackupSection saveSetting={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore from file…' }))
    expect(await screen.findByText('This backup is from another Pulse')).toBeTruthy()
    expect(toastFns.error).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(/Password or recovery key for this backup/), { target: { value: 'old laptop pass' } })
    fireEvent.change(screen.getByLabelText(/Your Pulse password from now on/), { target: { value: 'A-Strong-New-Pass-42' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'A-Strong-New-Pass-42' } })
    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('backup:restore-other', '/usb/old-laptop.pulse-backup', 'old laptop pass', 'A-Strong-New-Pass-42', ''))
    expect(await screen.findByText('Restore complete')).toBeTruthy()
    expect(screen.getByText(/opens with your old password/)).toBeTruthy()
    // Restart is the only way on: the window still shows the old settings until then
    expect(screen.getByRole('button', { name: 'Restart now' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
  })

  describe('"More settings" (Q1c)', () => {
    it('folds frequency and reminder days away at their defaults, still reachable by label', async () => {
      scheduled = { ...scheduled, enabled: true }
      render(<BackupSection saveSetting={vi.fn()} />)
      const freq = await screen.findByLabelText('Frequency')
      expect((freq.closest('details') as HTMLDetailsElement).open).toBe(false)
      const days = screen.getByLabelText('Remind after how many days without a backup?')
      expect((days.closest('details') as HTMLDetailsElement).open).toBe(false)
      // Destination and Run now stay in view
      expect(screen.getByRole('button', { name: 'Run now' }).closest('details')).toBeNull()
    })

    it('opens by itself when either was changed', async () => {
      scheduled = { ...scheduled, enabled: true, intervalHours: 168 }
      settings = { backup_reminder_days: '14' }
      render(<BackupSection saveSetting={vi.fn()} />)
      await waitFor(() => expect((screen.getByLabelText('Frequency').closest('details') as HTMLDetailsElement).open).toBe(true))
      await waitFor(() => expect((screen.getByLabelText('Remind after how many days without a backup?').closest('details') as HTMLDetailsElement).open).toBe(true))
    })
  })
})
