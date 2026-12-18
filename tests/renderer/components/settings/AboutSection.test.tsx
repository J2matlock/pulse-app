/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
const toastError = vi.fn()
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: (...a: unknown[]) => toastError(...a), success: vi.fn() }) }))

import { AboutSection } from '../../../../src/renderer/components/settings/AboutSection'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'

// AUDIT-088: the license texts ship with the app and open without a connection
beforeEach(() => {
  mockInvoke.mockReset()
  mockInvoke.mockResolvedValue({ ok: true, data: {} })
  toastError.mockReset()
  setWords()
})

describe('AboutSection licenses', () => {
  it('opens the bundled license text instead of a web page', async () => {
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Read the license' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.APP_OPEN_LICENSE, 'license'))
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.APP_OPEN_EXTERNAL, expect.stringContaining('gnu.org'))
  })

  it('opens the bundled third-party notices', async () => {
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Licenses for included software' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.APP_OPEN_LICENSE, 'third-party'))
  })

  it('opens the bundled terms of use and privacy policy', async () => {
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Terms of use' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.APP_OPEN_LICENSE, 'terms'))
    fireEvent.click(screen.getByRole('button', { name: 'Privacy policy' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.APP_OPEN_LICENSE, 'privacy'))
  })

  it('says so when the file could not be opened', async () => {
    render(<AboutSection />)
    mockInvoke.mockResolvedValue({ ok: false, error: "We couldn't find the license file in this copy of Pulse." })
    fireEvent.click(screen.getByRole('button', { name: 'Read the license' }))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("We couldn't find the license file in this copy of Pulse."))
  })
})

describe('AboutSection update check (F-036)', () => {
  it('explains the update connection and who uploads synced backups', async () => {
    render(<AboutSection />)
    expect(await screen.findByText(/GitHub sees your IP address/)).toBeTruthy()
    expect(screen.getByText(/your sync app can upload the encrypted copy/)).toBeTruthy()
    expect(screen.queryByText(/nothing goes to the internet/i)).toBeNull()
  })

  it('says it couldn\'t reach the update page instead of "You have the latest version"', async () => {
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.APP_CHECK_FOR_UPDATES
      ? { ok: true, data: { available: false, unreachable: true } } : { ok: true, data: {} })
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText(/couldn.t reach the update page\. Check your internet connection and try again\./)).toBeTruthy()
    expect(screen.queryByText('You have the latest version.')).toBeNull()
  })

  it('still says "latest version" when the check worked', async () => {
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.APP_CHECK_FOR_UPDATES
      ? { ok: true, data: { available: false } } : { ok: true, data: {} })
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('You have the latest version.')).toBeTruthy()
  })
})

// E-18: "1. Click Download update above" only when that button exists
describe('AboutSection "How to update" instructions', () => {
  it('are hidden until an update is available', async () => {
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.APP_CHECK_FOR_UPDATES
      ? { ok: true, data: { available: false } } : { ok: true, data: {} })
    render(<AboutSection />)
    expect(screen.queryByText('How to update Pulse')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('You have the latest version.')).toBeTruthy()
    expect(screen.queryByText('How to update Pulse')).toBeNull()
  })

  it('show with the Download button when a newer version is found', async () => {
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.APP_CHECK_FOR_UPDATES
      ? { ok: true, data: { available: true, version: '9.9.9' } } : { ok: true, data: {} })
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('How to update Pulse')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download update' })).toBeTruthy()
  })
})

describe('AboutSection update check and a skipped version (S-4)', () => {
  function answer(skipped: string | null) {
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === IPC.APP_CHECK_FOR_UPDATES) return { ok: true, data: { available: true, version: '9.9.9' } }
      if (channel === IPC.APP_UPDATE_SKIPPED_GET) return { ok: true, data: skipped }
      if (channel === IPC.APP_UPDATE_SKIP) return { ok: true, data: null }
      return { ok: true, data: {} }
    })
  }

  it('still reports the skipped version as available, and can stop skipping it', async () => {
    answer('9.9.9')
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('Version 9.9.9 is available')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download update' })).toBeTruthy()
    expect(screen.getByText(/You chose to skip this version/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop skipping this version' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.APP_UPDATE_SKIP, null))
    await waitFor(() => expect(screen.queryByText(/You chose to skip this version/)).toBeNull())
  })

  it('says nothing about skipping when a different version was skipped', async () => {
    answer('9.9.8')
    render(<AboutSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('Version 9.9.9 is available')).toBeTruthy()
    expect(screen.queryByText(/You chose to skip this version/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop skipping this version' })).toBeNull()
  })
})

describe('AboutSection — who the setup was made for', () => {
  it('shows one quiet line when the applied template file named someone, as plain text', async () => {
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.STARTER_MADE_FOR ? { ok: true, data: '<i>Riverside</i> Library' } : { ok: true, data: {} })
    render(<AboutSection />)
    const line = await screen.findByTestId('about-made-for')
    expect(line.textContent).toBe('This setup was made for <i>Riverside</i> Library')
    expect(line.querySelector('i')).toBeNull()
  })

  it('shows nothing when none was named', async () => {
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.STARTER_MADE_FOR ? { ok: true, data: null } : { ok: true, data: {} })
    render(<AboutSection />)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_MADE_FOR))
    expect(screen.queryByText(/This setup was made for/)).toBeNull()
  })
})
