import { useCallback, useMemo } from 'react'
import { defaultRangeExtractor, useVirtualizer, type Range, type Virtualizer } from '@tanstack/react-virtual'

// Each edge gets at least 264 px of headroom at the standard 44 px height.
// Extra rows add the full cost of every column, even those off to the right.
const DEFAULT_OVERSCAN = 6

interface UseGridVirtualizerOptions {
  /** Ref to the scrollable parent container */
  parentRef: React.RefObject<HTMLDivElement | null>
  /** Number of items (rows or display items) to virtualize */
  count: number
  /** Height of each row in pixels */
  rowHeight: number
  /** Height of one item when they differ (group headers vs records); defaults to rowHeight */
  sizeOf?: (index: number) => number
  /** Space inside the scroll element above the list (the grouped list's Collapse all bar) */
  scrollMargin?: number
  /** Whether virtualization is enabled (pass false to skip, e.g. when grouped) */
  enabled?: boolean
  /** Number of rows to render beyond the visible area */
  overscan?: number
  /** Keep the open editor mounted across long scrolls so its draft survives. */
  editingIndex?: number
}

interface UseGridVirtualizerReturn {
  virtualizer: Virtualizer<HTMLDivElement, Element>
  virtualRows: ReturnType<Virtualizer<HTMLDivElement, Element>['getVirtualItems']>
  totalSize: number
  paddingTop: number
  paddingBottom: number
  scrollToRow: (index: number) => void
}

export function useGridVirtualizer({
  parentRef,
  count,
  rowHeight,
  sizeOf,
  scrollMargin = 0,
  enabled = true,
  overscan = DEFAULT_OVERSCAN,
  editingIndex = -1,
}: UseGridVirtualizerOptions): UseGridVirtualizerReturn {
  // Each item's real height, so scrolling to one lands on it (AUDIT-132)
  const estimateSize = useCallback((i: number) => sizeOf ? sizeOf(i) : rowHeight, [sizeOf, rowHeight])
  // The virtualizer only works positions out again when the keys change: new sizes, new keys
  const getItemKey = useMemo(() => { void estimateSize; return (i: number) => i }, [estimateSize])
  const rangeExtractor = useCallback((range: Range) => {
    const indices = defaultRangeExtractor(range)
    if (editingIndex >= 0 && editingIndex < range.count) {
      if (editingIndex < indices[0]!) indices.unshift(editingIndex)
      else if (editingIndex > indices[indices.length - 1]!) indices.push(editingIndex)
    }
    return indices
  }, [editingIndex])
  const virtualizer = useVirtualizer({
    count: enabled ? count : 0,
    getScrollElement: () => parentRef.current,
    estimateSize,
    getItemKey,
    rangeExtractor,
    scrollMargin,
    overscan,
  })

  const virtualRows = virtualizer.getVirtualItems()
  // Excludes the scroll margin; item starts include it
  const totalSize = virtualizer.getTotalSize()

  const paddingTop = virtualRows.length > 0 ? virtualRows[0]!.start - scrollMargin : 0
  const paddingBottom = virtualRows.length > 0
    ? totalSize - (virtualRows[virtualRows.length - 1]!.end - scrollMargin)
    : 0

  const scrollToRow = useCallback(
    (index: number) => {
      virtualizer.scrollToIndex(index, { align: 'auto' })
    },
    [virtualizer]
  )

  return {
    virtualizer,
    virtualRows,
    totalSize,
    paddingTop,
    paddingBottom,
    scrollToRow,
  }
}
