/**
 * Amounts a form added on or took off another number stay true.
 *
 * A form question can "add on" or "take off" its amount to a number on a
 * linked record or on its own record ("also … how: 'add' | 'subtract'",
 * forms.ts). What it did is remembered durably, per record, in a settings row
 * `form_carry:<rowId>` (FORM_CARRY_PREFIX, no schema change): for each
 * question, where it went (the link it followed, the column) and the signed
 * amount actually applied to each target, after "take off" stopped at zero.
 * Conditional amounts keep the original "Only when" answers, including
 * amounts waiting for a match. Older entries have no condition to replay.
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
 * A form explicitly emptying a number or date starts it over. Each source
 * remembers the last such clear it saw on first use of a target cell. A later
 * clear retires that adjustment, even across Trash, unlink and relink. An
 * ordinary cell edit leaves this alone. Undo restores the previous marker.
 *
 * A record from before this memory existed has none and is left alone. A
 * target since deleted for good, or its column, is skipped without an error.
 */
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { BrowserWindow } from 'electron'
import { getDb } from './database'
import { writeCellEdit } from './cell-write'
import { onCarryChange, type CarryReason } from './carry-hooks'
import { word } from './vocab'
import { rematerializeForRecord } from './appointments'
import { logNonFatal, notifyCaseLogChanged } from './ipc/ipc-utils'
import { parseNumberCell } from '../shared/numbers'
import { IPC } from '../shared/ipc-channels'
import { linkColumnSpecs } from '../shared/links'
import { liveGrid } from '../shared/liveRecords'
import { formatDue } from '../shared/deadlineEngine'
import { FORM_CARRY_PREFIX, FORM_CARRY_RESET_PREFIX, formWhenSchema, MAX_ALSO, whenable, whenHolds, type FormChange } from '../shared/forms'
import { replayStore } from './ipc/replay'

interface Col { id: number; grid_id: number; name: string; column_type: string; config: string | null }

const entrySchema = z.object({
  /** The form, the question's column on the record, how, the link followed (none: this record) and the column it went to */
  form: z.number().int().positive(),
  from: z.number().int().positive(),
  how: z.enum(['add', 'subtract']),
  link: z.number().int().positive().optional(),
  to: z.number().int().positive(),
  /** Any matching condition qualifies this amount once. Absent means unconditional. */
  when: z.array(formWhenSchema).min(1).max(MAX_ALSO).optional(),
  /** Target record id → signed amount applied. Zero is a payment capped at zero. A pending target is absent. */
  applied: z.record(z.string().regex(/^\d+$/), z.number().finite()),
  /** Corrections cannot pay more than was owed on first application.
   * Restore may find a smaller balance, but Undo can bring the original
   * balance back. Keep that temporary limit separate. */
  caps: z.record(z.string().regex(/^\d+$/), z.object({
    original: z.number().nonnegative().finite(),
    active: z.number().nonnegative().finite(),
  }).strict()).optional(),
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
const memoSchema = z.object({
  entries: z.array(entrySchema).max(200),
  dates: z.array(dateEntrySchema).max(200).optional(),
  /** Target row:column → reset at first use (null before any clear). Older memos lack this map. */
  seen: z.record(z.string().regex(/^\d+:\d+$/), z.uuid().nullable()).optional(),
}).strict()
export type CarryMemo = z.infer<typeof memoSchema>

const keyOf = (rowId: number) => `${FORM_CARRY_PREFIX}${rowId}`

type Resets = Record<string, string>
const resetSchema = z.record(z.string().regex(/^\d+$/), z.uuid())
type Target = { gridId: number; resets: Resets }

/** Read only the settings of these targets, including those temporarily in the Trash. */
function targetsOf(ids: number[]): Map<number, Target> {
  const targets = new Map<number, Target>()
  if (!ids.length) return targets
  const rows = getDb().prepare(`SELECT r.id, r.grid_id, s.value FROM rows r
    LEFT JOIN settings s ON s.key = ? || r.id
    WHERE r.id IN (SELECT value FROM json_each(?))`).all(FORM_CARRY_RESET_PREFIX, JSON.stringify(ids)) as
    Array<{ id: number; grid_id: number; value: string | null }>
  for (const row of rows) {
    let resets: Resets = {}
    if (row.value !== null) {
      // An unreadable marker is not permission to reapply old amounts.
      try { resets = resetSchema.parse(JSON.parse(row.value)) } catch { continue }
    }
    targets.set(row.id, { gridId: row.grid_id, resets })
  }
  return targets
}

function saveResets(resets: Map<number, Resets>): void {
  const db = getDb()
  const put = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  const drop = db.prepare('DELETE FROM settings WHERE key = ?')
  for (const [id, values] of resets) {
    if (Object.keys(values).length) put.run(FORM_CARRY_RESET_PREFIX + id, JSON.stringify(values))
    else drop.run(FORM_CARRY_RESET_PREFIX + id)
  }
}

type Before = Map<number, Record<string, string | null>>
// A form can change another record's links or copy an approval into it.
// Undo restores all the resulting cells, so restore those records' memos too.
type Related = Map<number, { before: string; after: string }>
export interface RepeatClear { marker: string; token: string; before: Before; related: Related; stale: Error }
type RepeatUpdate = (repeat: RepeatClear) => FormChange
const resetHistory = replayStore<{ marker: string; before: Before; related: Related; rowId: number; update?: RepeatUpdate }>()

function checkRelated(related: Related, expected: 'before' | 'after', stale: Error): void {
  for (const [id, saved] of related) {
    if (JSON.stringify(readCarryMemo(id)) !== saved[expected]) throw stale
  }
}

/** Each clear can remove links followed by subsequent clears. Mark cells in
 * that same order, keeping one original marker per cell for the whole step. */
export function carryResets(change: FormChange, update?: RepeatUpdate, repeat?: RepeatClear) {
  let marker = repeat?.marker
  const before: Before = new Map()
  return {
    mark(ids: number[], columns: number[]) {
      if (!columns.length || !ids.length) return
      marker ??= randomUUID()
      const after = new Map<number, Resets>()
      for (const [id, { resets }] of targetsOf(ids)) {
        const saved = before.get(id) ?? {}
        for (const column of columns) {
          if (!Object.hasOwn(saved, column)) saved[column] = resets[column] ?? null
          resets[column] = marker
        }
        before.set(id, saved)
        after.set(id, resets)
      }
      saveResets(after)
    },
    finish() {
      const related: Related = collector?.related ?? new Map()
      related.delete(change.rowId)
      if (repeat && (repeat.related.size !== related.size || [...related].some(([id, saved]) =>
        repeat.related.get(id)?.after !== saved.after))) throw repeat.stale
      if (repeat && (repeat.before.size !== before.size || [...before].some(([id, cols]) => {
        const saved = repeat.before.get(id)
        return !saved || Object.keys(saved).length !== Object.keys(cols).length || Object.keys(cols).some(c => !Object.hasOwn(saved, c))
      }))) throw repeat.stale
      if (marker || related.size) change.carryResetToken = repeat?.token ?? resetHistory.keep({ marker: marker ?? randomUUID(), before, related, rowId: change.rowId, update })
    }
  }
}

/** Keep the replay and the reset together. A failed replay remains retryable. */
export function replayCarryReset<T>(change: FormChange, direction: 'undo' | 'redo', stale: Error, run: () => T): T {
  const token = change.carryResetToken
  if (token === undefined) return run()
  const result = resetHistory.run(token, direction, ({ marker, before, related, rowId, update }) => {
    if (rowId !== change.rowId || change.created === !!update) throw stale
    checkRelated(related, direction === 'undo' ? 'after' : 'before', stale)
    const after = new Map<number, Resets>()
    for (const [id, { resets }] of targetsOf([...before.keys()])) {
      for (const [column, previous] of Object.entries(before.get(id)!)) {
        if ((resets[column] ?? null) !== (direction === 'undo' ? marker : previous)) throw stale
        if (direction === 'redo') resets[column] = marker
        else if (previous === null) delete resets[column]
        else resets[column] = previous
      }
      after.set(id, resets)
    }
    // Undo checks the snapshots against the active markers before removing them.
    if (direction === 'redo') saveResets(after)
    const value = run()
    for (const [id, saved] of related) putCarryMemo(id, direction === 'undo' ? saved.before : saved.after)
    if (direction === 'undo') saveResets(after)
    return { value }
  })
  if (!result) throw stale
  return result.value
}

/** Repeating an update must reuse its marker: later Redo steps remember it. */
export function repeatClearUpdate(change: FormChange, stale: Error): FormChange {
  const token = change.carryResetToken
  if (!token) throw stale
  const next = resetHistory.run(token, 'redo', ({ marker, before, related, rowId, update }) => {
    if (change.created || rowId !== change.rowId || !update) throw stale
    checkRelated(related, 'before', stale)
    const targets = targetsOf([...before.keys()])
    for (const [id, columns] of before) {
      const target = targets.get(id)
      if (!target || Object.entries(columns).some(([c, old]) => (target.resets[c] ?? null) !== old)) throw stale
    }
    return update({ marker, before, related, token, stale })
  })
  if (!next) throw stale
  return next
}

/** Direct form replay writes snapshots without calling syncRecord, so it needs the same protection. */
export function checkCarried(items: FormChange['carried'], saving = false): boolean {
  const targets = targetsOf(items.map(it => it.rowId))
  for (const it of items) {
    const target = targets.get(it.rowId)
    if (!target) continue
    const reset = target.resets[it.columnId]
    if (saving && reset) it.reset = reset
    else if (reset !== it.reset) return false
  }
  return true
}

/** The stored memory as text (null when there is none), for a form's undo to put back */
export function carryMemoText(rowId: number): string | null {
  return (getDb().prepare('SELECT value FROM settings WHERE key = ?').get(keyOf(rowId)) as { value: string } | undefined)?.value ?? null
}

/** A record's memory, as far as it can be read (never throws on stored data) */
function readMemo(rowId: number): CarryMemo | null {
  const raw = carryMemoText(rowId)
  if (!raw) return null
  try {
    const p = memoSchema.safeParse(JSON.parse(raw))
    return p.success ? p.data : null
  } catch { return null }
}

/** A date that wasn't later has no change to undo, but a later refill still belongs to that same period. */
export function readCarryMemo(rowId: number): CarryMemo | null {
  const memo = readMemo(rowId)
  return memo?.entries.length || memo?.dates?.length ? memo : null
}

function currentCarry(memo: CarryMemo, rowId: number, columnId: number, resets: Resets): boolean {
  const now = resets[columnId] ?? null
  // A legacy entry may have been unlinked or trashed before a clear, leaving
  // no applied amount. Never assume an unseen target is new for such a memo.
  if (!memo.seen) return now === null
  const key = `${rowId}:${columnId}`
  if (memo.seen[key] === undefined) memo.seen[key] = now
  return memo.seen[key] === now
}

/** Bind new targets even when a subtraction stops at zero or a date doesn't advance. */
export function currentCarryTargets(rowId: number, columnId: number, ids: number[]): number[] {
  if (!ids.length) return []
  const memo = readMemo(rowId) ?? { entries: [], seen: {} }
  const targets = targetsOf(ids)
  const active = ids.filter(id => {
    const target = targets.get(id)
    return target && currentCarry(memo, id, columnId, target.resets)
  })
  if (active.length) writeMemo(rowId, memo)
  return active
}

function writeMemo(rowId: number, memo: CarryMemo | null): void {
  const db = getDb()
  const kept = memo ? memo.entries : []
  const dates = (memo?.dates ?? []).filter(d => Object.keys(d.set).length > 0)
  if (!kept.length && !dates.length && !memo?.seen) db.prepare('DELETE FROM settings WHERE key = ?').run(keyOf(rowId))
  else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(keyOf(rowId), JSON.stringify({ ...memo, entries: kept, dates: dates.length ? dates : undefined }))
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
    return JSON.stringify({ ...p.data, entries: p.data.entries.map(e => ({ ...e, applied: {} })), ...(dates.length ? { dates } : {}) })
  } catch { return null }
}

function rememberCap(entry: CarryEntry, key: string, balance: number): void {
  const caps = entry.caps ??= {}
  const available = Math.max(0, balance)
  const original = caps[key]?.original ?? available
  caps[key] = { original, active: Math.min(original, available) }
}

/** Remember what a form just added on or took off (an entry already there for this question and target is added to) */
export function rememberCarry(rowId: number, e: Omit<CarryEntry, 'applied'>, targetRowId: number | null, applied: number, balance?: number): void {
  const memo = readMemo(rowId) ?? { entries: [], seen: {} }
  const same = memo.entries.find(x => x.from === e.from && x.how === e.how && x.to === e.to && (x.link ?? null) === (e.link ?? null))
  const entry: CarryEntry = same ?? { ...e, applied: {}, ...(e.how === 'subtract' ? { caps: {} } : {}) }
  if (targetRowId !== null) {
    const key = String(targetRowId)
    entry.applied[key] = (entry.applied[key] ?? 0) + applied
    if (balance !== undefined && Number.isFinite(balance) && e.how === 'subtract') rememberCap(entry, key, balance)
  }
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
  const memo = readMemo(rowId) ?? { entries: [] }
  const dates = memo.dates ?? []
  const same = dates.find(x => x.form === e.form && x.from === e.from && x.to === e.to && (x.link ?? null) === (e.link ?? null))
  const entry = same ?? { ...e, set: {} }
  const had = entry.set[String(targetRowId)]
  entry.set[String(targetRowId)] = { before: had && !had.back ? had.before : before !== null && ISO.test(before) ? before : null, set }
  if (!same) dates.push(entry)
  writeMemo(rowId, { ...memo, dates })
}

// ── Keeping the targets in step ──────────────────────────────────────────────

/** An amount from what was typed ("$1,200.50"); NaN when it isn't one */
function parseAmount(v: string | null | undefined): number {
  return parseNumberCell(v) ?? NaN
}
const plainNumber = (n: number): string => String(parseFloat(n.toFixed(6)))
const MONEY = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const amountText = (c: Col, n: number): string => c.column_type === 'currency' ? `$${MONEY.format(n)}` : String(parseFloat(n.toFixed(6)))

function configOf(c: Col): Record<string, unknown> {
  try { return JSON.parse(c.config || '{}') as Record<string, unknown> } catch { return {} }
}

/** Where a form's own undo, redo or submit collects the target cells this changes, so its one Undo step puts them back */
let collector: { change: FormChange; related: Related } | null = null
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

/** Keep the form's prior answers available while it replaces links. */
export function collectCarried<T>(change: FormChange, fn: () => T): T {
  const before = collector
  collector = { change, related: new Map() }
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

/** A form supplies all its edits together so that two conditions can switch in the same save. */
type SyncReason = CarryReason | { kind: 'edit'; columns: Set<number> }

/** Why a target changed, in the words of its system note */
function because(reason: SyncReason, source: { word: string; name: string }, fromCol: Col | undefined, amount: string, stillHere: boolean, targetWord: string): string {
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
function syncRecord(rowId: number, reason: SyncReason): void {
  const memo = readCarryMemo(rowId)
  if (!memo) return
  const edits = reason.kind === 'edit' ? ('columns' in reason ? reason.columns : new Set([reason.columnId])) : undefined
  const editedId = (e: CarryEntry) => edits?.has(e.from) ? e.from : e.when?.find(w => edits?.has(w.columnId))?.columnId
  const entries = edits ? memo.entries.filter(e => editedId(e) !== undefined) : memo.entries
  if (edits && !entries.length) return
  const before = collector ? JSON.stringify(memo) : undefined
  if (reason.kind === 'trash' || reason.kind === 'restore') syncDates(rowId, memo, reason)
  const db = getDb()
  // A record of a list in the Trash carries nothing either, as one in the Trash itself
  const row = db.prepare(`SELECT r.grid_id, r.display_name, r.deleted_at, ${liveGrid('g')} AS list_live FROM rows r JOIN grids g ON g.id = r.grid_id WHERE r.id = ?`)
    .get(rowId) as { grid_id: number; display_name: string | null; deleted_at: string | null; list_live: number } | undefined
  if (!row) return
  const colOf = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?')
  const cell = db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?')
  const source = { word: word('record', {}, row.grid_id), name: row.display_name?.trim() || '' }
  const value = (columnId: number) => (cell.get(rowId, columnId) as { value: string | null } | undefined)?.value ?? null
  // Reverse a previous adjustment before trying a new one. A switch from
  // charge to payment on the same balance must still stop at zero.
  const inactive = new Set(entries.filter(e => e.when && !e.when.some(w => {
    const column = colOf.get(w.columnId) as Col | undefined
    return column && column.grid_id === row.grid_id && whenable(column.column_type)
      && whenHolds(w, column.column_type, value(column.id))
  })))
  for (const e of [...inactive, ...entries.filter(e => !inactive.has(e))]) {
    const fromCol = colOf.get(e.from) as Col | undefined
    const edited = edits ? colOf.get(editedId(e)) as Col | undefined : undefined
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
      targets = linkedTargets(rowId, link)
    }
    const raw = fromCol ? value(e.from) : null
    const amount = parseAmount(raw)
    // A form changes amounts before replacing links. Read the original
    // answer even when the first notification is about a link.
    const form = collector?.change
    const previous = reason.kind === 'edit' && 'columnId' in reason && reason.columnId === e.from
      ? reason.previous
      : form?.rowId === rowId ? form.previous[e.from] : undefined
    const original = previous === undefined ? amount : parseAmount(previous)
    if (e.how === 'subtract' && !e.caps) {
      // For older entries only an overpayment proves the original balance.
      e.caps = {}
      for (const [key, applied] of Object.entries(e.applied)) {
        if (Number.isFinite(original) && original > 0 && -applied < original - 1e-9) rememberCap(e, key, -applied)
      }
    }
    const want = !inactive.has(e) && Number.isFinite(amount) && amount > 0 ? (e.how === 'add' ? amount : -amount) : 0
    const ids = [...new Set([...targets.map(String), ...Object.keys(e.applied)])]
    const targetRows = targetsOf(ids.map(Number))
    for (const key of ids) {
      const t = Number(key)
      const tr = targetRows.get(t)
      if (!tr) { delete e.applied[key]; delete e.caps?.[key]; continue }
      // An amount on another list is still in its value until it comes back.
      // A later clear suspends its old adjustment until the clear is undone.
      if (tr.gridId !== toCol.grid_id || !currentCarry(memo, t, e.to, tr.resets)) continue
      const have = e.applied[key] ?? 0
      const active = targets.includes(t) && want !== 0
      // A different link or qualifying answer doesn't edit this amount.
      const applied = Object.hasOwn(e.applied, key)
      if (active && applied && !edits?.has(e.from)) continue
      const currentRaw = (cell.get(t, e.to) as { value: string | null } | undefined)?.value ?? null
      const current = currentRaw === null || currentRaw.trim() === '' ? 0 : parseAmount(currentRaw)
      // A number that isn't one now: leave it, keep remembering what's owed
      if (!Number.isFinite(current)) continue
      let desired = active ? want : 0
      if (desired < 0) {
        if (!applied || !e.caps?.[key]) rememberCap(e, key, current - have)
        desired = -Math.min(e.caps?.[key]?.active ?? amount, amount)
        // A smaller or reformatted receipt must never spend more.
        if (applied && original > 0 && amount <= original) desired = Math.max(desired, have)
      }
      let delta = desired - have
      // Another payment may have reduced this balance since we saw it.
      if (e.how === 'subtract' && delta < 0 && current + delta < 0) delta = -Math.max(current, 0)
      if (Math.abs(delta) < 1e-9) {
        if (!active) delete e.applied[key]
        else e.applied[key] = have
        continue
      }
      const next = current + delta
      const amountWords = amountText(toCol, Math.abs(delta))
      const back = desired === 0 || Math.abs(desired) < Math.abs(have)
      const newAmount = edited?.id === e.from && Number.isFinite(amount) ? amountText(edited, amount) : ''
      const note = `${toCol.name} went ${back ? 'back ' : ''}${delta > 0 ? 'up' : 'down'} by ${amountWords}: ${because(reason, source, edited, newAmount, desired !== 0, word('record', {}, toCol.grid_id))}`
      const { previous, sysLogId } = writeCellEdit(t, e.to, toCol.grid_id, plainNumber(next), { name: toCol.name, column_type: toCol.column_type, config: configOf(toCol) }, { carryNote: note })
      collector?.change.carried.push({ rowId: t, columnId: e.to, previous, next: plainNumber(next), noteId: sysLogId })
      announce(t)
      const now = have + delta
      if (Math.abs(now) < 1e-9 && !active) delete e.applied[key]
      else e.applied[key] = parseFloat(now.toFixed(6))
    }
  }
  writeMemo(rowId, memo)
  if (collector && before) {
    const original = collector.related.get(rowId)?.before ?? before
    const after = JSON.stringify(memo)
    if (original === after) collector.related.delete(rowId)
    else collector.related.set(rowId, { before: original, after })
  }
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
  const targetRows = targetsOf(memo.dates.flatMap(d => Object.keys(d.set).map(Number)))
  const note = db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))")
  const who = `${word('record', {}, row.grid_id)} ${row.display_name?.trim() || ''}`.trim()
  const moved = new Set<number>()
  for (const d of memo.dates) {
    const toCol = colOf.get(d.to) as Col | undefined
    // The column it went to was removed: nothing to put back
    if (!toCol) continue
    for (const [key, s] of Object.entries(d.set)) {
      const t = Number(key)
      const tr = targetRows.get(t)
      // Deleted for good: forget it. On another list for now: left for when it comes back
      if (!tr) { delete d.set[key]; continue }
      if (tr.gridId !== toCol.grid_id || !currentCarry(memo, t, d.to, tr.resets)) continue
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
        collector?.change.carried.push({ rowId: t, columnId: d.to, previous, next: s.before, noteId: sysLogId })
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
        collector?.change.carried.push({ rowId: t, columnId: d.to, previous, next: s.set, noteId: sysLogId })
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
export function syncCarried(rowIds: number[], reason: SyncReason): void {
  if (paused > 0 || syncing) return
  syncing = true
  try {
    for (const id of new Set(rowIds)) syncRecord(id, reason)
  } finally { syncing = false }
}

onCarryChange(syncCarried)
