// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

// ── Global mocks ────────────────────────────────────────────────────────────

const mockInvoke = vi.fn().mockResolvedValue({ ok: true, data: null })
const mockOn = vi.fn().mockReturnValue(vi.fn())
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: mockOn },
  writable: true,
})

// ── Module mocks ────────────────────────────────────────────────────────────

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  motion: {
    div: React.forwardRef((props: Record<string, unknown>, ref: React.Ref<HTMLDivElement>) => {
      const { variants, initial, animate, exit, ...rest } = props
      return <div ref={ref} {...rest} />
    }),
  },
}))

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)

vi.mock('../../../../src/renderer/utils/animations', () => ({
  backdropVariants: {},
  modalPanelVariants: {},
}))

vi.mock('../../../../src/renderer/hooks/useFocusTrap', () => ({
  useFocusTrap: vi.fn(),
}))

// ── Component import ────────────────────────────────────────────────────────

import { ImportWizard } from '../../../../src/renderer/components/grid/ImportWizard'
import { splitWarning } from '../../../../src/renderer/components/grid/importWizardShared'
import { useAlertStore } from '../../../../src/renderer/stores/alertStore'
import { useWorkspaceStore } from '../../../../src/renderer/stores/workspaceStore'
import { setWords } from '../../vocabFixture'

beforeEach(() => { setWords() })

describe('ImportWizard', () => {
  let onClose: ReturnType<typeof vi.fn>
  let onImported: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    onClose = vi.fn()
    onImported = vi.fn()
  })

  it('renders nothing when open is false', () => {
    const { container } = render(
      <ImportWizard open={false} gridId={1} onClose={onClose} onImported={onImported} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders dialog when open is true', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('renders Import Clients title', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    expect(screen.getByText('Import Clients')).toBeTruthy()
  })

  it('renders file selection step with browse area', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    expect(screen.getByText(/Drop a CSV or Excel file here/)).toBeTruthy()
    expect(screen.getByText('Supports .csv and .xlsx')).toBeTruthy()
  })

  it('renders step indicator with Choose a file active', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    expect(screen.getByText('Choose a file')).toBeTruthy()
  })

  it('puts focus on the drop zone, not the ✕ (UX-A-33)', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    expect(document.activeElement).toBe(screen.getByLabelText('Click to browse for a file, or drop a file here'))
  })

  it('close button calls onClose', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    const closeBtn = screen.getByLabelText('Close')
    fireEvent.click(closeBtn)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('Escape key calls onClose', () => {
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('browse area triggers file dialog IPC', async () => {
    mockInvoke.mockResolvedValueOnce({ ok: true, data: { canceled: true, filePaths: [] } })
    render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
    const browseArea = screen.getByLabelText('Click to browse for a file, or drop a file here')
    fireEvent.click(browseArea)
    expect(mockInvoke).toHaveBeenCalled()
  })

  describe('ways in that used to fail (audit X-14, X-15, X-18)', () => {
    it('does not offer "Paste from clipboard", which could never work', () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      expect(screen.queryByText('Paste from clipboard')).toBeNull()
    })

    it('reads a dropped file through the preload path bridge', async () => {
      const pathForFile = vi.fn().mockReturnValue('/home/me/dropped.csv')
      Object.assign(window.api as object, { pathForFile })
      mockInvoke.mockResolvedValue({ ok: false, error: 'stop here' })
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      const file = new File(['Name\nAl'], 'dropped.csv', { type: 'text/csv' })
      fireEvent.drop(screen.getByLabelText('Click to browse for a file, or drop a file here'), { dataTransfer: { files: [file] } })
      await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('import:file-preview', '/home/me/dropped.csv', undefined, undefined))
      expect(pathForFile).toHaveBeenCalledWith(file)
    })

    it('explains how to convert an old .xls file', async () => {
      mockInvoke.mockResolvedValueOnce({ ok: true, data: { canceled: false, filePaths: ['/home/me/agency.xls'] } })
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      expect(await screen.findByText(/"Save As" → "Excel Workbook \(\.xlsx\)"/)).toBeTruthy()
      expect(mockInvoke).not.toHaveBeenCalledWith('import:file-preview', expect.anything(), undefined, undefined)
    })
  })

  describe('a full import', () => {
    const preview = {
      previewId: 'a'.repeat(64),
      sheets: ['Sheet1'], activeSheet: 0, headers: ['Name', 'Notes'],
      rows: [['Al', 'Called Tuesday']],
      detectedColumns: [
        { index: 0, originalName: 'Name', detectedType: 'text', samples: ['Al'] },
        { index: 1, originalName: 'Notes', detectedType: 'text', samples: ['Called Tuesday'] },
      ],
      detectedHeaderRow: 0, headerDetectionConfidence: 'high', rawRowCount: 2,
    }
    beforeEach(() => {
      mockInvoke.mockImplementation((channel: string) => {
        switch (channel) {
          case 'app:show-file-dialog': return Promise.resolve({ ok: true, data: { canceled: false, filePaths: ['/home/me/list.csv'] } })
          case 'import:file-preview': return Promise.resolve({ ok: true, data: preview })
          case 'import:detect-columns': return Promise.resolve({ ok: true, data: [{ sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 'create', newName: 'Notes', newType: 'text' }] })
          case 'grid:get': return Promise.resolve({ ok: true, data: { columns: [{ id: 7, name: 'Name', column_type: 'text' }] } })
          case 'import:file': return Promise.resolve({ ok: true, data: { imported: 3, skipped: 2, warnings: [], skippedNames: ['Maria Garcia', 'Bob Lee'] } })
          default: return Promise.resolve({ ok: true, data: null })
        }
      })
    })

    async function goToMapping() {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      fireEvent.click(screen.getByRole('button', { name: 'Match the columns myself instead' }))
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      fireEvent.click(await screen.findByRole('button', { name: /Next/ }))
      await screen.findByText(/Choose where each column in your file goes/)
    }

    it('keeps a Notes column whole, and says why', async () => {
      await goToMapping()
      expect(screen.getByText('Notes come in as a notes column, so long text is kept whole.')).toBeTruthy()
      const selects = screen.getAllByRole('combobox') as HTMLSelectElement[]
      expect(selects.some(s => s.value === 'create')).toBe(true)
      expect(selects.some(s => s.value === 'skip')).toBe(false)
    })

    it('names column types in plain words, not "currency" or "checkbox" (polish R5)', async () => {
      await goToMapping()
      expect(screen.getAllByRole('option', { name: 'Money ($)' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Dropdown' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Status (colored)' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Tags' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Web link' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Address' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Auto number (0001, 0002…)' }).length).toBeGreaterThan(0)
      expect(screen.queryByRole('option', { name: 'currency' })).toBeNull()
    })

    it('a developer error from the import becomes a plain sentence (polish R5)', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
        channel === 'import:file' ? Promise.resolve({ ok: false, error: 'Invalid grid ID' }) : base(channel, ...args))
      await goToMapping()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      expect((await screen.findAllByText('The import failed. Please check your file and try again.')).length).toBeGreaterThan(0)
      expect(screen.queryByText('Invalid grid ID')).toBeNull()
    })

    it('can undo the import, moving the new records to Trash (audit X-19)', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
        if (channel === 'import:file') return Promise.resolve({ ok: true, data: { imported: 2, skipped: 0, warnings: [], skippedNames: [], newRowIds: [41, 42] } })
        if (channel === 'import:undo') return Promise.resolve({ ok: true, data: { moved: 2 } })
        return base(channel, ...args)
      })
      await goToMapping()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo this import' }))
      expect(await screen.findByText(/in the Trash, where they can be restored/)).toBeTruthy()
      expect(mockInvoke).toHaveBeenCalledWith('import:undo', 1, [41, 42])
    })

    it('keeps a Back button after a failed import', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
        channel === 'import:file' ? Promise.resolve({ ok: false, error: 'Invalid column type' }) : base(channel, ...args))
      await goToMapping()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      expect(await screen.findByText('Import failed')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /Back/ }))
      expect(await screen.findByText(/If a name is already in this/)).toBeTruthy()
    })

    it.each([
      ['the ✕ button', () => fireEvent.click(screen.getByLabelText('Close'))],
      ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ])('closing a finished import with %s still reports it, so the list reloads', async (_how, closeIt) => {
      await goToMapping()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      await screen.findByText(/We brought in 3 clients/)
      closeIt()
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ imported: 3 }))
      expect(onClose).toHaveBeenCalledOnce()
    })

    it('an undone import is reported as undone', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
        if (channel === 'import:file') return Promise.resolve({ ok: true, data: { imported: 2, skipped: 0, warnings: [], newRowIds: [41, 42] } })
        if (channel === 'import:undo') return Promise.resolve({ ok: true, data: { moved: 2 } })
        return base(channel, ...args)
      })
      await goToMapping()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo this import' }))
      await screen.findByText(/in the Trash, where they can be restored/)
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ undone: true }))
    })

    describe('hidden spreadsheet rows (AUDIT-127)', () => {
      function withHidden(extra: Record<string, unknown>) {
        const base = mockInvoke.getMockImplementation()!
        mockInvoke.mockImplementation((channel: string, ...args: unknown[]) =>
          channel === 'import:file-preview' ? Promise.resolve({ ok: true, data: { ...preview, ...extra } }) : base(channel, ...args))
      }
      async function openPreview() {
        render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
        fireEvent.click(screen.getByRole('button', { name: 'Match the columns myself instead' }))
        fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
        await screen.findByRole('button', { name: /Next/ })
      }
      async function runImport() {
        fireEvent.click(screen.getByRole('button', { name: /Next/ }))
        await screen.findByText(/Choose where each column in your file goes/)
        fireEvent.click(screen.getByRole('button', { name: /Next/ }))
        fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
        await screen.findByText(/We brought in 3/)
        const call = mockInvoke.mock.calls.find(c => c[0] === 'import:file')
        expect(call?.[1]).toMatchObject({ previewId: preview.previewId })
        return call?.[1] as { skipHiddenRows?: boolean }
      }

      it('counts hidden rows and columns, and imports them unless left out', async () => {
        withHidden({ hiddenRowCount: 3, hiddenColumns: ['Old code'] })
        await openPreview()
        expect(screen.getByText(/This spreadsheet has 3 hidden rows/)).toBeTruthy()
        expect(screen.getByText(/Hidden column in the spreadsheet: Old code/)).toBeTruthy()
        const box = screen.getByLabelText('Leave out 3 hidden rows') as HTMLInputElement
        expect(box.checked).toBe(false)
        expect((await runImport()).skipHiddenRows).toBe(false)
      })

      it('sends the choice to leave them out', async () => {
        withHidden({ hiddenRowCount: 1, hiddenColumns: [] })
        await openPreview()
        fireEvent.click(screen.getByLabelText('Leave out 1 hidden row'))
        expect((await runImport()).skipHiddenRows).toBe(true)
      })

      it('says nothing when nothing is hidden', async () => {
        withHidden({ hiddenRowCount: 0, hiddenColumns: [] })
        await openPreview()
        expect(screen.queryByText(/hidden/i)).toBeNull()
      })
    })

    it('numbers the steps a CSV shows 1 to 5, with no gap for the sheet step (UX-B-33)', async () => {
      await goToMapping()
      const current = document.querySelector('[aria-current="step"]')!
      expect(current.textContent).toContain('3')
      expect(current.textContent).toContain('Match columns')
      expect(screen.queryByText('Sheet')).toBeNull()
    })

    it('says where each column goes in plain words (UX-B-07)', async () => {
      await goToMapping()
      expect(screen.getByText('Column in your file')).toBeTruthy()
      expect(screen.getByText('Goes into')).toBeTruthy()
      expect(screen.getAllByRole('option', { name: 'A new column' }).length).toBeGreaterThan(0)
      expect(screen.getAllByRole('option', { name: 'Leave it out' }).length).toBeGreaterThan(0)
      expect(screen.queryByText('Map To')).toBeNull()
    })

    it('lists who was skipped as already here', async () => {
      await goToMapping()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      expect(await screen.findByText(/2 were already here, so they weren't added again: Maria Garcia, Bob Lee/)).toBeTruthy()
    })
  })

  describe('first and last name in separate columns (UX-A-07)', () => {
    const preview = {
      sheets: ['Sheet1'], activeSheet: 0, headers: ['First Name', 'Last Name', 'Phone'],
      rows: [['Alice', 'Johnson', '555-0100']],
      detectedColumns: [
        { index: 0, originalName: 'First Name', detectedType: 'text', samples: ['Alice'] },
        { index: 1, originalName: 'Last Name', detectedType: 'text', samples: ['Johnson'] },
        { index: 2, originalName: 'Phone', detectedType: 'phone', samples: ['555-0100'] },
      ],
      detectedHeaderRow: 0, headerDetectionConfidence: 'high', rawRowCount: 2,
    }
    beforeEach(() => {
      mockInvoke.mockImplementation((channel: string) => {
        switch (channel) {
          case 'app:show-file-dialog': return Promise.resolve({ ok: true, data: { canceled: false, filePaths: ['/home/me/list.csv'] } })
          case 'import:file-preview': return Promise.resolve({ ok: true, data: preview })
          case 'import:detect-columns': return Promise.resolve({ ok: true, data: [
            { sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 'create', newName: 'Last Name', newType: 'text' }, { sourceIndex: 2, action: 'create', newName: 'Phone', newType: 'phone' },
          ] })
          case 'grid:get': return Promise.resolve({ ok: true, data: { columns: [{ id: 7, name: 'Name', column_type: 'text', is_name_column: 1 }] } })
          case 'import:file': return Promise.resolve({ ok: true, data: { imported: 1, skipped: 0, warnings: [] } })
          default: return Promise.resolve({ ok: true, data: null })
        }
      })
    })

    async function toMapping() {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      fireEvent.click(screen.getByRole('button', { name: 'Match the columns myself instead' }))
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      fireEvent.click(await screen.findByRole('button', { name: /Next/ }))
      await screen.findByText(/Choose where each column in your file goes/)
    }
    const importCall = () => mockInvoke.mock.calls.find(c => c[0] === 'import:file')?.[1] as { combineNames?: unknown; columnMappings: Array<{ sourceIndex: number; action: unknown }> }

    it('offers to combine them into Name, ticked, with an example, and leaves Last Name out', async () => {
      await toMapping()
      const box = screen.getByRole('checkbox', { name: /Combine "First Name" \+ "Last Name" into Name/ }) as HTMLInputElement
      expect(box.checked).toBe(true)
      expect(screen.getByText(/\(Alice Johnson\)/)).toBeTruthy()
      expect((screen.getByLabelText('Where "Last Name" goes') as HTMLSelectElement).value).toBe('skip')
      expect(screen.getByText(/Already part of Name/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      await screen.findByText(/We brought in 1 client/)
      expect(importCall().combineNames).toEqual({ firstIndex: 0, lastIndex: 1 })
    })

    it('unticked, the last name comes back as its own column and nothing is combined', async () => {
      await toMapping()
      fireEvent.click(screen.getByRole('checkbox', { name: /Combine/ }))
      expect((screen.getByLabelText('Where "Last Name" goes') as HTMLSelectElement).value).toBe('create')
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      await screen.findByText(/We brought in 1 client/)
      expect(importCall().combineNames).toBeUndefined()
      expect(importCall().columnMappings[1]!.action).toBe('create')
    })
  })

  describe('which dates come due again (UX-B-06, Q1a)', () => {
    const preview = {
      sheets: ['Sheet1'], activeSheet: 0, headers: ['Name', 'Review Due', 'Last visit'],
      rows: [['Al', '3/1/2027', '9/1/2026']],
      detectedColumns: [
        { index: 0, originalName: 'Name', detectedType: 'text', samples: ['Al'] },
        { index: 1, originalName: 'Review Due', detectedType: 'date', samples: ['3/1/2027'] },
        { index: 2, originalName: 'Last visit', detectedType: 'date', samples: ['9/1/2026'] },
      ],
      detectedHeaderRow: 0, headerDetectionConfidence: 'high', rawRowCount: 2, dataRowCount: 1,
    }
    const result = {
      imported: 1, skipped: 0, warnings: [], newRowIds: [41],
      columns: [
        { sourceIndex: 0, id: 7, name: 'Name', type: 'text', created: false },
        { sourceIndex: 1, id: 9, name: 'Review Due', type: 'date', created: true },
        { sourceIndex: 2, id: 10, name: 'Last visit', type: 'date', created: true },
      ],
    }
    beforeEach(() => {
      useAlertStore.setState({ rules: [], isLoaded: true })
      mockInvoke.mockImplementation((channel: string) => {
        switch (channel) {
          case 'app:show-file-dialog': return Promise.resolve({ ok: true, data: { canceled: false, filePaths: ['/home/me/list.csv'] } })
          case 'import:file-preview': return Promise.resolve({ ok: true, data: preview })
          case 'import:detect-columns': return Promise.resolve({ ok: true, data: [{ sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 'create', newName: 'Review Due' }, { sourceIndex: 2, action: 'create', newName: 'Last visit' }] })
          case 'grid:get': return Promise.resolve({ ok: true, data: { columns: [{ id: 7, name: 'Name', column_type: 'text', is_name_column: 1, config: null }], rows: [] } })
          case 'import:file': return Promise.resolve({ ok: true, data: result })
          case 'import:undo': return Promise.resolve({ ok: true, data: { moved: 1 } })
          case 'onboarding:date-rules': return Promise.resolve({ ok: true, data: 2 })
          case 'alert-rule:get-all': return Promise.resolve({ ok: true, data: [] })
          default: return Promise.resolve({ ok: true, data: null })
        }
      })
    })
    const rulesCall = () => mockInvoke.mock.calls.find(c => c[0] === 'onboarding:date-rules')

    async function toSummary() {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      await screen.findByText('Ready to bring in 1 client')
    }

    it('guesses them on the summary, before anything is imported, and says it in a sentence', async () => {
      await toSummary()
      expect(mockInvoke).not.toHaveBeenCalledWith('import:file', expect.anything())
      expect(screen.getByText('Which dates come due again?')).toBeTruthy()
      expect(screen.getByText(/Last visit repeats every month and Review Due is a due date\./)).toBeTruthy()
      expect((screen.getByLabelText('Review Due') as HTMLSelectElement).value).toBe('due')
      expect((screen.getByLabelText('Last visit') as HTMLSelectElement).value).toBe('every')
    })

    it('asks "next due or last done?" for partly-future dates, and Import waits for the answer (persona study R4)', async () => {
      const mixed = { ...preview, detectedColumns: preview.detectedColumns.map(c => c.index === 2 ? { ...c, dateValues: ['2099-01-05', '2020-01-01', '2020-02-01', '2020-03-01'] } : c) }
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === 'import:file-preview' ? Promise.resolve({ ok: true, data: mixed }) : base(channel, ...args))
      await toSummary()
      expect(screen.getByTestId('future-dates-question').textContent).toMatch(/Some dates in Last visit are in the future/)
      const importButton = screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement
      expect(importButton.disabled).toBe(true)
      fireEvent.click(screen.getByRole('radio', { name: /Next due/ }))
      expect(importButton.disabled).toBe(false)
      fireEvent.click(importButton)
      await screen.findByText(/We brought in 1 client/)
      fireEvent.click(screen.getByLabelText('Close'))
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(rulesCall()![2]).toContainEqual({ columnId: 10, repeat: 'due' })
    })

    it('applies the answers shown, with the standard rules, when the summary is closed after the import', async () => {
      await toSummary()
      fireEvent.change(screen.getByLabelText('Review Due'), { target: { value: 'no' } })
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      await screen.findByText(/We brought in 1 client/)
      // Asked before, so only the sentence now
      expect(screen.queryByLabelText('Last visit')).toBeNull()
      fireEvent.click(screen.getByLabelText('Close'))
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      // Last visit follows contact notes from now on (R4): the built-in types stand in until the list loads
      expect(rulesCall()).toEqual(['onboarding:date-rules', 1, [{ columnId: 10, repeat: 'every', n: 1, unit: 'months', followsNotes: ['visit', 'phone', 'email', 'meeting'] }]])
      // The renderer's own rule path is gone: one look whatever the entry point
      expect(mockInvoke).not.toHaveBeenCalledWith('alert-rule:create', expect.anything())
      // Reloaded before the list does, so the colours show straight away
      expect(mockInvoke).toHaveBeenCalledWith('alert-rule:get-all')
      expect(onImported).toHaveBeenCalled()
    })

    it('"Undo this import" then ✕ leaves the list as it was, with no rules applied', async () => {
      await toSummary()
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo this import' }))
      await screen.findByText(/in the Trash, where it can be restored/)
      fireEvent.click(screen.getByLabelText('Close'))
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(rulesCall()).toBeUndefined()
      expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ undone: true }))
    })

    it('step by step, the picker is on the summary after the import', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      fireEvent.click(screen.getByRole('button', { name: 'Match the columns myself instead' }))
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      fireEvent.click(await screen.findByRole('button', { name: /Next/ }))
      await screen.findByText(/Choose where each column in your file goes/)
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      await screen.findByText(/We brought in 1 client/)
      expect((screen.getByLabelText('Review Due') as HTMLSelectElement).value).toBe('due')
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(rulesCall()?.[2]).toEqual([{ columnId: 9, repeat: 'due' }, { columnId: 10, repeat: 'every', n: 1, unit: 'months', followsNotes: ['visit', 'phone', 'email', 'meeting'] }])
    })

    it('Escape, backdrop and Close keep the setup summary open if its answers could not be saved', async () => {
      const beforeDone = vi.fn().mockResolvedValue('Choose another name.')
      render(<ImportWizard open gridId={1} onClose={onClose} onImported={onImported} beforeDone={beforeDone} />)
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
      await screen.findByRole('button', { name: 'Done' })
      fireEvent.keyDown(window, { key: 'Escape' })
      await screen.findByText('Choose another name.')
      expect(document.activeElement?.getAttribute('role')).toBe('alert')
      await act(async () => { fireEvent.click(document.querySelector('[data-dialog-backdrop]')!) })
      expect(beforeDone).toHaveBeenCalledTimes(2)
      expect(onImported).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      beforeDone.mockResolvedValue(null)
      fireEvent.click(screen.getByLabelText('Close'))
      await vi.waitFor(() => expect(onImported).toHaveBeenCalledOnce())
      expect(onClose).toHaveBeenCalledOnce()
    })

    it('setup\'s slot shows at the top of the summary, and Done waits for its check', async () => {
      const beforeDone = vi.fn().mockResolvedValueOnce('Pick what each line of your spreadsheet is.').mockResolvedValue(null)
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} slot={<p>List name slot</p>} beforeDone={beforeDone} />)
      fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))
      expect(await screen.findByText('List name slot')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Done' }))
      expect(await screen.findByText('Pick what each line of your spreadsheet is.')).toBeTruthy()
      expect(onClose).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
    })
  })

  describe('the quick path (Q1a)', () => {
    const preview = {
      sheets: ['Sheet1'], activeSheet: 0, headers: ['First Name', 'Last Name', 'Phone'],
      rows: [['Maria', 'Garcia', '555-0100']],
      detectedColumns: [
        { index: 0, originalName: 'First Name', detectedType: 'text', samples: ['Maria'] },
        { index: 1, originalName: 'Last Name', detectedType: 'text', samples: ['Garcia'] },
        { index: 2, originalName: 'Phone', detectedType: 'phone', samples: ['555-0100'] },
      ],
      detectedHeaderRow: 0, headerDetectionConfidence: 'high', rawRowCount: 81, dataRowCount: 80,
    }
    let previewData: Record<string, unknown> = preview
    beforeEach(() => {
      previewData = preview
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
        switch (channel) {
          case 'app:show-file-dialog': return Promise.resolve({ ok: true, data: { canceled: false, filePaths: ['/home/me/caseload.xlsx'] } })
          case 'import:file-preview': return Promise.resolve({ ok: true, data: { ...previewData, activeSheet: (args[1] as number | undefined) ?? 0 } })
          case 'import:detect-columns': return Promise.resolve({ ok: true, data: [
            { sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 'create', newName: 'Last Name' }, { sourceIndex: 2, action: 'create', newName: 'Phone' },
          ] })
          case 'grid:get': return Promise.resolve({ ok: true, data: { columns: [{ id: 7, name: 'Name', column_type: 'text', is_name_column: 1 }], rows: [] } })
          case 'import:file': return Promise.resolve({ ok: true, data: { imported: 80, skipped: 0, warnings: [], newRowIds: [1, 2], combinedNames: true, columns: [] } })
          case 'import:undo': return Promise.resolve({ ok: true, data: { moved: 2 } })
          default: return Promise.resolve({ ok: true, data: null })
        }
      })
    })
    const importCalls = () => mockInvoke.mock.calls.filter(c => c[0] === 'import:file')
    const choose = () => fireEvent.click(screen.getByLabelText('Click to browse for a file, or drop a file here'))

    it('keeps one choice pending through setup and drops it when the wizard closes', async () => {
      let release!: () => void
      const onFileChosen = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
      const props = { gridId: 1, onClose, onImported, onFileChosen, summaryFirst: false }
      const { rerender } = render(<ImportWizard {...props} open />)
      choose()
      await vi.waitFor(() => expect(onFileChosen).toHaveBeenCalledOnce())
      fireEvent.keyDown(window, { key: 'Escape' })
      fireEvent.click(document.querySelector('[data-dialog-backdrop]')!)
      choose()
      expect(onClose).not.toHaveBeenCalled()
      expect(mockInvoke.mock.calls.filter(c => c[0] === 'app:show-file-dialog')).toHaveLength(1)
      rerender(<ImportWizard {...props} open={false} />)
      rerender(<ImportWizard {...props} open />)
      await act(async () => { release() })
      expect(importCalls()).toHaveLength(0)
      expect(screen.getByText('Choose a file')).toBeTruthy()
    })

    it.each(['import:detect-columns', 'grid:get'])('a failed %s lookup stays available to retry without creating extra columns', async lookup => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === lookup
        ? Promise.resolve({ ok: false, error: 'Invalid grid ID' }) : base(channel, ...args))
      render(<ImportWizard open gridId={1} onClose={onClose} onImported={onImported} summaryFirst={false} />)
      choose()
      expect((await screen.findByRole('alert')).textContent).toContain('columns')
      expect(importCalls()).toHaveLength(0)
      mockInvoke.mockImplementation(base)
      choose()
      expect(await screen.findByText('We brought in 80 clients')).toBeTruthy()
      expect(importCalls()).toHaveLength(1)
    })

    it('choosing a file goes straight to the summary: no other screen, one Import button', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      expect(await screen.findByText('Ready to bring in 80 clients')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /Next/ })).toBeNull()
      expect(screen.getByText(/First and last names go together, like “Maria Garcia”/)).toBeTruthy()
      // Two steps shown, not six
      expect(screen.getByText('Choose a file')).toBeTruthy()
      expect(screen.queryByText('Match columns')).toBeNull()
      expect(importCalls()).toHaveLength(0)
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      expect(await screen.findByText('We brought in 80 clients')).toBeTruthy()
      const opts = importCalls()[0]![1] as { combineNames?: unknown; duplicateStrategy: string; cleanData: boolean; columnMappings: Array<{ action: unknown }> }
      expect(opts.combineNames).toEqual({ firstIndex: 0, lastIndex: 1 })
      expect(opts.duplicateStrategy).toBe('none')
      expect(opts.cleanData).toBe(true)
      expect(opts.columnMappings.map(m => m.action)).toEqual([7, 'skip', 'create'])
    })

    it('with the flag off, it imports as soon as a file is chosen, then shows the same summary', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} summaryFirst={false} />)
      choose()
      expect(await screen.findByText('We brought in 80 clients')).toBeTruthy()
      expect(importCalls()).toHaveLength(1)
    })

    it('a header row it isn\'t sure of opens the preview with the reason, and Next ends on the summary', async () => {
      previewData = { ...preview, headerDetectionConfidence: 'low' }
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      expect(await screen.findByText(/We weren't sure which row has the column names\. Pick it below, then Pulse does the rest\./)).toBeTruthy()
      expect(screen.getByText(/Column names are on row 1/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      expect(await screen.findByText('Ready to bring in 80 clients')).toBeTruthy()
    })

    it('a file with more sheets says which one, and offers another', async () => {
      previewData = { ...preview, sheets: ['Caseload', 'Old'] }
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      expect(await screen.findByText(/From the sheet “Caseload” \(the file has 2 sheets\)/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Use a different sheet' }))
      fireEvent.click(await screen.findByRole('radio', { name: 'Old' }))
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      expect(await screen.findByText(/From the sheet “Old”/)).toBeTruthy()
      expect(mockInvoke).toHaveBeenCalledWith('import:file-preview', '/home/me/caseload.xlsx', 1, undefined)
    })

    it('"Match the columns myself…" on the summary opens Match columns with the guesses', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      fireEvent.click(await screen.findByRole('button', { name: 'Match the columns myself…' }))
      expect(await screen.findByText(/Choose where each column in your file goes/)).toBeTruthy()
      expect((screen.getByLabelText('Where "Last Name" goes') as HTMLSelectElement).value).toBe('skip')
    })

    it('"Undo and match the columns myself…" undoes, opens Match columns, and finishing gives the summary again', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo and match the columns myself…' }))
      expect(await screen.findByText(/Choose where each column in your file goes/)).toBeTruthy()
      expect(mockInvoke).toHaveBeenCalledWith('import:undo', 1, [1, 2])
      fireEvent.click(screen.getByRole('button', { name: /Next/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^Import/ }))
      expect(await screen.findByText('We brought in 80 clients')).toBeTruthy()
      expect(importCalls()).toHaveLength(2)
    })

    it('a list with records already looks for duplicates by name, and says so', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === 'grid:get'
        ? Promise.resolve({ ok: true, data: { columns: [{ id: 7, name: 'Name', column_type: 'text', is_name_column: 1 }], rows: [{ id: 1 }] } })
        : base(channel, ...args))
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      expect(await screen.findByText(/Anyone already in this caseload with the same name isn't added again/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      await screen.findByText('We brought in 80 clients')
      expect((importCalls()[0]![1] as { duplicateStrategy: string }).duplicateStrategy).toBe('by_name')
    })

    it('closing the summary before importing adds nothing', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      await screen.findByText('Ready to bring in 80 clients')
      fireEvent.keyDown(window, { key: 'Escape' })
      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(onImported).not.toHaveBeenCalled()
      expect(importCalls()).toHaveLength(0)
    })

    it('a list containing only sample rows keeps duplicateStrategy as none instead of skipping against sample data', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === 'grid:get'
        ? Promise.resolve({
            ok: true,
            data: {
              columns: [{ id: 7, name: 'Name', column_type: 'text', is_name_column: 1 }],
              rows: [{ row_id: 101 }, { row_id: 102 }],
              sampleRows: { 101: 0, 102: 0 },
            },
          })
        : base(channel, ...args))
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      await screen.findByText('Ready to bring in 80 clients')
      expect(screen.queryByText(/already in this caseload/)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      await screen.findByText('We brought in 80 clients')
      expect((importCalls()[0]![1] as { duplicateStrategy: string }).duplicateStrategy).toBe('none')
    })

    it('offers "Pick another row" on the summary even when headers were detected on row 1', async () => {
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      await screen.findByText('Ready to bring in 80 clients')
      fireEvent.click(screen.getByRole('button', { name: 'Pick another row' }))
      expect(await screen.findByText(/Column names are on row 1/)).toBeTruthy()
    })

    it('passes createdColumnIds and createdLinkedRowIds to import:undo when undoing an import that created columns', async () => {
      const base = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => channel === 'import:file'
        ? Promise.resolve({
            ok: true,
            data: {
              imported: 80, skipped: 0, warnings: [], newRowIds: [1, 2],
              createdColumnIds: [55, 56], createdLinkedRowIds: [99],
              columns: [{ sourceIndex: 2, id: 55, name: 'Phone', type: 'phone', created: true }],
            },
          })
        : base(channel, ...args))
      render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
      choose()
      fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo and match the columns myself…' }))
      expect(await screen.findByText(/Choose where each column in your file goes/)).toBeTruthy()
      expect(mockInvoke).toHaveBeenCalledWith('import:undo', 1, [1, 2], { createdColumnIds: [55, 56], createdLinkedRowIds: [99] })
    })

    it('hides DOB duplicate option when personFields is off and exposes deduplicating by another mapped column', async () => {
      const prevFeatures = useWorkspaceStore.getState().features
      useWorkspaceStore.setState({ features: { ...prevFeatures, personFields: false } })
      try {
        const tradePreview = {
          sheets: ['Sheet1'], activeSheet: 0, headers: ['Tenant', 'Unit #', 'Owner', 'Paid'],
          rows: [['Alice', '101', 'Acme', 'yes']],
          detectedColumns: [
            { index: 0, originalName: 'Tenant', detectedType: 'text', samples: ['Alice'] },
            { index: 1, originalName: 'Unit #', detectedType: 'text', samples: ['101'] },
            { index: 2, originalName: 'Owner', detectedType: 'text', samples: ['Acme'] },
            { index: 3, originalName: 'Paid', detectedType: 'checkbox', samples: ['yes'] },
          ],
          detectedHeaderRow: 0, headerDetectionConfidence: 'high', rawRowCount: 2, dataRowCount: 1,
        }
        const base = mockInvoke.getMockImplementation()!
        mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
          if (channel === 'import:file-preview') return Promise.resolve({ ok: true, data: tradePreview })
          if (channel === 'import:detect-columns') return Promise.resolve({ ok: true, data: [{ sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 18 }, { sourceIndex: 2, action: 19 }, { sourceIndex: 3, action: 20 }] })
          if (channel === 'grid:get') return Promise.resolve({
            ok: true,
            data: {
              columns: [
                { id: 7, name: 'Tenant', column_type: 'text', is_name_column: 1 },
                { id: 18, name: 'Unit #', column_type: 'text', is_name_column: 0 },
                { id: 19, name: 'Owner', column_type: 'link', is_name_column: 0 },
                { id: 20, name: 'Paid', column_type: 'checkbox', is_name_column: 0 },
              ],
              rows: [{ row_id: 1 }],
            },
          })
          return base(channel, ...args)
        })
        render(<ImportWizard open={true} gridId={1} onClose={onClose} onImported={onImported} />)
        fireEvent.click(screen.getByRole('button', { name: 'Match the columns myself instead' }))
        choose()
        fireEvent.click(await screen.findByRole('button', { name: /Next/ }))
        await screen.findByText(/Choose where each column in your file goes/)
        fireEvent.click(screen.getByRole('button', { name: /Next/ }))
        await screen.findByText(/If a name is already in this/)
        expect(screen.queryByText(/date of birth/)).toBeNull()
        fireEvent.click(screen.getByRole('radio', { name: 'Match by another column instead' }))
        expect((screen.getByLabelText('Column to check for duplicates') as HTMLSelectElement).value).toBe('18')
        // A link stores no value to compare and a checkbox can't tell records apart, so neither is offered
        expect([...(screen.getByLabelText('Column to check for duplicates') as HTMLSelectElement).options].map(o => o.text)).toEqual(['Unit #'])
        fireEvent.click(screen.getByRole('button', { name: /^Import/ }))
        await screen.findByText('We brought in 80 clients')
        expect(importCalls()[0]![1]).toMatchObject({ duplicateStrategy: 'by_column', duplicateColumnId: 18 })
      } finally {
        useWorkspaceStore.setState({ features: prevFeatures })
      }
    })
  })

  describe('warnings (UX-B-35)', () => {
    it('splits a warning into a short line and the reason', () => {
      expect(splitWarning('"DOB": 2 dates read as month/day, like 1/2/1960. They could be read either way.'))
        .toEqual({ line: '"DOB": 2 dates read as month/day, like 1/2/1960.', why: 'They could be read either way.' })
      expect(splitWarning('1 value in "Consent" wasn\'t clearly yes or no, so it was left unticked; check it in the list.').why).toBeNull()
    })
  })
})
