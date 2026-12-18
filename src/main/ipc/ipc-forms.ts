/**
 * ipc-forms.ts — forms: save, submit, undo (generalization W08).
 */
import { BrowserWindow } from 'electron'
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { formBackLinkSchema, type FormChange } from '../../shared/forms'
import { ok, fail, validId, notifyCaseLogChanged, assertSafePath, pickSavePath } from './ipc-utils'
import { handlersFor, idArg, schemaArg } from './ipc-define'
import { buildFormPdf, FormPrintError } from '../export-forms'
import { atomicWriteFileAsync } from '../export-shared'
import { localDateString } from '../../shared/dates'
import { FormError, listForms, getForm, saveForm, deleteForm, submitForm, undoFormSubmit, redoFormSubmit, redoClearUpdate, movedOf, unlinkedOf, formStartValues, type FormValues } from '../forms'
import { deleteKeepingCopy } from '../library-restore'
import { getDb } from '../database'
import { LinkError } from '../links'
import { newLinksSchema, replayLinkedSubmit, submitWithLinks } from './linked-submit'
import { followRenames, type Renamed } from '../rename-follow'

function action<T>(fn: () => T) {
  try { return ok(fn()) } catch (err) {
    if (err instanceof FormError || err instanceof LinkError) return fail(err.message)
    throw err
  }
}

const validCarried = (v: unknown): boolean => {
  if (v === undefined) return true // a change made before forms could pass answers on
  if (!Array.isArray(v) || v.length > 5000) return false
  return v.every(e => !!e && typeof e === 'object' && validId((e as Record<string, unknown>).rowId) && validId((e as Record<string, unknown>).columnId)
    && [(e as Record<string, unknown>).previous, (e as Record<string, unknown>).next].every(x => x === null || typeof x === 'string')
    && optionalId((e as Record<string, unknown>).noteId) && optionalToken((e as Record<string, unknown>).reset))
}

/** A carried cell's change note: none, or a note id */
const optionalId = (v: unknown): boolean => v === undefined || v === null || validId(v)
const optionalToken = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.length === 36)

const validLinkRef = (v: unknown): boolean => !!v && typeof v === 'object'
  && validId((v as Record<string, unknown>).typeId) && validId((v as Record<string, unknown>).fromRowId) && validId((v as Record<string, unknown>).toRowId)

const validReplaced = (v: unknown): boolean => {
  if (v === undefined) return true // a change made before forms kept the links they replaced
  if (!Array.isArray(v) || v.length > 1000) return false
  return v.every(e => !!e && typeof e === 'object' && validLinkRef((e as Record<string, unknown>).removed) && validLinkRef((e as Record<string, unknown>).by))
}

/** The linked records a form's move took to a stage: every entry must be one movedOf trusts */
const validMoved = (v: unknown): boolean => {
  if (v === undefined) return true // a change made before forms could move a linked record
  if (!Array.isArray(v) || v.length > 1000) return false
  return movedOf({ moved: v as FormChange['moved'] }).length === v.length
    && v.every(m => validId((m as Record<string, unknown>).rowId) && validId((m as Record<string, unknown>).columnId) && ((m as { stage: string }).stage.length <= 200))
}

/** The links a form's emptying took away: every entry must be one unlinkedOf trusts */
const validUnlinked = (v: unknown): boolean => {
  if (v === undefined) return true // a change made before forms could empty a linked record's columns
  if (!Array.isArray(v) || v.length > 1000) return false
  return unlinkedOf({ unlinked: v as FormChange['unlinked'] }).length === v.length && v.every(e => validLinkRef((e as Record<string, unknown>).ref))
}

/** That the form was noted as used on the record: the form's id */
const validUsed = (v: unknown): boolean => v === undefined || (!!v && typeof v === 'object' && validId((v as Record<string, unknown>).formId))

/** The memory of amounts carried, before and after: text or null each (checked again before it's kept) */
const validCarryMemo = (v: unknown): boolean => v === undefined || (!!v && typeof v === 'object'
  && [(v as Record<string, unknown>).before, (v as Record<string, unknown>).after].every(x => x === null || (typeof x === 'string' && x.length <= 200_000)))

function validChange(v: unknown): v is FormChange {
  if (!v || typeof v !== 'object') return false
  const c = v as Record<string, unknown>
  return optionalToken(c.linkedToken) && optionalToken(c.carryResetToken)
    && validId(c.rowId) && typeof c.created === 'boolean' && (c.noteId === null || validId(c.noteId))
    && !!c.previous && typeof c.previous === 'object' && !!c.previousLinks && typeof c.previousLinks === 'object'
    && validCarried(c.carried) && validReplaced(c.replacedLinks) && validMoved(c.moved) && validUnlinked(c.unlinked) && validUsed(c.used) && validCarryMemo(c.carryMemo)
}

/**
 * Tell open windows that answers were passed on to other records, or links
 * changed on them: the lists they belong to may be open (the grid reloads
 * when it holds one of the changed columns), and a record page showing them
 * as linked details or deadlines re-reads. RECORD_LINKS_CHANGED carries the
 * changed record ids; `linked` are records a link back was made to.
 */
function announceCarried(change: FormChange, linked: number[] = []): void {
  // A record the form's move took to a stage changed too (its stage, maybe a date, notes and checklist)
  const carried = [...new Set([...(Array.isArray(change.carried) ? change.carried : []).map(c => c.rowId), ...movedOf(change).map(m => m.rowId)])]
  const relinked = [
    ...(Array.isArray(change.replacedLinks) ? change.replacedLinks : []).flatMap(e => [e.removed?.fromRowId, e.removed?.toRowId, e.by?.fromRowId, e.by?.toRowId]),
    // Links the form's emptying took away from a linked record
    ...unlinkedOf(change).flatMap(e => [e.ref.fromRowId, e.ref.toRowId]),
  ]
  const ids = [...new Set([...carried, ...relinked, ...linked].filter((id): id is number => validId(id)))]
  if (ids.length === 0) return
  BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.RECORD_LINKS_CHANGED, ids) })
  carried.forEach(id => notifyCaseLogChanged(id))
}

const define = handlersFor('ipc-forms')

/** A saved form that already exists and gets another name */
function formRenamed(input: unknown): Renamed[] {
  const i = (input && typeof input === 'object' ? input : {}) as { id?: unknown; name?: unknown }
  if (typeof i.id !== 'number' || typeof i.name !== 'string' || !i.name.trim()) return []
  const before = getDb().prepare('SELECT name FROM forms WHERE id = ?').get(i.id) as { name: string } | undefined
  return before && before.name !== i.name.trim() ? [{ kind: 'form', formId: i.id, from: before.name, to: i.name.trim() }] : []
}

const changeArg = () => z.custom<FormChange>(validChange, 'Invalid request')

export function registerFormHandlers(): void {
  define(IPC.FORM_LIST, [idArg()], (gridId) => ok(listForms(gridId)))

  // Help topics and notes that point at the form by its name follow a new name (rename-follow.ts)
  define(IPC.FORM_SAVE, [z.unknown()], (input) => action(() => followRenames(formRenamed(input), () => saveForm(input as never))), { write: true })

  // Keeps a copy for Undo, which puts it back under the same id (Q4)
  define(IPC.FORM_DELETE, [idArg()], (id) => action(() => ({ undoToken: deleteKeepingCopy('form', id, () => deleteForm(id)) })), { write: true })

  define(IPC.FORM_SUBMIT, [
    idArg(),
    idArg().nullable(),
    z.custom<FormValues>(v => !!v && typeof v === 'object' && !Array.isArray(v), 'Invalid answers'),
    z.unknown(),
    // A new record started from another record's page: the link back to it, made in the same step
    schemaArg(formBackLinkSchema.nullish(), 'Invalid request'),
    schemaArg(newLinksSchema.optional(), 'Check the new names and keep each one to 500 characters or fewer.'),
  ], (formId, rowId, values, noteAnswers, back, links) => {
    const notes = (noteAnswers && typeof noteAnswers === 'object' ? noteAnswers : {}) as Record<string, unknown>
    if (!Object.values(notes).every(v => typeof v === 'string' && v.length <= 20_000)) return fail('Invalid answers')
    const form = getForm(formId)
    if (!form) return fail('That form no longer exists.')
    const res = action(() => links?.length
      ? submitWithLinks(form, rowId, values, notes as Record<string, string>, back ?? null, links)
      : submitForm(formId, rowId, values, notes as Record<string, string>, back ?? null))
    if (res.ok && res.data.noteId !== null) notifyCaseLogChanged(res.data.rowId)
    if (res.ok) announceCarried(res.data, back && res.data.created ? [back.rowId, res.data.rowId] : [])
    return res
  }, { write: true })

  define(IPC.FORM_UNDO, [changeArg()], (change) => {
    const res = action(() => {
      if (change.linkedToken) return replayLinkedSubmit(change.linkedToken, 'undo')
      undoFormSubmit(change)
      return change
    })
    if (!res.ok) return res
    if (res.data.noteId !== null) notifyCaseLogChanged(res.data.rowId)
    announceCarried(res.data)
    return ok(undefined)
  }, { write: true })

  // Redo of a submit that made a record: bring it back from the Trash (false when it's gone). The
  // change comes back with its linked record moved again, so the next undo takes that move back.
  define(IPC.FORM_REDO, [changeArg()], (change) => {
    const res = action(() => {
      if (change.linkedToken) return replayLinkedSubmit(change.linkedToken, 'redo')
      if (change.carryResetToken && !change.created) return redoClearUpdate(change)
      return redoFormSubmit(change) && change
    })
    if (!res.ok) return res
    if (!res.data) return ok(false as const)
    notifyCaseLogChanged(res.data.rowId)
    announceCarried(res.data)
    return ok(res.data)
  }, { write: true })

  // Starting values of questions that start from a linked record (forms, second round)
  define(IPC.FORM_START_VALUES, [
    idArg(),
    idArg().nullable(),
    z.record(z.string().regex(/^\d{1,12}$/), z.array(z.number().int().positive()).max(200)),
    schemaArg(formBackLinkSchema.nullish(), 'Invalid request'),
  ], (formId, rowId, picked, back) => action(() => formStartValues(formId, rowId, picked, back ?? null)))

  define(IPC.FORM_PRINT, [idArg(), idArg().nullable()], async (formId, rowId) => {
    let built: ReturnType<typeof buildFormPdf>
    try { built = buildFormPdf(formId, rowId) } catch (err) { if (err instanceof FormPrintError) return fail(err.message); throw err }
    const safe = built.name.replace(/[^\w -]+/g, '').trim() || 'form'
    const filePath = await pickSavePath({
      title: rowId === null ? 'Save blank form' : 'Save filled form',
      defaultPath: `${safe}${rowId === null ? ' (blank)' : ''}-${localDateString()}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (!filePath) return ok(null)
    assertSafePath(filePath)
    await atomicWriteFileAsync(filePath, Buffer.from(built.pdf.output('arraybuffer')))
    return ok(filePath)
  })
}
