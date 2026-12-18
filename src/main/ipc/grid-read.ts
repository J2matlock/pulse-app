import { liveGrid } from '../../shared/liveRecords'
import type { Grid } from '../../shared/types'
import { cachedStmt } from '../database'
import { word } from '../vocab'
import { fail } from './ipc-utils'

// Putting a list in the Trash leaves its rows active for Restore. Check the
// list itself on a fresh load and on the smaller reads that refresh the view.
export function gridForRead(gridId: number): Grid | undefined {
  return cachedStmt('grid_live_by_id', `SELECT * FROM grids WHERE id = ? AND ${liveGrid('')}`).get(gridId) as Grid | undefined
}

export function gridUnavailable() {
  return fail(`That ${word('list')} no longer exists. It may have been deleted.`)
}
