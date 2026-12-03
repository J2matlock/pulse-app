// @vitest-environment jsdom
/** vCard import: cards already in the directory start unticked, and the whole import is one Undo step. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const invoke = vi.fn(async (channel: string, ..._args: unknown[]): Promise<{ ok: boolean; data?: unknown }> => {
  switch (channel) {
    case 'app:show-file-dialog': return { ok: true, data: { canceled: false, filePaths: ['/home/me/contacts.vcf'] } }
    case 'contacts:import-vcf': return { ok: true, data: [{ name: 'Dr. Lee', _duplicate: true }, { name: 'Dr. New' }] }
    case 'contacts:confirm-import-vcf': return { ok: true, data: { count: 1, ids: [41] } }
    case 'contacts:delete-many': return { ok: true, data: { token: 'tok' } }
    default: return { ok: true, data: [] }
  }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

import { ContactImportExport } from '../../../../src/renderer/components/contacts/ContactImportExport'
import { useUndoStore } from '../../../../src/renderer/stores/undoStore'
import { setWords } from '../../vocabFixture'

beforeEach(() => {
  setWords()
  invoke.mockClear()
  useUndoStore.getState().clear()
})

describe('ContactImportExport import', () => {
  it('leaves cards already in the directory unticked and says why; the import can be undone in one step', async () => {
    render(<ContactImportExport open mode="import" onClose={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose a vCard file to import' })) })
    expect(screen.getByText('Already in your providers')).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'Select Dr. Lee' }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: 'Select Dr. New' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(/One is already in your providers/)).toBeTruthy()
    expect(screen.getByText('Import 1 provider')).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import selected providers' })) })
    expect(invoke).toHaveBeenCalledWith('contacts:confirm-import-vcf', [{ name: 'Dr. New' }])
    expect(useUndoStore.getState().toast?.description).toBe('Imported 1 provider')
    await act(async () => { await useUndoStore.getState().undo() })
    expect(invoke).toHaveBeenCalledWith('contacts:delete-many', [41])
  })
})
