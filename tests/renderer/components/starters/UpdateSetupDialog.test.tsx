/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), toastMock) }))

import { ApplyStarterDialog } from '../../../../src/renderer/components/starters/ApplyStarterDialog'
import { IPC } from '../../../../src/shared/ipc-channels'
import { useUndoStore } from '../../../../src/renderer/stores/undoStore'
import { setWords } from '../../vocabFixture'
import type { UpdatePlan } from '../../../../src/shared/starters/update'

// The invented puppet workshop (tests/fixtures/templates/puppet-workshop-v2.pulse)
const source = { fileToken: '22222222-2222-4222-8222-222222222222' }
const summary = {
  id: 'puppet-workshop', name: 'Puppet workshop', description: 'Made up', icon: 'drama', group: null, keywords: [], madeFor: null,
  listNames: ['Puppets', 'Puppeteers', 'Shows'], hasSampleData: true, variantQuestion: null, variants: [], version: 2,
}
const preview = (kind: 'update' | 'byName' | 'same' | 'none') => ({
  summary, variant: null,
  lists: [{ key: 'puppets', name: 'Puppets', finalName: 'Puppets 2', kind: 'thing', columns: 6, columnNames: ['Name'], rules: [] }],
  words: [], features: [], hasSampleData: true,
  update: { kind, installedVersion: kind === 'update' || kind === 'same' ? 1 : null, fileVersion: 2 },
})
const plan = (byName = false): UpdatePlan => ({
  templateId: 'puppet-workshop', templateName: 'Puppet workshop', fromVersion: byName ? null : 1, toVersion: 2, byName,
  changes: [{ version: 2, notes: ['Shows: a new list for each performance.'] }],
  nothingToDo: false,
  pairs: [],
  groups: [
    { listKey: 'puppets', listName: 'Puppets', ...(byName ? { matchedByName: true } : {}), items: [
      { id: 'column:puppets/insurance value', kind: 'column', name: 'Insurance value', action: 'add' },
      { id: 'column:puppets/kind', kind: 'column', name: 'Kind', action: 'change', detail: 'Gets new choices: Rod.' },
      { id: 'checklist:puppets/repair steps', kind: 'checklist', name: 'Repair steps', action: 'copy', detail: 'You changed this, so yours is kept. The new version is added beside it as "Repair steps (updated)".' },
      { id: 'gone:column:puppets/workshop notes', kind: 'column', name: 'Workshop notes', action: 'gone', detail: 'No longer in the template. Left as it is.' },
    ] },
    { listKey: 'puppeteers', listName: 'Puppeteers', items: [
      { id: 'rule:puppeteers/safety talk every two years', kind: 'rule', name: 'Safety talk every two years', action: 'kept', canTake: true, detail: 'You changed this, so yours is kept. The template now suggests every 12 months.' },
      { id: 'column:puppeteers/phone', kind: 'column', name: 'Phone', action: 'cannot', detail: "An update never changes a column's kind, so it stays as it is." },
    ] },
  ],
})
const result = { backupPath: '/data/backups/pulse-before-update-20261127-120000.pulse-backup', undoToken: '33333333-3333-4333-8333-333333333333', added: 9, changed: 6, copies: 2, warnings: [] }

let offer: 'update' | 'byName' | 'same' | 'none' = 'update'
let byName = false
beforeEach(() => {
  setWords({})
  offer = 'update'
  byName = false
  toastMock.error.mockReset()
  useUndoStore.getState().clear()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.STARTER_PREVIEW) return Promise.resolve({ ok: true, data: preview(offer) })
    if (channel === IPC.STARTER_UPDATE_PLAN) return Promise.resolve({ ok: true, data: plan(byName) })
    if (channel === IPC.STARTER_UPDATE_APPLY) return Promise.resolve({ ok: true, data: result })
    if (channel === IPC.STARTER_UPDATE_UNDO) return Promise.resolve({ ok: true, data: true })
    return Promise.resolve({ ok: true, data: [] })
  })
})

const renderDialog = (onClose = vi.fn()) =>
  render(<MemoryRouter><ApplyStarterDialog mode="add" initial={{ source, summary }} onClose={onClose} /></MemoryRouter>)

describe('updating a setup from a newer template file', () => {
  it('offers "Update this setup…" first, with adding as new lists the second choice', async () => {
    renderDialog()
    const card = await screen.findByTestId('starter-update-offer')
    expect(card.textContent).toMatch(/version 2 of the template your setup came from \(yours is version 1\)/)
    expect(within(card).getByRole('button', { name: 'Update this setup…' }).className).toMatch(/btn-primary/)
    expect(screen.getByRole('button', { name: 'Add as new lists' }).className).toMatch(/btn-secondary/)
  })

  it("doesn't offer it for the same version or a template this setup didn't come from", async () => {
    offer = 'same'
    const { unmount } = renderDialog()
    expect(await screen.findByTestId('starter-version-note')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Update this setup…' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy()
    unmount()
    offer = 'none'
    renderDialog()
    expect(await screen.findByRole('button', { name: 'Add' })).toBeTruthy()
    expect(screen.queryByTestId('starter-update-offer')).toBeNull()
  })

  it('shows the plan by list before anything changes, then updates with the switches chosen', async () => {
    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Update this setup…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update this setup' })
    expect(await within(dialog).findByText('From version 1 to version 2 of “Puppet workshop”.')).toBeTruthy()
    expect(within(dialog).getByText('Shows: a new list for each performance.')).toBeTruthy()
    expect(within(dialog).getByRole('region', { name: 'Puppets' })).toBeTruthy()
    expect(within(dialog).getByRole('region', { name: 'Puppeteers' })).toBeTruthy()
    for (const text of ['Will be added', 'Will be updated', 'No longer in the template', 'Stays as it is']) expect(within(dialog).getByText(text)).toBeTruthy()
    expect(within(dialog).getByText(/Repair steps \(updated\)/)).toBeTruthy()
    expect(within(dialog).getByText(/Nothing you entered changes/)).toBeTruthy()
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.STARTER_UPDATE_APPLY, expect.anything(), expect.anything())

    const take = within(dialog).getByRole('switch', { name: /Use the template's version of “Safety talk every two years” instead/ })
    expect(take.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(take)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_UPDATE_APPLY, source, { take: ['rule:puppeteers/safety talk every two years'] }))

    expect((await screen.findByTestId('update-backup-path')).textContent).toBe(result.backupPath)
    expect(screen.getByText(/9 added, 6 updated, 2 new versions added beside yours/)).toBeTruthy()
    // One Undo step for the whole update
    expect(useUndoStore.getState().undoStack.map(i => i.description)).toEqual(['Updated the setup from “Puppet workshop”'])
    fireEvent.click(screen.getByRole('button', { name: 'Undo the update' }))
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_UPDATE_UNDO, result.undoToken))
    expect(await screen.findByRole('heading', { name: 'Update undone' })).toBeTruthy()
    expect(useUndoStore.getState().undoStack).toHaveLength(0)
    expect(useUndoStore.getState().redoStack).toHaveLength(1)
    expect(useUndoStore.getState().toast).toBeNull()
    await act(async () => { await useUndoStore.getState().redo() })
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_UPDATE_REDO, result.undoToken)
    expect(screen.getByRole('heading', { name: 'Your setup is updated' })).toBeTruthy()
  })

  it('does not repeat a toast Undo in progress or undo a newer change', async () => {
    let finish!: (r: unknown) => void
    const pending = new Promise(resolve => { finish = resolve })
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === IPC.STARTER_UPDATE_UNDO ? pending : base(channel, ...args))
    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Update this setup…' }))
    await screen.findByTestId('update-plan')
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    const undo = await screen.findByRole('button', { name: 'Undo the update' }) as HTMLButtonElement
    act(() => { void useUndoStore.getState().undoFromToast() })
    expect(undo.disabled).toBe(true)
    fireEvent.click(undo)
    expect(mockInvoke.mock.calls.filter(c => c[0] === IPC.STARTER_UPDATE_UNDO)).toHaveLength(1)
    await act(async () => { finish({ ok: false, error: 'Please try again.' }) })
    expect(undo.disabled).toBe(false)
    expect(screen.queryByRole('heading', { name: 'Update undone' })).toBeNull()
    const newer = vi.fn()
    act(() => { useUndoStore.getState().push({ ...useUndoStore.getState().undoStack[0]!, id: 'newer', undo: newer }) })
    expect(undo.disabled).toBe(true)
    fireEvent.click(undo)
    expect(newer).not.toHaveBeenCalled()
    expect(mockInvoke.mock.calls.filter(c => c[0] === IPC.STARTER_UPDATE_UNDO)).toHaveLength(1)
  })

  it('a setup from before Pulse kept track says it matched by name, list by list', async () => {
    offer = 'byName'
    byName = true
    renderDialog()
    expect((await screen.findByTestId('starter-update-offer')).textContent).toMatch(/lists with the same names/)
    fireEvent.click(screen.getByRole('button', { name: 'Update this setup…' }))
    expect((await screen.findByTestId('update-by-name')).textContent).toMatch(/matched your lists and columns by their names/)
    expect(screen.getByText('Matched to your list with this name.')).toBeTruthy()
    expect(screen.getByText('Version 2 of “Puppet workshop”.')).toBeTruthy()
    const update = screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement
    expect(update.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the matches/ }))
    expect(update.disabled).toBe(false)
  })

  it('checks a change to the workspace name and terms separately for adding and updating', async () => {
    const review = { token: '1'.repeat(64), currentName: 'North Stage', currentTerms: 'Existing terms' }
    const next = { ...summary, madeFor: 'South Stage', terms: 'New terms' }
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.STARTER_PREVIEW) return Promise.resolve({ ok: true, data: { ...preview('update'), review, summary: next } })
      if (channel === IPC.STARTER_UPDATE_PLAN) return Promise.resolve({ ok: true, data: { ...plan(), review: { ...review, token: '2'.repeat(64) } } })
      if (channel === IPC.STARTER_UPDATE_APPLY) return Promise.resolve({ ok: true, data: result })
      return Promise.resolve({ ok: true, data: [] })
    })
    render(<MemoryRouter><ApplyStarterDialog mode="add" initial={{ source, summary: next }} onClose={() => {}} /></MemoryRouter>)
    const add = await screen.findByRole('button', { name: 'Add as new lists' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    expect(screen.getByText('North Stage')).toBeTruthy()
    expect(screen.getByText('Existing terms')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the name/ }))
    expect(add.disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Update this setup…' }))
    const check = await screen.findByRole('checkbox', { name: /I checked the name/ })
    const update = screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement
    expect(update.disabled).toBe(true)
    fireEvent.click(check)
    expect(update.disabled).toBe(false)
    fireEvent.click(update)
    await screen.findByTestId('update-done')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.STARTER_UPDATE_APPLY, source, expect.objectContaining({ reviewed: '2'.repeat(64) }))
  })

  it('says why when the update fails, and stays on the plan', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.STARTER_PREVIEW) return Promise.resolve({ ok: true, data: preview('update') })
      if (channel === IPC.STARTER_UPDATE_PLAN) return Promise.resolve({ ok: true, data: plan() })
      if (channel === IPC.STARTER_UPDATE_APPLY) return Promise.resolve({ ok: false, error: "Pulse couldn't make a backup first, so your setup wasn't changed. The backup drive is full." })
      return Promise.resolve({ ok: true, data: [] })
    })
    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Update this setup…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringMatching(/backup drive is full/)))
    expect(screen.getByTestId('update-plan')).toBeTruthy()
  })

  it('shows "Made for …" and collapsible license terms when the template carries them', async () => {
    const withMeta = { ...summary, madeFor: 'Riverside Clinic', terms: 'Use within one office only.' }
    render(<MemoryRouter><ApplyStarterDialog mode="add" initial={{ source, summary: withMeta as typeof summary }} onClose={vi.fn()} /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Update this setup…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update this setup' })
    expect(within(dialog).getByTestId('update-made-for').textContent).toBe('Made for Riverside Clinic')
    const terms = within(dialog).getByTestId('update-terms') as HTMLDetailsElement
    expect(terms.open).toBe(false)
    expect(within(terms).getByText('License terms for this setup')).toBeTruthy()
    const body = terms.querySelector('p')!
    expect(body.textContent).toBe('Use within one office only.')
    expect(body.className).toContain('max-h-40')
    expect(body.className).toContain('overflow-y-auto')
  })
})
