// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'

const mockInvoke = vi.fn().mockResolvedValue({ ok: true, data: null })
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

vi.mock('../../../../src/renderer/utils/animations', () => ({
  contextMenuVariants: {},
}))

vi.mock('../../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: vi.fn().mockResolvedValue({ ok: true, data: null }),
}))

vi.mock('../../../../src/renderer/utils/rendererLogger', () => ({
  rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))

import { GroupHeaderItem, CollapseExpandBar, GroupContextMenuOverlay } from '../../../../src/renderer/components/grid/GridGroupHeader'
import { setWords } from '../../vocabFixture'
import { useGridStore } from '../../../../src/renderer/stores/gridStore'

beforeEach(() => { setWords() })

describe('GroupHeaderItem', () => {
  it('is a grid row with one cell across it, and its toggle says the group and whether it is open (AUDIT-042)', () => {
    const { rerender } = render(
      <GroupHeaderItem value="Active" count={5} groupKey="active" isCollapsed={false} height={44}
        ariaRowIndex={4} colCount={7} onToggle={vi.fn()} onContextMenu={vi.fn()} />
    )
    const row = screen.getByRole('row')
    expect(row.getAttribute('aria-rowindex')).toBe('4')
    const cell = screen.getByRole('gridcell')
    expect(cell.getAttribute('aria-colspan')).toBe('7')
    const toggle = screen.getByRole('button', { name: 'Active group, 5 clients' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    rerender(
      <GroupHeaderItem value="Active" count={5} groupKey="active" isCollapsed height={44}
        ariaRowIndex={4} colCount={7} onToggle={vi.fn()} onContextMenu={vi.fn()} />
    )
    expect(screen.getByRole('button', { name: 'Active group, 5 clients' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('renders group value and count', () => {
    render(
      <GroupHeaderItem
        value="Active"
        count={5}
        groupKey="active"
        isCollapsed={false}
        height={44}
        onToggle={vi.fn()}
        onContextMenu={vi.fn()}
      />
    )
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText('5 clients')).toBeTruthy()
  })

  it('shows singular for count of 1', () => {
    render(
      <GroupHeaderItem value="Solo" count={1} groupKey="solo" isCollapsed={false} height={44} onToggle={vi.fn()} onContextMenu={vi.fn()} />
    )
    expect(screen.getByText('1 client')).toBeTruthy()
  })

  it('shows (empty) for blank value', () => {
    render(
      <GroupHeaderItem value="" count={2} groupKey="" isCollapsed={false} height={44} onToggle={vi.fn()} onContextMenu={vi.fn()} />
    )
    expect(screen.getByText('(empty)')).toBeTruthy()
  })

  it('clicking toggle calls onToggle with groupKey', () => {
    const onToggle = vi.fn()
    render(
      <GroupHeaderItem value="Test" count={3} groupKey="test-key" isCollapsed={false} height={44} onToggle={onToggle} onContextMenu={vi.fn()} />
    )
    fireEvent.click(screen.getByTitle('Collapse group'))
    expect(onToggle).toHaveBeenCalledWith('test-key')
  })
})

describe('CollapseExpandBar', () => {
  it('renders Collapse all and Expand all buttons', () => {
    render(<CollapseExpandBar onCollapseAll={vi.fn()} onExpandAll={vi.fn()} />)
    expect(screen.getByText('Collapse all')).toBeTruthy()
    expect(screen.getByText('Expand all')).toBeTruthy()
  })

  it('clicking Collapse all calls handler', () => {
    const onCollapseAll = vi.fn()
    render(<CollapseExpandBar onCollapseAll={onCollapseAll} onExpandAll={vi.fn()} />)
    fireEvent.click(screen.getByText('Collapse all'))
    expect(onCollapseAll).toHaveBeenCalled()
  })
})

describe('GroupContextMenuOverlay', () => {
  it('returns null when position is null', () => {
    const { container } = render(
      <GroupContextMenuOverlay position={null} isGrouped={true} onCollapseAll={vi.fn()} onExpandAll={vi.fn()} onClose={vi.fn()} />
    )
    expect(container.firstChild).toBeNull()
  })

  it('"Remove grouping" clears a custom group as well as a column grouping', () => {
    useGridStore.setState({ groupByColumnId: null, activeCustomGroupId: 'cg-1' })
    const onClose = vi.fn()
    render(
      <GroupContextMenuOverlay position={{ x: 10, y: 10 }} isGrouped={true} onCollapseAll={vi.fn()} onExpandAll={vi.fn()} onClose={onClose} />
    )
    fireEvent.click(screen.getByText('Remove grouping'))
    expect(useGridStore.getState().activeCustomGroupId).toBeNull()
    expect(useGridStore.getState().groupByColumnId).toBeNull()
    expect(onClose).toHaveBeenCalled()
  })
})
