/**
 * When main keeps a carried balance in step (an edit, a link, the Trash), the
 * open list reloads the records it wrote instead of showing the old amount.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const refreshRows = vi.fn()
const refreshWorkedOut = vi.fn()
let rows: Array<{ row_id: number }> = []
vi.mock('../../../src/renderer/stores/gridStore', () => ({
  useGridStore: { getState: () => ({ rows, refreshRows, refreshWorkedOut }) },
}))

import { onCarriedWritten } from '../../../src/renderer/hooks/useCarriedWrites'

beforeEach(() => { refreshRows.mockReset(); refreshWorkedOut.mockReset(); rows = [{ row_id: 4 }, { row_id: 5 }] })

describe('onCarriedWritten', () => {
  it('reloads the open list when it holds a record main wrote', () => {
    onCarriedWritten([9, 5])
    expect(refreshRows).toHaveBeenCalledTimes(1)
    expect(refreshWorkedOut).not.toHaveBeenCalled()
  })

  it('only re-reads worked-out values when the open list holds none of them', () => {
    onCarriedWritten([9])
    expect(refreshRows).not.toHaveBeenCalled()
    expect(refreshWorkedOut).toHaveBeenCalledTimes(1)
  })

  it('ignores anything that is not a list of ids', () => {
    onCarriedWritten('5')
    onCarriedWritten([])
    expect(refreshRows).not.toHaveBeenCalled()
    expect(refreshWorkedOut).not.toHaveBeenCalled()
  })
})
