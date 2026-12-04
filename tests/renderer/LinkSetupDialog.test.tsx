// @vitest-environment jsdom
/** "Link to another list" (W04 §7.1): suggested names from each list's words, how many, columns; edit and remove. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const defaultInvoke = async (channel: string, ..._args: unknown[]) => {
  if (channel === 'links:type-count') return { ok: true, data: 4 }
  if (channel === 'links:types-get-all') return { ok: true, data: [] }
  return { ok: true, data: {} }
}
const invoke = vi.fn(defaultInvoke)
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { LinkSetupDialog } from '../../src/renderer/components/links/LinkSetupDialog'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { useWorkspaceStore } from '../../src/renderer/stores/workspaceStore'
import { IPC } from '../../src/shared/ipc-channels'
import { setWords } from './vocabFixture'

beforeEach(() => {
  setWords()
  invoke.mockClear()
  invoke.mockImplementation(defaultInvoke)
  useGridStore.setState({ activeGridId: null, grids: [{ id: 3, name: 'Vehicles' }, { id: 2, name: 'Customers' }] } as never)
  useWorkspaceStore.setState({ gridVocab: {
    3: { record: { one: 'vehicle', many: 'vehicles', article: 'a' } },
    2: { record: { one: 'customer', many: 'customers', article: 'a' } },
  } } as never)
})

describe('setting up a link', () => {
  it('suggests names from each list\'s words and adds the link with its columns', async () => {
    const onClose = vi.fn()
    render(<LinkSetupDialog mode="create" gridId={3} onClose={onClose} />)
    expect((screen.getByLabelText('Link Vehicles to') as HTMLSelectElement).value).toBe('2')
    expect((screen.getByLabelText('Name on Vehicles') as HTMLInputElement).value).toBe('Customer')
    expect((screen.getByLabelText('Name on Customers') as HTMLInputElement).value).toBe('Vehicles')
    expect(screen.getByLabelText('Each vehicle has one customer; a customer can have several vehicles')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Name on Vehicles'), { target: { value: 'Owner' } })
    fireEvent.click(screen.getByLabelText(/Each vehicle can have several customers/))
    fireEvent.click(screen.getByLabelText('Also show it as a column on Customers'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add link' })) })
    expect(invoke).toHaveBeenCalledWith(IPC.LINK_SETUP,
      { from_grid_id: 3, to_grid_id: 2, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_many' },
      { showOnOther: false, logChanges: true })
    expect(onClose).toHaveBeenCalled()
  })

  it('edits names and removes the link after saying how many links go', async () => {
    const type = { id: 7, from_grid_id: 3, to_grid_id: 2, label_forward: 'Owner', label_backward: 'Vehicles', cardinality: 'many_to_one' as const, created_at: '', from_grid_name: 'Vehicles', to_grid_name: 'Customers' }
    render(<LinkSetupDialog mode="edit" type={type} onClose={vi.fn()} />)
    expect((screen.getByLabelText('Name on Vehicles') as HTMLInputElement).value).toBe('Owner')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove this link…' })) })
    const confirm = screen.getByRole('alertdialog', { name: 'Remove this link?' })
    expect(within(confirm).getByText(/removes 4 links between Vehicles and Customers/)).toBeTruthy()
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Remove link' })) })
    expect(invoke).toHaveBeenCalledWith(IPC.LINK_TYPE_DELETE, 7)
  })

  it('supports one-to-many from the parent side by reversing into many_to_one, shows live visual preview, and keeps initialForwardName', async () => {
    const onClose = vi.fn()
    render(<LinkSetupDialog mode="create" gridId={2} initialForwardName="Fleet" onClose={onClose} />)
    expect((screen.getByLabelText('Name on Customers') as HTMLInputElement).value).toBe('Fleet')
    expect(screen.getByTestId('link-visual-preview').textContent).toContain('Column: Fleet')
    fireEvent.click(screen.getByLabelText('One customer has several vehicles; each vehicle belongs to one customer'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add link' })) })
    expect(invoke).toHaveBeenCalledWith(
      IPC.LINK_SETUP,
      { from_grid_id: 3, to_grid_id: 2, label_forward: 'Customer', label_backward: 'Fleet', cardinality: 'many_to_one' },
      { showOnOther: true, logChanges: true },
    )
    expect(onClose).toHaveBeenCalled()
  })

  // Main answers LINK_SETUP with { type, columnIds }: the id is the new link type's
  it('adds the count column on the parent list with the column-create arguments in order', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'links:setup') return { ok: true, data: { type: { id: 11 }, columnIds: [41, 42] } }
      if (channel === 'links:types-get-all') return { ok: true, data: [] }
      return { ok: true, data: {} }
    })
    const onClose = vi.fn()
    render(<LinkSetupDialog mode="create" gridId={3} onClose={onClose} />)
    fireEvent.click(screen.getByLabelText(/Also add a count column/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add link' })) })
    expect(invoke).toHaveBeenCalledWith(IPC.COLUMN_CREATE, 2, 'Vehicles count', 'summary',
      JSON.stringify({ summary: { link_type_id: 11, direction: 'backward', show: 'count' } }))
    expect(onClose).toHaveBeenCalled()
  })

  it('says so when the count column could not be added, and still closes (the link is made)', async () => {
    const toast = (await import('react-hot-toast')).default as unknown as { error: ReturnType<typeof vi.fn> }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'links:setup') return { ok: true, data: { type: { id: 11 }, columnIds: [41, 42] } }
      if (channel === 'column:create') return { ok: false, error: 'Invalid ID' }
      if (channel === 'links:types-get-all') return { ok: true, data: [] }
      return { ok: true, data: {} }
    })
    const onClose = vi.fn()
    render(<LinkSetupDialog mode="create" gridId={3} onClose={onClose} />)
    fireEvent.click(screen.getByLabelText(/Also add a count column/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add link' })) })
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/link is set up, but we couldn't add the “Vehicles count” column/))
    expect(onClose).toHaveBeenCalled()
  })
})
