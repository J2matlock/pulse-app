import type { DbOpenFailureKind } from '../shared/dbOpen'

/**
 * An inaccessible drive tells us nothing about which key or copy is right.
 * Check before treating an open failure as damage, including while looking
 * for data moved aside by an interrupted restore.
 */
export function storageOpenFailure(error: unknown): DbOpenFailureKind | null {
  const seen = new Set<unknown>()
  for (let err = error; err != null && !seen.has(err);) {
    seen.add(err)
    const { code, errno, syscall, message, cause } = err as NodeJS.ErrnoException
    // SQLite's extended result codes share their primary code's prefix.
    // Some callers only have the message. Linux quota errors can reach
    // Node as UNKNOWN with the original negative errno.
    const text = typeof err === 'string' ? err : typeof message === 'string' ? message : ''
    const name = typeof code === 'string' ? code : text.split(/[\s:]/, 1)[0] ?? ''
    if (name === 'SQLITE_READONLY_DBMOVED') return 'storage'
    const primary = name.startsWith('SQLITE_') ? name.split('_', 2).join('_') : name
    if (errno === -122 || ['ENOSPC', 'EDQUOT', 'EFBIG', 'SQLITE_FULL', 'PULSE_DATA_DRIVE_FULL'].includes(primary)
      || /database or disk is full|no space left on device|disk quota exceeded/i.test(text)) return 'full'
    if (['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_PROTOCOL', 'EBUSY', 'EAGAIN', 'ETXTBSY'].includes(primary)
      || /database(?: table| schema)? is (locked|busy)|file in use/i.test(text)) return 'busy'
    if (['SQLITE_READONLY', 'SQLITE_PERM', 'EACCES', 'EPERM', 'EROFS'].includes(primary)
      || /read-only file system|attempt to write a readonly database|permission denied/i.test(text)) return 'read-only'
    if (syscall || (typeof errno === 'number' && errno < 0)
      || ['SQLITE_IOERR', 'SQLITE_CANTOPEN', 'SQLITE_NOMEM', 'SQLITE_INTERRUPT'].includes(primary)
      || ['EIO', 'ENODEV', 'ENXIO', 'ENOENT', 'ENOTDIR', 'EISDIR', 'EMFILE', 'ENFILE', 'ENOMEM', 'ESTALE', 'ETIMEDOUT'].includes(primary)
      || /disk I\/O error|unable to open database file|directory does not exist/i.test(text)) return 'storage'
    err = cause
  }
  return null
}
