/**
 * Amounts a form added on or took off another number stay true.
 *
 * A form question can "add on" or "take off" its amount to a number on a
 * linked record or on its own record ("also … how: 'add' | 'subtract'",
 * forms.ts). What it did is remembered durably, per record, in a settings row
 * `form_carry:<rowId>` (FORM_CARRY_PREFIX, no schema change): for each
 * question, where it went (the link it followed, the column) and the signed
 * amount actually applied to each target, after "take off" stopped at zero.
 *
 * Whenever that record changes in a way that moves the money (its amount is
 * edited by any path, it goes to the Trash or comes back, its link is moved
 * to another record or taken away, it or a target moves to another list and
 * back) the targets are brought to what the record says now:
 * each by the difference, through the normal edit path (history, change note,
 * deadlines), with a short system note on the target saying why, inside the
 * change's own transaction. Undo of that change is another change, so it puts
 * the target back the same way. A form's own Undo restores what it wrote and
 * this memory together (FormChange.carryMemo).
 *
 * "Copy" isn't kept in step. A date carried with "keep the later date" (a
 * paid-through date) is remembered too, with the date the target held before
 * (`dates` in the same row): when the record goes to the Trash the target goes
 * back to that date, but only while it still holds the date this record set
 * (otherwise it's left, with a note saying why); restoring the record puts
 * it forward again. Edits and new links don't move a carried date, and
 * archiving changes nothing.
 *
 * A record from before this memory existed has none and is left alone. A
 * target since deleted for good, or its column, is skipped without an error.
 */
import { z } from 'zod'
import { BrowserWindow } from 'electron'
import { getDb } from './database'
import { writeCellEdit } from './cell-write'
import { onCarryChange, type CarryReason } from './carry-hooks'
import { word } from './vocab'
import { rematerializeForRecord } from './appointments'
import { logNonFatal, notifyCaseLogChanged } from './ipc/ipc-utils'
import { IPC } from '../shared/ipc-channels'
import { linkColumnSpecs } from '../shared/links'
import { liveGrid } from '../shared/liveRecords'
import { formatDue } from '../shared/deadlineEngine'
import { FORM_CARRY_PREFIX, type FormChange } from '../shared/forms'

interface Col { id: number; grid_id: number; name: string; column_type: string; config: string | null }

const entrySchema = z.object({
  /** The form, the question's column on the record, how, the link followed (none: this record) and the column it went to */
  form: z.number().int().positive(),
  from: z.number().int().positive(),
  how: z.enum(['add', 'subtract']),
  link: z.number().int().positive().optional(),
  to: z.number().int().positive(),
  /** Target record id → the signed amount applied to it now */
  applied: z.record(z.string().regex(/^\d+$/), z.number().finite()),
}).strict()
export type CarryEntry = z.infer<typeof entrySchema>

const ISO = /^\d{4}-\d{2}-\d{2}$/
/** A date one question carried with "keep the later date": per target, what was there before, what it set, and whether the Trash put it back */
const dateEntrySchema = z.object({
  form: z.number().int().positive(),
  from: z.number().int().positive(),
  link: z.number().int().positive().optional(),
  to: z.number().int().positive(),
  set: z.record(z.string().regex(/^\d+$/), z.object({
    before: z.string().regex(ISO).nullable(),
    set: z.string().regex(ISO),
    back: z.literal(true).optional(),
  }).strict()),
}).strict()
export type CarriedDate = z.infer<typeof dateEntrySchema>
const memoSchema = z.object({ entries: z.array(entrySchema).max(200), dates: z.array(dateEntrySchema).max(200).optional() }).strict()
export type CarryMemo = z.infer<typeof memoSchema>

const keyOf = (rowId: number) => `${FORM_CARRY_PREFIX}${rowId}`

/** The stored memory as text (null when there is none), for a form's undo to put back */
export function carryMemoText(rowId: number): string | null {
  return (getDb().prepare('SELECT value FROM settings WHERE key = ?').get(keyOf(rowId)) as { value: string } | undefined)?.value ?? null
}

/** A record's memory, as far as it can be read (never throws on stored data) */
export function readCarryMemo(rowId: number): CarryMemo | null {
  const raw = carryMemoText(rowId)
  if (!raw) return null
  try {
    const p = memoSchema.safeParse(JSON.parse(raw))
    return p.success ? p.data : null
  } catch { return null }
}

function writeMemo(rowId: number, memo: CarryMemo | null): void {
  const db = getDb()
  const kept = memo ? memo.entries : []
  const dates = (memo?.dates ?? []).filter(d => Object.keys(d.set).length > 0)
  if (!kept.length && !dates.length) db.prepare('DELETE FROM settings WHERE key = ?').run(keyOf(rowId))
  else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(keyOf(rowId), JSON.stringify({ entries: kept, ...(dates.length ? { dates } : {}) }))
}

/** Put a memory back as it was (a form's undo or redo); null takes it away. Text that isn't a memory is ignored (it came through the window) */
export function putCarryMemo(rowId: number, text: string | null): void {
  if (text === null) { getDb().prepare('DELETE FROM settings WHERE key = ?').run(keyOf(rowId)); return }
  let memo: CarryMemo | null = null
  try { const p = memoSchema.safeParse(JSON.parse(text)); memo = p.success ? p.data : null } catch { memo = null }
  if (memo) writeMemo(rowId, memo)
}

/** The memory with nothing applied any more (a form's undo of a record it made: the record is in the Trash, its amounts taken back) */
export function carryMemoNothingApplied(text: string | null): string | null {
  if (!text) return null
  try {
    const p = memoSchema.safeParse(JSON.parse(text))
    if (!p.success) return null
    // Carried dates: the undo put each target back itself, so they are as the Trash leaves them (restoring puts them forward)
    const dates = (p.data.dates ?? []).map(d => ({ ...d, set: Object.fromEntries(Object.entries(d.set).map(([k, v]) => [k, { ...v, back: true as const }])) }))
    return JSON.stringify({ entries: p.data.entries.map(e => ({ ...e, applied: Object.fromEntries(Object.keys(e.applied).map(k => [k, 0])) })), ...(dates.length ? { dates } : {}) })
  } catch { return null }
}

/** Remember what a form just added on or took off (an entry already there for this question and target is added to) */
export function rememberCarry(rowId: number, e: Omit<CarryEntry, 'applied'>, targetRowId: number, applied: number): void {
  const memo = readCarryMemo(rowId) ?? { entries: [] }
  const same = memo.entries.find(x => x.from === e.from && x.how === e.how && x.to === e.to && (x.link ?? null) === (e.link ?? null))
  const entry = same ?? { ...e, applied: {} }
  entry.applied[String(targetRowId)] = (entry.applied[String(targetRowId)] ?? 0) + applied
  if (!same) memo.entries.push(entry)
  writeMemo(rowId, memo)
}

/**
 * Remember a date a form just carried with "keep the later date". A target this
 * question already moved keeps the date it held before the first time, so the
 * Trash puts back what was there before this record, not its own earlier date.
 */
export function rememberCarriedDate(rowId: number, e: Omit<CarriedDate, 'set'>, targetRowId: number, before: string | null, set: string): void {
  if (!ISO.test(set)) return
  const memo = readCarryMemo(rowId) ?? { entries: [] }
  const dates = memo.dates ?? []
  const same = dates.find(x => x.form === e.form && x.from === e.from && x.to === e.to && (x.link ?? null) === (e.link ?? null))
  const entry = same ?? { ...e, set: {} }
  const had = entry.set[String(targetRowId)]
  entry.set[String(targetRowId)] = { before: had && !had.back ? had.before : before !== null && ISO.test(before) ? before : null, set }
  if (!same) dates.push(entry)
  writeMemo(rowId, { ...memo, dates })
}

/** Whether this record already remembers a question's amount going there (then the form doesn't apply it again) */
export function remembersCarry(rowId: number, e: Pick<CarryEntry, 'from' | 'how' | 'to' | 'link'>): boolean {
  return !!readCarryMemo(rowId)?.entries.some(x => x.from === e.from && x.how === e.how && x.to === e.to && (x.link ?? null) === (e.link ?? null))
}

// ── Keeping the targets in step ──────────────────────────────────────────────

/** An amount from what was typed ("$1,200.50"); NaN when it isn't one */
function parseAmount(v: string | null | undefined): number {
  if (v === null || v === undefined) return NaN
  const t = v.replace(/[$,\s]/g, '')
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN
}
const plainNumber = (n: number): string => String(parseFloat(n.toFixed(6)))
const MONEY = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const amountText = (c: Col, n: number): string => c.column_type === 'currency' ? `$${MONEY.format(n)}` : String(parseFloat(n.toFixed(6)))

function configOf(c: Col): Record<string, unknown> {
  try { return JSON.parse(c.config || '{}') as Record<string, unknown> } catch { return {} }
}

/** Where a form's own undo, redo or submit collects the target cells this changes, so its one Undo step puts them back */
let collector: FormChange['carried'] | null = null
/** A form's undo and redo put targets back themselves: nothing is kept in step meanwhile */
let paused = 0
let syncing = false

/**
 * Records kept in step outside a form (an edit, a link change, the Trash), told
 * to open windows once the change is done: the open list reloads them and their
 * notes re-read. A form's own submit, undo and redo refresh what they carried.
 */
let toAnnounce: Set<number> | null = null
function announce(rowId: number): void {
  if (collector) return
  if (!toAnnounce) {
    const ids = new Set<number>()
    toAnnounce = ids
    // After the change's transaction and its reply
    setImmediate(() => {
      if (toAnnounce === ids) toAnnounce = null
      try {
        BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.CARRIED_WRITTEN, [...ids]) })
        for (const id of ids) notifyCaseLogChanged(id)
      } catch (err) { logNonFatal('form-carry', 'announce kept-in-step records', err) }
    })
  }
  toAnnounce.add(rowId)
}

/** Run `fn` with the target cells this module changes listed in `into` */
export function collectCarried<T>(into: FormChange['carried'], fn: () => T): T {
  const before = collector
  collector = into
  try { return fn() } finally { collector = before }
}

/** Run `fn` without keeping amounts in step (a form's undo and redo, which restore them as they were) */
export function withoutCarrySync<T>(fn: () => T): T {
  paused++
  try { return fn() } finally { paused-- }
}

/** The records at the other end of a link column, any that still exist (in the Trash or archived too) */
function linkedTargets(rowId: number, link: Col): number[] {
  const spec = linkColumnSpecs([link])[0]
  if (!spec) return []
  const [mine, other] = spec.direction === 'forward' ? ['from_row_id', 'to_row_id'] : ['to_row_id', 'from_row_id']
  return (getDb().prepare(`SELECT l.${other} AS id FROM record_links l JOIN rows r ON r.id = l.${other} WHERE l.link_type_id = ? AND l.${mine} = ? ORDER BY l.id`)
    .all(spec.typeId, rowId) as Array<{ id: number }>).map(r => r.id)
}

/** Why a target changed, in the words of its system note */
function because(reason: CarryReason, source: { word: string; name: string }, fromCol: Col | undefined, amount: string, stillHere: boolean, targetWord: string): string {
  const who = `${source.word} ${source.name}`.trim()
  switch (reason.kind) {
    case 'trash': return `${who} was moved to the Trash`
    case 'restore': return `${who} was restored from the Trash`
    case 'edit': return `${who} had its ${fromCol?.name ?? 'amount'} changed${amount ? ` to ${amount}` : ''}`
    case 'link': return stillHere ? `${who} was linked to this ${targetWord}` : `${who} is no longer linked to this ${targetWord}`
  }
}

/**
 * Bring every target of one record's remembered amounts to what the record
 * says now. A record in the Trash carries nothing; a live one carries its
 * amount to each record its link reaches now (or itself). "Take off" never
 * goes below zero, and what it really took is what's remembered.
 */
function syncRecord(rowId: number, reason: CarryReason): void {
  const memo = readCarryMemo(rowId)
  if (!memo) return
  if (reason.kind === 'trash' || reason.kind === 'restore') syncDates(rowId, memo, reason)
  // An amount edit reaches only the questions on that column
  if (reason.kind === 'edit' && !memo.entries.some(e => e.from === reason.columnId)) return
  const db = getDb()
  // A record of a list in the Trash carries nothing either, as one in the Trash itself
  const row = db.prepare(`SELECT r.grid_id, r.display_name, r.deleted_at, ${liveGrid('g')} AS list_live FROM rows r JOIN grids g ON g.id = r.grid_id WHERE r.id = ?`)
    .get(rowId) as { grid_id: number; display_name: string | null; deleted_at: string | null; list_live: number } | undefined
  if (!row) return
  const colOf = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?')
  const cell = db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?')
  const targetRow = db.prepare('SELECT grid_id FROM rows WHERE id = ?')
  const source = { word: word('record', {}, row.grid_id), name: row.display_name?.trim() || '' }
  for (const e of memo.entries) {
    const fromCol = colOf.get(e.from) as Col | undefined
    const toCol = colOf.get(e.to) as Col | undefined
    // The column it went to was removed: nothing to keep in step
    if (!toCol) continue
    let targets: number[]
    // Nor does one moved to another list than its form's: moving it back carries again
    if (row.deleted_at !== null || !row.list_live || (fromCol && fromCol.grid_id !== row.grid_id)) targets = []
    else if (e.link === undefined) targets = [rowId]
    else {
      const link = colOf.get(e.link) as Col | undefined
      // The link column was removed: what it reaches can't be known, so nothing moves
      if (!link || link.column_type !== 'link') continue
      targets = linkedTargets(rowId, link).filter(id => (targetRow.get(id) as { grid_id: number } | undefined)?.grid_id === toCol.grid_id)
    }
    const raw = fromCol ? (cell.get(rowId, e.from) as { value: string | null } | undefined)?.value ?? null : null
    const amount = parseAmount(raw)
    const want = Number.isFinite(amount) && amount > 0 ? (e.how === 'add' ? amount : -amount) : 0
    const ids = [...new Set([...targets.map(String), ...Object.keys(e.applied)])]
    for (const key of ids) {
      const t = Number(key)
      const have = e.applied[key] ?? 0
      const desired = targets.includes(t) ? want : 0
      let delta = desired - have
      if (Math.abs(delta) < 1e-9) continue
      const tr = targetRow.get(t) as { grid_id: number } | undefined
      // Deleted for good: forget it
      if (!tr) { delete e.applied[key]; continue }
      // On another list for now (a move gives amounts back first, so only one it couldn't): the
      // amount is still in its value, so keep remembering it for when it comes back
      if (tr.grid_id !== toCol.grid_id) continue
      const currentRaw = (cell.get(t, e.to) as { value: string | null } | undefined)?.value ?? null
      const current = currentRaw === null || currentRaw.trim() === '' ? 0 : parseAmount(currentRaw)
      // A number that isn't one now: leave it, keep remembering what's owed
      if (!Number.isFinite(current)) continue
      // Taking off stops at zero, as when the form first took it off
      if (e.how === 'subtract' && delta < 0 && current + delta < 0) delta = -current
      if (Math.abs(delta) < 1e-9) { if (desired === 0 && have === 0) delete e.applied[key]; continue }
      const next = current + delta
      const amountWords = amountText(toCol, Math.abs(delta))
      const back = desired === 0 || Math.abs(desired) < Math.abs(have)
      const note = `${toCol.name} went ${back ? 'back ' : ''}${delta > 0 ? 'up' : 'down'} by ${amountWords}: ${because(reason, source, fromCol, fromCol && Number.isFinite(amount) ? amountText(fromCol, amount) : '', desired !== 0, word('record', {}, toCol.grid_id))}`
      const { previous, sysLogId } = writeCellEdit(t, e.to, toCol.grid_id, plainNumber(next), { name: toCol.name, column_type: toCol.column_type, config: configOf(toCol) }, { carryNote: note })
      collector?.push({ rowId: t, columnId: e.to, previous, next: plainNumber(next), noteId: sysLogId })
      announce(t)
      const now = have + delta
      if (Math.abs(now) < 1e-9 && desired === 0) delete e.applied[key]
      else e.applied[key] = parseFloat(now.toFixed(6))
    }
  }
  writeMemo(rowId, memo)
}

const dayWords = (ymd: string | null): string => (ymd ? formatDue(ymd) : 'empty')

/**
 * Dates this record carried with "keep the later date", when it goes to the
 * Trash or comes back. Trash: each target still holding the date this record
 * set goes back to what it held before (a changed one is left, and its notes
 * say why). Restore: each one the Trash put back goes forward again, unless it
 * already holds that date or a later one. Through the normal edit path, with a
 * system note on the target; the memory is changed in place for syncRecord to write.
 */
function syncDates(rowId: number, memo: CarryMemo, reason: { kind: 'trash' | 'restore' }): void {
  if (!memo.dates?.length) return
  const db = getDb()
  const row = db.prepare('SELECT grid_id, display_name FROM rows WHERE id = ?').get(rowId) as { grid_id: number; display_name: string | null } | undefined
  if (!row) return
  const colOf = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?')
  const cell = db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?')
  const targetRow = db.prepare('SELECT grid_id FROM rows WHERE id = ?')
  const note = db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))")
  const who = `${word('record', {}, row.grid_id)} ${row.display_name?.trim() || ''}`.trim()
  const moved = new Set<number>()
  for (const d of memo.dates) {
    const toCol = colOf.get(d.to) as Col | undefined
    // The column it went to was removed: nothing to put back
    if (!toCol) continue
    for (const [key, s] of Object.entries(d.set)) {
      const t = Number(key)
      const tr = targetRow.get(t) as { grid_id: number } | undefined
      // Deleted for good: forget it. On another list for now: left for when it comes back
      if (!tr) { delete d.set[key]; continue }
      if (tr.grid_id !== toCol.grid_id) continue
      const current = (cell.get(t, d.to) as { value: string | null } | undefined)?.value ?? null
      const now = current === null || current.trim() === '' ? null : current
      if (reason.kind === 'trash') {
        if (s.back) continue
        if (now !== s.set) {
          // Changed since (by hand, or by a later entry): left as it is, and said so
          note.run(t, `${toCol.name} was left at ${dayWords(now)}: ${who} was moved to the Trash, but ${toCol.name} has changed since it was set to ${dayWords(s.set)}`)
          announce(t)
          continue
        }
        const { previous, sysLogId } = writeCellEdit(t, d.to, toCol.grid_id, s.before, { name: toCol.name, column_type: toCol.column_type, config: configOf(toCol) },
          { carryNote: `${toCol.name} went back to ${dayWords(s.before)}: ${who} was moved to the Trash` })
        collector?.push({ rowId: t, columnId: d.to, previous, next: s.before, noteId: sysLogId })
        announce(t)
        d.set[key] = { ...s, back: true }
        moved.add(t)
      } else {
        if (!s.back) continue
        // Already that date or a later one: nothing to put forward ("keep the later date")
        if (now !== null && ISO.test(now) && now >= s.set) { d.set[key] = { before: s.before, set: s.set }; continue }
        if (now !== null && !ISO.test(now)) continue
        const { previous, sysLogId } = writeCellEdit(t, d.to, toCol.grid_id, s.set, { name: toCol.name, column_type: toCol.column_type, config: configOf(toCol) },
          { carryNote: `${toCol.name} went forward to ${dayWords(s.set)}: ${who} was restored from the Trash` })
        collector?.push({ rowId: t, columnId: d.to, previous, next: s.set, noteId: sysLogId })
        announce(t)
        d.set[key] = { before: now, set: s.set }
        moved.add(t)
      }
    }
  }
  // A date that ends someone's repeating appointments: the series follows, as after an edit
  for (const t of moved) {
    try { rematerializeForRecord(t) } catch (err) { logNonFatal('form-carry', 'appointment series', err) }
  }
}

/** Keep amounts in step for each record that changed (not while a form's undo or redo puts them back itself) */
export function syncCarried(rowIds: number[], reason: CarryReason): void {
  if (paused > 0 || syncing) return
  syncing = true
  try {
    for (const id of new Set(rowIds)) syncRecord(id, reason)
  } finally { syncing = false }
}

onCarryChange(syncCarried)
