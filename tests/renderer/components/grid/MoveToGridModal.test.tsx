// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'

const mockInvoke = vi.fn().mockResolvedValue({ ok: true, data: [] })
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke },
  writable: true,
})

if (!globalThis.crypto?.randomUUID) {
  vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid-' + Math.random().toString(36).slice(2) })
}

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

vi.mock('../../../../src/renderer/hooks/useFocusTrap', () => ({
  useFocusTrap: vi.fn(),
}))

vi.mock('../../../../src/renderer/utils/animations', () => ({
  backdropVariants: {},
  modalPanelVariants: {},
}))

vi.mock('../../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: vi.fn().mockResolvedValue({ ok: true, data: [] }),
}))

vi.mock('../../../../src/renderer/utils/rendererLogger', () => ({
  rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))

import { MoveToGridModal, BulkMoveToGridModal, ColumnCarryPreview } from '../../../../src/renderer/components/grid/MoveToGridModal'
import type { Column } from '../../../../src/shared/types'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'
import { safeInvoke } from '../../../../src/renderer/utils/safeInvoke'
import { useWorkspaceStore } from '../../../../src/renderer/stores/workspaceStore'
import { waitFor } from '@testing-library/react'

function makeColumn(id: number, name: string): Column {
  return {
    id, grid_id: 1, name, column_type: 'text', position: id - 1, width: 150,
    is_visible: 1, is_required: 0, is_identifier: 0, is_name_column: 0,
    default_value: null, description: null, config: '{}', conditional_format: '[]',
    created_at: '',
  } as Column
}

beforeEach(() => { setWords() })

describe('Copy says the files stay with the original', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(safeInvoke).mockImplementation((async (channel: string, ...args: unknown[]) => {
      if (channel === IPC.ATTACHMENT_COUNT) return { ok: true, data: (args[0] as number[]).length * 3 }
      return { ok: true, data: [] }
    }) as unknown as typeof safeInvoke)
  })
  const filesOn = (on: boolean) => useWorkspaceStore.setState({ features: { attachments: on } })

  it('one record: said under Copy only, with the number of files', async () => {
    filesOn(true)
    render(<MoveToGridModal rowId={7} sourceGridId={1} sourceColumns={[makeColumn(1, 'Name')]} onDone={vi.fn()} onCancel={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(safeInvoke)).toHaveBeenCalledWith(IPC.ATTACHMENT_COUNT, [7]))
    // Move takes the files along: nothing to say
    expect(screen.queryByTestId('copy-files-stay')).toBeNull()
    fireEvent.click(screen.getByText('Copy'))
    expect((await screen.findByTestId('copy-files-stay')).textContent).toBe("Its 3 files stay with the original; files aren't copied.")
    filesOn(false)
  })

  it('several records: the files on all of them', async () => {
    filesOn(true)
    render(<BulkMoveToGridModal rowIds={[1, 2]} sourceGridId={1} sourceColumns={[makeColumn(1, 'Name')]} onDone={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByText('Copy'))
    expect((await screen.findByTestId('copy-files-stay')).textContent).toBe("6 files stay with the originals; files aren't copied.")
    filesOn(false)
  })

  it('says nothing when Files is off, or the record has no files', async () => {
    filesOn(false)
    const { unmount } = render(<MoveToGridModal rowId={7} sourceGridId={1} sourceColumns={[makeColumn(1, 'Name')]} onDone={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByText('Copy'))
    await new Promise(r => setTimeout(r, 20))
    expect(vi.mocked(safeInvoke).mock.calls.some(c => c[0] === IPC.ATTACHMENT_COUNT)).toBe(false)
    expect(screen.queryByTestId('copy-files-stay')).toBeNull()
    unmount()

    filesOn(true)
    vi.mocked(safeInvoke).mockImplementation((async (channel: string) => ({ ok: true, data: channel === IPC.ATTACHMENT_COUNT ? 0 : [] })) as unknown as typeof safeInvoke)
    render(<MoveToGridModal rowId={7} sourceGridId={1} sourceColumns={[makeColumn(1, 'Name')]} onDone={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByText('Copy'))
    await waitFor(() => expect(vi.mocked(safeInvoke)).toHaveBeenCalledWith(IPC.ATTACHMENT_COUNT, [7]))
    expect(screen.queryByTestId('copy-files-stay')).toBeNull()
    filesOn(false)
  })
})

describe('MoveToGridModal', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('renders dialog title', () => {
    render(
      <MoveToGridModal
        rowId={1}
        sourceGridId={1}
        sourceColumns={[makeColumn(1, 'Name')]}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    expect(screen.getByText('Move or Copy to Another Caseload')).toBeTruthy()
  })

  it('renders Move and Copy mode buttons', () => {
    render(
      <MoveToGridModal rowId={1} sourceGridId={1} sourceColumns={[]} onDone={vi.fn()} onCancel={vi.fn()} />
    )
    expect(screen.getByText('Move')).toBeTruthy()
    expect(screen.getByText('Copy')).toBeTruthy()
  })

  it('Cancel button calls onCancel', () => {
    const onCancel = vi.fn()
    render(
      <MoveToGridModal rowId={1} sourceGridId={1} sourceColumns={[]} onDone={vi.fn()} onCancel={onCancel} />
    )
    fireEvent.click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalled()
  })

  it('renders destination caseload label', () => {
    render(
      <MoveToGridModal rowId={1} sourceGridId={1} sourceColumns={[]} onDone={vi.fn()} onCancel={vi.fn()} />
    )
    expect(screen.getByText('Destination caseload')).toBeTruthy()
  })
})

describe('ColumnCarryPreview (G-18)', () => {
  it('names the columns that will not show, and says they are kept on a move', () => {
    render(<ColumnCarryPreview sourceColumns={[makeColumn(1, 'Name'), makeColumn(2, 'Gate code'), makeColumn(3, 'Referral date')]}
      targetColumns={[makeColumn(9, 'name')]} targetName="Active" mode="move" many />)
    const text = screen.getByTestId('column-carry-preview').textContent!
    expect(text).toContain('1 of 3 columns match by name in Active')
    expect(text).toContain("Data in 2 columns won't show in Active: Gate code, Referral date.")
    expect(text).toContain("It's kept, and comes back if you move them back.")
  })

  it('shows the same note in the bulk dialog', async () => {
    const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
    vi.mocked(safeInvoke).mockImplementation(async (channel: string) => channel === 'grid:get-all'
      ? { ok: true, data: [{ id: 1, name: 'Waitlist' }, { id: 2, name: 'Active' }] }
      : { ok: true, data: { columns: [makeColumn(9, 'Name')] } })
    render(<BulkMoveToGridModal rowIds={[1, 2]} sourceGridId={1} sourceColumns={[makeColumn(1, 'Name'), makeColumn(2, 'Gate code')]} onDone={vi.fn()} onCancel={vi.fn()} />)
    const select = await screen.findByRole('combobox')
    fireEvent.change(select, { target: { value: '2' } })
    expect((await screen.findByTestId('column-carry-preview')).textContent).toContain("won't show in Active: Gate code")
  })
})

describe('Copy to another list can be undone (bug sweep S3)', () => {
  it('pushes an undo step that moves the new copy to the Trash, and redo restores it', async () => {
    const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
    const { useUndoStore } = await import('../../../../src/renderer/stores/undoStore')
    useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
    vi.mocked(safeInvoke).mockImplementation(async (channel: string) => {
      if (channel === 'grid:get-all') return { ok: true, data: [{ id: 1, name: 'Waitlist' }, { id: 2, name: 'Active' }] }
      if (channel === 'row:copy-to-grid') return { ok: true, data: 555 }
      if (channel === 'grid:get') return { ok: true, data: { columns: [], hiddenColumns: [] } }
      return { ok: true, data: [] }
    })
    const onDone = vi.fn()
    render(<MoveToGridModal rowId={7} sourceGridId={1} sourceColumns={[]} onDone={onDone} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByText('Copy'))
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: /^Copy client/i }))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(useUndoStore.getState().undoStack).toHaveLength(1)
    await useUndoStore.getState().undo()
    expect(vi.mocked(safeInvoke).mock.calls.filter(c => c[0] === IPC.ROW_DELETE)).toEqual([[IPC.ROW_DELETE, 555]])
    await useUndoStore.getState().redo()
    expect(vi.mocked(safeInvoke).mock.calls.filter(c => c[0] === IPC.ROW_RESTORE_DELETED)).toEqual([[IPC.ROW_RESTORE_DELETED, 555]])
  })
})

describe('Undo of a move puts back what the move took away', () => {
  it('moves back with the removed links and priority, and redo hands on what the move back removed', async () => {
    const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
    const { useUndoStore } = await import('../../../../src/renderer/stores/undoStore')
    useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
    const away = { rowId: 7, links: [{ typeId: 3, fromRowId: 7, toRowId: 12 }], acuityLevelId: 4 }
    const backAway = { rowId: 7, links: [{ typeId: 5, fromRowId: 7, toRowId: 20 }], acuityLevelId: null }
    let moves = 0
    vi.mocked(safeInvoke).mockImplementation(async (channel: string) => {
      if (channel === 'grid:get-all') return { ok: true, data: [{ id: 1, name: 'Renters' }, { id: 2, name: 'Past renters' }] }
      if (channel === 'row:move-to-grid') return { ok: true, data: moves++ === 1 ? backAway : away }
      if (channel === 'grid:get') return { ok: true, data: { columns: [], hiddenColumns: [] } }
      return { ok: true, data: [] }
    })
    const onDone = vi.fn()
    render(<MoveToGridModal rowId={7} sourceGridId={1} sourceColumns={[]} onDone={onDone} onCancel={vi.fn()} />)
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: /^Move client/i }))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    await useUndoStore.getState().undo()
    await useUndoStore.getState().redo()
    expect(vi.mocked(safeInvoke).mock.calls.filter(c => c[0] === IPC.ROW_MOVE_TO_GRID)).toEqual([
      [IPC.ROW_MOVE_TO_GRID, 7, 2, undefined],
      [IPC.ROW_MOVE_TO_GRID, 7, 1, { links: away.links, acuityLevelId: 4 }],
      [IPC.ROW_MOVE_TO_GRID, 7, 2, { links: backAway.links, acuityLevelId: null }],
    ])
  })
})

describe('ColumnCarryPreview: a same-named column of another kind', () => {
  const typed = (id: number, name: string, column_type: string) => ({ ...makeColumn(id, name), column_type }) as Column
  it('says which columns are a different kind and won\'t carry over, and which take only values that fit', () => {
    render(<ColumnCarryPreview sourceColumns={[makeColumn(1, 'Name'), makeColumn(2, 'Case number'), makeColumn(3, 'Review')]}
      targetColumns={[makeColumn(9, 'Name'), typed(10, 'Case number', 'auto_number'), typed(11, 'Review', 'date')]} targetName="Active" mode="move" many={false} />)
    const text = screen.getByTestId('column-carry-preview').textContent!
    expect(text).toContain('2 of 3 columns match by name in Active')
    expect(text).toContain("Case number is a different kind of column in Active, so its data won't carry over.")
    expect(text).toContain("Review is a different kind of column in Active: values that don't fit there")
  })
})

describe('A bulk move that fails partway', () => {
  it('keeps an Undo step for the records that moved and says how many moved', async () => {
    const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
    const { useUndoStore } = await import('../../../../src/renderer/stores/undoStore')
    const toast = (await import('react-hot-toast')).default
    useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
    vi.mocked(safeInvoke).mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'grid:get-all') return { ok: true, data: [{ id: 1, name: 'Renters' }, { id: 2, name: 'Past renters' }] }
      if (channel === 'row:move-to-grid') return args[0] === 3 ? { ok: false, error: 'boom' } : { ok: true, data: { rowId: args[0], links: [], acuityLevelId: null } }
      if (channel === 'grid:get') return { ok: true, data: { columns: [], hiddenColumns: [] } }
      return { ok: true, data: [] }
    })
    const onDone = vi.fn()
    render(<BulkMoveToGridModal rowIds={[1, 2, 3, 4]} sourceGridId={1} sourceColumns={[]} onDone={onDone} onCancel={vi.fn()} />)
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move 4' }))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('Moved 2 of 4 clients to Past renters')
    expect(useUndoStore.getState().undoStack).toHaveLength(1)
    expect(useUndoStore.getState().undoStack[0].description).toBe('Moved 2 clients to Past renters')
    vi.mocked(safeInvoke).mockClear()
    await useUndoStore.getState().undo()
    expect(vi.mocked(safeInvoke).mock.calls.filter(c => c[0] === IPC.ROW_MOVE_TO_GRID).map(c => [c[1], c[2]])).toEqual([[1, 1], [2, 1]])
  })

  it('says nothing changed when the first one fails', async () => {
    const { safeInvoke } = await import('../../../../src/renderer/utils/safeInvoke')
    const { useUndoStore } = await import('../../../../src/renderer/stores/undoStore')
    useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
    vi.mocked(safeInvoke).mockImplementation(async (channel: string) => {
      if (channel === 'grid:get-all') return { ok: true, data: [{ id: 1, name: 'Renters' }, { id: 2, name: 'Past renters' }] }
      if (channel === 'row:move-to-grid') return { ok: false, error: 'boom' }
      return { ok: true, data: { columns: [], hiddenColumns: [] } }
    })
    const onDone = vi.fn()
    render(<BulkMoveToGridModal rowIds={[1, 2]} sourceGridId={1} sourceColumns={[]} onDone={onDone} onCancel={vi.fn()} />)
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move 2' }))
    expect(await screen.findByText(/nothing was changed/)).toBeTruthy()
    expect(onDone).not.toHaveBeenCalled()
    expect(useUndoStore.getState().undoStack).toHaveLength(0)
  })
})
