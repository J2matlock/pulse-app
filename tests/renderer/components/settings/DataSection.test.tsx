// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, platform: 'linux' }, writable: true })

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('../../../../src/renderer/components/grid/ImportWizard', () => ({
  ImportWizard: ({ gridId }: { gridId: number }) => <div>Import wizard for list {gridId}</div>,
}))

import { DataSection } from '../../../../src/renderer/components/settings/DataSection'
import { setWords } from '../../vocabFixture'
import { useGridStore } from '../../../../src/renderer/stores/gridStore'

describe('DataSection — reset everything', () => {
  beforeEach(() => {
    setWords()
    mockInvoke.mockReset()
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'app:factory-reset') return Promise.resolve({ ok: true, data: { leftBehind: [] } })
      if (channel === 'app:relaunch') return Promise.resolve({ ok: true, data: true })
      if (channel === 'app:show-save-dialog') return Promise.resolve({ ok: true, data: { canceled: false, filePath: '/usb/before-reset.pulse-backup' } })
      if (channel === 'backup:manual-create') return Promise.resolve({ ok: true, data: { destPath: '/usb/before-reset.pulse-backup', sizeBytes: 1 } })
      return Promise.resolve({ ok: false, error: 'not in this test' })
    })
  })

  it('restarts Pulse into setup after erasing everything', async () => {
    render(<DataSection />)
    fireEvent.change(screen.getByLabelText(/to enable/), { target: { value: 'RESET EVERYTHING' } })
    fireEvent.change(screen.getByLabelText(/Enter your password to confirm/), { target: { value: 'my password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Erase everything' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('app:factory-reset', 'my password'))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('app:relaunch'))
  })

  it('does not claim everything was erased when Pulse listed files it could not remove', async () => {
    const toast = (await import('react-hot-toast')).default as unknown as { success: ReturnType<typeof vi.fn> }
    toast.success.mockClear()
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...rest: unknown[]) => channel === 'app:factory-reset'
      ? Promise.resolve({ ok: true, data: { leftBehind: ['/data/backups'] } }) : base(channel, ...rest))
    render(<DataSection />)
    fireEvent.change(screen.getByLabelText(/to enable/), { target: { value: 'RESET EVERYTHING' } })
    fireEvent.change(screen.getByLabelText(/Enter your password to confirm/), { target: { value: 'my password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Erase everything' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Your data was erased, apart from the files Pulse listed. Pulse is restarting.'))
  })

  it('never says nothing was changed when the erase stopped partway', async () => {
    const toast = (await import('react-hot-toast')).default as unknown as { error: ReturnType<typeof vi.fn> }
    toast.error.mockClear()
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...rest: unknown[]) => channel === 'app:factory-reset'
      ? Promise.resolve({ ok: false, error: 'SQLITE_BUSY: database is locked' }) : base(channel, ...rest))
    render(<DataSection />)
    fireEvent.change(screen.getByLabelText(/to enable/), { target: { value: 'RESET EVERYTHING' } })
    fireEvent.change(screen.getByLabelText(/Enter your password to confirm/), { target: { value: 'my password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Erase everything' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(String(toast.error.mock.calls[0][0])).not.toMatch(/nothing was changed/)
  })

  it('offers a backup before erasing', async () => {
    render(<DataSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Back up first…' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('backup:manual-create', '/usb/before-reset.pulse-backup'))
  })

  it('cleaning up the edit history says what was removed without calling it records (polish R7)', async () => {
    const toast = (await import('react-hot-toast')).default as unknown as { success: ReturnType<typeof vi.fn> }
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'cell-history:compact' ? { ok: true, data: 340 } : { ok: false, error: 'not in this test' }))
    render(<DataSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove older ones' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Removed 340 old cell changes from the edit history.'))
  })

  // E-32: deleting every cell change is its own button with a confirm, not a choice in the "keep" dropdown
  it('keeps "Delete all history" out of the retention dropdown and asks before deleting it all', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'cell-history:compact' ? { ok: true, data: 12 } : { ok: false, error: 'not in this test' }))
    render(<DataSection />)
    const keep = screen.getByLabelText('Keep') as HTMLSelectElement
    expect([...keep.options].map(o => o.text)).toEqual(['6 months', '12 months', '24 months'])
    fireEvent.click(screen.getByRole('button', { name: 'Delete all history…' }))
    expect(mockInvoke).not.toHaveBeenCalledWith('cell-history:compact', 0)
    expect(screen.getByRole('alertdialog', { name: 'Delete all cell history?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete all history' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('cell-history:compact', 0))
  })

  it('tells Linux users how to open a .pulse file instead of naming a .deb (E-38)', () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'app:get-info' ? { ok: true, data: { platform: 'linux', version: '1' } } : { ok: false, error: 'not in this test' }))
    render(<DataSection />)
    return waitFor(() => {
      const advice = screen.getByText(/On Linux, double-clicking a \.pulse file/)
      expect(advice.textContent).toContain('Settings > Words & features > "Open a template file…"')
      expect(advice.textContent).toContain('Templates > "Open a layout file…"')
      expect(advice.textContent).toContain('Drag the .pulse file onto the Pulse window')
      expect(screen.queryByText(/\.deb|AppImageLauncher/)).toBeNull()
    })
  })

  it('offers "Import a spreadsheet…" into a chosen list (audit X-22)', () => {
    useGridStore.setState({ grids: [{ id: 3, name: 'Intake' }, { id: 4, name: 'Closed' }] as never, activeGridId: 4 })
    render(<DataSection />)
    expect((screen.getByLabelText('Import into') as HTMLSelectElement).value).toBe('4')
    fireEvent.change(screen.getByLabelText('Import into'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import a spreadsheet…' }))
    expect(screen.getByText('Import wizard for list 3')).toBeTruthy()
    expect(screen.queryByText(/grid/)).toBeNull()
  })
})

describe('DataSection — "More settings" (Q1c)', () => {
  beforeEach(() => {
    setWords()
    mockInvoke.mockReset()
  })

  it('folds old cell values, the file check and file association away; sample data and Erase everything stay in view', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'sample-data:status'
      ? { ok: true, data: { gridId: null, sampleRows: 3 } } : { ok: false, error: 'not in this test' }))
    render(<DataSection />)
    await screen.findByText('Sample data')
    const more = screen.getByTestId('data-more') as HTMLDetailsElement
    expect(more.open).toBe(false)
    for (const el of [
      screen.getByLabelText('Keep'),
      screen.getByRole('button', { name: 'Remove older ones' }),
      screen.getByRole('button', { name: 'Delete all history…' }),
      screen.getByRole('button', { name: 'Check the data file' }),
      screen.getByText('File association'),
    ]) expect(el.closest('details')).toBe(more)
    expect(screen.getByText('Sample data').closest('details')).toBeNull()
    expect(screen.getByRole('button', { name: 'Erase everything' }).closest('details')).toBeNull()
  })

  it('opens by itself when .pulse files are registered', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(
      channel === 'file-assoc:is-registered' ? { ok: true, data: true }
        : channel === 'app:get-info' ? { ok: true, data: { platform: 'win32' } }
          : { ok: false, error: 'not in this test' }))
    render(<DataSection />)
    await waitFor(() => expect((screen.getByTestId('data-more') as HTMLDetailsElement).open).toBe(true))
    expect(screen.getByRole('button', { name: 'Unregister .pulse files' })).toBeTruthy()
  })
})

describe('DataSection — sample data from a template file', () => {
  const status = (sampleRows: number) => (channel: string) => Promise.resolve(
    channel === 'sample-data:status' ? { ok: true, data: { gridId: null, sampleRows } }
      : channel === 'sample-data:preview' ? { ok: true, data: { token: 'review', gridId: null, remove: sampleRows, keep: 0, ownInSampleList: 0 } }
        : channel === 'sample-data:remove' ? { ok: true, data: { removed: sampleRows, kept: 0, keptListName: null } }
          : { ok: false, error: 'not in this test' })

  beforeEach(() => { mockInvoke.mockReset() })

  it('offers "Remove sample data" in any workspace whose template file brought samples', async () => {
    setWords({ record: { one: 'book', many: 'books', article: 'a' } })
    mockInvoke.mockImplementation(status(12))
    render(<DataSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove sample data' }))
    await screen.findByText('Remove sample data?')
    expect(screen.getByText(/12 sample books will move to the Trash/)).toBeTruthy()
    const buttons = screen.getAllByRole('button', { name: 'Remove sample data' })
    fireEvent.click(buttons[buttons.length - 1]!)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('sample-data:remove', 'review'))
  })

  it('shows nothing about sample data in such a workspace once there is none, and never offers an example', async () => {
    setWords({ record: { one: 'book', many: 'books', article: 'a' } })
    mockInvoke.mockImplementation(status(0))
    render(<DataSection />)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('sample-data:status'))
    await waitFor(() => expect(screen.queryByText('Sample data')).toBeNull())
    expect(screen.queryByRole('button', { name: /example/i })).toBeNull()
  })
})
