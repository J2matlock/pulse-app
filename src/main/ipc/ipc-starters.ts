/**
 * ipc-starters.ts — STARTER_* IPC handlers: opening a template file, its
 * preview and apply (generalization W01 §4.3), and sharing your own setup as
 * one (§4.4). Pulse has no built-in templates; every one comes from a file.
 */
import { randomUUID } from 'crypto'
import { BrowserWindow } from 'electron'
import { z } from 'zod'
import { textLength } from '../../shared/textLength'
import { IPC } from '../../shared/ipc-channels'
import { summarizeStarter, type StarterSource } from '../../shared/starters/schema'
import { ok, fail, assertSafePath, rememberUserChosenPaths, openFileDialog, saveFileDialog, PATH_REFUSED_MESSAGE } from './ipc-utils'
import { applyStarter, checkSetupReview, exportWorkspaceStarter, loadStarter, previewStarter, starterFingerprint, StarterError, workspaceMadeFor, workspaceTerms } from '../starters'
import { atomicWriteFileSync } from '../export-shared'
import { notifyWorkspaceChanged } from './ipc-workspace'
import { handlersFor } from './ipc-define'
import { getDb, registerCloseHook } from '../database'
import { logger } from '../logger'
import { applyStarterUpdate, assertUpdatable, planStarterUpdate } from '../starter-update'
import { revertSetupChange, SetupChangeError } from '../setup-change'
import { templateSources } from '../template-items'
import { listTemplateTips } from '../template-tips'
import { backupBeforeUpdate, describeBackupError } from '../backup'
import { rememberSavedFile } from '../saved-files'

// The window never handles file paths: a file opened through the dialog here
// gets a token, and the window refers to it by that token.
const fileTokens = new Map<string, StarterSource>()
const MAX_TOKENS = 10

/** Remember an opened template file; returns the token the window uses for it. */
export function registerStarterFile(filePath: string, starter = loadStarter({ filePath })): string {
  const token = randomUUID()
  fileTokens.set(token, { filePath, fingerprint: starterFingerprint(starter) })
  while (fileTokens.size > MAX_TOKENS) fileTokens.delete(fileTokens.keys().next().value!)
  return token
}

const KEY = /^[a-z0-9-]{1,40}$/
const refSchema = z.object({ fileToken: z.string().uuid() }).strict()
const variantSchema = z.string().regex(KEY).optional()
const reviewToken = z.string().regex(/^[0-9a-f]{64}$/).optional()
const optionsSchema = z.object({
  reviewed: reviewToken,
  lists: z.array(z.string().regex(KEY)).max(50),
  applyWords: z.boolean(),
  applyFeatures: z.boolean(),
  sampleData: z.boolean(),
  variant: variantSchema,
}).strict()

/** "This is the same as…": a file item's id → the id of the item here */
const pairsSchema = z.record(z.string().check(textLength({ min: 1, max: 300 })), z.number().int().positive())
  .refine(p => Object.keys(p).length <= 500, 'Invalid pairs')

const updateOptionsSchema = z.object({
  reviewed: reviewToken,
  variant: variantSchema,
  take: z.array(z.string().check(textLength({ max: 300 }))).max(2000),
  pairs: pairsSchema.optional(),
}).strict()

/** A window reference → a source main can load, or null if unknown/expired */
function resolveRef(ref: unknown): StarterSource | null {
  const r = refSchema.safeParse(ref)
  if (!r.success) return null
  return fileTokens.get(r.data.fileToken) ?? null
}

/** StarterError messages are written for people; anything else gets a general one */
function failFrom(err: unknown, fallback: string) {
  return fail(err instanceof StarterError ? err.message : fallback)
}

const NOT_AVAILABLE = "That template file isn't open any more. Open it again."

const define = handlersFor('ipc-starters')

// The window's references resolve against this module's file tokens, and each
// handler answers one message for a bad reference before it looks at the rest,
// so the checks stay in the bodies.
export function registerStarterHandlers(): void {
  // The pending OS path is separate and can be offered again after unlock.
  registerCloseHook(() => fileTokens.clear())

  define(IPC.STARTER_PREVIEW, [z.unknown(), z.unknown()], (ref, variant) => {
    const src = resolveRef(ref)
    const v = variantSchema.safeParse(variant)
    if (!src || !v.success) return fail(NOT_AVAILABLE)
    try {
      return ok(previewStarter(src, v.data))
    } catch (err) {
      return failFrom(err, "We couldn't read that template file.")
    }
  })

  define(IPC.STARTER_APPLY, [z.unknown(), z.unknown()], (ref, opts) => {
    const src = resolveRef(ref)
    if (!src) return fail(NOT_AVAILABLE)
    const o = optionsSchema.safeParse(opts)
    if (!o.success) return fail("We couldn't add that template. Please try again.")
    try {
      const result = applyStarter(src, o.data)
      if (result.workspaceChanged) notifyWorkspaceChanged()
      if (result.activityTypesChanged) {
        BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.ACTIVITY_TYPES_CHANGED) })
      }
      return ok(result)
    } catch (err) {
      return failFrom(err, "We couldn't add that template. Nothing was changed.")
    }
  }, { write: true })

  define(IPC.STARTER_MADE_FOR, [], () => ok(workspaceMadeFor()))
  define(IPC.STARTER_TERMS, [], () => ok(workspaceTerms()))

  // ── Updating a setup from a newer version of its template file (6c) ──
  define(IPC.STARTER_UPDATE_PLAN, [z.unknown(), z.unknown(), z.unknown()], (ref, variant, pairs) => {
    const src = resolveRef(ref)
    const v = variantSchema.safeParse(variant)
    const p = pairsSchema.optional().safeParse(pairs ?? undefined)
    if (!src || !v.success || !p.success) return fail(NOT_AVAILABLE)
    try {
      return ok(planStarterUpdate(loadStarter(src), v.data, p.data))
    } catch (err) {
      return failFrom(err, "We couldn't read that template file.")
    }
  })

  define(IPC.STARTER_UPDATE_APPLY, [z.unknown(), z.unknown()], async (ref, opts) => {
    const src = resolveRef(ref)
    if (!src) return fail(NOT_AVAILABLE)
    const o = updateOptionsSchema.safeParse(opts)
    if (!o.success) return fail("We couldn't update your setup. Please try again.")
    let starter
    try {
      starter = loadStarter(src)
      assertUpdatable(starter)
      checkSetupReview(starter, true, o.data.reviewed)
    } catch (err) {
      return failFrom(err, "We couldn't read that template file.")
    }
    // A backup first; without one, nothing is changed
    let backupPath: string
    const db = getDb()
    try {
      backupPath = await backupBeforeUpdate()
      if (!db.open || getDb() !== db) return fail(NOT_AVAILABLE)
      rememberSavedFile(backupPath)
    } catch (err) {
      logger.error('ipc-starters', 'Backup before update failed', err)
      return fail(`Pulse couldn't make a backup first, so your setup wasn't changed. ${describeBackupError(err)}`)
    }
    try {
      // Another file or window may have updated the same setup while the
      // safety copy was being made. Recheck against the still-open workspace.
      assertUpdatable(starter)
      const { workspaceChanged, activityTypesChanged, ...result } = applyStarterUpdate(starter, o.data)
      if (workspaceChanged) notifyWorkspaceChanged()
      if (activityTypesChanged) BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.ACTIVITY_TYPES_CHANGED) })
      return ok({ ...result, backupPath })
    } catch (err) {
      logger.error('ipc-starters', 'Setup update failed', err)
      return failFrom(err, "We couldn't update your setup. Nothing was changed.")
    }
  }, { write: true })

  for (const [channel, direction] of [[IPC.STARTER_UPDATE_UNDO, 'undo'], [IPC.STARTER_UPDATE_REDO, 'redo']] as const) {
    define(channel, [z.string().uuid()], (token) => {
      try {
        revertSetupChange(token, direction)
      } catch (err) {
        if (err instanceof SetupChangeError) return fail(err.message)
        throw err
      }
      notifyWorkspaceChanged()
      BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.ACTIVITY_TYPES_CHANGED) })
      return ok(true as const)
    }, { write: true })
  }

  define(IPC.STARTER_SOURCES, [], () => ok(templateSources(getDb())))

  define(IPC.TEMPLATE_TIPS_LIST, [], () => ok(listTemplateTips(getDb())))

  define(IPC.STARTER_OPEN_FILE, [], async () => {
    const { canceled, filePaths } = await openFileDialog({
      title: 'Open a template file',
      properties: ['openFile'],
      filters: [{ name: 'Pulse template', extensions: ['pulse', 'json'] }],
    })
    const filePath = filePaths[0]
    if (canceled || !filePath) return ok(null)
    // Picked in Pulse's own dialog, so it may be anywhere but a system folder
    rememberUserChosenPaths([filePath])
    try { assertSafePath(filePath) } catch { return fail(PATH_REFUSED_MESSAGE) }
    try {
      const starter = loadStarter({ filePath })
      return ok({ source: { fileToken: registerStarterFile(filePath, starter) }, summary: summarizeStarter(starter) })
    } catch (err) {
      return failFrom(err, "We couldn't open that file.")
    }
  })

  define(IPC.WORKSPACE_EXPORT_TEMPLATE, [], async () => {
    let json: string
    // What a template file has no place for, said when it's saved
    const leftOut: string[] = []
    try {
      json = JSON.stringify(exportWorkspaceStarter(leftOut), null, 2)
    } catch (err) {
      return failFrom(err, "We couldn't save your setup. Please try again.")
    }
    const { canceled, filePath } = await saveFileDialog({
      title: 'Save my setup as a template file',
      defaultPath: 'my-pulse-setup.pulse',
      filters: [{ name: 'Pulse template', extensions: ['pulse'] }],
    })
    if (canceled || !filePath) return ok(null)
    const dest = filePath.endsWith('.pulse') ? filePath : `${filePath}.pulse`
    rememberUserChosenPaths([dest])
    try { assertSafePath(dest) } catch { return fail(PATH_REFUSED_MESSAGE) }
    atomicWriteFileSync(dest, json, 'utf8')
    return ok({ filePath: dest, leftOut })
  })
}
