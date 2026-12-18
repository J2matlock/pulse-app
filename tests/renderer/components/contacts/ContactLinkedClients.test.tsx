// @vitest-environment jsdom
/** The unlink button shows when it has keyboard focus, is named, and is a 44px target (Q-102, A29-11). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import toast from 'react-hot-toast'
import { CONTACT_TEXT_LIMIT, CONTACT_TEXT_TOO_LONG } from '../../../../src/shared/contactLimits'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
Object.defineProperty(window, 'api', { value: { invoke: vi.fn(async () => ({ ok: true, data: [] })), on: () => () => {} }, writable: true, configurable: true })

import { ContactLinkedClients } from '../../../../src/renderer/components/contacts/ContactLinkedClients'
import { useContactsStore } from '../../../../src/renderer/stores/contactsStore'
import { useGridStore } from '../../../../src/renderer/stores/gridStore'
import { setWords } from '../../vocabFixture'

beforeEach(() => {
  setWords()
  useGridStore.setState({ rows: [], columns: [], grids: [], activeGridId: 1 } as never)
  useContactsStore.setState({
    clientLinks: [{ id: 7, provider_id: 3, row_id: 10, grid_id: 1, client_name: 'Maria Garcia', grid_name: 'Intake', linked_at: '2026-03-01 10:00:00', notes: null }],
  } as never)
})

describe('ContactLinkedClients unlink button', () => {
  it('is named after the person, shows on keyboard focus and has a 44px click area', () => {
    render(<MemoryRouter><ContactLinkedClients providerId={3} /></MemoryRouter>)
    const unlink = screen.getByRole('button', { name: 'Unlink Maria Garcia' })
    expect(unlink.className).toContain('opacity-0')
    expect(unlink.className).toContain('focus-visible:opacity-100')
    expect(unlink.className).toContain('hit-44')
  })
})

describe('ContactLinkedClients picker', () => {
  it('typing a name searches every list, and links a record of a list that is not open', async () => {
    const invoke = window.api.invoke as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => channel === 'search:clients-cross-grid'
      ? { ok: true, data: [{ rowId: 55, gridId: 2, gridName: 'Units', clientName: 'Unit 12B' }] }
      : { ok: true, data: [] })
    const linkClient = vi.fn(async () => {})
    useContactsStore.setState({ linkClient } as never)
    render(<MemoryRouter><ContactLinkedClients providerId={3} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /^Link a client/ }))
    fireEvent.change(screen.getByPlaceholderText(/Search clients/), { target: { value: 'Unit' } })
    await act(async () => { await new Promise(r => setTimeout(r, 10)) })
    expect(screen.getByText('Units')).toBeTruthy()
    fireEvent.click(screen.getByText('Unit 12B'))
    const input = screen.getByPlaceholderText('Notes (optional)')
    fireEvent.change(input, { target: { value: 'x'.repeat(CONTACT_TEXT_LIMIT + 1) } })
    fireEvent.click(screen.getByRole('button', { name: 'Link Client' }))
    expect(toast.error).toHaveBeenCalledWith(CONTACT_TEXT_TOO_LONG)
    expect(linkClient).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Link Client' })) })
    expect(linkClient).toHaveBeenCalledWith(3, 55, 2, undefined)
  })

  it('a link that fails says so and leaves the picker open', async () => {
    useGridStore.setState({ rows: [{ row_id: 20, is_active: 1, col_1: 'Ana Ruiz' }], columns: [{ id: 1, grid_id: 1, name: 'Name', is_name_column: 1, column_type: 'text' }] } as never)
    const linkClient = vi.fn(async () => { throw new Error('nope') })
    useContactsStore.setState({ linkClient } as never)
    render(<MemoryRouter><ContactLinkedClients providerId={3} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /^Link a client/ }))
    fireEvent.click(screen.getByText('Ana Ruiz'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Link Client' })) })
    expect(toast.error).toHaveBeenCalled()
    expect(screen.getByPlaceholderText(/Search clients/)).toBeTruthy()
  })
})
