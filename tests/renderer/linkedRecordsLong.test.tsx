// @vitest-environment jsdom
/** Linked blocks on a record's page that grow long: closing a block, showing five, and the order. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

const type = { id: 9, from_grid_id: 4, to_grid_id: 2, label_forward: 'Member', label_backward: 'Dues', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Dues', to_grid_name: 'Members' }
const other = { id: 10, from_grid_id: 5, to_grid_id: 2, label_forward: 'Member', label_backward: 'Loans', cardinality: 'many_to_one', created_at: '', from_grid_name: 'Loans', to_grid_name: 'Members' }
// Main sends names in order; ids rise with the day each was added
const dues = ['D-01', 'D-02', 'D-03', 'D-04', 'D-05', 'D-06', 'D-07', 'D-08'].map((display_name, i) => ({ row_id: 101 + i, grid_id: 4, display_name, is_active: 1 }))
const links = [
  { type, direction: 'backward', label: 'Dues', other_grid_id: 4, other_grid_name: 'Dues', single: false, records: dues },
  { type: other, direction: 'backward', label: 'Loans', other_grid_id: 5, other_grid_name: 'Loans', single: false, records: [
    { row_id: 201, grid_id: 5, display_name: 'Atlas', is_active: 1 }, { row_id: 202, grid_id: 5, display_name: 'Zebra book', is_active: 1 },
  ] },
]
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'links:get') return { ok: true, data: links }
  // The second-oldest one is late: it must not hide behind "Show all"
  if (channel === 'deadlines:get') return { ok: true, data: [{ row_id: 102, column_name: 'Reminder', daysUntil: -3, state: 'overdue' }] }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { LinkedRecords, LINKED_SHOWN } from '../../src/renderer/components/profile/LinkedRecords'
import { setWords } from './vocabFixture'

beforeEach(() => { setWords(); invoke.mockClear(); localStorage.clear() })

async function show() {
  render(<MemoryRouter><LinkedRecords rowId={5} name="Ada" /></MemoryRouter>)
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}
const names = (block: HTMLElement) => within(block).queryAllByRole('button', { name: /^(D-\d\d|Atlas|Zebra book)$/ }).map(b => b.textContent)

describe('a long linked block', () => {
  it('shows five, the late one first and then the newest, and "Show all" brings the rest', async () => {
    await show()
    const block = screen.getByRole('region', { name: 'Dues' })
    expect(LINKED_SHOWN).toBe(5)
    expect(names(block)).toEqual(['D-02', 'D-08', 'D-07', 'D-06', 'D-05'])
    expect(within(block).getByText('Showing 5 of 8')).toBeTruthy()
    fireEvent.click(within(block).getByRole('button', { name: 'Show all 8' }))
    expect(names(block)).toEqual(['D-02', 'D-08', 'D-07', 'D-06', 'D-05', 'D-04', 'D-03', 'D-01'])
    fireEvent.click(within(block).getByRole('button', { name: 'Show only 5' }))
    expect(names(block)).toHaveLength(5)
  })

  it('can be put in A to Z order, and the choice is still there on the next record', async () => {
    await show()
    fireEvent.click(within(screen.getByRole('region', { name: 'Dues' })).getByRole('button', { name: 'Order: newest first' }))
    expect(names(screen.getByRole('region', { name: 'Dues' }))).toEqual(['D-02', 'D-01', 'D-03', 'D-04', 'D-05'])
    cleanup()
    await show()
    const block = screen.getByRole('region', { name: 'Dues' })
    expect(within(block).getByRole('button', { name: 'Order: A to Z' })).toBeTruthy()
    expect(names(block)).toEqual(['D-02', 'D-01', 'D-03', 'D-04', 'D-05'])
  })

  it('a short block keeps its order and has no extra buttons', async () => {
    await show()
    const block = screen.getByRole('region', { name: 'Loans' })
    expect(names(block)).toEqual(['Atlas', 'Zebra book'])
    expect(within(block).queryByRole('button', { name: /Show all|Order:/ })).toBeNull()
  })
})

describe('closing a linked block', () => {
  it('hides its records, keeps the count and says something inside is late, and stays closed next time', async () => {
    await show()
    const heading = within(screen.getByRole('region', { name: 'Dues' })).getByRole('button', { name: 'Dues (8)' })
    expect(heading.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(heading)
    const block = screen.getByRole('region', { name: 'Dues' })
    expect(names(block)).toEqual([])
    expect(within(block).getByRole('button', { name: 'Dues (8)' }).getAttribute('aria-expanded')).toBe('false')
    expect(within(block).getByText('1 with something due or late')).toBeTruthy()
    // The other block is untouched
    expect(names(screen.getByRole('region', { name: 'Loans' }))).toEqual(['Atlas', 'Zebra book'])
    cleanup()
    await show()
    expect(names(screen.getByRole('region', { name: 'Dues' }))).toEqual([])
    fireEvent.click(within(screen.getByRole('region', { name: 'Dues' })).getByRole('button', { name: 'Dues (8)' }))
    expect(names(screen.getByRole('region', { name: 'Dues' }))).toHaveLength(5)
  })

  it('opens while a new one is being added from it, so the box can be seen', async () => {
    await show()
    const block = screen.getByRole('region', { name: 'Loans' })
    fireEvent.click(within(block).getByRole('button', { name: 'Loans (2)' }))
    expect(names(block)).toEqual([])
    fireEvent.click(within(block).getByRole('button', { name: /New/ }))
    expect(within(block).getByLabelText('New in Loans: name')).toBeTruthy()
    expect(names(block)).toEqual(['Atlas', 'Zebra book'])
  })
})
