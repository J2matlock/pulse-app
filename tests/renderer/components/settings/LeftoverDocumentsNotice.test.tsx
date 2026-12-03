/**
 * @vitest-environment jsdom
 */
/** Documents Pulse 1.x left on disk, unencrypted (security sweep M2): said plainly, removed only when asked. */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), toastMock) }))

import { LeftoverDocumentsNotice } from '../../../../src/renderer/components/settings/LeftoverDocumentsNotice'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'

const DIR = '/home/sam/.config/Pulse/PulseData/pulse-files/documents'
let status: { dir: string; count: number; more: boolean } | null

beforeEach(() => {
  setWords({})
  status = { dir: DIR, count: 12, more: false }
  toastMock.error.mockReset()
  toastMock.success.mockReset()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.LEFTOVER_DOCS_STATUS) return Promise.resolve({ ok: true, data: status })
    if (channel === IPC.LEFTOVER_DOCS_REMOVE) { status = null; return Promise.resolve({ ok: true, data: true }) }
    if (channel === IPC.LEFTOVER_DOCS_SHOW) return Promise.resolve({ ok: true, data: true })
    return Promise.resolve({ ok: true, data: null })
  })
})

describe('Old files that aren\'t encrypted (Settings → Security)', () => {
  it('says how many, where, and that they are not encrypted', async () => {
    render(<LeftoverDocumentsNotice />)
    expect(await screen.findByRole('heading', { name: "Old files that aren't encrypted" })).toBeTruthy()
    const box = screen.getByTestId('leftover-docs')
    expect(box.textContent).toMatch(/12 files from then are still on this computer/)
    expect(screen.getByTestId('leftover-docs-dir').textContent).toBe(DIR)
    expect(box.textContent).toMatch(/They aren't encrypted like the rest of your data/)
    fireEvent.click(screen.getByRole('button', { name: 'Show the folder' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.LEFTOVER_DOCS_SHOW))
  })

  it('asks first, removes nothing on Cancel, and removes them on "Remove them"', async () => {
    render(<LeftoverDocumentsNotice />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove these files…' }))
    expect(screen.getByText(/can't be brought back/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.LEFTOVER_DOCS_REMOVE)
    fireEvent.click(screen.getByRole('button', { name: 'Remove these files…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.LEFTOVER_DOCS_REMOVE))
    await waitFor(() => expect(screen.queryByTestId('leftover-docs')).toBeNull())
    expect(toastMock.success).toHaveBeenCalled()
  })

  it('shows nothing when there are no old files', async () => {
    status = null
    const { container } = render(<LeftoverDocumentsNotice />)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.LEFTOVER_DOCS_STATUS))
    expect(container.textContent).toBe('')
  })
})
