/**
 * When main keeps a carried balance in step (an edit, a link, the Trash), or a
 * record's files change, the open list reloads instead of showing the old value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const refreshRows = vi.fn()
const refreshWorkedOut = vi.fn()
let rows: Array<{ row_id: number }> = []
let columns: Array<{ column_type: string }> = []
vi.mock('../../../src/renderer/stores/gridStore', () => ({
  useGridStore: { getState: () => ({ rows, columns, hiddenColumns: [], refreshRows, refreshWorkedOut }) },
}))

import { onCarriedWritten, onFilesChanged } from '../../../src/renderer/hooks/useBackgroundWrites'

beforeEach(() => { refreshRows.mockReset(); refreshWorkedOut.mockReset(); rows = [{ row_id: 4 }, { row_id: 5 }]; columns = [{ column_type: 'text' }] })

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

describe('onFilesChanged', () => {
  it('reloads the open list when it has a Files column and holds the record', () => {
    columns = [{ column_type: 'text' }, { column_type: 'file_count' }]
    onFilesChanged(5)
    onFilesChanged(null)
    expect(refreshRows).toHaveBeenCalledTimes(2)
  })

  it('otherwise only re-reads worked-out values (a summary may count linked files)', () => {
    onFilesChanged(5)
    columns = [{ column_type: 'file_count' }]
    onFilesChanged(9)
    expect(refreshRows).not.toHaveBeenCalled()
    expect(refreshWorkedOut).toHaveBeenCalledTimes(2)
  })
})
