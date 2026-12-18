/**
 * starter-update.ts — update a setup from a newer version of the same
 * template file (6c), without touching anything people entered.
 *
 * planStarterUpdate works out, item by item, what an update would do, so
 * the window can show it first. applyStarterUpdate does it, in one
 * transaction, as one Undo step (setup-change.ts); the caller makes a
 * backup first.
 *
 * Rules an update keeps:
 *   • it only adds or adjusts setup: new lists, columns, choices, stages,
 *     rules, checklists, forms, reports, letters, requirements, note types;
 *   • it never deletes or renames a list, column, choice or stage, never
 *     changes a column's type or a link, and never writes a record, cell,
 *     note, file, link between records, done date or stage history, and
 *     never brings sample data;
 *   • an item the customer changed since it was installed stays theirs: the
 *     new version is added beside it where a second copy makes sense
 *     (letters, checklists, reports, forms), or it is offered ("kept yours",
 *     with a switch) for rules, column settings and stages;
 *   • anything that can't be matched, or matches twice, is left alone and said.
 *
 * A workspace set up before Pulse kept track (no template_items) is matched
 * by list and column names; such matches never overwrite anything without
 * the switch, since nobody knows what they looked like when installed.
 *
 * Renamed things (6c-2). What found no match by name is offered for pairing
 * ("This is the same as…", PairChoice, with a suggestion but never paired
 * without a yes). A paired item, and one remembered from an earlier update
 * that has been renamed here since, is given the file's name for the length
 * of the plan or the update (rename-follow's underFileNames: letters, report
 * filters and help topics that name it follow both ways), so everything in
 * the file that names it (rules, forms, reports, letters, stages, summaries)
 * resolves to it. It keeps its own name and every bit of its data, and what
 * the update wrote that names it uses that name afterwards. The pairing is
 * remembered like any match, so later updates find it without asking.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { getDb } from './database'
import { invalidateColumnCache } from './column-cache'
import { logger } from './logger'
import { word } from './vocab'
import type { Starter, StarterList, ApplyResult } from '../shared/starters/schema'
import { starterLists } from '../shared/starters/schema'
import type { PairChoice, PairKind, UpdateAction, UpdateGroup, UpdateItem, UpdateKind, UpdateOptions, UpdatePlan, UpdateResult } from '../shared/starters/update'
import { PAIR_KINDS } from '../shared/starters/update'
import { liveGrid } from '../shared/liveRecords'
import { columnOptionLabels } from '../shared/stages'
import { fileSaysRequired, withRequired } from '../shared/requiredFields'
import { startingWidth } from '../shared/columnTypes'
import { parseCustomFormats, MAX_CUSTOM_FORMATS } from '../shared/noteFormats'
import {
  canonical, dbShape, fileItems, fileShape, findByName, fingerprint, gridsNamed, isAlive, madeType,
  provenanceOf, rememberItem, rememberSource, sourceOf, highestIds, recordTemplateItems, sameFingerprint, type FileItem, type ProvRow,
} from './template-items'
import { StarterError, checkSetupReview, setupReview, workspaceMadeFor, workspaceTerms, addStarterLists, ensureChecklist, linkConfig } from './starters'
import { addStarterReports, missingReportList, resolveColumns } from './starter-reports'
import { applyPortablePresets } from './bookkeeper-export'
import { ensureRule, refersToColumns, resolveRuleFields, convertDateColumnsToDeadline } from './rule-columns'
import { freshAutoNumberConfig } from './auto-number'
import { addMissingActivityTypes, userTypeKeys } from './activity-types'
import { addMissingMeasures } from './measures'
import { setupLink } from './links'
import { applyPortableStage, portableStage } from './stage-portable'
import { portableFormInput } from './form-portable'
import { saveForm, FormError } from './forms'
import { saveReport, ReportError } from './report-builder'
import { stageConfigOf, type PortableStage } from '../shared/stages'
import { AUTO_MOVE_OP_WORDS, type PortableAutoMove } from '../shared/autoMoves'
import { isWorkedOutType } from '../shared/workedOut'
import { resolveWorkedOutColumns, sweepWorkedOutCycles } from './worked-out-portable'
import { snapshotSetup, diffSetup, keepSetupChange } from './setup-change'
import { addTemplateTip, storedParts } from './template-tips'
import { underFileNames, earlierColumnNames, type QuietRename, type Renamed } from './rename-follow'
import { getForm } from './forms'
import { unhandledCase } from '../shared/assertNever'

type Db = Database
type Shape = Record<string, unknown>

const ownGet = <T>(obj: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(obj, key) ? obj[key] : undefined

const ownSet = <T>(obj: Record<string, T>, key: string, value: T): void => {
  Object.defineProperty(obj, key, { value, enumerable: true, configurable: true, writable: true })
}

/** Kinds of which a customer's changed copy stays and the new version is added beside it */
const COPYABLE = new Set<UpdateKind>(['letter', 'checklist', 'report', 'form', 'tip'])
/** Kinds whose template version can be taken over the customer's */
const TAKEABLE = new Set<UpdateKind>(['rule', 'column', 'stage', 'requirement'])

/** One item's decision, with what's needed to carry it out */
interface Decision {
  item: FileItem
  action: UpdateAction | null
  /** Where it is here (null: not here) */
  id: number | null
  prov: ProvRow | null
  byName: boolean
  detail?: string
  /** The new copy's name ("copy") */
  copyName?: string
  curFp: string | null
  nextFp: string | null
}

interface Analysis {
  s: Starter
  variant: string | null
  /** list key → list here (matched) */
  gridIds: Record<string, number>
  newLists: StarterList[]
  decisions: Decision[]
  /** Remembered items the file no longer has, still here */
  gone: ProvRow[]
  byName: boolean
  fromVersion: number | null
}

const low = (s: string): string => s.trim().toLowerCase()

function listName(db: Db, gridId: number): string {
  return (db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string } | undefined)?.name ?? ''
}

/** "a, b and c" */
function joinWords(parts: string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** What differs between two shapes of an item, in plain words */
function describeChange(kind: UpdateKind, a: Shape | null, b: Shape, entry?: unknown): string {
  const differs = (k: string) => canonical(a?.[k]) !== canonical(b[k])
  const out: string[] = []
  switch (kind) {
    case 'column': {
      const have = new Set(((a?.options ?? []) as string[]).map(low))
      const added = ((b.options ?? []) as string[]).filter(o => !have.has(low(o)))
      if (added.length) out.push(`new choices: ${added.join(', ')}`)
      if (differs('description')) out.push('a new description')
      if (differs('default_value')) out.push(b.default_value ? `the starting value "${String(b.default_value)}"` : 'no starting value')
      if (differs('required')) out.push(b.required ? 'must be filled in' : 'may be left blank')
      if (differs('rule') && b.rule) out.push('a deadline rule')
      if (differs('worked_out') && b.worked_out) out.push('a different way of working it out')
      break
    }
    case 'rule':
      if (differs('interval_days') || differs('interval_months') || differs('end_of_month')) {
        out.push(b.interval_months ? `every ${String(b.interval_months)} months` : b.interval_days ? `every ${String(b.interval_days)} days` : 'a different repeat')
      }
      if (differs('thresholds')) out.push('different warning times')
      if (differs('kind') || differs('rule_config')) out.push('different deadline settings')
      if (differs('rule_condition')) out.push('a different "only when"')
      if (differs('business_days')) out.push('different handling of days off')
      if (differs('description')) out.push('a new description')
      break
    case 'checklist':
      if (differs('items')) out.push('different items')
      if (differs('is_recurring') || differs('recurrence_days')) out.push('a different repeat')
      if (differs('description')) out.push('a new description')
      break
    case 'requirement':
      out.push(`${String(b.per_month)} per ${String(b.period)}`)
      if (differs('note_types')) out.push(`different kinds of ${word('activity', { many: true })} counted`)
      break
    case 'stage': {
      // Moving records by themselves is said plainly before an update applies it (6b-3)
      // In the file's own words (the shape has them in lower case for comparing)
      const moves = ((entry as { autoMoves?: PortableAutoMove[] } | undefined)?.autoMoves ?? []) as PortableAutoMove[]
      if (differs('autoMoves') && moves.length) out.push(`${word('record', { many: true })} that move along the board by themselves (${moves.map(autoMoveWords).join('; ')})`)
      if (differs('options') || differs('hideDoneAfterDays') || !out.length) out.push('different stage settings')
      break
    }
    case 'letter': out.push('new wording'); break
    case 'form': out.push('different questions'); break
    case 'report': out.push('different report settings'); break
    case 'link': out.push('a different name on the other side, or how many can be linked'); break
    case 'tip': out.push('new wording'); break
    case 'list':
      if (differs('exports') && b.exports) out.push('different files for your bookkeeper')
      if (differs('kind') || differs('description')) out.push('different settings')
      break
    case 'note_type': out.push('different settings'); break
    default: unhandledCase(kind)
  }
  return joinWords(out.length ? out : ['different settings'])
}

const COPY_TABLE = { letter: 'letter_templates', checklist: 'checklist_templates', report: 'report_definitions', form: 'forms', tip: 'template_tips' } as const

/** "Name (updated)", or "(updated 2)"… — the first not in use (per list for reports and forms, per template for tips) */
function copyNameFor(db: Db, kind: keyof typeof COPY_TABLE, name: string, gridId: number | undefined, taken: Set<string>, templateId = ''): string {
  const perList = kind === 'report' || kind === 'form'
  const exists = kind === 'tip'
    ? db.prepare('SELECT 1 FROM template_tips WHERE LOWER(TRIM(title)) = LOWER(TRIM(?)) AND (template_id = ? OR written_here = 1)')
    : db.prepare(`SELECT 1 FROM ${COPY_TABLE[kind]} WHERE LOWER(name) = LOWER(?)${perList ? ' AND grid_id = ?' : ''}`)
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${name} (updated)` : `${name} (updated ${n})`
    const k = `${kind}:${gridId ?? ''}:${low(candidate)}`
    if (!taken.has(k) && !exists.get(...(kind === 'tip' ? [candidate, templateId] : perList ? [candidate, gridId] : [candidate]))) { taken.add(k); return candidate }
  }
}

/** A column's type here and the file's are the same kind (a date with a done-date rule becomes a Deadline column) */
function sameType(here: string, file: string): boolean {
  const made = madeType(file)
  return here === made || (made === 'date' && here === 'deadline')
}

/**
 * What an update from this file would do here. Reads only; the plan and the
 * update both start from it, so what was shown is what is done.
 */
function analyse(db: Db, s: Starter, variantIn?: string): Analysis {
  const source = sourceOf(db, s.id)
  const variant = s.variants ? (source?.variant ?? variantIn ?? s.variants[0]!.key) : null
  const prov = source ? provenanceOf(db, s.id) : new Map<string, ProvRow>()
  const items = fileItems(s, variant)
  const gridIds: Record<string, number> = Object.create(null) as Record<string, number>
  const newLists: StarterList[] = []
  const decisions: Decision[] = []
  const listState = new Map<string, 'matched' | 'new' | 'skip'>()
  let anyByName = !source

  const decide = (item: FileItem, action: UpdateAction | null, extra: Partial<Decision> = {}): void => {
    decisions.push({ item, action, id: null, prov: prov.get(`${item.kind}:${item.key}`) ?? null, byName: false, curFp: null, nextFp: null, ...extra })
  }

  /**
   * A list that's here: left as it is, except its "Export for your bookkeeper…"
   * matches, which take the template's when it changed them and you hadn't
   */
  const matchedList = (item: FileItem, id: number, p: ProvRow | null, byName: boolean): void => {
    const cur = dbShape(db, 'list', id), next = fileShape(db, item, id, gridIds)
    const curFp = fingerprint(cur), nextFp = fingerprint(next)
    const base = { id, byName, curFp, nextFp }
    const templateChanged = p?.file_fingerprint ? !sameFingerprint('list', next, p.file_fingerprint) : curFp !== nextFp
    if (!(item.entry as StarterList).bookkeeperExports?.length || !templateChanged || canonical(cur?.exports) === canonical(next.exports)) { decide(item, null, { id, byName }); return }
    // A list with none of its own simply gets the template's
    const customerChanged = cur?.exports === undefined ? false : p?.fingerprint ? !sameFingerprint('list', cur, p.fingerprint) : true
    if (!customerChanged) decide(item, 'change', { ...base, detail: 'Gets different files for your bookkeeper.' })
    else decide(item, 'kept', { ...base, detail: `${byName ? 'This may be yours, so it' : 'You changed this, so yours'} is kept. The template now suggests different files for your bookkeeper.` })
  }

  // Lists first: everything else hangs off them
  for (const item of items.filter(i => i.kind === 'list')) {
    const p = prov.get(`list:${item.key}`)
    if (p) {
      if (isAlive(db, 'list', p.item_id)) { ownSet(gridIds, item.key, p.item_id!); listState.set(item.key, 'matched'); matchedList(item, p.item_id!, p, false) }
      else { listState.set(item.key, 'skip'); decide(item, 'removed', { detail: `You removed this ${word('list')}, so it isn't added back.` }) }
      continue
    }
    const here = gridsNamed(db, item.name)
    if (here.length === 1) {
      ownSet(gridIds, item.key, here[0]!.id)
      listState.set(item.key, 'matched')
      anyByName = true
      matchedList(item, here[0]!.id, null, true)
    } else if (here.length > 1) {
      listState.set(item.key, 'skip')
      decide(item, 'unmatched', { detail: `You have more than one ${word('list')} called "${item.name}", so Pulse can't tell which one to update. Both are left alone.` })
    } else {
      listState.set(item.key, 'new')
      newLists.push(item.entry as StarterList)
      const l = item.entry as StarterList
      const cols = l.columns.filter(c => c.column_type !== 'link').length
      decide(item, 'add', { detail: `A new ${word('list')} with ${cols} ${cols === 1 ? 'column' : 'columns'}${l.alertRules?.length ? `, ${l.alertRules.length} deadline ${l.alertRules.length === 1 ? 'rule' : 'rules'}` : ''}${l.forms?.length ? ` and ${l.forms.length} ${l.forms.length === 1 ? 'form' : 'forms'}` : ''}.` })
    }
  }

  const takenCopies = new Set<string>()
  for (const item of items.filter(i => i.kind !== 'list')) {
    if (item.listKey && listState.get(item.listKey) !== 'matched') continue // a new list brings it; a skipped one doesn't
    const gridId = item.listKey ? ownGet(gridIds, item.listKey) : undefined
    const p = prov.get(`${item.kind}:${item.key}`) ?? null
    let id: number | null = null
    let byName = false
    if (p) {
      if (!isAlive(db, item.kind, p.item_id)) { decide(item, 'removed', { detail: 'You removed this, so it isn\'t added back.' }); continue }
      id = p.item_id
    } else {
      const found = findByName(db, item, gridIds)
      if (found === 'many') { decide(item, 'unmatched', { detail: `There's more than one called "${item.name}" here, so it's left alone.` }); continue }
      if (found !== 'none') { id = found.id; byName = true; anyByName = true }
    }
    if (item.kind === 'report') {
      const { config } = item.entry as NonNullable<Starter['reports']>[number]
      if (missingReportList(config, key => listState.get(key) === 'matched' || listState.get(key) === 'new')) {
        // Keep both fingerprints intact so a later update can retry after a
        // restore and still recognise any local edits.
        decide(item, 'unmatched', { detail: `One of this report's ${word('list', { many: true })} isn't available, so the report is left alone.` })
        continue
      }
    }
    if (item.kind === 'note_type') {
      if (id === null) decide(item, 'add', { detail: `A new kind of ${word('activity')}.` })
      else decide(item, null, { id, byName })
      continue
    }
    if (id === null) {
      if (item.kind === 'link') {
        const to = (item.entry as { to: string }).to
        if (listState.get(to) === 'skip' || listState.get(to) === undefined) { decide(item, 'unmatched', { detail: `Its other ${word('list')} isn't here, so it isn't added.` }); continue }
      }
      if (item.kind === 'stage') {
        const col = db.prepare("SELECT column_type FROM columns WHERE grid_id = ? AND column_type != 'link' AND LOWER(TRIM(name)) = LOWER(TRIM(?))").all(gridId, item.name) as Array<{ column_type: string }>
        const fileCol = item.list?.columns.find(c => low(c.name) === low(item.name))
        const stageable = (t: string) => t === 'status' || t === 'dropdown'
        if (col.length > 1 || (col.length === 1 && !stageable(col[0]!.column_type)) || (col.length === 0 && !(fileCol && stageable(madeType(fileCol.column_type))))) {
          decide(item, 'unmatched', { detail: `"${item.name}" can't be the stage here, so the stage isn't set up.` }); continue
        }
      }
      decide(item, 'add', { nextFp: fingerprint(fileShape(db, item, gridId, gridIds)) })
      continue
    }

    const cur = dbShape(db, item.kind, id)
    const next = fileShape(db, item, gridId, gridIds)
    if (item.kind === 'report' && newLists.length) {
      // An existing report may gain just one more list. Until that list has
      // an ID, resolving the file would make it look exactly like the old one.
      const { lists } = (item.entry as NonNullable<Starter['reports']>[number]).config
      if (Array.isArray(lists) && newLists.some(l => lists.includes(l.key))) next.pendingLists = lists
    }
    const curFp = fingerprint(cur), nextFp = fingerprint(next)
    const base = { id, byName, curFp, nextFp }
    const templateChanged = p?.file_fingerprint ? !sameFingerprint(item.kind, next, p.file_fingerprint) : curFp !== nextFp
    if (item.kind === 'column') {
      const here = db.prepare('SELECT column_type FROM columns WHERE id = ?').get(id) as { column_type: string }
      const fileType = (item.entry as { column_type: string }).column_type
      if (!sameType(here.column_type, fileType)) {
        decide(item, templateChanged || byName ? 'cannot' : null, { ...base, detail: 'The template has a different kind of column here. An update never changes a column\'s kind, so it stays as it is.' })
        continue
      }
    }
    if (!templateChanged || curFp === nextFp) { decide(item, null, base); continue }
    const customerChanged = p?.fingerprint ? !sameFingerprint(item.kind, cur, p.fingerprint) : true
    const what = describeChange(item.kind, cur, next, item.entry)
    if (item.kind === 'link') { decide(item, 'cannot', { ...base, detail: `The template now has ${what}. An update never changes a link, so it stays as it is.` }); continue }
    if (!customerChanged) { decide(item, 'change', { ...base, detail: `Gets ${what}.` }); continue }
    if (COPYABLE.has(item.kind)) {
      const copyName = copyNameFor(db, item.kind as keyof typeof COPY_TABLE, item.name, gridId, takenCopies, s.id)
      decide(item, 'copy', { ...base, copyName, detail: `${byName ? 'This may be yours, so it' : 'You changed this, so yours'} is kept. The new version is added beside it as "${copyName}".` })
      continue
    }
    decide(item, 'kept', { ...base, detail: `${byName ? 'This may be yours, so it' : 'You changed this, so yours'} is kept. The template now suggests ${what}.` })
  }

  const inFile = new Set(items.map(i => `${i.kind}:${i.key}`))
  const gone = [...prov.values()].filter(r => !inFile.has(`${r.kind}:${r.item_key}`) && isAlive(db, r.kind, r.item_id))
  return { s, variant, gridIds, newLists, decisions, gone, byName: anyByName && !source, fromVersion: source?.version ?? null }
}

/** The plan as the window shows it, grouped by list */
function toPlan(db: Db, a: Analysis, pairs: PairChoice[] = []): UpdatePlan {
  const groups = new Map<string, UpdateGroup>()
  const groupFor = (listKey: string | null): UpdateGroup => {
    const k = listKey ?? ''
    let g = groups.get(k)
    if (!g) {
      const fileList = listKey ? starterLists(a.s, a.variant ?? undefined).find(l => l.key === listKey) : undefined
      const gridId = listKey ? ownGet(a.gridIds, listKey) : undefined
      const name = gridId !== undefined ? listName(db, gridId) : fileList?.name ?? 'The whole setup'
      g = { listKey, listName: name, items: [] }
      groups.set(k, g)
    }
    return g
  }
  for (const d of a.decisions) {
    if (!d.action) continue
    const line: UpdateItem = {
      id: `${d.item.kind}:${d.item.key}`, kind: d.item.kind, name: d.item.name, action: d.action,
      ...(d.detail ? { detail: d.detail } : {}),
      ...(d.action === 'kept' && TAKEABLE.has(d.item.kind) ? { canTake: true } : {}),
      ...(d.byName ? { byName: true } : {}),
    }
    groupFor(d.item.listKey).items.push(line)
  }
  for (const r of a.gone) {
    const listKey = r.list_key && ownGet(a.gridIds, r.list_key) !== undefined ? r.list_key : null
    groupFor(r.kind === 'list' ? r.item_key : listKey).items.push({
      id: `gone:${r.kind}:${r.item_key}`, kind: r.kind, name: r.file_name, action: 'gone',
      detail: 'No longer in the template. Left as it is.',
    })
  }
  const order = ['add', 'change', 'copy', 'kept', 'cannot', 'unmatched', 'removed', 'gone']
  const list = [...groups.values()].map(g => ({ ...g, items: g.items.sort((x, y) => order.indexOf(x.action) - order.indexOf(y.action)) }))
  // A list matched by its name is shown as such, so the match can be checked before anything changes
  const matchedByName = new Set(a.decisions.filter(d => d.item.kind === 'list' && d.byName).map(d => d.item.key))
  for (const g of list) if (g.listKey && matchedByName.has(g.listKey)) g.matchedByName = true
  const review = setupReview(a.s, true)
  const addsDetails = (a.s.madeFor && !workspaceMadeFor()) || (a.s.terms && !workspaceTerms())
  return {
    review,
    templateId: a.s.id, templateName: a.s.name, fromVersion: a.fromVersion, toVersion: a.s.version ?? null, byName: a.byName,
    changes: (a.s.changes ?? []).filter(c => a.fromVersion === null || c.version > a.fromVersion).sort((x, y) => x.version - y.version),
    groups: list.filter(g => g.items.length > 0),
    nothingToDo: !review && !addsDetails && !a.decisions.some(d => d.action === 'add' || d.action === 'change' || d.action === 'copy' || (d.action === 'kept' && TAKEABLE.has(d.item.kind))),
    pairs,
  }
}

// ── Renamed here: the file's names for the length of an update (6c-2) ─────────

interface FileNames {
  renames: QuietRename[]
  /** "<kind>:<file key>" → its name here, where that differs from the file's */
  hereNames: Map<string, string>
  /** list key → its name here, for the plan's headings */
  listNames: Map<string, string>
  /** "<kind>:<id here>" → its own name, for what is under the file's name for the moment */
  realNames: Map<string, string>
  /** The pairs that could be used: file item id → id here */
  pairs: Map<string, number>
  /** Pairs that couldn't be (gone, or no longer free), said after the update */
  badPairs: string[]
  /** Records' display names in lists whose columns are renamed (a trigger resets them on any column rename) */
  displayNames: Array<{ id: number; display_name: string | null }>
}

const PAIR_TABLE: Record<PairKind, string> = { list: 'grids', column: 'columns', link: 'link_types', form: 'forms' }

/**
 * Which items here are the file's under another name: remembered from an
 * earlier update (renamed since) or paired by the person. Each gets the
 * file's name for the length of the work, where that name is free here.
 */
function fileNamesFor(db: Db, s: Starter, variantIn: string | undefined, pairsIn: Record<string, number> = {}): FileNames {
  const source = sourceOf(db, s.id)
  const variant = s.variants ? (source?.variant ?? variantIn ?? s.variants[0]!.key) : null
  const prov = source ? provenanceOf(db, s.id) : new Map<string, ProvRow>()
  const items = fileItems(s, variant)
  const out: FileNames = { renames: [], hereNames: new Map(), listNames: new Map(), realNames: new Map(), pairs: new Map(), badPairs: [], displayNames: [] }
  // Taken by another of the file's items already: a pair can't claim it
  const claimed = new Set([...prov.values()].filter(p => p.item_id !== null && (PAIR_KINDS as readonly string[]).includes(p.kind)).map(p => `${p.kind}:${p.item_id}`))
  const usedPairs = new Set<string>()
  // A name here that one of the file's items matches already can't be paired with another
  const fileNamesOf = (kind: UpdateKind, listKey: string | null) => new Set(items.filter(i => i.kind === kind && (kind === 'list' || i.listKey === listKey)).map(i => low(i.name)))
  const namedByFile = (kind: PairKind, listKey: string | null, id: number) => fileNamesOf(kind, kind === 'list' ? null : listKey).has(low(nameOf(kind, id)))
  const pairFor = (item: FileItem, valid: (id: number) => boolean): number | null => {
    const id = ownGet(pairsIn, `${item.kind}:${item.key}`)
    if (id === undefined) return null
    const k = `${item.kind}:${id}`
    if (!valid(id) || claimed.has(k) || usedPairs.has(k)) { out.badPairs.push(`"${item.name}" wasn't paired: what it was paired with isn't free any more.`); return null }
    usedPairs.add(k)
    out.pairs.set(`${item.kind}:${item.key}`, id)
    return id
  }
  const hereOf = (item: FileItem, valid: (id: number) => boolean): number | null => {
    const p = prov.get(`${item.kind}:${item.key}`)
    if (p?.item_id != null && isAlive(db, item.kind, p.item_id)) return p.item_id
    return pairFor(item, valid)
  }
  const nameOf = (kind: PairKind | 'report', id: number): string => {
    const col = kind === 'link' ? 'label_forward' : 'name'
    return (db.prepare(`SELECT ${col} AS n FROM ${kind === 'report' ? 'report_definitions' : PAIR_TABLE[kind]} WHERE id = ?`).get(id) as { n: string } | undefined)?.n ?? ''
  }
  const rename = (item: FileItem, renamed: Renamed, table: string, field: string, id: number): void => {
    out.hereNames.set(`${item.kind}:${item.key}`, renamed.from)
    out.realNames.set(`${item.kind}:${id}`, renamed.from)
    out.renames.push({
      renamed,
      there: () => { db.prepare(`UPDATE ${table} SET ${field} = ? WHERE id = ?`).run(renamed.to, id) },
      back: () => { db.prepare(`UPDATE ${table} SET ${field} = ? WHERE id = ?`).run(renamed.from, id) },
    })
  }

  // Lists: remembered, paired, or here by the file's name
  const gridIds: Record<string, number> = Object.create(null) as Record<string, number>
  for (const item of items.filter(i => i.kind === 'list')) {
    const byName = gridsNamed(db, item.name)
    const id = hereOf(item, g => byName.length === 0 && isAlive(db, 'list', g) && !namedByFile('list', null, g))
    if (id === null) { if (byName.length === 1) ownSet(gridIds, item.key, byName[0]!.id); continue }
    ownSet(gridIds, item.key, id)
    const here = nameOf('list', id)
    out.listNames.set(item.key, here)
    if (low(here) !== low(item.name) && byName.length === 0) rename(item, { kind: 'list', gridId: id, from: here, to: item.name }, 'grids', 'name', id)
  }
  const renamedGrids = new Set<number>()
  for (const item of items) {
    const gridId = item.listKey ? ownGet(gridIds, item.listKey) : undefined
    if (gridId === undefined) continue
    switch (item.kind) {
      case 'column': {
        const fileType = (item.entry as { column_type: string }).column_type
        const taken = (id: number) => !!db.prepare('SELECT 1 FROM columns WHERE grid_id = ? AND id <> ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))').get(gridId, id, item.name)
        const id = hereOf(item, c => {
          const row = db.prepare("SELECT grid_id, column_type FROM columns WHERE id = ? AND column_type != 'link'").get(c) as { grid_id: number; column_type: string } | undefined
          return !!row && row.grid_id === gridId && sameType(row.column_type, fileType) && !taken(c) && !namedByFile('column', item.listKey, c)
        })
        if (id === null) break
        const here = nameOf('column', id)
        if (low(here) === low(item.name)) break
        // Name-based references in reports, rules and forms would silently
        // resolve to the replacement. Even a plan must use the original.
        if (taken(id)) throw new StarterError(`In "${listName(db, gridId)}", the template's "${item.name}" column is now called "${here}". Rename the other column called "${item.name}" and reopen the template.`)
        // underNames restores the exact display names, including surnames.
        rename(item, { kind: 'column', columnId: id, gridId, from: here, to: item.name }, 'columns', 'name', id)
        renamedGrids.add(gridId)
        break
      }
      case 'link': {
        const to = ownGet(gridIds, (item.entry as { to: string }).to)
        if (to === undefined) break
        const taken = (id: number | null) => (db.prepare('SELECT id FROM link_types WHERE from_grid_id = ? AND to_grid_id = ? AND LOWER(TRIM(label_forward)) = LOWER(TRIM(?))').all(gridId, to, item.name) as Array<{ id: number }>).some(l => l.id !== id)
        const id = hereOf(item, l => !!db.prepare('SELECT 1 FROM link_types WHERE id = ? AND from_grid_id = ? AND to_grid_id = ?').get(l, gridId, to) && !taken(l) && !namedByFile('link', item.listKey, l))
        if (id === null) break
        const here = nameOf('link', id)
        if (low(here) !== low(item.name) && !taken(id)) rename(item, { kind: 'link', linkTypeId: id, side: 'forward', from: here, to: item.name }, 'link_types', 'label_forward', id)
        break
      }
      case 'form': case 'report': {
        const table = item.kind === 'form' ? 'forms' : 'report_definitions'
        const taken = (id: number | null) => (db.prepare(`SELECT id FROM ${table} WHERE grid_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))`).all(gridId, item.name) as Array<{ id: number }>).some(f => f.id !== id)
        // Reports can't be paired by hand: they are matched by name or remembered
        const id = item.kind === 'form'
          ? hereOf(item, f => !!db.prepare('SELECT 1 FROM forms WHERE id = ? AND grid_id = ?').get(f, gridId) && !taken(f) && !namedByFile('form', item.listKey, f))
          : (() => { const p = prov.get(`report:${item.key}`); return p?.item_id != null && isAlive(db, 'report', p.item_id) ? p.item_id : null })()
        if (id === null) break
        const here = nameOf(item.kind, id)
        if (low(here) === low(item.name) || taken(id)) break
        rename(item, item.kind === 'form' ? { kind: 'form', formId: id, from: here, to: item.name } : { kind: 'report', reportId: id, from: here, to: item.name }, table, 'name', id)
        break
      }
      default: break
    }
  }
  if (renamedGrids.size) {
    out.displayNames = db.prepare(`SELECT id, display_name FROM rows WHERE grid_id IN (${[...renamedGrids].map(() => '?').join(',')})`).all(...renamedGrids) as FileNames['displayNames']
  }
  return out
}

/** `work` with the file's names in place, and everything back as it was named after (rename-follow's underFileNames) */
function underNames<T>(db: Db, names: FileNames, work: () => T): { result: T; left: string[] } {
  const { result, left } = underFileNames(names.renames, work)
  // Renaming a column (there and back) resets its list's display names by trigger: each record's goes back exactly
  if (names.displayNames.length) {
    const now = db.prepare('SELECT display_name FROM rows WHERE id = ?')
    const put = db.prepare('UPDATE rows SET display_name = ? WHERE id = ?')
    for (const r of names.displayNames) if ((now.get(r.id) as { display_name: string | null } | undefined)?.display_name !== r.display_name) put.run(r.display_name, r.id)
  }
  return { result, left: left.map(l => `The ${l.kind === 'letter' ? 'letter' : l.kind} "${l.name}" may still use the template's name. ${l.why}`) }
}

/** Thrown to roll back a plan's transaction: a plan reads only, even when it renames for a moment */
class PlanDone extends Error {}

/** What found no match, with what here it could be, for "This is the same as…" */
function pairChoices(db: Db, a: Analysis, names: FileNames): PairChoice[] {
  const out: PairChoice[] = []
  const matched = new Set(a.decisions.filter(d => d.id !== null).map(d => `${d.item.kind}:${d.id}`))
  for (const id of Object.values(a.gridIds)) matched.add(`list:${id}`)
  if (!a.byName) {
    for (const p of provenanceOf(db, a.s.id).values()) if (p.item_id !== null) matched.add(`${p.kind}:${p.item_id}`)
  }
  const ruleIdOf = (listKey: string, name: string) => a.decisions.find(d => d.item.kind === 'rule' && d.item.key === `${listKey}/${low(name)}`)?.id ?? null
  for (const d of a.decisions) {
    const kind = d.item.kind as PairKind
    if (!(PAIR_KINDS as readonly string[]).includes(kind)) continue
    const itemId = `${d.item.kind}:${d.item.key}`
    const chosen = names.pairs.get(itemId)
    if (d.action !== 'add' && chosen === undefined) continue
    const free = (id: number) => id === chosen || !matched.has(`${kind}:${id}`)
    const gridId = d.item.listKey && kind !== 'list' ? ownGet(a.gridIds, d.item.listKey) : undefined
    if (kind !== 'list' && gridId === undefined) continue
    let candidates: Array<{ id: number; name: string }> = []
    let suggested: PairChoice['suggested']
    if (kind === 'list') {
      candidates = (db.prepare(`SELECT id, name FROM grids WHERE ${liveGrid('')} ORDER BY position, id`).all() as Array<{ id: number; name: string }>).filter(g => free(g.id))
      // Most of the file's columns are there by name
      const fileCols = (d.item.entry as StarterList).columns.filter(c => c.column_type !== 'link').map(c => low(c.name))
      const scored = candidates.map(g => {
        const here = new Set((db.prepare("SELECT name FROM columns WHERE grid_id = ? AND column_type != 'link'").all(g.id) as Array<{ name: string }>).map(c => low(c.name)))
        return { id: g.id, n: fileCols.filter(c => here.has(c)).length }
      }).sort((x, y) => y.n - x.n)
      if (scored[0] && scored[0].n * 2 >= fileCols.length && scored[0].n > (scored[1]?.n ?? -1)) suggested = { id: scored[0].id, why: [`${scored[0].n} of its ${fileCols.length} columns have the same names`] }
    } else if (kind === 'column') {
      const fc = d.item.entry as ColumnEntry
      const fileType = fc.column_type
      const here = db.prepare("SELECT id, name, column_type, config FROM columns WHERE grid_id = ? AND column_type != 'link' ORDER BY position, id").all(gridId) as Array<{ id: number; name: string; column_type: string; config: string | null }>
      const fileCols = (d.item.list?.columns ?? []).filter(c => c.column_type !== 'link')
      const filePos = fileCols.findIndex(c => low(c.name) === low(fc.name))
      const fileRule = typeof configOf(fc.config).alert_rule_name === 'string' ? configOf(fc.config).alert_rule_name as string : null
      const ruleHere = fileRule && d.item.listKey ? ruleIdOf(d.item.listKey, fileRule) : null
      // The file's forms on this list that ask for it, and the form here each matched
      const forms = (d.item.list?.forms ?? []).filter(f => f.fields.some(x => x.kind === 'column' && low((x as { column?: string }).column ?? '') === low(fc.name)))
        .map(f => ({ name: f.name, id: a.decisions.find(x => x.item.kind === 'form' && x.item.key === `${d.item.listKey}/${low(f.name)}`)?.id ?? null }))
      const scored = here.map((c, pos) => ({ c, pos })).filter(({ c }) => free(c.id) && sameType(c.column_type, fileType)).map(({ c, pos }) => {
        const why: string[] = []
        let n = 0
        if (earlierColumnNames(c.id).some(x => low(x) === low(fc.name))) { n += 5; why.push(`it was called "${fc.name}" before`) }
        const rid = configOf(c.config).alert_rule_id
        if (fileRule && typeof rid === 'number' && (rid === ruleHere || low((db.prepare('SELECT name FROM alert_rules WHERE id = ?').get(rid) as { name: string } | undefined)?.name ?? '') === low(fileRule))) { n += 3; why.push(`the deadline rule "${fileRule}" is on it`) }
        for (const f of forms) if (f.id !== null && getForm(f.id)?.fields.some(x => x.kind === 'column' && x.columnId === c.id)) { n += 2; why.push(`the form "${f.name}" asks for it`); break }
        if (pos === filePos) { n += 2; why.push('it is in the same place') }
        if (c.column_type === madeType(fileType)) why.unshift('the same kind of column')
        return { c, n, why }
      })
      candidates = scored.map(x => ({ id: x.c.id, name: x.c.name }))
      const best = [...scored].sort((x, y) => y.n - x.n)
      if (best[0] && best[0].n >= 2 && best[0].n > (best[1]?.n ?? -1)) suggested = { id: best[0].c.id, why: best[0].why }
    } else if (kind === 'link') {
      const to = ownGet(a.gridIds, (d.item.entry as { to: string }).to)
      if (to === undefined) continue
      candidates = (db.prepare('SELECT id, label_forward AS name FROM link_types WHERE from_grid_id = ? AND to_grid_id = ? ORDER BY id').all(gridId, to) as Array<{ id: number; name: string }>).filter(l => free(l.id))
      if (candidates.length === 1) suggested = { id: candidates[0]!.id, why: [`it links the same two ${word('list', { many: true })}`] }
    } else {
      const f = d.item.entry as NonNullable<StarterList['forms']>[number]
      const asks = new Set(f.fields.flatMap(x => (x.kind === 'column' ? [low((x as { column?: string }).column ?? '')] : [])))
      candidates = (db.prepare('SELECT id, name FROM forms WHERE grid_id = ? ORDER BY id').all(gridId) as Array<{ id: number; name: string }>).filter(x => free(x.id))
      const colName = new Map((db.prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; name: string }>).map(c => [c.id, low(c.name)]))
      const scored = candidates.map(x => ({ id: x.id, n: (getForm(x.id)?.fields ?? []).filter(q => q.kind === 'column' && asks.has(colName.get(q.columnId) ?? '')).length })).sort((x, y) => y.n - x.n)
      if (scored[0] && asks.size > 0 && scored[0].n * 2 >= asks.size && scored[0].n > (scored[1]?.n ?? -1)) suggested = { id: scored[0].id, why: [`it asks for ${scored[0].n} of the same ${scored[0].n === 1 ? 'column' : 'columns'}`] }
    }
    if (!candidates.length) continue
    // Shown by their own names, not the file's they carry for the moment
    candidates = candidates.map(c => ({ ...c, name: names.realNames.get(`${kind}:${c.id}`) ?? c.name }))
    const stage = kind === 'column' && !!d.item.list?.stage && low(d.item.list.stage.column) === low(d.item.name)
    out.push({
      item: itemId, kind, name: d.item.name,
      listName: kind === 'list' || !d.item.listKey ? null : names.listNames.get(d.item.listKey) ?? listName(db, gridId!),
      candidates, ...(suggested ? { suggested } : {}), ...(chosen !== undefined ? { chosen } : {}), ...(stage ? { stage: true } : {}),
    })
  }
  return out
}

/**
 * What an update would do, item by item. Reads only: names given for a
 * moment (renamed or paired items) are put back by rolling back.
 * `pairs`: "This is the same as…", file item id → id here.
 */
export function planStarterUpdate(s: Starter, variant?: string, pairs?: Record<string, number>): UpdatePlan {
  const db = getDb()
  let plan: UpdatePlan | null = null
  try {
    db.transaction(() => {
      const names = fileNamesFor(db, s, variant, pairs)
      underNames(db, names, () => {
        const a = analyse(db, s, variant)
        plan = toPlan(db, a, pairChoices(db, a, names))
      })
      // Headings and lines in this setup's own names
      for (const g of plan!.groups) if (g.listKey && names.listNames.has(g.listKey)) g.listName = names.listNames.get(g.listKey)!
      for (const g of plan!.groups) for (const i of g.items) { const here = names.hereNames.get(i.id); if (here) i.hereName = here }
      throw new PlanDone()
    })()
  } catch (err) {
    if (!(err instanceof PlanDone)) throw err
  }
  return plan!
}

// ── Carrying it out ───────────────────────────────────────────────────────────

type RuleEntry = NonNullable<StarterList['alertRules']>[number]
type ColumnEntry = StarterList['columns'][number]

function configOf(raw: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

function setRule(db: Db, id: number, r: RuleEntry, fields: ReturnType<typeof resolveRuleFields>['fields']): void {
  db.prepare(`UPDATE alert_rules SET description = ?, thresholds = ?, interval_days = ?, interval_months = ?, end_of_month = ?,
    kind = ?, rule_config = ?, rule_condition = ?, business_days = ? WHERE id = ?`)
    .run(r.description ?? null, r.thresholds, r.interval_days ?? null, r.interval_months ?? null, r.end_of_month ? 1 : 0,
      fields.kind, fields.rule_config, fields.rule_condition, fields.business_days, id)
}

/** A column's settings from the file: new choices at the end (none removed or renamed), description, starting value, required, a rule if it had none */
function adjustColumn(db: Db, id: number, c: ColumnEntry, rules: Map<string, { id: number; name: string }>): void {
  const row = db.prepare('SELECT column_type, config FROM columns WHERE id = ?').get(id) as { column_type: string; config: string | null }
  const cfg = configOf(row.config)
  if (row.column_type === 'status' || row.column_type === 'dropdown') {
    const have = new Set(columnOptionLabels(row).map(low))
    const fileOpts = (configOf(c.config).options ?? []) as Array<string | { label?: string; color?: string }>
    const added = fileOpts.map(o => typeof o === 'string' ? { label: o } : { label: o?.label ?? '', color: o?.color })
      .filter(o => o.label.trim() && !have.has(low(o.label)))
    if (added.length) {
      const opts = Array.isArray(cfg.options) ? cfg.options as unknown[] : []
      cfg.options = [...opts, ...added.map(o => row.column_type === 'status' ? { label: o.label, color: o.color ?? '#64748b' } : o.label)]
      // The stage's settings follow the choices: a new one goes at the end of the board
      const stage = cfg.stage as { options?: Array<{ value: string }> } | undefined
      if (stage && Array.isArray(stage.options)) stage.options = [...stage.options, ...added.map(o => ({ value: o.label }))]
    }
  }
  const fileCfg = configOf(c.config)
  // How a summary or calculation is worked out: the file's, by names, matched once the links are in (resolveWorkedOut)
  if (isWorkedOutType(row.column_type)) {
    delete cfg.summary
    delete cfg.formula
    if (fileCfg.summary !== undefined) cfg.summary = fileCfg.summary
    if (fileCfg.formula !== undefined) cfg.formula = fileCfg.formula
  }
  if (typeof fileCfg.alert_rule_name === 'string' && typeof cfg.alert_rule_id !== 'number') {
    const rule = rules.get(fileCfg.alert_rule_name)
    if (rule) { cfg.alert_rule_id = rule.id; cfg.alert_rule_name = rule.name }
  }
  // "Must be filled in" as the file says, in the settings (is_required is kept as a copy)
  const required = fileSaysRequired({ ...c, column_type: row.column_type })
  db.prepare('UPDATE columns SET description = ?, default_value = ?, is_required = ?, config = ? WHERE id = ?')
    .run(c.description ?? null, c.default_value ?? null, required ? 1 : 0, withRequired(JSON.stringify(cfg), row.column_type, required), id)
}

/**
 * Point the summaries and calculations an update added or changed at this
 * database's links and columns, by name, once the links are in. Added ones
 * first, all of a list's together (a calculation may use a new summary); a
 * changed one whose new settings can't be matched here keeps what it had.
 */
function resolveWorkedOut(db: Db, added: Array<{ id: number; gridId: number }>, changed: Array<{ id: number; gridId: number; name: string; previous: string | null }>, warnings: string[]): void {
  const sweepTargets: Array<{ gridId: number; listName: string; onlyIds?: ReadonlySet<number> }> = []
  for (const gridId of new Set(added.map(a => a.gridId))) {
    const name = listName(db, gridId)
    const onlyIds = new Set(added.filter(a => a.gridId === gridId).map(a => a.id))
    warnings.push(...resolveWorkedOutColumns(db, gridId, name, onlyIds))
    sweepTargets.push({ gridId, listName: name, onlyIds })
  }
  const typeOf = db.prepare('SELECT column_type FROM columns WHERE id = ?')
  const summariesFirst = [...changed].sort((a, b) => Number((typeOf.get(a.id) as { column_type: string }).column_type !== 'summary') - Number((typeOf.get(b.id) as { column_type: string }).column_type !== 'summary'))
  for (const c of summariesFirst) {
    const list = listName(db, c.gridId)
    if (resolveWorkedOutColumns(db, c.gridId, list, new Set([c.id])).length === 0) {
      sweepTargets.push({ gridId: c.gridId, listName: list, onlyIds: new Set([c.id]) })
      continue
    }
    // Only how it's worked out goes back; the rest of what the update set stays
    const now = configOf((db.prepare('SELECT config FROM columns WHERE id = ?').get(c.id) as { config: string | null }).config)
    const before = configOf(c.previous)
    delete now.summary
    delete now.formula
    db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ ...now, ...(before.summary !== undefined ? { summary: before.summary } : {}), ...(before.formula !== undefined ? { formula: before.formula } : {}) }), c.id)
    warnings.push(`“${c.name}” in ${list} is still worked out the way it was: the template's new way uses something this ${word('list')} doesn't have.`)
  }
  warnings.push(...sweepWorkedOutCycles(db, sweepTargets))
}

/** "when Rent due date becomes overdue, to Past due", for an update's summary */
function autoMoveWords(m: PortableAutoMove): string {
  switch (m.when) {
    case 'overdue': return `when ${m.column} becomes overdue, to ${m.to}`
    case 'step': return `when "${m.step}" of ${m.column} comes due, to ${m.to}`
    case 'number': return `when ${m.column} ${AUTO_MOVE_OP_WORDS[m.op]} ${m.number}, to ${m.to}`
    default: unhandledCase(m); return ''
  }
}

/** The stage from the file, on the column's choices as they are now (kept settings for choices the file doesn't mention) */
function stageFor(db: Db, gridId: number, columnName: string, fileStage: PortableStage): PortableStage {
  const col = db.prepare("SELECT id, column_type, config FROM columns WHERE grid_id = ? AND column_type != 'link' AND LOWER(TRIM(name)) = LOWER(TRIM(?))").get(gridId, columnName) as { id: number; column_type: string; config: string | null } | undefined
  if (!col) return fileStage
  const current = stageConfigOf(col)
  const mine = current ? portableStage(current, db, gridId) : null
  const labels = columnOptionLabels(col)
  return {
    options: labels.map(value => fileStage.options.find(o => o.value === value) ?? mine?.options.find(o => o.value === value) ?? { value }),
    ...(fileStage.hideDoneAfterDays !== undefined ? { hideDoneAfterDays: fileStage.hideDoneAfterDays } : mine?.hideDoneAfterDays !== undefined ? { hideDoneAfterDays: mine.hideDoneAfterDays } : {}),
    // The file's moves when it has any, otherwise the ones set here stay
    ...(fileStage.autoMoves?.length ? { autoMoves: fileStage.autoMoves } : mine?.autoMoves?.length ? { autoMoves: mine.autoMoves } : {}),
  }
}

/** Note formats from the file next to the workspace's own (same as applying a file) */
function addNoteFormats(db: Db, s: Starter, warnings: string[]): void {
  if (!s.noteFormats?.length) return
  const existing = parseCustomFormats((db.prepare("SELECT value FROM settings WHERE key = 'note_formats'").get() as { value: string } | undefined)?.value)
  const names = new Set(existing.map(f => f.name.toLowerCase()))
  const added = s.noteFormats.filter(f => !names.has(f.name.toLowerCase()))
  if (!added.length) return
  const merged = [...existing, ...added].slice(0, MAX_CUSTOM_FORMATS)
  if (merged.length < existing.length + added.length) warnings.push(`Some ${word('activity')} formats were not added: you already have the most allowed.`)
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('note_formats', JSON.stringify(merged))
}

export interface UpdateOutcome extends Omit<UpdateResult, 'backupPath'> {
  workspaceChanged: boolean
  activityTypesChanged: boolean
}

/**
 * Carry out the update in one transaction; nothing is changed if any part
 * fails. `take`: ids of "kept" items whose template version to use instead.
 */
export function applyStarterUpdate(s: Starter, opts: UpdateOptions): UpdateOutcome {
  const db = getDb()
  checkSetupReview(s, true, opts.reviewed)
  const take = new Set(opts.take)
  const outcome = db.transaction((): UpdateOutcome => {
    const before = snapshotSetup(db)
    const names = fileNamesFor(db, s, opts.variant, opts.pairs)
    const warnings: string[] = [...names.badPairs]
    const { result, left } = underNames(db, names, () => updateUnderFileNames(db, s, opts, take, warnings))
    warnings.push(...left)
    const undoToken = keepSetupChange(diffSetup(before, snapshotSetup(db)))
    logger.info('starters', 'Setup updated from template', { id: s.id, version: s.version ?? null, added: result.added, changed: result.changed, copies: result.copies, paired: names.pairs.size })
    return { undoToken, ...result, warnings, workspaceChanged: result.workspaceChanged || result.activityTypesChanged }
  })()
  // Columns may be renamed or get new settings ("Keep a history of changes"): value edits read them afresh
  invalidateColumnCache()
  return outcome
}

/** The update itself, with the file's names in place (applyStarterUpdate) */
function updateUnderFileNames(db: Db, s: Starter, opts: UpdateOptions, take: Set<string>, warnings: string[]): { added: number; changed: number; copies: number; workspaceChanged: boolean; activityTypesChanged: boolean } {
  {
    const a = analyse(db, s, opts.variant)
    const renamed: Record<string, string> = Object.create(null) as Record<string, string>
    let added = 0, changed = 0, copies = 0
    let activityTypesChanged = false
    let workspaceChanged = false
    const gridIds: Record<string, number> = Object.assign(Object.create(null) as Record<string, number>, a.gridIds)
    const ids = new Map<Decision, number>()
    const doing = (d: Decision): 'add' | 'change' | 'copy' | null => {
      if (d.action === 'add' || d.action === 'change' || d.action === 'copy') return d.action
      if (d.action === 'kept' && TAKEABLE.has(d.item.kind) && take.has(`${d.item.kind}:${d.item.key}`)) return 'change'
      return null
    }
    const of = (kind: UpdateKind) => a.decisions.filter(d => d.item.kind === kind)

    // Note types and numbers first, so new requirements and forms can use them
    if (s.activityTypes?.length && addMissingActivityTypes(s.activityTypes) > 0) activityTypesChanged = true
    for (const d of of('note_type')) if (d.action === 'add') { added++; const t = db.prepare('SELECT id FROM activity_types WHERE key = ?').get(d.item.key) as { id: number } | undefined; if (t) ids.set(d, t.id) }
    if (s.measures?.length && addMissingMeasures(s.measures).added > 0) workspaceChanged = true
    addNoteFormats(db, s, warnings)

    // New lists, the way applying a file adds them (links to lists already here included)
    let finishNewLists: (() => void) | undefined
    if (a.newLists.length) {
      const hi = highestIds(db)
      const r: ApplyResult = {
        gridIds: Object.create(null) as Record<string, number>,
        renamed: Object.create(null) as Record<string, string>,
        warnings: [],
        workspaceChanged: false,
      }
      addStarterLists(db, a.newLists, r, new Map(), gridIds, true)
      for (const [k, v] of Object.entries(r.gridIds)) ownSet(gridIds, k, v)
      warnings.push(...r.warnings)
      for (const d of of('list')) if (d.action === 'add' && ownGet(r.gridIds, d.item.key) !== undefined) { added++; ids.set(d, ownGet(r.gridIds, d.item.key)!) }
      // A new list's report can read a column being added to an existing
      // list. Resolve and remember it once both ends of every link exist.
      finishNewLists = () => {
        const keys = a.newLists.map(l => l.key)
        warnings.push(...addStarterReports(s, gridIds, keys, false, true))
        recordTemplateItems(db, s, a.variant, keys, gridIds, r.renamed, hi)
      }
    }

    // Checklists, then rules that don't name columns: columns link to them by name
    const checklists = new Map<string, { id: number; name: string }>()
    for (const d of of('checklist')) {
      const c = d.item.entry as NonNullable<StarterList['checklists']>[number]
      const act = doing(d)
      if (act === 'add') { const made = ensureChecklist(db, c, renamed); ids.set(d, made.id); checklists.set(c.name, made); added++ }
      else if (act === 'change' && d.id !== null) {
        db.prepare('UPDATE checklist_templates SET description = ?, items = ?, is_recurring = ?, recurrence_days = ? WHERE id = ?')
          .run(c.description ?? null, c.items, c.is_recurring ?? 0, c.recurrence_days ?? null, d.id)
        changed++
      } else if (act === 'copy' && d.copyName) {
        db.prepare("INSERT INTO checklist_templates (name, description, items, is_recurring, recurrence_days, is_system, created_at) VALUES (?, ?, ?, ?, ?, 0, datetime('now'))")
          .run(d.copyName, c.description ?? null, c.items, c.is_recurring ?? 0, c.recurrence_days ?? null)
        copies++
      }
      if (d.id !== null && !checklists.has(c.name)) checklists.set(c.name, { id: d.id, name: (db.prepare('SELECT name FROM checklist_templates WHERE id = ?').get(d.id) as { name: string }).name })
    }
    const rules = new Map<string, { id: number; name: string }>()
    const ruleName = (id: number) => (db.prepare('SELECT name FROM alert_rules WHERE id = ?').get(id) as { name: string }).name
    for (const d of of('rule')) {
      const r = d.item.entry as RuleEntry
      if (d.id !== null) rules.set(r.name, { id: d.id, name: ruleName(d.id) })
      if (refersToColumns(r)) continue
      const act = doing(d)
      const { fields } = resolveRuleFields(r, () => undefined)
      if (act === 'add') { const made = ensureRule(db, { ...r, ...fields }, renamed); ids.set(d, made.id); rules.set(r.name, made); added++ }
      else if (act === 'change' && d.id !== null) { setRule(db, d.id, r, fields); changed++ }
    }

    // Columns: new ones at the far right of their list, in the file's order; settings of the others
    const newColumns: number[] = []
    // Summaries and calculations to match by name once the links are in
    const workedOutAdded: Array<{ id: number; gridId: number }> = []
    const workedOutChanged: Array<{ id: number; gridId: number; name: string; previous: string | null }> = []
    const insCol = db.prepare(`
      INSERT INTO columns (grid_id, name, column_type, width, position, is_name_column, is_identifier, is_required, default_value, description, config, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, datetime('now'))
    `)
    for (const d of of('column')) {
      const c = d.item.entry as ColumnEntry
      const gridId = ownGet(gridIds, d.item.listKey!)!
      const act = doing(d)
      if (act === 'add') {
        const later = new Set((d.item.list?.alertRules ?? []).filter(refersToColumns).map(r => r.name))
        let type = madeType(c.column_type)
        let config = linkConfig(db, c.config, rules, checklists, later)
        if (type !== c.column_type) {
          config = JSON.stringify({ ...JSON.parse(config) as object, original_type: c.column_type, degraded_from: c.column_type })
          warnings.push(`"${c.name}" in ${listName(db, gridId)} is a kind of column this version doesn't have, so it's plain text.`)
          type = 'text'
        }
        if (type === 'auto_number') config = freshAutoNumberConfig(config)
        const required = fileSaysRequired({ ...c, column_type: type })
        config = withRequired(config, type, required)
        const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM columns WHERE grid_id = ?').get(gridId) as { p: number }).p
        const id = Number(insCol.run(gridId, c.name, type, startingWidth(type, config, c.width, { name: c.name }), pos, c.is_identifier ?? 0,
          required ? 1 : 0, c.default_value ?? null, c.description ?? null, config).lastInsertRowid)
        ids.set(d, id)
        newColumns.push(id)
        if (isWorkedOutType(type)) workedOutAdded.push({ id, gridId })
        added++
      } else if (act === 'change' && d.id !== null) {
        const here = db.prepare('SELECT name, column_type, config FROM columns WHERE id = ?').get(d.id) as { name: string; column_type: string; config: string | null }
        adjustColumn(db, d.id, c, rules)
        if (isWorkedOutType(here.column_type)) workedOutChanged.push({ id: d.id, gridId, name: here.name, previous: here.config })
        changed++
      }
    }

    // Rules that name columns, now that the columns are here
    for (const d of of('rule')) {
      const r = d.item.entry as RuleEntry
      if (!refersToColumns(r)) continue
      const gridId = ownGet(gridIds, d.item.listKey!)!
      const act = doing(d)
      if (!act || act === 'copy') continue
      const cols = new Map((db.prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; name: string }>).map(c => [low(c.name), c.id]))
      const { fields, missing } = resolveRuleFields(r, n => cols.get(low(n)))
      if (missing.length) warnings.push(`"${r.name}" uses columns ${listName(db, gridId)} doesn't have (${missing.join(', ')}), so it was added as a plain date rule.`)
      if (act === 'add') {
        const made = ensureRule(db, { ...r, ...fields }, renamed)
        ids.set(d, made.id)
        rules.set(r.name, made)
        added++
      } else if (d.id !== null) { setRule(db, d.id, r, fields); changed++ }
    }
    // New columns naming those rules are linked to them (only the new ones: the customer's keep theirs)
    const linkRule = db.prepare('UPDATE columns SET config = ? WHERE id = ?')
    for (const id of newColumns) {
      const cfg = configOf((db.prepare('SELECT config FROM columns WHERE id = ?').get(id) as { config: string | null }).config)
      const rule = typeof cfg.alert_rule_name === 'string' && typeof cfg.alert_rule_id !== 'number' ? rules.get(cfg.alert_rule_name) : undefined
      if (rule) linkRule.run(JSON.stringify({ ...cfg, alert_rule_id: rule.id, alert_rule_name: rule.name }), id)
    }
    convertDateColumnsToDeadline(db, undefined, newColumns)

    // Links from lists already here (a new list's own come with it)
    for (const d of of('link')) {
      if (doing(d) !== 'add') continue
      const link = d.item.entry as NonNullable<StarterList['links']>[number]
      const from = ownGet(gridIds, d.item.listKey!), to = ownGet(gridIds, link.to)
      if (from === undefined || to === undefined) continue
      const hi = highestIds(db).columns
      const { type } = setupLink({ from_grid_id: from, to_grid_id: to, label_forward: link.label_forward, label_backward: link.label_backward, cardinality: link.cardinality },
        { showOnOther: link.showOnOther !== false, logChanges: true })
      ids.set(d, type.id)
      added++
      // Where the file puts this link column, if it says
      const hint = d.item.list?.columns.find(c => c.column_type === 'link' && low(c.name) === low(link.label_forward))
      const made = db.prepare("SELECT id FROM columns WHERE grid_id = ? AND id > ? AND column_type = 'link' AND LOWER(name) = LOWER(?)").get(from, hi, link.label_forward) as { id: number } | undefined
      if (hint?.width && made) db.prepare('UPDATE columns SET width = ? WHERE id = ?').run(hint.width, made.id)
    }

    resolveWorkedOut(db, workedOutAdded, workedOutChanged, warnings)

    // Stages: the file's settings on the column's choices as they are now
    for (const d of of('stage')) {
      const act = doing(d)
      if (act !== 'add' && act !== 'change') continue
      const gridId = ownGet(gridIds, d.item.listKey!)!
      const { column, ...fileStage } = d.item.entry as NonNullable<StarterList['stage']>
      warnings.push(...applyPortableStage(db, gridId, listName(db, gridId), column, stageFor(db, gridId, column, fileStage)))
      const col = db.prepare("SELECT id, column_type, config FROM columns WHERE grid_id = ? AND column_type != 'link' AND LOWER(TRIM(name)) = LOWER(TRIM(?))").get(gridId, column) as { id: number; column_type: string; config: string | null } | undefined
      if (col && stageConfigOf(col)) { ids.set(d, col.id); if (act === 'add') added++; else changed++ }
    }

    // Forms, reports, letters, requirements
    for (const d of of('form')) {
      const act = doing(d)
      if (!act) continue
      const gridId = ownGet(gridIds, d.item.listKey!)!
      const { input, warnings: w, blocked } = portableFormInput(db, gridId, listName(db, gridId), d.item.entry as NonNullable<StarterList['forms']>[number])
      warnings.push(...w)
      if (blocked) continue
      try {
        if (act === 'add') { ids.set(d, saveForm(input).id); added++ }
        else if (act === 'change' && d.id !== null) {
          const name = (db.prepare('SELECT name FROM forms WHERE id = ?').get(d.id) as { name: string }).name
          saveForm({ ...input, name, id: d.id }); changed++
        } else if (act === 'copy' && d.copyName) { saveForm({ ...input, name: d.copyName }); copies++ }
      } catch (err) {
        if (!(err instanceof FormError)) throw err
        warnings.push(`The form "${d.item.name}" wasn't updated: ${err.message}`)
      }
    }
    finishNewLists?.()
    for (const d of of('report')) {
      const act = doing(d)
      if (!act) continue
      const r = d.item.entry as NonNullable<Starter['reports']>[number]
      const gridId = ownGet(gridIds, r.list)!
      try {
        const cols = db.prepare('SELECT id, name, column_type, config, is_name_column, position FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Array<{ id: number; name: string; column_type: string; config: string | null; is_name_column: number; position: number }>
        const config = { ...(resolveColumns(r.config, cols, gridId, gridIds) as Record<string, unknown>), ...(r.description ? { about: r.description } : {}) }
        if (act === 'add') { ids.set(d, saveReport({ name: r.name, gridId, config }).id); added++ }
        else if (act === 'change' && d.id !== null) {
          const name = (db.prepare('SELECT name FROM report_definitions WHERE id = ?').get(d.id) as { name: string }).name
          saveReport({ id: d.id, name, gridId, config }); changed++
        } else if (act === 'copy' && d.copyName) { saveReport({ name: d.copyName, gridId, config }); copies++ }
      } catch (err) {
        warnings.push(`The report "${r.name}" wasn't updated. ${err instanceof ReportError ? err.message : "Its settings aren't valid."}`)
      }
    }
    const letterNamed = db.prepare('SELECT 1 FROM letter_templates WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))')
    for (const d of of('letter')) {
      const act = doing(d)
      const l = d.item.entry as { name: string; content: string }
      if (act === 'add') {
        // A letter here with that name (an older built-in one, or one spelled with other capitals) stays
        // as it is; the template's is added as "Name 2", as applying a template does
        let name = l.name
        for (let n = 2; letterNamed.get(name); n++) name = `${l.name} ${n}`
        if (name !== l.name) warnings.push(`You already have a letter called "${l.name}", so this file's was added as "${name}".`)
        ids.set(d, Number(db.prepare("INSERT INTO letter_templates (name, description, content, is_system, created_at) VALUES (?, NULL, ?, 0, datetime('now'))").run(name, l.content).lastInsertRowid))
        added++
      } else if (act === 'change' && d.id !== null) { db.prepare('UPDATE letter_templates SET content = ? WHERE id = ?').run(l.content, d.id); changed++ }
      else if (act === 'copy' && d.copyName) {
        db.prepare("INSERT INTO letter_templates (name, description, content, is_system, created_at) VALUES (?, NULL, ?, 0, datetime('now'))").run(d.copyName, l.content)
        copies++
      }
    }
    // A list the template changed and you hadn't: its "Export for your bookkeeper…" matches, by name
    for (const d of of('list')) {
      if (doing(d) !== 'change' || d.id === null) continue
      const l = d.item.entry as StarterList
      if (l.bookkeeperExports?.length) { warnings.push(...applyPortablePresets(db, d.id, l.bookkeeperExports)); changed++ }
    }
    // Help tips: a new one after the template's others, a changed one gets the file's wording
    for (const d of of('tip')) {
      const act = doing(d)
      const t = d.item.entry as NonNullable<Starter['helpTips']>[number]
      if (act === 'add') { ids.set(d, addTemplateTip(db, s.id, t)); added++ }
      // The file's wording and parts; the title stays as it is here (it is how the tip is found)
      else if (act === 'change' && d.id !== null) { db.prepare('UPDATE template_tips SET body = ?, guide = ? WHERE id = ?').run(t.body, storedParts(t), d.id); changed++ }
      // Changed here: theirs stays, the template's new version goes beside it, as for a letter
      else if (act === 'copy' && d.copyName) { addTemplateTip(db, s.id, { ...t, title: d.copyName }); copies++ }
    }
    const typeKeys = userTypeKeys(true)
    for (const d of of('requirement')) {
      const act = doing(d)
      if (act !== 'add' && act !== 'change') continue
      const r = d.item.entry as NonNullable<StarterList['requirements']>[number]
      const gridId = ownGet(gridIds, d.item.listKey!)!
      const types = r.note_types.filter(t => typeKeys.has(t))
      if (types.length === 0) { warnings.push(`"${r.label}" counts kinds of ${word('activity', { many: true }, gridId)} you don't have, so it wasn't added.`); continue }
      if (act === 'add') {
        const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM contact_requirements WHERE grid_id = ?').get(gridId) as { p: number }).p
        ids.set(d, Number(db.prepare('INSERT INTO contact_requirements (grid_id, label, note_types, per_month, period, position) VALUES (?, ?, ?, ?, ?, ?)')
          .run(gridId, r.label, JSON.stringify(types), r.per_month, r.period ?? 'month', pos).lastInsertRowid))
        added++
      } else if (d.id !== null) {
        db.prepare('UPDATE contact_requirements SET note_types = ?, per_month = ?, period = ? WHERE id = ?').run(JSON.stringify(types), r.per_month, r.period ?? 'month', d.id)
        changed++
      }
    }

    // Who the file was made for and its license terms stay with the workspace
    if (s.madeFor) {
      const now = (db.prepare("SELECT value FROM settings WHERE key = 'template_made_for'").get() as { value: string } | undefined)?.value
      if (now !== s.madeFor) { db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('template_made_for', ?)").run(s.madeFor); workspaceChanged = true }
    }
    if (s.terms) {
      const now = (db.prepare("SELECT value FROM settings WHERE key = 'template_terms'").get() as { value: string } | undefined)?.value
      if (now !== s.terms) { db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('template_terms', ?)").run(s.terms); workspaceChanged = true }
    }

    // Remember where everything is now and what the file said, for the next update
    rememberSource(db, s, a.variant, true)
    for (const d of a.decisions) {
      if (d.action === 'removed' || d.action === 'unmatched') continue
      const act = doing(d)
      const id = ids.get(d) ?? d.id
      if (id === null || (d.item.kind === 'list' && act === 'add')) continue // a new list's items were remembered with it
      if (d.item.listKey && a.newLists.some(l => l.key === d.item.listKey)) continue
      const gridId = d.item.listKey ? ownGet(gridIds, d.item.listKey) : undefined
      const nextFp = fingerprint(fileShape(db, d.item, gridId, gridIds))
      if (act === 'add' || act === 'change') rememberItem(db, s.id, d.item, id, fingerprint(dbShape(db, d.item.kind, id)), nextFp)
      else if (d.action === 'kept' || d.action === 'copy' || d.action === 'cannot') rememberItem(db, s.id, d.item, id, d.prov ? undefined : null, nextFp)
      // Unchanged here and in the file: what it looks like now is the template's
      else rememberItem(db, s.id, d.item, id, d.prov && d.curFp !== d.nextFp ? undefined : d.curFp, nextFp)
    }
    return { added, changed, copies, workspaceChanged, activityTypesChanged }
  }
}

/** Refuse a file that can't update this setup, with a reason people can act on */
export function assertUpdatable(s: Starter): void {
  if (s.version === undefined) throw new StarterError(`This template file doesn't say which version it is, so it can't update your setup. Add its ${word('list', { many: true })} instead.`)
  const db = getDb()
  const src = sourceOf(db, s.id)
  if (src?.version != null && s.version <= src.version) throw new StarterError(`Your setup is already at version ${src.version} of this template.`)
}
