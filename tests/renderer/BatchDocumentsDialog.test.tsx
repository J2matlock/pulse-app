// @vitest-environment jsdom
/** Print documents or labels (W10 §3.1–3.2): picks who, template and page; reports unknown placeholders. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('../../src/renderer/utils/exportNotice', () => ({ noteUnencryptedExport: vi.fn() }))
const preview = vi.hoisted(() => ({ value: null as null | { count: number; unknown: string[]; error?: string } }))
const templates = vi.hoisted(() => ({ value: [{ id: 3, name: 'Service reminder' }] as Array<{ id: number; name: string }> }))
const otherList = vi.hoisted(() => ({ ids: [] as number[] }))
let needsReview = false
const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
  if (channel === 'letter-template:for-list') return { ok: true, data: templates.value.map(x => ({ template: x, ...(otherList.ids.includes(x.id) ? { fit: 'other', list_id: 9, list_name: 'Vendors' } : { fit: 'here' }) })) }
  if (channel === 'documents:batch' && needsReview) {
    if (_args[3] !== 'reviewed') return { ok: true, data: { review: { count: 1, total: 2, token: 'reviewed' } } }
    return { ok: true, data: { filePath: '/tmp/x.pdf', count: 2, unknown: [] } }
  }
  if (channel === 'documents:batch') return { ok: true, data: { filePath: '/tmp/x.pdf', count: 2, unknown: ['{{oops}}'] } }
  if (channel === 'documents:labels') return { ok: true, data: { filePath: '/tmp/l.pdf', count: 2, skipped: 0 } }
  if (channel === 'documents:batch-preview') return { ok: true, data: preview.value }
  if (channel === 'grid:get' && _args[0] === 8) return { ok: true, data: { columns: [
    { id: 21, grid_id: 8, name: 'Owner', column_type: 'text', config: '{}' },
    { id: 22, grid_id: 8, name: 'Mailing address', column_type: 'address', config: '{}' },
  ], hiddenColumns: [] } }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { BatchDocumentsDialog } from '../../src/renderer/components/documents/BatchDocumentsDialog'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import type { Column } from '../../src/shared/types'
import { setWords } from './vocabFixture'

beforeEach(() => {
  setWords(); invoke.mockClear(); preview.value = null; needsReview = false
  templates.value = [{ id: 3, name: 'Service reminder' }]; otherList.ids = []
  useGridStore.setState({ columns: [
    { id: 1, grid_id: 7, name: 'Vehicle', column_type: 'text', config: '{}' },
    { id: 2, grid_id: 7, name: 'Address', column_type: 'address', config: '{}' },
  ] as Column[], hiddenColumns: [] } as never)
})

describe('printing documents', () => {
  it('makes postcards for the selected records and lists unknown placeholders', async () => {
    const onClose = vi.fn()
    render(<BatchDocumentsDialog gridId={7} rowIds={[11, 12]} onClose={onClose} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(screen.getByLabelText('The 2 selected')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Postcards/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make PDF' })) })
    expect(invoke).toHaveBeenCalledWith('documents:batch', 3, { gridId: 7, rowIds: [11, 12] }, 'postcard')
    expect(screen.getByRole('status').textContent).toMatch(/\{\{oops\}\}/)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('opened as reminder letters: named so, and starts on the reminder template (UX D-11)', async () => {
    templates.value = [{ id: 1, name: 'Welcome letter' }, { id: 3, name: 'Service reminder' }]
    render(<BatchDocumentsDialog gridId={7} title="Print reminder letters" preferTemplate="Reminder" onClose={vi.fn()} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(screen.getByRole('heading', { name: /^Print reminder letters/ })).toBeTruthy()
    expect((screen.getByLabelText('Template') as HTMLSelectElement).value).toBe('3')
  })

  it('groups the templates: ones that fit this list, then ones written for another list', async () => {
    templates.value = [{ id: 1, name: 'Invoice reminder' }, { id: 3, name: 'Service reminder' }]
    otherList.ids = [1]
    render(<BatchDocumentsDialog gridId={7} onClose={vi.fn()} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(invoke).toHaveBeenCalledWith('letter-template:for-list', 7)
    const select = screen.getByLabelText('Template') as HTMLSelectElement
    expect(Array.from(select.querySelectorAll('optgroup')).map(g => [g.label, Array.from(g.querySelectorAll('option')).map(o => o.textContent)])).toEqual([
      ['Letters that fit this caseload', ['Service reminder']],
      ['Written for another caseload', ['Invoice reminder — written for Vendors']],
    ])
    // Opens on the first one that fits, not the first in the library
    expect(select.value).toBe('3')
  })

  it('makes address labels for everyone', async () => {
    const onClose = vi.fn()
    render(<BatchDocumentsDialog gridId={7} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Address labels' }))
    fireEvent.click(screen.getByLabelText(/Avery 5163/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make PDF' })) })
    expect(invoke).toHaveBeenCalledWith('documents:labels', { gridId: 7 }, 2, 'avery-5163')
    expect(onClose).toHaveBeenCalled()
  })

  it('says how many it makes and warns about unknown tags before saving (audit X-37)', async () => {
    preview.value = { count: 14, unknown: ['{{oops}}'] }
    render(<BatchDocumentsDialog gridId={7} onClose={vi.fn()} />)
    await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    expect(screen.getByText('This makes 14 documents.')).toBeTruthy()
    expect(screen.getByText(/\{\{oops\}\}/)).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('documents:batch', expect.anything(), expect.anything(), expect.anything())
  })

  it('choosing another list from the Letters page uses that list\'s address column', async () => {
    useGridStore.setState({ grids: [{ id: 7, name: 'Vehicles' }, { id: 8, name: 'Owners' }] } as never)
    const onClose = vi.fn()
    render(<BatchDocumentsDialog gridId={7} pickList onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Address labels' }))
    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: '8' } })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(screen.queryByText(/no address column/i)).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make PDF' })) })
    expect(invoke).toHaveBeenCalledWith('documents:labels', { gridId: 8 }, 22, 'avery-5160')
  })

  it('won\'t make an empty PDF', async () => {
    preview.value = { count: 0, unknown: [] }
    render(<BatchDocumentsDialog gridId={7} onClose={vi.fn()} />)
    await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    expect(screen.getByText(/Nobody matches/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Make PDF' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

it('lets people go back before saving or explicitly approve this batch', async () => {
  needsReview = true
  const onClose = vi.fn()
  render(<BatchDocumentsDialog gridId={7} rowIds={[11, 12]} onClose={onClose} />)
  await screen.findByText('Service reminder')
  const make = screen.getByRole('button', { name: 'Make PDF' })
  await waitFor(() => expect((make as HTMLButtonElement).disabled).toBe(false))
  await act(async () => { fireEvent.click(make) })
  expect(invoke).toHaveBeenCalledWith('documents:batch', 3, { gridId: 7, rowIds: [11, 12] }, 'letter')
  const prompt = await screen.findByRole('dialog', { name: 'Save with unfinished text?' })
  expect(prompt.textContent).toContain('1 of 2 documents')
  fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))
  expect(onClose).not.toHaveBeenCalled()
  expect(invoke.mock.calls.filter(([c]) => c === 'documents:batch')).toHaveLength(1)
  fireEvent.click(make)
  const approve = await screen.findByRole('button', { name: 'Save PDF as written' })
  await act(async () => { fireEvent.click(approve) })
  expect(invoke).toHaveBeenCalledWith('documents:batch', 3, { gridId: 7, rowIds: [11, 12] }, 'letter', 'reviewed')
  expect(onClose).toHaveBeenCalledTimes(1)
})
