/**
 * column-cache.ts — In-memory column metadata cache shared between cell writes,
 * spreadsheet imports, and starter setup updates without coupling domain modules
 * to IPC handler registration.
 */

export interface ColMeta {
  name: string
  column_type: string
  config: Record<string, unknown>
}

const _colMetaCache = new Map<number, ColMeta>()
let _colMetaDb: unknown = null

export function invalidateColumnCache(columnId?: number): void {
  if (columnId !== undefined) {
    _colMetaCache.delete(columnId)
  } else {
    _colMetaCache.clear()
  }
}

export function getCachedColMeta(db: unknown, columnId: number): ColMeta | undefined {
  if (db !== _colMetaDb) {
    _colMetaCache.clear()
    _colMetaDb = db
  }
  return _colMetaCache.get(columnId)
}

export function setCachedColMeta(columnId: number, meta: ColMeta): void {
  _colMetaCache.set(columnId, meta)
}
