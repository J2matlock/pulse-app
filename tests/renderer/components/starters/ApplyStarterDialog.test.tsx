/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), toastMock) }))

import { ApplyStarterDialog } from '../../../../src/renderer/components/starters/ApplyStarterDialog'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'

// A made-up template file with two layouts (tests/fixtures/templates/study-group.pulse)
const source = { fileToken: '11111111-1111-4111-8111-111111111111' }
const summary = {
  id: 'study-group', name: 'Study group', description: 'A made-up study group', icon: 'users', group: null,
  keywords: [], listNames: ['Students', 'Sessions'], hasSampleData: true, variantQuestion: 'How does your group meet?',
  variants: [
    { key: 'in-person', name: 'In a room', description: 'Students and sessions', listNames: ['Students', 'Sessions'] },
    { key: 'online', name: 'Online', description: 'Students only', listNames: ['Online students'] },
  ],
}
const oneLayout = { ...summary, variants: [], variantQuestion: null }
const preview = {
  summary, variant: 'online',
  lists: [{ key: 'students', name: 'Online students', finalName: 'Online students 2', kind: 'person', columns: 2, columnNames: ['Name', 'Email'], rules: ['Every 2 weeks'] }],
  words: [{ key: 'record', current: 'records', proposed: 'students' }],
  features: [{ key: 'letters', label: 'Letters and documents' }],
  hasSampleData: true,
}
const result = { gridIds: { students: 42 }, renamed: { 'Online students': 'Online students 2' }, warnings: [], workspaceChanged: false }

beforeEach(() => {
  setWords({})
  toastMock.error.mockReset()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.STARTER_PREVIEW) return Promise.resolve({ ok: true, data: preview })
    if (channel === IPC.STARTER_APPLY) return Promise.resolve({ ok: true, data: result })
    return Promise.resolve({ ok: true, data: [] })
  })
})

const renderDialog = (mode: 'add' | 'setup' = 'add', s: typeof summary = summary, onClose = vi.fn()) =>
  render(<MemoryRouter><ApplyStarterDialog mode={mode} initial={{ source, summary: s }} onClose={onClose} /></MemoryRouter>)

describe('ApplyStarterDialog', () => {
  it('binds the visible preview and the consent to the exact opened file', async () => {
    const second = { fileToken: '22222222-2222-4222-8222-222222222222' }
    const next = { ...oneLayout, madeFor: 'Second place' }
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === IPC.STARTER_PREVIEW
      ? Promise.resolve({ ok: true, data: { ...preview, review: { token: 'a'.repeat(64), currentName: 'Original', currentTerms: null } } })
      : base(channel, ...args))
    const { rerender } = renderDialog('add', oneLayout)
    fireEvent.click(await screen.findByRole('checkbox', { name: /I checked the name/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Use this template's words/ }))
    rerender(<MemoryRouter><ApplyStarterDialog mode="add" initial={{ source: second, summary: next }} onClose={vi.fn()} /></MemoryRouter>)
    const check = await screen.findByRole('checkbox', { name: /I checked the name/ }) as HTMLInputElement
    expect(check.checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/words and features apply across your workspace/)).toBeTruthy()
    fireEvent.click(check)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await screen.findByText('Added 1 list.')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_APPLY, second, expect.objectContaining({ reviewed: 'a'.repeat(64), applyWords: false }))
  })

  it('ignores a late failed preview after the user returns and picks another layout', async () => {
    let finish!: (r: unknown) => void
    mockInvoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const onClose = vi.fn()
    renderDialog('add', summary, onClose)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('radio', { name: /Online/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Online students 2')
    await act(async () => { finish({ ok: false, error: 'Old preview failed' }) })
    expect(onClose).not.toHaveBeenCalled()
    expect(toastMock.error).not.toHaveBeenCalled()
    expect(screen.getByText('Online students 2')).toBeTruthy()
  })

  it('asks the file\'s question, then reviews the chosen layout and adds it', async () => {
    renderDialog()
    expect(screen.getByRole('heading', { name: 'Study group' })).toBeTruthy()
    expect(screen.getByText('How does your group meet?')).toBeTruthy()
    // The first layout is picked; nothing claims it's the most common
    expect((screen.getByRole('radio', { name: /In a room/ }) as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByText(/most common/)).toBeNull()
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.STARTER_PREVIEW, expect.anything(), expect.anything())
    fireEvent.click(screen.getByRole('radio', { name: /Online/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('Online students 2')).toBeTruthy()
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_PREVIEW, source, 'online')
    expect(screen.getByText(/renamed because you already have/)).toBeTruthy()
    expect(screen.getByText('students', { selector: 'span' })).toBeTruthy()
    expect(screen.getByText('1 feature you can switch off later')).toBeTruthy()
    for (const name of ['Show the words', 'Show the features']) expect((screen.getByText(name).closest('details') as HTMLDetailsElement).open).toBe(false)
    // Adding to an existing workspace: words stay off unless asked, features turn on by default
    expect((screen.getByRole('checkbox', { name: /Use this template's words/ }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: /Turn on the features/ }) as HTMLInputElement).checked).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_APPLY, source,
      { lists: ['students'], applyWords: false, applyFeatures: true, sampleData: true, variant: 'online' }))
    expect(await screen.findByText('Added 1 list.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
    // The new list's own words and link types load even though the workspace's words were left alone (polish R2)
    expect(mockInvoke).toHaveBeenCalledWith(IPC.WORKSPACE_GET)
    expect(mockInvoke).toHaveBeenCalledWith(IPC.LINK_TYPE_GET_ALL)
  })

  it('goes back from review to the layout question, never to a gallery', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Online students 2')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByText('How does your group meet?')).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('a file with one layout opens straight at review, with no Back', async () => {
    renderDialog('add', oneLayout)
    expect(await screen.findByText('Online students 2')).toBeTruthy()
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_PREVIEW, source, undefined)
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('ticks "Add sample data" wherever a file is opened, so the template demos straight away', async () => {
    for (const mode of ['add', 'setup'] as const) {
      const { unmount } = renderDialog(mode, oneLayout)
      await screen.findByText('Online students 2')
      expect((screen.getByRole('checkbox', { name: /Add sample data/ }) as HTMLInputElement).checked, mode).toBe(true)
      unmount()
    }
    // …and it can be unticked
    renderDialog('add', oneLayout)
    await screen.findByText('Online students 2')
    fireEvent.click(screen.getByRole('checkbox', { name: /Add sample data/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_APPLY, source, expect.objectContaining({ sampleData: false })))
  })

  it('checks words and features by default during setup, and needs at least one list', async () => {
    renderDialog('setup', oneLayout)
    await screen.findByText('Online students 2')
    expect((screen.getByRole('checkbox', { name: /Use this template's words/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: /Turn on the features/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Online students 2/ }))
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows what a list holds behind "Show its columns" (audit F-14)', async () => {
    renderDialog('setup', oneLayout)
    await screen.findByText('Online students 2')
    const cols = screen.getByText('Show its columns').closest('details') as HTMLDetailsElement
    expect(cols.open).toBe(false)
    expect(cols.textContent).toMatch(/Name, Email/)
  })

  it('in setup, hands the result back instead of its own summary', async () => {
    const onApplied = vi.fn()
    render(<MemoryRouter><ApplyStarterDialog mode="setup" initial={{ source, summary: oneLayout }} onClose={vi.fn()} onApplied={onApplied} /></MemoryRouter>)
    await screen.findByText('Online students 2')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith(result))
    expect(screen.queryByText('Added 1 list.')).toBeNull()
  })

  it('closes with a plain message when the file can\'t be read any more', async () => {
    mockInvoke.mockImplementation((channel: string) => channel === IPC.STARTER_PREVIEW
      ? Promise.resolve({ ok: false, error: "That template file isn't open any more. Open it again." })
      : Promise.resolve({ ok: true, data: [] }))
    const close = vi.fn()
    renderDialog('add', oneLayout, close)
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(toastMock.error).toHaveBeenCalledWith("That template file isn't open any more. Open it again.")
  })

  it('a stray click outside doesn\'t close it during setup (audit F-18)', async () => {
    const close = vi.fn()
    const { container } = renderDialog('setup', summary, close)
    fireEvent.click(container.querySelector('.fixed.inset-0')!)
    expect(close).not.toHaveBeenCalled()
  })

  it('never asks the main process for a list of examples', async () => {
    renderDialog('add', oneLayout)
    await screen.findByText('Online students 2')
    expect(mockInvoke.mock.calls.map(c => c[0])).not.toContain('starter:list')
  })

  it('enables template features by default in add mode (applyFeatures: true) and scrolls long terms', async () => {
    renderDialog('add', { ...oneLayout, terms: 'Line 1\nLine 2\nLine 3' } as typeof summary)
    await screen.findByText('Online students 2')
    const terms = screen.getByTestId('starter-terms')
    const body = terms.querySelector('p')!
    expect(body.className).toContain('max-h-40')
    expect(body.className).toContain('overflow-y-auto')
    expect(body.className).toContain('pr-2')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_APPLY, source,
      expect.objectContaining({ applyWords: false, applyFeatures: true })))
  })
})

describe('ApplyStarterDialog — who the file was made for', () => {
  it('shows "Made for …" under the title, as plain text', async () => {
    renderDialog('add', { ...oneLayout, madeFor: '<img src=x onerror=alert(1)> Riverside & Co' } as typeof summary)
    const line = screen.getByTestId('starter-made-for')
    expect(line.textContent).toBe('Made for <img src=x onerror=alert(1)> Riverside & Co')
    expect(line.querySelector('img')).toBeNull()
    expect(document.querySelector('img')).toBeNull()
    // Next to the title, in the dialog's header
    expect(line.parentElement!.querySelector('#starter-title')!.textContent).toBe('Study group')
    await screen.findByText('Online students 2')
  })

  it('says nothing about it when the file names no one', async () => {
    renderDialog('add', { ...oneLayout, madeFor: null } as typeof summary)
    await screen.findByText('Online students 2')
    expect(screen.queryByTestId('starter-made-for')).toBeNull()
    expect(screen.queryByText(/Made for/)).toBeNull()
  })
})
