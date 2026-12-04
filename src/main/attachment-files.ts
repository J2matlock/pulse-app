/**
 * Opening and saving attachments (generalization W09 §5). Opening writes a
 * short-lived copy for the system viewer to a private Pulse folder in the
 * computer's own temp folder (not the data folder: on Windows that sits beside
 * Pulse.exe, often on a Desktop or Documents folder OneDrive uploads). The
 * folder is wiped on lock, quit and startup, and each copy is removed ten
 * minutes after opening when the system allows. Saving a copy writes the
 * exact bytes where the person chooses (that copy isn't encrypted).
 */
import { createHash, randomBytes } from 'crypto'
import { lstatSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { app, shell } from 'electron'
import { getPortableDataDir } from './data-dir'
import { registerCloseHook } from './database'
import { attachmentBytes, getAttachment, AttachmentError, cleanFileName, keepExtension, isKeptExtension } from './attachments'
import { atomicWriteFileAsync } from './export-shared'
import { PREVIEW_MAX_BYTES, isImage } from '../shared/attachments'
import { ensurePrivateDir, PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './private-files'
import { logger } from './logger'

const EXT: Record<string, string> = {
  'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic',
  'application/rtf': 'rtf', 'text/plain': 'txt', 'text/csv': 'csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.spreadsheet': 'ods',
}
const REMOVE_AFTER_MS = 10 * 60 * 1000

/** Other endings a kind is just as well known by */
const SAME_KIND: Record<string, string[]> = { jpg: ['jpeg'], heic: ['heif'] }

/**
 * The name "Save a copy" suggests: it ends as the bytes really are. A rename
 * may give a kept file another kept ending ("report.pdf" for a Word file);
 * that one is swapped for the right one, or the copy would open in the wrong
 * program. Any other ending stays, with the right one after it (D-021).
 */
export function suggestedCopyName(fileName: string, mime: string): string {
  const name = cleanFileName(fileName)
  const ext = EXT[mime]
  if (!ext) return name
  const own = /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase()
  if (own === ext || SAME_KIND[ext]?.includes(own ?? '')) return name
  if (own && isKeptExtension(own)) return cleanFileName(`${name.slice(0, -own.length - 1)}.${ext}`)
  return keepExtension(name, `file.${ext}`)
}

/**
 * Where opened copies go: `<temp>/pulse-open-<hash of the data folder>`, so two
 * copies of Pulse (two data folders) never wipe each other's. Tests and
 * development may point it elsewhere with PULSE_TMP_OPEN_DIR; a packaged
 * Pulse ignores that.
 */
export function openedFilesDir(): string {
  const override = process.env.PULSE_TMP_OPEN_DIR
  if (override && !app.isPackaged) return override
  const key = createHash('sha256').update(resolve(getPortableDataDir())).digest('hex').slice(0, 16)
  return join(app.getPath('temp'), `pulse-open-${key}`)
}

/** Where earlier builds put opened copies, and where they go when the temp folder can't be used */
export function dataFolderOpenedFilesDir(): string {
  return join(getPortableDataDir(), 'tmp-open')
}

const ownedByUs = (uid: number): boolean => process.platform === 'win32' || typeof process.getuid !== 'function' || uid === process.getuid()

/**
 * The folder to write a copy to, made owner-only. In a shared temp folder
 * (/tmp) someone else could have made a folder or link of that name first: then,
 * or when the temp folder can't be written, the copy goes to the data folder as
 * before, and that is logged. Opening never fails over where the copy goes.
 */
function folderForCopies(): string {
  const dir = openedFilesDir()
  try {
    ensurePrivateDir(dir)
    const st = lstatSync(dir)
    if (!st.isDirectory()) throw new Error('not a folder')
    if (!ownedByUs(st.uid)) throw new Error('owned by another account')
    if (process.platform !== 'win32' && (st.mode & 0o777) !== PRIVATE_DIR_MODE) throw new Error('not owner-only')
    return dir
  } catch (err) {
    logger.warn('attachments', 'Opened copies go to the data folder: the temp folder can\'t be used', { reason: err instanceof Error ? err.message : String(err) })
    const fallback = dataFolderOpenedFilesDir()
    ensurePrivateDir(fallback)
    return fallback
  }
}

function wipeFolder(dir: string, removeFolder: boolean): number {
  let removed = 0
  try {
    // A link, or another account's folder in its place, is never followed into
    const st = lstatSync(dir)
    if (!st.isDirectory() || !ownedByUs(st.uid)) return 0
    for (const name of readdirSync(dir)) {
      try { rmSync(join(dir, name), { force: true, recursive: true }); removed++ } catch { /* still open (Windows): the next wipe tries again */ }
    }
    if (removeFolder) { try { rmdirSync(dir) } catch { /* not empty yet */ } }
  } catch { /* no folder */ }
  return removed
}

/**
 * Remove every opened copy (files the system still has open are left for next
 * time), and the data-folder `tmp-open` earlier builds used, folder and all,
 * until it is gone.
 */
export function wipeOpenedFiles(): number {
  return wipeFolder(openedFilesDir(), false) + wipeFolder(dataFolderOpenedFilesDir(), true)
}

/** "Erase everything": both places, folders included. Returns the ones still there. */
export function eraseOpenedFiles(): string[] {
  wipeFolder(openedFilesDir(), true)
  wipeFolder(dataFolderOpenedFilesDir(), true)
  return openedFilesLeftBehind()
}

/** Places of opened copies that are still on disk */
export function openedFilesLeftBehind(): string[] {
  return [openedFilesDir(), dataFolderOpenedFilesDir()].filter(d => { try { lstatSync(d); return true } catch { return false } })
}

// Locking or quitting closes the database; the opened copies go with it
registerCloseHook(() => { wipeOpenedFiles() })

/** Write a temporary copy for the system viewer; returns its path */
export function writeOpenedCopy(id: number): string {
  const a = getAttachment(id)
  if (!a || a.deleted_at) throw new AttachmentError('That file is no longer available.')
  const dir = folderForCopies()
  // A random name: nothing about the record shows in the folder
  const path = join(dir, `${randomBytes(12).toString('hex')}.${EXT[a.mime_type] ?? 'bin'}`)
  // 'wx': never into a file (or link) that is already there
  writeFileSync(path, attachmentBytes(id), { mode: PRIVATE_FILE_MODE, flag: 'wx' })
  setTimeout(() => { try { rmSync(path, { force: true }) } catch { /* removed at the next wipe */ } }, REMOVE_AFTER_MS).unref?.()
  return path
}

export async function openAttachment(id: number): Promise<void> {
  const path = writeOpenedCopy(id)
  const err = await shell.openPath(path)
  if (err) {
    logger.warn('attachments', 'open failed', { err })
    throw new AttachmentError("This computer doesn't have a program to open that file. Save a copy instead.")
  }
}

export async function saveAttachmentCopy(id: number, destPath: string): Promise<void> {
  const a = getAttachment(id)
  if (!a || a.deleted_at) throw new AttachmentError('That file is no longer available.')
  await atomicWriteFileAsync(destPath, attachmentBytes(id))
}

/** A data URL for showing a picture in the window; other files open in the system viewer */
export function previewAttachment(id: number): { dataUrl: string } | null {
  const a = getAttachment(id)
  if (!a || a.deleted_at || !isImage(a.mime_type) || a.size_bytes > PREVIEW_MAX_BYTES) return null
  return { dataUrl: `data:${a.mime_type};base64,${attachmentBytes(id).toString('base64')}` }
}
