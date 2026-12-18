/**
 * Renames that follow (src/main/rename-follow.ts), an invariant like the
 * soft-delete ones: for each kind of thing that can be renamed (a column, a
 * link's names, a choice, a stage, a list, a note type, a form, a report),
 * set up everything that uses it, rename it through its real IPC handler and
 * check that every letter fills in with the same text, every report returns
 * the same rows, every form still resolves and every rule still holds. Then
 * Undo (the reverse rename the window sends) puts every stored byte back.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import type { RenameNotice } from '../src/shared/renameFollow'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => join(tmpdir(), 'pulse-test-rename-follow'), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', commandLine: { appendSwitch: () => {} }, on: () => {} },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }), showMessageBoxSync: () => 0 },
  shell: { openPath: async () => '', openExternal: async () => {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))
vi.mock('../src/main/index', () => ({ startScheduledBackup: () => {}, stopScheduledBackup: () => {} }))
vi.mock('electron-store', () => {
  const map = new Map<string, unknown>()
  return { default: class { get(k: string, d?: unknown) { return map.has(k) ? map.get(k) : d } set(k: string, v?: unknown) { map.set(k, v) } has(k: string) { return map.has(k) } delete(k: string) { map.delete(k) } clear() { map.clear() } } }
})

let t: TestDb
type DbModule = typeof import('../src/main/database')
let realDb: DbModule
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_key: string, sql: string) => t.db.prepare(sql),
  invalidateGridStmtCache: () => {},
  registerCloseHook: () => {},
  buildGridQuery: (...a: Parameters<DbModule['buildGridQuery']>) => realDb.buildGridQuery(...a),
  getRow: () => null,
  upsertCell: (rowId: number, columnId: number, value: string | null) => {
    t.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value)
  },
}))

import { resolvePlaceholders, placeholderScope, placeholderKeys, placeholderKnown } from '../src/main/placeholders'
import { runReport, saveReport } from '../src/main/report-builder'
import { saveForm, getForm } from '../src/main/forms'
import { loadDeadlines } from '../src/main/deadlines'
import { saveLinkType, addLink } from '../src/main/links'
import { setRenameNoticeSink, forgetRenames } from '../src/main/rename-follow'

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: T; error?: string }> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for: ${channel}`)
  return await handler(fakeEvent, ...args) as { ok: boolean; data?: T; error?: string }
}

beforeAll(async () => {
  t = createTestDb()
  const { registerGridHandlers } = await import('../src/main/ipc/ipc-grid')
  const { registerLinkHandlers } = await import('../src/main/ipc/ipc-links')
  const { registerActivityTypeHandlers } = await import('../src/main/ipc/ipc-activity-types')
  const { registerRenameHandlers } = await import('../src/main/ipc/ipc-rename')
  const { registerFormHandlers } = await import('../src/main/ipc/ipc-forms')
  const { registerReportHandlers } = await import('../src/main/ipc/ipc-reports')
  const { registerWorkspaceHandlers } = await import('../src/main/ipc/ipc-workspace')
  registerGridHandlers(); registerLinkHandlers(); registerActivityTypeHandlers(); registerRenameHandlers(); registerFormHandlers(); registerReportHandlers(); registerWorkspaceHandlers()
  realDb = await vi.importActual<DbModule>('../src/main/database')
})

const TODAY = new Date(2026, 10, 15, 12)
const TODAY_YMD = '2026-11-15'
const all = (sql: string) => t.db.prepare(sql).all()
const id = (sql: string, ...a: unknown[]) => Number(t.db.prepare(sql).run(...a).lastInsertRowid)

let notices: RenameNotice[]
const S = {} as Record<'units' | 'renters' | 'charges' | 'leases', number>
const C = {} as Record<'uName' | 'paid' | 'status' | 'rent' | 'rName' | 'phone' | 'cName' | 'cDate' | 'amount' | 'kind' | 'lName' | 'lPaid', number>
const R = {} as Record<'unit' | 'renter' | 'rent' | 'fee' | 'lease', number>
const L = {} as Record<'late' | 'old' | 'lease' | 'statement', number>
let renterLink: number
let reports: Record<'occupied' | 'due' | 'calls', number>
let formId: number
let askId: number
let ruleId: number
let tipIds: { template: number; note: number }

function list(name: string, cols: Array<[string, string, string?]>): { grid: number; cols: number[] } {
  const grid = id("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", name)
  return { grid, cols: cols.map(([n, type, config], i) => id('INSERT INTO columns (grid_id, name, column_type, position, is_name_column, config) VALUES (?, ?, ?, ?, ?, ?)', grid, n, type, i, i === 0 ? 1 : 0, config ?? null)) }
}
function record(grid: number, name: string, values: Record<number, string>): number {
  const row = id("INSERT INTO rows (grid_id, position, display_name, created_at, updated_at) VALUES (?, 0, ?, datetime('now'), datetime('now'))", grid, name)
  for (const [col, v] of Object.entries(values)) t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(row, Number(col), v)
  return row
}
const letter = (name: string, content: string) => id("INSERT INTO letter_templates (name, content, is_system) VALUES (?, ?, 0)", name, content)

beforeEach(() => {
  t = createTestDb()
  forgetRenames()
  notices = []
  setRenameNoticeSink(n => { notices.push(n) })
  ruleId = id("INSERT INTO alert_rules (name, thresholds, interval_days, rule_condition) VALUES ('Rent check', '[]', 30, ?)",
    JSON.stringify({ columnId: 0, op: 'is', values: ['Rented'], whenFalse: 'hide' }))
  const status = JSON.stringify({ options: [{ label: 'Vacant', color: '#22c55e' }, { label: 'Rented', color: '#3b82f6' }], stage: { options: [{ value: 'Vacant' }, { value: 'Rented' }] } })
  const units = list('Units', [['Name', 'text'], ['Paid through', 'date', JSON.stringify({ alert_rule_id: ruleId })], ['Status', 'status', status], ['Rent', 'currency']])
  const renters = list('Renters', [['Name', 'text'], ['Phone', 'phone']])
  const charges = list('Charges', [['Name', 'text'], ['Date', 'date'], ['Amount', 'currency'], ['Kind', 'dropdown', JSON.stringify({ options: ['Rent', 'Fee'] })]])
  const leases = list('Leases', [['Name', 'text'], ['Paid through', 'date']])
  Object.assign(S, { units: units.grid, renters: renters.grid, charges: charges.grid, leases: leases.grid })
  ;[C.uName, C.paid, C.status, C.rent] = units.cols as [number, number, number, number]
  ;[C.rName, C.phone] = renters.cols as [number, number]
  ;[C.cName, C.cDate, C.amount, C.kind] = charges.cols as [number, number, number, number]
  ;[C.lName, C.lPaid] = leases.cols as [number, number]
  t.db.prepare('UPDATE alert_rules SET rule_condition = ? WHERE id = ?').run(JSON.stringify({ columnId: C.status, op: 'is', values: ['Rented'], whenFalse: 'hide' }), ruleId)

  R.unit = record(S.units, 'Unit 1', { [C.uName]: 'Unit 1', [C.paid]: '2026-11-01', [C.status]: 'Rented', [C.rent]: '500' })
  R.renter = record(S.renters, 'Ada Fernwood', { [C.rName]: 'Ada Fernwood', [C.phone]: '555-0100' })
  R.rent = record(S.charges, 'October rent', { [C.cName]: 'October rent', [C.cDate]: '2026-10-01', [C.amount]: '500', [C.kind]: 'Rent' })
  R.fee = record(S.charges, 'Late fee', { [C.cName]: 'Late fee', [C.cDate]: '2026-10-06', [C.amount]: '25', [C.kind]: 'Fee' })
  R.lease = record(S.leases, 'Lease A', { [C.lName]: 'Lease A', [C.lPaid]: '2026-09-01' })

  renterLink = saveLinkType({ from_grid_id: S.units, to_grid_id: S.renters, label_forward: 'Renter', label_backward: 'Units', cardinality: 'many_to_one' }).id
  const chargeLink = saveLinkType({ from_grid_id: S.charges, to_grid_id: S.units, label_forward: 'Unit', label_backward: 'Charges', cardinality: 'many_to_one' }).id
  const tenantLink = saveLinkType({ from_grid_id: S.leases, to_grid_id: S.renters, label_forward: 'Tenant', label_backward: 'Leases', cardinality: 'many_to_one' }).id
  addLink(renterLink, R.unit, R.renter)
  addLink(chargeLink, R.rent, R.unit); addLink(chargeLink, R.fee, R.unit)
  addLink(tenantLink, R.lease, R.renter)

  L.late = letter('Late notice', 'Dear {{linked:Renter.name}} ({{linked:Renter.Phone}}), {{name}} is paid through {{field:Paid through}}, next due {{deadline:Paid through}}.\n{{table: Charges | show Date, Amount, Kind | only Kind is Rent | total Amount | then Rent as Monthly rent}}')
  // Fills in for Units and for Leases alike: renaming one list's column can't say which it meant
  L.old = letter('Old style', '{{name}} is paid through {{paid_through}}.')
  // Written for Leases, which has its own "Paid through"
  L.lease = letter('Lease letter', '{{name}}: lease paid through {{field:Paid through}} for {{linked:Tenant.name}}.')
  L.statement = letter('Renter statement', '{{name}}:\n{{table: Units | show Name, Paid through, Status}}')

  const occupied = saveReport({ name: 'Rented units', gridId: S.units, config: { source: 'records', filters: [{ field: `col:${C.status}`, operator: 'equals', value: 'Rented' }], groupBy: [], values: [], columns: [`col:${C.uName}`] } })
  const due = saveReport({ name: 'Rent due', gridId: S.units, config: { source: 'deadlines', lists: [S.leases], filters: [{ field: 'dl:rule', operator: 'equals', value: 'Paid through' }, { field: 'dl:list', operator: 'equals', value: 'Units' }], groupBy: [], values: [], columns: ['dl:record', 'dl:due'] } })
  t.db.prepare("INSERT INTO case_log (row_id, content, log_type, occurred_at) VALUES (?, 'Called about rent', 'phone', '2026-11-02 10:00:00')").run(R.unit)
  t.db.prepare("INSERT INTO case_log (row_id, content, log_type, occurred_at) VALUES (?, 'Note', 'note', '2026-11-03 10:00:00')").run(R.unit)
  const calls = saveReport({ name: 'Calls', gridId: S.units, config: { source: 'activities', filters: [{ field: 'act:type', operator: 'equals', value: 'Phone' }], groupBy: [], values: [], columns: ['act:date', 'act:type'] } })
  reports = { occupied: occupied.id, due: due.id, calls: calls.id }

  formId = saveForm({ grid_id: S.units, name: 'Move in', fields: [{ kind: 'column', columnId: C.paid }], moves: [{ stage: 'Rented', onlyFrom: ['Vacant'] }] }).id
  askId = saveForm({ grid_id: S.units, name: 'Check', fields: [{ kind: 'column', columnId: C.status, offer: ['Vacant', 'Rented'] }, { kind: 'column', columnId: C.rent }] }).id

  t.db.prepare('INSERT INTO saved_views (grid_id, name, config) VALUES (?, ?, ?)').run(S.units, 'Rented only', JSON.stringify({ activeFilters: [{ columnId: C.status, operator: 'equals', value: 'Rented' }], filterMode: 'and' }))
  t.db.prepare('INSERT INTO saved_filters (grid_id, name, filter_config) VALUES (?, ?, ?)').run(S.units, 'Rented', JSON.stringify([{ columnId: C.status, operator: 'equals', value: 'Rented' }]))
  t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`custom_groups_${S.units}`, JSON.stringify([{ id: 'g1', name: 'In use', columnId: C.status, buckets: [{ label: 'In use', values: ['Rented'] }, { label: 'Free', values: ['Vacant'] }] }]))
  t.db.prepare('UPDATE columns SET conditional_format = ? WHERE id = ?').run(JSON.stringify([{ sourceType: 'self', operator: 'equals', value: 'Rented', bgColor: '#dbeafe' }]), C.status)
  t.db.prepare('UPDATE columns SET conditional_format = ? WHERE id = ?').run(JSON.stringify([{ sourceType: 'same_row_column', sourceColumnId: C.status, operator: 'equals', value: 'Vacant', bold: true }]), C.rent)

  // The board moves by itself: a unit whose rent passes goes to Rented's neighbour, kept with the stage; the ledger and log beside it
  const statusCfg = JSON.parse(status) as { stage: Record<string, unknown> }
  statusCfg.stage.autoMoves = [{ when: 'overdue', columnId: C.paid, to: 'Rented', from: ['Vacant'] }, { when: 'number', columnId: C.rent, op: 'lte', number: 0, to: 'Vacant', from: ['Rented'] }]
  t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(statusCfg), C.status)
  t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`auto_move_ledger:${C.status}`, JSON.stringify({ [`${R.unit}|o:${C.paid}:Rented`]: '2026-11-01', [`${R.unit}|n:${C.rent}:lte:0:Vacant`]: 'crossed' }))
  t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('auto_move_log:000000000001', JSON.stringify({
    rowId: R.unit, gridId: S.units, columnId: C.status, from: 'Vacant', to: 'Rented', reason: 'Paid through passed on Nov 1, 2026', move: `o:${C.paid}:Rented`, cause: '2026-11-01', at: '2026-11-02 08:00:00',
    result: { previous: 'Vacant', changed: true, sysLogIds: [], checklistItemIds: [], stamped: null },
  }))

  // A template's help topic and a help note written here, pointing at things by name
  const guide = (extra: Record<string, unknown>) => JSON.stringify({
    list: 'Units',
    steps: [
      { do: 'Open the list.', why: 'Why.', next: 'Then.', target: { list: 'Units' } },
      { do: 'The date.', why: 'Why.', next: 'Then.', target: { list: 'Units', column: 'Paid through' } },
      { do: 'Not this one.', why: 'Why.', next: 'Then.', target: { list: 'Leases', column: 'Paid through' } },
      { do: 'The form.', why: 'Why.', next: 'Then.', target: { list: 'Units', form: 'Move in' } },
      { do: 'The stage.', why: 'Why.', next: 'Then.', target: { list: 'Units', stage: 'Rented' } },
      { do: 'The link.', why: 'Why.', next: 'Then.', target: { list: 'Units', column: 'Renter' } },
      { do: 'The report.', why: 'Why.', next: 'Then.', target: { report: 'Rented units' } },
    ],
    // "Paid through" is also Leases' column, so that one can't follow; the others can
    covers: ['Move in', 'Rented units', 'Rented', 'Paid through'],
    ...extra,
  })
  const tip = (templateId: string, title: string, g: string, own: number) => id('INSERT INTO template_tips (template_id, title, body, position, guide, written_here) VALUES (?, ?, ?, 0, ?, ?)', templateId, title, 'Body.', g, own)
  tipIds = { template: tip('storage', 'Renting a unit', guide({ asks: ['rent a unit', 'new renter', 'move in'] }), 0), note: tip('', 'How we take a deposit', guide({}), 1) }
})
afterEach(() => cleanupTestDb(t))

// ── What "the same" means ───────────────────────────────────────────────────

const lists = () => [S.units, S.renters, S.charges, S.leases]
const firstRow = (grid: number) => (t.db.prepare('SELECT id FROM rows WHERE grid_id = ? ORDER BY id LIMIT 1').get(grid) as { id: number }).id
/**
 * Each letter filled in for each list it fits, by letter and list: its text
 * with each table's values (a table's headings are its columns' names, so
 * those change with a rename on purpose)
 */
function filled(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const l of t.db.prepare('SELECT id, content FROM letter_templates ORDER BY id').all() as Array<{ id: number; content: string }>) {
    for (const g of lists()) {
      const scope = placeholderScope(g)
      if (!placeholderKeys(l.content).every(k => placeholderKnown(k, scope))) continue
      const r = resolvePlaceholders(l.content, firstRow(g), g, TODAY)
      let text = r.text
      for (const tb of r.tables ?? []) text = text.replace(tb.text, `[table ${JSON.stringify({ body: tb.body, totals: tb.totals, lines: tb.lines.map(x => x.value) })}]`)
      out[`${l.id}@${g}`] = text
    }
  }
  return out
}
const reportRows = () => Object.fromEntries(Object.entries(reports).map(([k, rid]) => {
  const r = t.db.prepare('SELECT grid_id, config FROM report_definitions WHERE id = ?').get(rid) as { grid_id: number; config: string }
  return [k, runReport(r.grid_id, JSON.parse(r.config), TODAY).rows]
}))
const deadlineStates = () => loadDeadlines({ rowIds: [R.unit], today: TODAY_YMD, includeDone: true, includePaused: true }).map(d => ({ column: d.column_id, state: d.state, due: d.due }))
const formShape = () => [formId, askId].map(fid => { const f = getForm(fid)!; return { fields: f.fields.length, dropped: f.dropped ?? 0, moves: f.moves?.length ?? 0 } })
const observed = () => ({ letters: filled(), reports: reportRows(), deadlines: deadlineStates(), form: formShape() })

/** Every stored thing a rename could touch, byte for byte (history and timestamps aside) */
const stored = () => JSON.stringify({
  letters: all('SELECT id, name, content FROM letter_templates ORDER BY id'),
  reports: all('SELECT id, name, config FROM report_definitions ORDER BY id'),
  rules: all('SELECT id, rule_condition, rule_config FROM alert_rules ORDER BY id'),
  forms: all('SELECT id, name, fields FROM forms ORDER BY id'),
  settings: all("SELECT key, value FROM settings WHERE key LIKE 'form_%' OR key LIKE 'custom_groups_%' OR key LIKE 'auto_move_%' ORDER BY key"),
  tips: all('SELECT id, title, guide FROM template_tips ORDER BY id'),
  views: all('SELECT id, config FROM saved_views ORDER BY id'),
  filters: all('SELECT id, filter_config FROM saved_filters ORDER BY id'),
  columns: all('SELECT id, name, config, conditional_format FROM columns ORDER BY id'),
  grids: all('SELECT id, name, filter_config FROM grids ORDER BY id'),
  links: all('SELECT id, label_forward, label_backward FROM link_types ORDER BY id'),
  types: all('SELECT id, key, label FROM activity_types ORDER BY id'),
  cells: all('SELECT row_id, column_id, value FROM cells ORDER BY row_id, column_id'),
})
const tipGuide = (tipId: number) => JSON.parse((t.db.prepare('SELECT guide FROM template_tips WHERE id = ?').get(tipId) as { guide: string }).guide) as { list?: string; steps: Array<{ target: Record<string, string> }>; covers: string[] }
const targets = (tipId: number) => tipGuide(tipId).steps.map(x => x.target)
const content = (letterId: number) => (t.db.prepare('SELECT content FROM letter_templates WHERE id = ?').get(letterId) as { content: string }).content

describe('a renamed column', () => {
  it('letters, reports, rules and forms that named it still give the same answers; Undo restores everything exactly', async () => {
    const before = observed(), bytes = stored()
    const lease = content(L.lease)
    expect((await invoke(IPC.COLUMN_UPDATE, C.paid, { name: 'Rent due date' })).ok).toBe(true)

    expect(content(L.late)).toContain('{{field:Rent due date}}')
    expect(content(L.late)).toContain('{{deadline:Rent due date}}')
    expect(content(L.statement)).toContain('show Name, Rent due date, Status')
    // Written for Leases, whose own column wasn't renamed
    expect(content(L.lease)).toBe(lease)
    // Means Units' column or Leases' one: left, and said
    expect(content(L.old)).toBe('{{name}} is paid through {{paid_through}}.')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ thing: 'column', from: 'Paid through', to: 'Rent due date', followed: [{ kind: 'letter', count: 2 }, { kind: 'report', count: 1 }, { kind: 'tip', count: 2 }] })
    // Help topics: the step at Units' column follows, the one at Leases' doesn't, and "covers" can't tell which it meant
    for (const tip of [tipIds.template, tipIds.note]) {
      expect(targets(tip)[1]).toEqual({ list: 'Units', column: 'Rent due date' })
      expect(targets(tip)[2]).toEqual({ list: 'Leases', column: 'Paid through' })
      expect(tipGuide(tip).covers).toContain('Paid through')
    }
    expect(notices[0]!.left).toEqual([expect.objectContaining({ kind: 'letter', id: L.old, name: 'Old style', why: expect.stringContaining('“Leases”') })])

    const now = observed()
    const { [`${L.old}@${S.units}`]: oldUnits, ...rest } = before.letters
    expect(now.letters).toMatchObject(rest)
    expect(now.letters[`${L.old}@${S.units}`]).toBeUndefined()
    expect(now.reports).toEqual(before.reports)
    expect(now.deadlines).toEqual(before.deadlines)
    expect(now.form).toEqual(before.form)

    // "Fix them" makes the left letter mean the renamed column
    expect((await invoke<{ fixed: number }>(IPC.RENAME_FIX, notices[0]!.token)).data).toEqual({ fixed: 1 })
    expect(content(L.old)).toBe('{{name}} is paid through {{field:Rent due date}}.')
    expect(filled()[`${L.old}@${S.units}`]).toBe(oldUnits)

    // Undo is the reverse rename: the fix goes back with it
    expect((await invoke(IPC.COLUMN_UPDATE, C.paid, { name: 'Paid through' })).ok).toBe(true)
    expect(stored()).toBe(bytes)
    expect(observed()).toEqual(before)
    expect(notices).toHaveLength(1)
    // Redo: the same rename again, the same result (the fix included)
    await invoke(IPC.COLUMN_UPDATE, C.paid, { name: 'Rent due date' })
    expect(content(L.old)).toBe('{{name}} is paid through {{field:Rent due date}}.')
    expect(notices).toHaveLength(1)
  })

  it('a rename that nothing names says nothing; a failed rename leaves nothing behind', async () => {
    expect((await invoke(IPC.COLUMN_UPDATE, C.phone, { name: 'Phone number' })).ok).toBe(true)
    // {{linked:Renter.Phone}} names it through the link
    expect(content(L.late)).toContain('{{linked:Renter.Phone number}}')
    expect((await invoke(IPC.COLUMN_UPDATE, C.amount, { name: 'Amount', width: 120 })).ok).toBe(true)
    expect(notices).toHaveLength(1)
  })
})

describe('a renamed link', () => {
  it('both of its names follow in letters; Undo restores them', async () => {
    const before = observed(), bytes = stored()
    const res = await invoke(IPC.LINK_TYPE_SAVE, { id: renterLink, from_grid_id: S.units, to_grid_id: S.renters, label_forward: 'Tenant on file', label_backward: 'Rented units', cardinality: 'many_to_one' })
    expect(res.ok).toBe(true)
    expect(content(L.late)).toContain('{{linked:Tenant on file.name}} ({{linked:Tenant on file.Phone}})')
    expect(content(L.statement)).toContain('{{table: Rented units | show')
    expect(targets(tipIds.note)[5]).toEqual({ list: 'Units', column: 'Tenant on file' })
    expect(observed()).toEqual(before)
    await invoke(IPC.LINK_TYPE_SAVE, { id: renterLink, from_grid_id: S.units, to_grid_id: S.renters, label_forward: 'Renter', label_backward: 'Units', cardinality: 'many_to_one' })
    expect(stored()).toBe(bytes)
  })

  it('a new name with { or } is refused (no placeholder could name it), and nothing changes', async () => {
    const bytes = stored()
    const res = await invoke(IPC.LINK_TYPE_SAVE, { id: renterLink, from_grid_id: S.units, to_grid_id: S.renters, label_forward: 'Renter {main}', label_backward: 'Units', cardinality: 'many_to_one' })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/can't have \{ or \} in it/)
    const made = await invoke(IPC.LINK_SETUP, { from_grid_id: S.units, to_grid_id: S.renters, label_forward: 'Co-signer', label_backward: '}}Guarantor', cardinality: 'many_to_many' }, {})
    expect(made.ok).toBe(false)
    expect(stored()).toBe(bytes)
    // A name that already had them is kept as it is when the other one changes
    t.db.prepare("UPDATE link_types SET label_backward = 'Units {old}' WHERE id = ?").run(renterLink)
    expect((await invoke(IPC.LINK_TYPE_SAVE, { id: renterLink, from_grid_id: S.units, to_grid_id: S.renters, label_forward: 'Renter on file', label_backward: 'Units {old}', cardinality: 'many_to_one' })).ok).toBe(true)
  })
})

describe('a renamed choice or stage', () => {
  it('rules, forms, reports, views, filters, groupings and color rules keep meaning it; records follow when asked', async () => {
    const before = observed(), bytes = stored()
    const res = await invoke(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Occupied'], renames: { Rented: 'Occupied' }, updateRecords: true })
    expect(res.ok).toBe(true)
    const now = observed()
    expect(now.reports).toEqual(before.reports)
    expect(now.deadlines).toEqual(before.deadlines)
    expect(now.form).toEqual(before.form)
    // Letters fill in the record's new value: the statement's table shows "Occupied"
    expect(now.letters[`${L.statement}@${S.renters}`]).toBe(before.letters[`${L.statement}@${S.renters}`]!.replace('"Rented"', '"Occupied"'))
    expect(getForm(askId)!.fields[0]).toMatchObject({ offer: ['Vacant', 'Occupied'] })
    expect(getForm(formId)!.moves?.[0]).toMatchObject({ stage: 'Occupied', onlyFrom: ['Vacant'] })
    // The board's own moves, their ledger (so a unit moved back by hand isn't moved again) and the log Undo reads
    const moves = (JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(C.status) as { config: string }).config) as { stage: { autoMoves: Array<{ to: string; from: string[] }> } }).stage.autoMoves
    expect(moves.map(m => [m.to, m.from])).toEqual([['Occupied', ['Vacant']], ['Vacant', ['Occupied']]])
    expect(Object.keys(JSON.parse((t.db.prepare('SELECT value FROM settings WHERE key = ?').get(`auto_move_ledger:${C.status}`) as { value: string }).value) as object))
      .toEqual([`${R.unit}|o:${C.paid}:Occupied`, `${R.unit}|n:${C.rent}:lte:0:Vacant`])
    expect(JSON.parse((t.db.prepare("SELECT value FROM settings WHERE key = 'auto_move_log:000000000001'").get() as { value: string }).value)).toMatchObject({ to: 'Occupied', from: 'Vacant', move: `o:${C.paid}:Occupied`, result: { previous: 'Vacant' } })
    // Help topics: the stage step and "covers"
    expect(targets(tipIds.template)[4]).toEqual({ list: 'Units', stage: 'Occupied' })
    expect(tipGuide(tipIds.note).covers).toEqual(['Move in', 'Rented units', 'Occupied', 'Paid through'])
    // Nothing stored holds the old choice any more
    expect(stored()).not.toContain('\\"Rented\\"')
    expect(notices[0]!.followed.map(f => f.kind)).toEqual(['report', 'rule', 'form', 'view', 'filter', 'group', 'format', 'tip'])

    await invoke(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Rented'], renames: { Occupied: 'Rented' }, updateRecords: true })
    expect(stored()).toBe(bytes)
    expect(observed()).toEqual(before)
  })

  it('a table in a letter that picks records by a choice keeps picking the same ones', async () => {
    const before = observed(), bytes = stored()
    await invoke(IPC.COLUMN_SET_OPTIONS, C.kind, { options: ['Monthly rent', 'Fee'], renames: { Rent: 'Monthly rent' }, updateRecords: true })
    expect(content(L.late)).toContain('only Kind is Monthly rent')
    // The same charge picked (it holds the new name now, as asked)
    expect(observed().letters[`${L.late}@${S.units}`]).toBe(before.letters[`${L.late}@${S.units}`]!.replace('"Rent"', '"Monthly rent"'))
    await invoke(IPC.COLUMN_SET_OPTIONS, C.kind, { options: ['Rent', 'Fee'], renames: { 'Monthly rent': 'Rent' }, updateRecords: true })
    expect(stored()).toBe(bytes)
  })

  it('a form\'s "empty these only when" and a rule\'s "show as missing only when" follow the choice, and back on undo', async () => {
    t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`form_clear:${askId}`, JSON.stringify({ columnIds: [C.rent], when: { columnId: C.status, values: ['Rented'] } }))
    t.db.prepare('UPDATE alert_rules SET rule_config = ? WHERE id = ?').run(JSON.stringify({ missingWhenEmpty: true, missingWhen: { columnId: C.status, op: 'is', values: ['Rented'] } }), ruleId)
    const bytes = stored()
    const ruleConfig = () => JSON.parse((t.db.prepare('SELECT rule_config FROM alert_rules WHERE id = ?').get(ruleId) as { rule_config: string }).rule_config) as { missingWhen: { values: string[] } }
    await invoke(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Occupied'], renames: { Rented: 'Occupied' }, updateRecords: true })
    const clear = () => JSON.parse((t.db.prepare('SELECT value FROM settings WHERE key = ?').get(`form_clear:${askId}`) as { value: string }).value) as { when: unknown }
    expect(clear().when).toEqual({ columnId: C.status, values: ['Occupied'] })
    expect(ruleConfig().missingWhen.values).toEqual(['Occupied'])
    await invoke(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Rented'], renames: { Occupied: 'Rented' }, updateRecords: true })
    expect(stored()).toBe(bytes)
    expect(ruleConfig().missingWhen.values).toEqual(['Rented'])
  })

  it('with "Also change N records" unticked, the records keep the old choice and so do the rules, filters and colour rules that name it', async () => {
    const bytes = stored()
    const res = await invoke<{ updated: number }>(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Occupied'], renames: { Rented: 'Occupied' }, updateRecords: false })
    expect(res.ok).toBe(true)
    expect(res.data!.updated).toBe(0)
    const now = JSON.parse(stored()) as Record<string, unknown>
    const was = JSON.parse(bytes) as Record<string, unknown>
    // Only the column's own choices changed: the unit still says Rented, and everything naming Rented still matches it
    for (const k of ['rules', 'reports', 'forms', 'settings', 'views', 'filters', 'cells', 'tips']) expect(now[k], k).toEqual(was[k])
    expect(t.db.prepare('SELECT conditional_format FROM columns WHERE id = ?').get(C.status)).toEqual({ conditional_format: JSON.stringify([{ sourceType: 'self', operator: 'equals', value: 'Rented', bgColor: '#dbeafe' }]) })
  })

  it('unticked, a renamed choice that no record holds still follows everywhere', async () => {
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('Vacant', R.unit, C.status)
    await invoke(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Occupied'], renames: { Rented: 'Occupied' }, updateRecords: false })
    expect(JSON.parse((t.db.prepare('SELECT rule_condition FROM alert_rules WHERE id = ?').get(ruleId) as { rule_condition: string }).rule_condition)).toMatchObject({ values: ['Occupied'] })
  })

  it('unticked, a choice held only by a record in the Trash counts as held, so the rules keep it for when that record comes back', async () => {
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(R.unit)
    await invoke(IPC.COLUMN_SET_OPTIONS, C.status, { options: ['Vacant', 'Occupied'], renames: { Rented: 'Occupied' }, updateRecords: false })
    expect(JSON.parse((t.db.prepare('SELECT rule_condition FROM alert_rules WHERE id = ?').get(ruleId) as { rule_condition: string }).rule_condition)).toMatchObject({ values: ['Rented'] })
    const usage = await invoke<{ counts: Record<string, number>; trashed: Record<string, number> }>(IPC.COLUMN_OPTION_USAGE, C.status)
    expect(usage.data).toEqual({ counts: { Rented: 1 }, trashed: { Rented: 1 } })
  })
})

describe('a merged statement and a line left out when blank follow renames', () => {
  it('columns, links and choices in each "from" part and in {{if …}} follow; Undo restores them', async () => {
    const merged = letter('Merged statement', '{{if field:Rent}}Rent: {{field:Rent}}\n{{table: from Charges, date Date, about Name, adds Amount, only Kind is one of Rent, Fee | from Charges, date Date, takes off Amount, only Kind is Fee or Kind is Rent | running total}}')
    const bytes = stored()
    const before = filled()[`${merged}@${S.units}`]
    expect(before).toContain('Rent: $500.00')
    await invoke(IPC.COLUMN_UPDATE, C.amount, { name: 'Charge' })
    await invoke(IPC.COLUMN_UPDATE, C.rent, { name: 'Monthly rent' })
    expect(content(merged)).toBe('{{if field:Monthly rent}}Rent: {{field:Monthly rent}}\n{{table: from Charges, date Date, about Name, adds Charge, only Kind is one of Rent, Fee | from Charges, date Date, takes off Charge, only Kind is Fee or Kind is Rent | running total}}')
    const chargeLink = t.db.prepare("SELECT id FROM link_types WHERE label_backward = 'Charges'").get() as { id: number }
    expect((await invoke(IPC.LINK_TYPE_SAVE, { id: chargeLink.id, from_grid_id: S.charges, to_grid_id: S.units, label_forward: 'Unit', label_backward: 'Ledger', cardinality: 'many_to_one' })).ok).toBe(true)
    await invoke(IPC.COLUMN_SET_OPTIONS, C.kind, { options: ['Monthly', 'Fee'], renames: { Rent: 'Monthly' }, updateRecords: true })
    expect(content(merged)).toContain('{{table: from Ledger, date Date, about Name, adds Charge, only Kind is one of Monthly, Fee | from Ledger, date Date, takes off Charge, only Kind is Fee or Kind is Monthly | running total}}')
    expect(filled()[`${merged}@${S.units}`]).toBe(before)
    await invoke(IPC.COLUMN_SET_OPTIONS, C.kind, { options: ['Rent', 'Fee'], renames: { Monthly: 'Rent' }, updateRecords: true })
    await invoke(IPC.LINK_TYPE_SAVE, { id: chargeLink.id, from_grid_id: S.charges, to_grid_id: S.units, label_forward: 'Unit', label_backward: 'Charges', cardinality: 'many_to_one' })
    await invoke(IPC.COLUMN_UPDATE, C.rent, { name: 'Rent' })
    await invoke(IPC.COLUMN_UPDATE, C.amount, { name: 'Amount' })
    expect(stored()).toBe(bytes)
  })
})

describe('a renamed list or note type', () => {
  it('report filters on the list name follow', async () => {
    const before = observed(), bytes = stored()
    expect((await invoke(IPC.GRID_UPDATE, S.units, { name: 'Spaces' })).ok).toBe(true)
    expect(observed()).toEqual(before)
    expect(tipGuide(tipIds.template).list).toBe('Spaces')
    expect(targets(tipIds.template).map(x => x.list)).toEqual(['Spaces', 'Spaces', 'Leases', 'Spaces', 'Spaces', 'Spaces', undefined])
    expect(reportRows().due!.length).toBe(1)
    await invoke(IPC.GRID_UPDATE, S.units, { name: 'Units' })
    expect(stored()).toBe(bytes)
  })

  it('a rename in List settings is followed the same way as one from the sidebar', async () => {
    const before = observed(), bytes = stored()
    expect((await invoke(IPC.GRID_SETTINGS_UPDATE, S.units, { name: 'Spaces' })).ok).toBe(true)
    expect(observed()).toEqual(before)
    expect(tipGuide(tipIds.template).list).toBe('Spaces')
    expect(reportRows().due!.length).toBe(1)
    await invoke(IPC.GRID_SETTINGS_UPDATE, S.units, { name: 'Units' })
    expect(stored()).toBe(bytes)
  })

  it('report filters on a note type follow its new name', async () => {
    const phone = t.db.prepare("SELECT id FROM activity_types WHERE key = 'phone'").get() as { id: number }
    const before = observed(), bytes = stored()
    expect(before.reports.calls).toHaveLength(1)
    expect((await invoke(IPC.ACTIVITY_TYPE_SAVE, { id: phone.id, label: 'Phone call' })).ok).toBe(true)
    // The report shows the type's new name; the same notes are on it
    expect(reportRows().calls!.map(r => r['act:date'])).toEqual(before.reports.calls!.map(r => r['act:date']))
    await invoke(IPC.ACTIVITY_TYPE_SAVE, { id: phone.id, label: 'Phone' })
    expect(stored()).toBe(bytes)
  })

  it('forms and reports are named by id everywhere else; help topics that name them follow, and Undo puts them back', async () => {
    const before = observed(), bytes = stored()
    const formInput = (name: string) => ({ id: formId, grid_id: S.units, name, fields: [{ kind: 'column', columnId: C.paid }], moves: getForm(formId)!.moves })
    expect((await invoke(IPC.FORM_SAVE, formInput('Moving in'))).ok).toBe(true)
    const rep = t.db.prepare('SELECT config FROM report_definitions WHERE id = ?').get(reports.occupied) as { config: string }
    expect((await invoke(IPC.REPORT_SAVE, { id: reports.occupied, gridId: S.units, name: 'Occupied units', config: JSON.parse(rep.config) })).ok).toBe(true)
    expect(observed()).toEqual(before)
    for (const tip of [tipIds.template, tipIds.note]) {
      expect(targets(tip)[3]).toEqual({ list: 'Units', form: 'Moving in' })
      expect(targets(tip)[6]).toEqual({ report: 'Occupied units' })
      expect(tipGuide(tip).covers).toEqual(['Moving in', 'Occupied units', 'Rented', 'Paid through'])
    }
    expect(notices.map(n => [n.thing, n.followed])).toEqual([['form', [{ kind: 'tip', count: 2 }]], ['report', [{ kind: 'tip', count: 2 }]]])
    // Undo: the reverse renames
    await invoke(IPC.REPORT_SAVE, { id: reports.occupied, gridId: S.units, name: 'Rented units', config: JSON.parse(rep.config) })
    await invoke(IPC.FORM_SAVE, formInput('Move in'))
    expect(JSON.parse(stored()).tips).toEqual(JSON.parse(bytes).tips)
  })
})

describe('letters that find their column by a pattern ({{dob}}, {{age}}, {{medicaid_cin}})', () => {
  it('are kept, and a rename that takes the column out of the pattern says so; "Fix them" names the column', async () => {
    const people = list('People', [['Name', 'text'], ['Date of birth', 'date'], ['Medicaid CIN', 'text']])
    record(people.grid, 'Ada', { [people.cols[0]!]: 'Ada', [people.cols[1]!]: '1990-04-02', [people.cols[2]!]: 'AB12345C' })
    const welcome = letter('Welcome', '{{name}} was born {{dob}} ({{age}}), CIN {{medicaid_cin}}.')
    expect((await invoke(IPC.COLUMN_UPDATE, people.cols[1], { name: 'Born on' })).ok).toBe(true)
    const n = notices.at(-1)!
    expect(n.left).toEqual([expect.objectContaining({ kind: 'letter', id: welcome, why: expect.stringContaining('{{dob}} and {{age}}') })])
    expect(n.left[0]!.why).toContain("{{age}} can't name a column")
    expect((await invoke<{ fixed: number }>(IPC.RENAME_FIX, n.token)).data).toEqual({ fixed: 1 })
    expect(content(welcome)).toBe('{{name}} was born {{field:Born on}} ({{age}}), CIN {{medicaid_cin}}.')
    // A rename that keeps the pattern says nothing about it
    expect((await invoke(IPC.COLUMN_UPDATE, people.cols[2], { name: 'Medicaid number' })).ok).toBe(true)
    expect(notices.at(-1)!.token).toBe(n.token)
    // One that takes CIN out: fixed to the column's own name
    expect((await invoke(IPC.COLUMN_UPDATE, people.cols[2], { name: 'Insurance ID' })).ok).toBe(true)
    expect(notices.at(-1)!.left[0]!.why).toContain('{{medicaid_cin}}')
    await invoke(IPC.RENAME_FIX, notices.at(-1)!.token)
    expect(content(welcome)).toBe('{{name}} was born {{field:Born on}} ({{age}}), CIN {{field:Insurance ID}}.')
  })
})
