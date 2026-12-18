// @vitest-environment jsdom
/** Settings → Words & features: template files (Pulse ships no examples of its own). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), toastMock) }))
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
// The words and features parts have their own tests
vi.mock('../../../../src/renderer/components/settings/WordsEditor', () => ({ WordsEditor: () => <div>words</div> }))
vi.mock('../../../../src/renderer/components/settings/FeaturesSection', () => ({ FeaturesSection: () => <div>features</div> }))

import { WorkspaceSection } from '../../../../src/renderer/components/settings/WorkspaceSection'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'

const source = { fileToken: '22222222-2222-4222-8222-222222222222' }
const summary = { id: 'library', name: 'Neighborhood library', description: 'Books', icon: 'book-open', group: null, keywords: [],
  listNames: ['Books'], hasSampleData: true, variantQuestion: null, variants: [] }
const preview = { summary, variant: null, hasSampleData: true, words: [], features: [],
  lists: [{ key: 'books', name: 'Books', finalName: 'Books', kind: 'thing', columns: 3, columnNames: ['Title', 'Due back', 'Fines owed'], rules: [] }] }
let openFile: unknown = { ok: true, data: { source, summary } }

beforeEach(() => {
  setWords({ record: { one: 'book', many: 'books', article: 'a' } })
  openFile = { ok: true, data: { source, summary } }
  toastMock.error.mockReset()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.STARTER_OPEN_FILE) return Promise.resolve(openFile)
    if (channel === IPC.STARTER_PREVIEW) return Promise.resolve({ ok: true, data: preview })
    return Promise.resolve({ ok: true, data: [] })
  })
})

describe('WorkspaceSection', () => {
  it('offers to open a template file, and no gallery of examples', () => {
    render(<WorkspaceSection />)
    expect(screen.getByRole('heading', { name: 'Add lists from a template file' })).toBeTruthy()
    expect(screen.getByText(/Open a \.pulse file.*license terms.*whole workspace/)).toBeTruthy()
    expect(screen.getByText(/Anyone with the file can read the setup.*Made for.*license terms/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open a template file…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save my setup as a template file…' })).toBeTruthy()
    expect(screen.queryByText(/example/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /setup file/ })).toBeNull()
  })

  it('opens the file, then shows what it adds with its sample data ticked', async () => {
    render(<WorkspaceSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Open a template file…' }))
    expect(await screen.findByRole('heading', { name: 'Neighborhood library' })).toBeTruthy()
    // The dialog asks for the preview in an effect after it shows the file's name, so wait for it
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_PREVIEW, source, undefined))
    expect((await screen.findByRole('checkbox', { name: /Add sample data/ }) as HTMLInputElement).checked).toBe(true)
  })

  it('does nothing when the file chooser is cancelled, and says why a file is refused', async () => {
    openFile = { ok: true, data: null }
    render(<WorkspaceSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Open a template file…' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_OPEN_FILE))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(toastMock.error).not.toHaveBeenCalled()

    openFile = { ok: false, error: 'This template file is damaged or incomplete.' }
    fireEvent.click(screen.getByRole('button', { name: 'Open a template file…' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('This template file is damaged or incomplete.'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('WorkspaceSection — who the setup was made for', () => {
  it('shows one line next to the template-file controls when a file named someone, as plain text', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === IPC.STARTER_MADE_FOR
      ? { ok: true, data: '<b>Riverside</b> Library' } : { ok: true, data: [] }))
    render(<WorkspaceSection />)
    const line = await screen.findByTestId('workspace-made-for')
    expect(line.textContent).toBe('This setup was made for <b>Riverside</b> Library')
    expect(line.querySelector('b')).toBeNull()
    expect(line.closest('section')!.querySelector('#add-from-file')).toBeTruthy()
  })

  it('shows nothing when none was named', async () => {
    mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === IPC.STARTER_MADE_FOR ? { ok: true, data: null } : { ok: true, data: [] }))
    render(<WorkspaceSection />)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_MADE_FOR))
    expect(screen.queryByText(/This setup was made for/)).toBeNull()
  })
})
