/**
 * starters.ts — load, preview and apply template files (W01 §4.3). Pulse
 * ships no built-in templates: a setup comes from a .pulse file someone made.
 *
 * A starter adds lists (with their columns, deadline rules, checklists and
 * requirements) and can set the workspace's words and feature switches.
 * It never changes or removes anything already there: name clashes get a
 * " 2" suffix, and rules/checklists are reused only when identical.
 */
import { dropUnportableWorkedOut } from '../shared/workedOutPortable'
import { resolveWorkedOutColumns, sweepWorkedOutCycles } from './worked-out-portable'
import { startingWidth } from '../shared/columnTypes'
import { readFileSync, statSync } from 'fs'
import { createHash } from 'crypto'
import { getDb, invalidateGridStmtCache } from './database'
import { invalidateColumnCache } from './column-cache'
import { logger } from './logger'
import { word, workspaceFeatures, workspaceVocab } from './vocab'
import { localDateString, yearStartMonth, YEAR_START_KEY } from '../shared/dates'
import { VALID_COLUMN_TYPES, type ColumnType } from '../shared/types'
import { FEATURES, isOn, type FeatureKey } from '../shared/features'
import { resolveVocab, term, type VocabKey } from '../shared/vocab'
import { parseCustomFormats, MAX_CUSTOM_FORMATS } from '../shared/noteFormats'
import {
  MAX_HELP_TIPS, MAX_STARTER_BYTES, STARTER_FORMAT, madeForSchema, parseStarter, starterLists, starterSampleData, summarizeStarter, termsSchema,
  type Starter, type StarterList, type SampleDataSpec,
  type StarterSource, type ApplyOptions, type ApplyResult, type StarterPreview,
} from '../shared/starters/schema'
import type { SetupReview } from '../shared/starters/update'
import { getSampleGridId, markSampleRows } from './sample-data'
import { addSampleHistory } from './sample-history'
import { addStarterReports, unchangedReadyMade } from './starter-reports'
import { applyPortablePresets, portablePresets } from './bookkeeper-export'
import { portableReports } from './report-portable'
import { addTemplateTips, listTemplateTips, portableTip } from './template-tips'
import { assignAutoNumbers, bumpAutoNumbersPastValues, freshAutoNumberConfig } from './auto-number'
import { addMissingActivityTypes, listActivityTypes, replaceStartingTypes, userTypeKeys } from './activity-types'
import { addMissingMeasures, listMeasures } from './measures'
import { hasDisplayFormat, refreshDisplayNames } from './display-names'
import { normalizeDisplayFormat } from '../shared/displayFormat'
import { createAppointment } from './appointments'
import { addDays, addMinutes } from '../shared/appointments'
import { fileSaysRequired, withRequired } from '../shared/requiredFields'
import { exportGridAsPulse, linkSourceColumns, validatePulseJson, type PulseFile } from './templates'
import { STANDARD_RULES, ruleForInterval } from './builtin-templates'
import { convertDateColumnsToDeadline, ensureRule, linkColumnRules, refersToColumns, resolveRuleFields } from './rule-columns'
import { addLink, listLinkTypes, setupLink } from './links'
import { applyPortableStage } from './stage-portable'
import { applyPortableForms, portableForms } from './form-portable'
import type { PortableStage } from '../shared/stages'
import { liveGrid } from '../shared/liveRecords'
import { highestIds, recordTemplateItems, SHARED_SETUP_ID, singleTemplateSource, updateOffer } from './template-items'

export type { StarterSource, ApplyOptions, ApplyResult, StarterPreview } from '../shared/starters/schema'

export class StarterError extends Error {}

/** settings key: who the last applied template file was made for (shown in Settings; travels with "Save my setup") */
export const MADE_FOR_KEY = 'template_made_for'
/** settings key: optional license terms carried by the last applied template file */
export const TERMS_KEY = 'template_terms'

/** Who this workspace's template was made for, or null */
export function workspaceMadeFor(): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(MADE_FOR_KEY) as { value: string } | undefined
  // Only ever written from a checked file, but read back through the same check
  const parsed = madeForSchema.safeParse(row?.value)
  return parsed.success ? parsed.data : null
}

/** License terms stored with this workspace's template, or null */
export function workspaceTerms(): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(TERMS_KEY) as { value: string } | undefined
  const parsed = termsSchema.safeParse(row?.value)
  return parsed.success ? parsed.data : null
}


/** A template can change the name and terms on future exports of this whole
 * workspace. A newer file with the same ID need not be the same person's copy. */
export function setupReview(s: Starter, updating: boolean): SetupReview | undefined {
  const currentName = workspaceMadeFor()
  const currentTerms = workspaceTerms()
  const changedTerms = currentTerms && s.terms && currentTerms !== s.terms
  const changedName = currentName && (updating || s.madeFor || s.terms) && currentName !== s.madeFor
  if (!changedTerms && !changedName) return undefined
  const token = createHash('sha256').update(JSON.stringify([
    updating, currentName, currentTerms, starterFingerprint(s),
  ])).digest('hex')
  return { currentName, currentTerms, token }
}

export function checkSetupReview(s: Starter, updating: boolean, reviewed?: string): void {
  if (setupReview(s, updating)?.token !== reviewed) {
    throw new StarterError('Check who this setup is for and its license terms before continuing. Reopen the file if they have changed.')
  }
}

// ── Loading ───────────────────────────────────────────────────────────────────

/** Bind the window's file token to the contents the person actually reviewed.
 * Compare the parsed setup, so harmless changes to formatting don't invalidate it. */
export function starterFingerprint(starter: Starter): string {
  return createHash('sha256').update(JSON.stringify(starter)).digest('hex')
}

export function loadStarter(src: StarterSource): Starter {
  // File paths come only from the main-process open dialog; ipc-starters refuses them from the window
  let size: number
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const file = statSync(src.filePath)
    if (!file.isFile()) throw new Error('Expected a file')
    size = file.size
  } catch { throw new StarterError("We couldn't open that file.") }
  if (size > MAX_STARTER_BYTES) throw new StarterError(`That file is too large to be a Pulse template file (they are at most ${MAX_STARTER_BYTES / 1024 / 1024} MB).`)
  let data: unknown
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  try { data = JSON.parse(readFileSync(src.filePath, 'utf8')) } catch { throw new StarterError("This isn't a Pulse template file. Choose a file whose name ends in .pulse.") }
  // Single-list .pulse files (v1) open as a one-list template with no words or features
  if (data && typeof data === 'object' && (data as { type?: unknown }).type === 'setup') {
    let pulse: PulseFile
    try { pulse = validatePulseJson(JSON.stringify(data)) } catch { throw new StarterError('This template file is damaged or incomplete.') }
    data = pulseToStarter(pulse)
  }
  const res = parseStarter(data)
  if (!res.ok) throw new StarterError(res.error)
  if (src.fingerprint && starterFingerprint(res.starter) !== src.fingerprint) {
    throw new StarterError('That template file changed after you opened it. Open it again to check the new version.')
  }
  return res.starter
}

/** A v1 single-list setup file as a starter */
export function pulseToStarter(pulse: PulseFile): unknown {
  return {
    pulse_template: STARTER_FORMAT, type: 'workspace', id: 'setup-file', icon: 'file-badge',
    name: pulse.name, description: pulse.description || 'A list layout someone shared with you.',
    lists: [{
      key: 'list', name: pulse.name, kind: 'person',
      ...(pulse.description ? { description: pulse.description } : {}),
      columns: pulse.columns.map(c => ({
        name: c.name, column_type: c.column_type, position: c.position,
        ...(c.width ? { width: c.width } : {}),
        ...(c.is_name_column !== undefined ? { is_name_column: c.is_name_column ? 1 : 0 } : {}),
        ...(c.is_identifier !== undefined ? { is_identifier: c.is_identifier ? 1 : 0 } : {}),
        ...(c.is_required ? { is_required: 1 } : {}),
        ...(c.default_value != null ? { default_value: c.default_value } : {}),
        ...(c.description != null ? { description: c.description } : {}),
        ...(c.config ? { config: c.config } : {}),
      })),
      alertRules: pulse.alert_rules.map(r => ({
        name: r.name, thresholds: r.thresholds,
        ...(r.description != null ? { description: r.description } : {}),
        ...(r.interval_days != null ? { interval_days: r.interval_days } : {}),
        ...(r.interval_months != null ? { interval_months: r.interval_months } : {}),
        ...(r.end_of_month != null ? { end_of_month: r.end_of_month ? 1 : 0 } : {}),
        ...(r.kind ? { kind: r.kind } : {}),
        ...(r.rule_config ? { rule_config: r.rule_config } : {}),
        ...(r.rule_condition ? { rule_condition: r.rule_condition } : {}),
        ...(r.business_days ? { business_days: 1 } : {}),
      })),
      checklists: pulse.checklists.map(c => ({
        name: c.name, items: c.items,
        ...(c.description != null ? { description: c.description } : {}),
        ...(c.is_recurring !== undefined ? { is_recurring: c.is_recurring ? 1 : 0 } : {}),
        ...(c.recurrence_days != null ? { recurrence_days: c.recurrence_days } : {}),
      })),
    }],
  }
}

// ── Export ────────────────────────────────────────────────────────────────────

const toKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)

/**
 * The dashboard cards that show, in their order, as a file gives them; none
 * when nobody arranged the dashboard (the other computer keeps its defaults).
 * Stored as that plain list (from a file) or as { order, hidden } (arranged here).
 * The other computer shows the listed cards first; cards not listed keep their
 * defaults there (parseLayout), so a card hidden here but on by default shows.
 */
function portableDashboardCards(db: ReturnType<typeof getDb>): string[] {
  const raw = (db.prepare("SELECT value FROM settings WHERE key = 'dashboard_layout'").get() as { value: string } | undefined)?.value
  let shown: unknown[] = []
  try {
    const v = raw ? JSON.parse(raw) as unknown : null
    if (Array.isArray(v)) shown = v
    else if (v && typeof v === 'object') {
      const { order, hidden } = v as { order?: unknown; hidden?: unknown }
      const off = new Set(Array.isArray(hidden) ? hidden : [])
      shown = Array.isArray(order) ? order.filter(k => !off.has(k)) : []
    }
  } catch { return [] }
  return [...new Set(shown.filter((k): k is string => typeof k === 'string' && /^[a-zA-Z]{1,40}$/.test(k)))].slice(0, 20)
}

/**
 * What a template file has no place for, of the lists being shared and the
 * workspace, in plain words (the file format decides; this only says so).
 */
function setupLeftOut(db: ReturnType<typeof getDb>, gridIds: number[]): string[] {
  const out: string[] = []
  const inLists = `grid_id IN (${gridIds.map(() => '?').join(',')})`
  const count = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n
  const hidden = count(`SELECT COUNT(*) AS n FROM columns WHERE ${inLists} AND is_visible = 0`, ...gridIds)
  if (hidden) out.push(`Hidden columns (${hidden}): they are in the file, and show on the other computer.`)
  if (count(`SELECT COUNT(*) AS n FROM columns WHERE ${inLists} AND conditional_format IS NOT NULL AND TRIM(conditional_format) NOT IN ('', '[]', '{}', 'null')`, ...gridIds)) out.push('Color rules')
  const views = count(`SELECT COUNT(*) AS n FROM saved_views WHERE ${inLists}`, ...gridIds) + count(`SELECT COUNT(*) AS n FROM saved_filters WHERE ${inLists}`, ...gridIds)
    + count(`SELECT COUNT(*) AS n FROM settings WHERE key IN (${gridIds.map(() => '?').join(',')}) AND TRIM(value) NOT IN ('', '[]', '{}', 'null')`, ...gridIds.map(id => `custom_groups_${id}`))
  if (views) out.push('Saved views, filters and groups')
  if (count('SELECT COUNT(*) AS n FROM snippets')) out.push('Snippets')
  if (count('SELECT COUNT(*) AS n FROM provider_categories') + count('SELECT COUNT(*) AS n FROM provider_custom_fields')) out.push(`${word('contact', { cap: true })} categories and custom fields`)
  if (count("SELECT COUNT(*) AS n FROM letter_templates WHERE is_system = 0 AND TRIM(COALESCE(description, '')) != ''")) out.push('Letter descriptions')
  const older = (db.prepare('SELECT name FROM letter_templates WHERE is_system = 1 ORDER BY name').all() as Array<{ name: string }>).map(l => `"${l.name}"`)
  if (older.length) out.push(`Letters that came with an older version of Pulse: ${older.join(', ')}`)
  return out
}

/**
 * The whole workspace as a starter, to share with coworkers (W01 §4.4):
 * every list's columns, rules, checklists, requirements, forms and saved
 * reports, plus words, feature switches, custom note formats and the user's
 * own letter templates.
 * Never any records, notes, files or personal settings.
 * `leftOut` gets, in plain words, the setup a template file has no place for
 * (or that couldn't travel), so the person isn't surprised on the other computer.
 */
export function exportWorkspaceStarter(leftOut: string[] = []): Starter {
  const db = getDb()
  const sampleGridId = getSampleGridId()
  const grids = (db.prepare(`SELECT id, name, description, record_kind, vocab, display_format FROM grids WHERE ${liveGrid('')} ORDER BY position, id`).all() as
    Array<{ id: number; name: string; description: string | null; record_kind: string | null; vocab: string | null; display_format: string | null }>)
    .filter(g => g.id !== sampleGridId)
  if (grids.length === 0) throw new StarterError(`There's nothing to share yet: add ${word('list', { article: true })} first.`)
  if (grids.length > 50) throw new StarterError(`Sharing works for up to 50 ${word('list', { many: true })}.`)

  const usedKeys = new Set<string>()
  const referenced = new Set<string>()
  const keyOf = new Map<number, string>()
  grids.forEach((g, i) => {
    let key = toKey(g.name)
    if (!/^[a-z0-9]/.test(key) || usedKeys.has(key)) key = `list-${i + 1}`
    usedKeys.add(key)
    keyOf.set(g.id, key)
  })
  // Links between the shared lists, by key (W04 §8); a backward column on the other list means showOnOther
  const linkColumnsByType = new Map<number, Set<string>>()
  for (const c of db.prepare("SELECT config FROM columns WHERE column_type = 'link'").all() as Array<{ config: string | null }>) {
    try {
      const cfg = JSON.parse(c.config || '{}') as { link_type_id?: number; direction?: string }
      if (typeof cfg.link_type_id === 'number') linkColumnsByType.set(cfg.link_type_id, new Set([...(linkColumnsByType.get(cfg.link_type_id) ?? []), cfg.direction ?? 'forward']))
    } catch { /* unreadable settings: not shared */ }
  }
  const linksOf = (gridId: number) => listLinkTypes(gridId)
    .filter(lt => lt.from_grid_id === gridId && keyOf.has(lt.to_grid_id))
    .map(lt => ({
      to: keyOf.get(lt.to_grid_id)!, label_forward: lt.label_forward, label_backward: lt.label_backward, cardinality: lt.cardinality,
      ...(linkColumnsByType.get(lt.id)?.has('backward') ? {} : { showOnOther: false }),
    }))
  const listsAsMade = grids.map(g => {
    const key = keyOf.get(g.id)!
    const pulse = exportGridAsPulse(g.id)
    let stage: (PortableStage & { column: string }) | undefined
    const columns = pulse.columns.map(c => {
      try {
        const cfg = JSON.parse(c.config || '{}') as Record<string, unknown>
        // The stage travels on the list, by names
        if (cfg.stage_portable && typeof cfg.stage_portable === 'object') stage = { column: c.name, ...cfg.stage_portable as PortableStage }
        delete cfg.stage_portable
        if (typeof cfg.done_checklist_name === 'string') referenced.add(cfg.done_checklist_name)
        // Ids mean nothing in another database; names are what link things
        delete cfg.alert_rule_id
        delete cfg.done_checklist_id
        return { ...c, config: JSON.stringify(cfg) }
      } catch { return c }
    })
    const requirements = (db.prepare('SELECT label, note_types, per_month, period FROM contact_requirements WHERE grid_id = ? ORDER BY position').all(g.id) as
      Array<{ label: string; note_types: string; per_month: number; period: string | null }>)
      .map(r => ({
        label: r.label, note_types: (() => { try { return JSON.parse(r.note_types) as string[] } catch { return ['note'] } })(), per_month: r.per_month,
        ...(r.period && r.period !== 'month' ? { period: r.period } : {}),
      }))
    const kind = g.record_kind === 'thing' || g.record_kind === 'job' ? g.record_kind : 'person'
    const forms = portableForms(db, g.id, leftOut)
    let vocab: unknown
    try { vocab = g.vocab ? JSON.parse(g.vocab) : undefined } catch { vocab = undefined }
    return {
      key, name: g.name, kind,
      ...(g.description ? { description: g.description } : {}),
      ...(vocab ? { vocab } : {}),
      columns: columns.map(c => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null && v !== undefined))),
      ...(pulse.alert_rules.length ? { alertRules: pulse.alert_rules } : {}),
      ...(requirements.length ? { requirements } : {}),
      ...(g.display_format ? { displayFormat: g.display_format } : {}),
      ...(linksOf(g.id).length ? { links: linksOf(g.id) } : {}),
      ...(stage ? { stage } : {}),
      ...(forms.length ? { forms } : {}),
      // "Export for your bookkeeper…" matches, by column names
      ...(portablePresets(db, g.id).length ? { bookkeeperExports: portablePresets(db, g.id) } : {}),
    }
  })

  // A summary of a link to a list that isn't shared arrives needing to be set up
  const lists = dropUnportableWorkedOut(listsAsMade)
  // Saved reports by column and list names; one using something the file doesn't carry stays behind
  const reportsLeft: string[] = []
  const reports = portableReports(db, keyOf, new Map(lists.map(l => [l.key, l.columns as Array<{ name: string }>])), reportsLeft, unchangedReadyMade([...keyOf.keys()]))

  // Checklists travel with the list that uses them; the rest ride on the first list
  const checklists = db.prepare('SELECT name, description, items, is_recurring, recurrence_days FROM checklist_templates WHERE is_system = 0 ORDER BY name').all() as
    Array<{ name: string; description: string | null; items: string; is_recurring: number | null; recurrence_days: number | null }>
  for (const cl of checklists) {
    const owner = lists.find(l => l.columns.some(c => typeof c.config === 'string' && c.config.includes(`"done_checklist_name":${JSON.stringify(cl.name)}`))) ?? lists[0]!
    const entry = {
      name: cl.name, items: cl.items, is_recurring: cl.is_recurring ? 1 : 0,
      ...(cl.description ? { description: cl.description } : {}),
      ...(cl.recurrence_days ? { recurrence_days: cl.recurrence_days } : {}),
    }
    const target = owner as typeof owner & { checklists?: unknown[] }
    target.checklists = [...(target.checklists ?? []), entry]
  }

  const vocab = workspaceVocab()
  const features = workspaceFeatures()
  const noteFormats = parseCustomFormats((db.prepare("SELECT value FROM settings WHERE key = 'note_formats'").get() as { value: string } | undefined)?.value)
    .map((f, i) => ({ id: /^[a-z0-9][a-z0-9-]{0,39}$/.test(f.id) ? f.id : `format-${i + 1}`, name: f.name, fields: f.fields }))
  const documents = db.prepare('SELECT name, content FROM letter_templates WHERE is_system = 0 ORDER BY name').all() as Array<{ name: string; content: string }>
  // Note types and numbers in use now; archived ones stay behind
  const activityTypes = listActivityTypes().map(t => ({ key: t.key, label: t.label, ...(t.icon ? { icon: t.icon } : {}), ...(t.color ? { color: t.color } : {}) }))
  const measures = listMeasures().filter(d => !d.archived).map(d => ({ key: d.key, label: d.label, kind: d.kind, decimals: d.decimals, ...(d.unit ? { unit: d.unit } : {}) }))
  // A copy of a setup made for someone still says who it was made for (and its terms)
  const madeFor = workspaceMadeFor()
  const terms = workspaceTerms()
  // The month the year starts in, when it isn't January
  const yearStart = yearStartMonth((db.prepare('SELECT value FROM settings WHERE key = ?').get(YEAR_START_KEY) as { value: string } | undefined)?.value)
  // The help tips that came with the templates it was set up from (one of each title, as many as a file holds)
  // and the help notes written here, whole: steps, ways of asking, sections and all
  const helpTips: NonNullable<Starter['helpTips']> = []
  for (const t of listTemplateTips(db)) {
    if (helpTips.length < MAX_HELP_TIPS && !helpTips.some(h => h.title.trim().toLowerCase() === t.title.trim().toLowerCase())) helpTips.push(portableTip(t))
  }
  // A setup made from one template file keeps that file's id and version, so the next version can still update it (6c)
  const source = singleTemplateSource(db)
  // The dashboard's cards as they show now, when someone arranged it
  const dashboardCards = portableDashboardCards(db)
  leftOut.push(...setupLeftOut(db, grids.map(g => g.id)), ...reportsLeft)

  const data = {
    pulse_template: STARTER_FORMAT, type: 'workspace', id: source?.id ?? SHARED_SETUP_ID, icon: 'users',
    name: 'Shared setup',
    ...(source?.version ? { version: source.version } : {}),
    description: `Lists, columns and deadline rules shared on ${localDateString()}. No ${word('record', { many: true })} or ${word('activity', { many: true })} are included.`,
    ...(madeFor ? { madeFor } : {}),
    ...(terms ? { terms } : {}),
    ...(Object.keys(vocab).length ? { vocab } : {}),
    ...(Object.keys(features).length ? { suggestedFeatures: features } : {}),
    lists,
    ...(activityTypes.length ? { activityTypes } : {}),
    ...(measures.length ? { measures } : {}),
    ...(noteFormats.length ? { noteFormats } : {}),
    ...(documents.length ? { documentTemplates: documents } : {}),
    ...(reports.length ? { reports } : {}),
    ...(helpTips.length ? { helpTips } : {}),
    ...(dashboardCards.length ? { dashboardCards } : {}),
    ...(yearStart !== 1 ? { yearStartsIn: yearStart } : {}),
  }
  const res = parseStarter(data)
  if (!res.ok) {
    logger.error('starters', 'Exported setup failed validation', { error: res.error })
    throw new StarterError(`Your setup couldn't be saved as a template: ${res.error}`)
  }
  return res.starter
}

// ── Preview ───────────────────────────────────────────────────────────────────

export type Db = ReturnType<typeof getDb>

/** "Name", or "Name 2", "Name 3"… — the first not used by an active list */
function freeGridName(db: Db, name: string, taken: Set<string>): string {
  const exists = db.prepare(`SELECT 1 FROM grids WHERE ${liveGrid('')} AND name = ? COLLATE NOCASE`)
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name} ${n}`
    if (!exists.get(candidate) && !taken.has(candidate.toLowerCase())) return candidate
  }
}

/**
 * The month a file's year starts in, against this workspace's: set when
 * applying only while this workspace is still on January and has no lists of
 * its own (the welcome example doesn't count), so nobody's reports change
 * under them. Null when the file doesn't say or agrees.
 */
function yearStartPlan(db: Db, s: Starter): { file: number; here: number; willSet: boolean } | null {
  if (s.yearStartsIn === undefined) return null
  const raw = (db.prepare('SELECT value FROM settings WHERE key = ?').get(YEAR_START_KEY) as { value: string } | undefined)?.value
  const here = yearStartMonth(raw)
  if (here === s.yearStartsIn) return null
  const sample = getSampleGridId()
  const lists = (db.prepare(`SELECT COUNT(*) AS n FROM grids WHERE ${liveGrid('')} AND id != ?`).get(sample ?? -1) as { n: number }).n
  return { file: s.yearStartsIn, here, willSet: here === 1 && lists === 0 }
}

/**
 * First-run setup isn't finished: the same rule as ONBOARDING_CHECK (a stored
 * flag, or else no lists yet means a new install).
 */
function setupUnfinished(db: Db): boolean {
  const flag = (db.prepare("SELECT value FROM app_meta WHERE key = 'onboarding_complete'").get() as { value: string } | undefined)?.value
  if (flag !== undefined) return flag !== '1'
  return !db.prepare(`SELECT 1 FROM grids WHERE ${liveGrid('')} LIMIT 1`).get()
}

/**
 * Features a file's contents can't be seen without, whether or not its switches
 * name them: a board needs Stages, a link needs Linked lists, and so on. A
 * hand-written file often leaves the switches out, and its board then arrived
 * hidden. A switch the file sets to false is its author's choice and stays.
 */
function featuresContentsNeed(s: ReturnType<typeof loadStarter>, lists: ReturnType<typeof starterLists>): FeatureKey[] {
  const need = new Set<FeatureKey>()
  for (const l of lists) {
    if (l.stage) need.add('stages')
    if (l.links?.length) need.add('links')
    if (l.forms?.length) need.add('forms')
    if (l.checklists?.length) need.add('checklists')
    if (l.requirements?.length) need.add('requirements')
    if (l.columns.some(c => c.column_type === 'file_count')) need.add('attachments')
  }
  if (s.documentTemplates?.length) need.add('letters')
  if (s.measures?.length) need.add('measures')
  return [...need].filter(k => s.suggestedFeatures?.[k] !== false)
}

export function previewStarter(src: StarterSource, variant?: string): StarterPreview {
  const s = loadStarter(src)
  const db = getDb()
  const yearStart = yearStartPlan(db, s)
  const lists = starterLists(s, variant)
  const taken = new Set<string>()
  const current = resolveVocab(workspaceVocab())
  const proposed = resolveVocab(s.vocab)
  const features = workspaceFeatures()
  const needed = new Set(featuresContentsNeed(s, lists))
  return {
    summary: summarizeStarter(s),
    review: setupReview(s, false),
    variant: s.variants ? (s.variants.find(v => v.key === variant) ?? s.variants[0]!).key : null,
    lists: lists.map(l => {
      const finalName = freeGridName(db, l.name, taken)
      taken.add(finalName.toLowerCase())
      // A link entry only says where its link column goes; it isn't a column of its own
      const own = l.columns.filter(c => c.column_type !== 'link')
      return { key: l.key, name: l.name, finalName, kind: l.kind, columns: own.length, columnNames: own.map(c => c.name), rules: (l.alertRules ?? []).map(r => r.name) }
    }),
    words: s.vocab
      ? (Object.keys(s.vocab) as VocabKey[])
        .map(k => ({ key: k, current: term(current, k, { many: true }), proposed: term(proposed, k, { many: true }) }))
        .filter(w => w.current !== w.proposed)
      : [],
    features: FEATURES
      .filter(f => f.available && (s.suggestedFeatures?.[f.key] === true || needed.has(f.key)) && !isOn(features, f.key))
      .map(f => ({ key: f.key, label: f.label })),
    hasSampleData: !!starterSampleData(s, variant),
    update: updateOffer(db, s, variant),
    ...(yearStart ? { yearStart } : {}),
  }
}

// ── Apply ─────────────────────────────────────────────────────────────────────

const ownGet = <T>(obj: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(obj, key) ? obj[key] : undefined

const ownSet = <T>(obj: Record<string, T>, key: string, value: T): void => {
  Object.defineProperty(obj, key, { value, enumerable: true, configurable: true, writable: true })
}

const sameJson = (a: string | null, b: string | null): boolean => {
  try { return JSON.stringify(JSON.parse(a ?? 'null')) === JSON.stringify(JSON.parse(b ?? 'null')) } catch { return a === b }
}

export function ensureChecklist(db: Db, c: NonNullable<StarterList['checklists']>[number], renamed: Record<string, string>): { id: number; name: string } {
  const find = db.prepare('SELECT id, items, is_recurring, recurrence_days FROM checklist_templates WHERE name = ?')
  for (let n = 1; ; n++) {
    const name = n === 1 ? c.name : `${c.name} ${n}`
    const row = find.get(name) as { id: number; items: string; is_recurring: number; recurrence_days: number | null } | undefined
    if (!row) {
      const id = Number(db.prepare(`
        INSERT INTO checklist_templates (name, description, items, is_recurring, recurrence_days, is_system, created_at)
        VALUES (?, ?, ?, ?, ?, 0, datetime('now'))
      `).run(name, c.description ?? null, c.items, c.is_recurring ?? 0, c.recurrence_days ?? null).lastInsertRowid)
      if (n > 1) ownSet(renamed, c.name, name)
      return { id, name }
    }
    if (sameJson(row.items, c.items) && (row.is_recurring ?? 0) === (c.is_recurring ?? 0) && (row.recurrence_days ?? null) === (c.recurrence_days ?? null)) {
      if (n > 1) ownSet(renamed, c.name, name)
      return { id: row.id, name }
    }
  }
}

/**
 * Point a column's config at rules/checklists in this database, by name. Ids
 * from another database are dropped. Rules that point at columns (`later`)
 * are linked once the list's columns exist (linkColumnRules).
 */
export function linkConfig(db: Db, config: string | undefined, rules: Map<string, { id: number; name: string }>, checklists: Map<string, { id: number; name: string }>, later: Set<string>): string {
  let cfg: Record<string, unknown>
  try { cfg = JSON.parse(config || '{}') as Record<string, unknown> } catch { return '{}' }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return '{}'
  delete cfg.alert_rule_id
  delete cfg.done_checklist_id
  // A stage comes from the list's `stage`, by names (W06 §8)
  delete cfg.stage
  delete cfg.stage_portable
  if (typeof cfg.alert_rule_name === 'string' && !later.has(cfg.alert_rule_name)) {
    const rule = rules.get(cfg.alert_rule_name)
      ?? (db.prepare('SELECT id, name FROM alert_rules WHERE name = ?').get(cfg.alert_rule_name) as { id: number; name: string } | undefined)
    if (rule) { cfg.alert_rule_id = rule.id; cfg.alert_rule_name = rule.name } else delete cfg.alert_rule_name
  }
  if (typeof cfg.done_checklist_name === 'string') {
    const cl = checklists.get(cfg.done_checklist_name)
      ?? (db.prepare('SELECT id, name FROM checklist_templates WHERE name = ?').get(cfg.done_checklist_name) as { id: number; name: string } | undefined)
    if (cl) { cfg.done_checklist_id = cl.id; cfg.done_checklist_name = cl.name } else delete cfg.done_checklist_name
  }
  return JSON.stringify(cfg)
}

/**
 * Steps 1–6c of applying a file: the chosen lists with their rules,
 * checklists, columns, requirements, stage, links and forms. Links to a list
 * that isn't being added go to `existing` (list key → a list already here),
 * as an update needs; otherwise they're left out with a warning. With
 * `onlyNewColumns` (an update), a date column becomes a Deadline column only
 * if it was added here.
 */
export function addStarterLists(db: Db, chosen: StarterList[], result: ApplyResult, linkTypes: Map<string, number>,
  existing: Record<string, number> = {}, onlyNewColumns = false): void {
  const firstNewColumn = onlyNewColumns ? highestIds(db).columns : 0
  const newColumns = (): number[] | undefined => onlyNewColumns
    ? (db.prepare('SELECT id FROM columns WHERE id > ?').all(firstNewColumn) as Array<{ id: number }>).map(r => r.id)
    : undefined
  const typeKeys = userTypeKeys(true)

  // 1–2. Rules and checklists first, so columns can link to them by name
  const rules = new Map<string, { id: number; name: string }>()
  const checklists = new Map<string, { id: number; name: string }>()
  for (const l of chosen) {
    for (const r of l.alertRules ?? []) {
      if (refersToColumns(r) || rules.has(r.name)) continue
      // Still checked: a file's settings are only used if they're valid
      rules.set(r.name, ensureRule(db, { ...r, ...resolveRuleFields(r, () => undefined).fields }, result.renamed))
    }
    for (const c of l.checklists ?? []) if (!checklists.has(c.name)) checklists.set(c.name, ensureChecklist(db, c, result.renamed))
  }

  // 3–4, 6. Lists, their columns and requirements
  const taken = new Set<string>()
  let position = (db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM grids').get() as { p: number }).p
  const insGrid = db.prepare(`
    INSERT INTO grids (name, description, position, record_kind, vocab, display_format, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  `)
  const insCol = db.prepare(`
    INSERT INTO columns (grid_id, name, column_type, width, position, is_name_column, is_identifier, is_required, default_value, description, config, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `)
  const insReq = db.prepare('INSERT INTO contact_requirements (grid_id, label, note_types, per_month, period, position) VALUES (?, ?, ?, ?, ?, ?)')
  for (const l of chosen) {
    const name = freeGridName(db, l.name, taken)
    taken.add(name.toLowerCase())
    if (name !== l.name) ownSet(result.renamed, l.name, name)
    const gridId = Number(insGrid.run(name, l.description ?? null, ++position, l.kind, l.vocab ? JSON.stringify(l.vocab) : null, normalizeDisplayFormat(l.displayFormat)).lastInsertRowid)
    ownSet(result.gridIds, l.key, gridId)
    const later = new Set((l.alertRules ?? []).filter(refersToColumns).map(r => r.name))
    for (const c of l.columns) {
      // Link columns come from the list's `links`, which know the lists by key
      if (c.column_type === 'link') continue
      let type = c.column_type
      let config = linkConfig(db, c.config, rules, checklists, later)
      if (!VALID_COLUMN_TYPES.has(type as ColumnType)) {
        // A type this version doesn't know: keep the data as text, remember what it was
        config = JSON.stringify({ ...JSON.parse(config) as object, original_type: type, degraded_from: type })
        result.warnings.push(`"${c.name}" in ${name} is a kind of column this version doesn't have, so it's plain text.`)
        type = 'text'
      }
      if (type === 'auto_number') config = freshAutoNumberConfig(config)
      // "Must be filled in" lives in the settings; is_required is kept as a copy
      const required = fileSaysRequired({ ...c, column_type: type })
      config = withRequired(config, type, required)
      insCol.run(gridId, c.name, type, startingWidth(type, config, c.width, { name: c.name, isName: c.is_name_column === 1 }), c.position, c.is_name_column ?? 0, c.is_identifier ?? 0, required ? 1 : 0,
        c.default_value ?? null, c.description ?? null, config)
    }
    if (later.size) result.warnings.push(...linkColumnRules(db, gridId, name, l.alertRules ?? [], result.renamed, newColumns()))
    linkSourceColumns(db, gridId)
    if (l.stage) result.warnings.push(...applyPortableStage(db, gridId, name, l.stage.column, l.stage))
    // Requirements count note types by key; ones this workspace doesn't have are dropped
    ;(l.requirements ?? []).forEach((r, i) => {
      const types = r.note_types.filter(t => typeKeys.has(t))
      if (types.length === 0) { result.warnings.push(`"${r.label}" in ${name} counts kinds of ${word('activity', { many: true }, gridId)} you don't have, so it wasn't added.`); return }
      insReq.run(gridId, r.label, JSON.stringify(types), r.per_month, r.period ?? 'month', i)
    })
  }

  // 6b. Links between the chosen lists (W04 §8)
  for (const l of chosen) {
    for (const link of l.links ?? []) {
      const from = ownGet(result.gridIds, l.key), to = ownGet(result.gridIds, link.to) ?? ownGet(existing, link.to)
      if (!from || !to) {
        result.warnings.push(`The link "${link.label_forward}" wasn't added because its other ${word('list')} wasn't chosen.`)
        continue
      }
      const { type } = setupLink({ from_grid_id: from, to_grid_id: to, label_forward: link.label_forward, label_backward: link.label_backward, cardinality: link.cardinality },
        { showOnOther: link.showOnOther !== false, logChanges: true })
      linkTypes.set(`${l.key}:${link.label_forward.toLowerCase()}`, type.id)
    }
  }
  // A `link` entry in a list's columns says where that link column goes (and how wide); one that
  // matches no link column of the list is ignored. A list is new here, so its link columns are all this starter's.
  const placeLink = db.prepare('UPDATE columns SET position = ?, width = COALESCE(?, width) WHERE id = ?')
  for (const l of chosen) {
    const hints = l.columns.filter(c => c.column_type === 'link')
    if (!hints.length) continue
    const made = new Map((db.prepare("SELECT id, name FROM columns WHERE grid_id = ? AND column_type = 'link'").all(ownGet(result.gridIds, l.key)) as Array<{ id: number; name: string }>)
      .map(c => [c.name.toLowerCase(), c.id]))
    for (const h of hints) {
      const id = made.get(h.name.toLowerCase())
      if (id !== undefined) placeLink.run(h.position, h.width ?? null, id)
    }
  }

  // 6b2. Summaries and calculations, by names, once the links exist (worked-out-portable.ts)
  const workedOutTargets: Array<{ gridId: number; listName: string }> = []
  for (const l of chosen) {
    const gridId = ownGet(result.gridIds, l.key)!
    const listName = (db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string }).name
    result.warnings.push(...resolveWorkedOutColumns(db, gridId, listName))
    workedOutTargets.push({ gridId, listName })
  }
  result.warnings.push(...sweepWorkedOutCycles(db, workedOutTargets))

  // 6c. Forms, once the link columns exist: a form can ask for a link, and pass an answer on through one
  for (const l of chosen) {
    if (!l.forms?.length) continue
    const gridId = ownGet(result.gridIds, l.key)!
    const listName = (db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string }).name
    result.warnings.push(...applyPortableForms(db, gridId, listName, l.forms))
  }
  if (onlyNewColumns) convertDateColumnsToDeadline(db, undefined, newColumns())

  // 6d. "Export for your bookkeeper…" already matched, by column names, once every column is there
  for (const l of chosen) {
    if (l.bookkeeperExports?.length) result.warnings.push(...applyPortablePresets(db, ownGet(result.gridIds, l.key)!, l.bookkeeperExports))
  }
}

export function applyStarter(src: StarterSource, opts: ApplyOptions): ApplyResult {
  const s = loadStarter(src)
  const chosen = starterLists(s, opts.variant).filter(l => opts.lists.includes(l.key))
  if (chosen.length === 0) throw new StarterError(`Pick at least one ${word('list')} to add.`)
  checkSetupReview(s, false, opts.reviewed)
  const db = getDb()
  const result: ApplyResult = {
    gridIds: Object.create(null) as Record<string, number>,
    renamed: Object.create(null) as Record<string, string>,
    warnings: [],
    workspaceChanged: false,
  }

  const linkTypes = new Map<string, number>()
  db.transaction(() => {
    // What was here before, so only what this file adds is remembered as the template's (6c)
    const before = highestIds(db)
    // Its year's first month, before its lists make this workspace no longer new
    const year = yearStartPlan(db, s)
    // Before its lists exist: whether this is first-run setup or a workspace someone already uses
    const firstRun = setupUnfinished(db)
    // 0. Note types and numbers first, so requirements can use them; the user's own are never changed
    if (s.activityTypes?.length && addMissingActivityTypes(s.activityTypes) > 0) result.activityTypesChanged = true
    // A full set of the template's own replaces the starting Phone/Meeting/Email/Visit in a fresh workspace
    if (s.activityTypes?.length && replaceStartingTypes(s.activityTypes.map(t => t.key)) > 0) result.activityTypesChanged = true
    if (s.measures?.length) {
      const m = addMissingMeasures(s.measures)
      if (m.added > 0) result.workspaceChanged = true
      if (m.skipped.length) result.warnings.push(`Some numbers weren't added because you already have the most allowed: ${m.skipped.join(', ')}.`)
    }

    addStarterLists(db, chosen, result, linkTypes)

    // 7. Words and feature switches, only if chosen
    const saveSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
    // Only the words the file names change, as the preview lists them; the rest stay as they are
    if (opts.applyWords && s.vocab) {
      saveSetting.run('workspace_vocab', JSON.stringify({ ...workspaceVocab(), ...s.vocab }))
      result.workspaceChanged = true
    }
    // What the lists just added can't be seen without, and isn't on yet
    const current = workspaceFeatures()
    const needed = Object.fromEntries(featuresContentsNeed(s, chosen).filter(k => !isOn(current, k)).map(k => [k, true]))
    if (opts.applyFeatures && (s.suggestedFeatures || Object.keys(needed).length)) {
      // A workspace in use only gains what the preview offered to turn on: a coworker's file
      // must not hide someone's Tasks because the sender had them off. First-run setup takes
      // the file's switches as they are.
      const switches = firstRun
        ? { ...needed, ...s.suggestedFeatures }
        : { ...needed, ...Object.fromEntries(FEATURES.filter(f => f.available && s.suggestedFeatures?.[f.key] === true).map(f => [f.key, true])) }
      saveSetting.run('workspace_features', JSON.stringify({ ...workspaceFeatures(), ...switches }))
      result.workspaceChanged = true
    }
    // Who the file was made for and its license terms stay with the workspace
    if (s.madeFor && s.madeFor !== workspaceMadeFor()) {
      saveSetting.run(MADE_FOR_KEY, s.madeFor)
      result.workspaceChanged = true
    }
    if (s.terms && s.terms !== workspaceTerms()) {
      saveSetting.run(TERMS_KEY, s.terms)
      result.workspaceChanged = true
    }
    if (year?.willSet) {
      saveSetting.run(YEAR_START_KEY, String(year.file))
      result.yearStart = year.file
    }
    // A suggested dashboard goes with the suggested features, on a dashboard nobody has arranged yet
    // (cards a template's features bring show up at the end of an arranged one by themselves)
    if (opts.applyFeatures && s.dashboardCards?.length && !db.prepare("SELECT 1 FROM settings WHERE key = 'dashboard_layout'").get()) {
      saveSetting.run('dashboard_layout', JSON.stringify(s.dashboardCards))
    }

    // Ready-made reports for the lists just added, after the words so they're named in them
    result.warnings.push(...addStarterReports(s, result.gridIds, chosen.map(l => l.key), opts.applyFeatures))

    // Note formats and document templates are added next to the user's own
    if (s.noteFormats?.length) {
      const existing = parseCustomFormats((db.prepare("SELECT value FROM settings WHERE key = 'note_formats'").get() as { value: string } | undefined)?.value)
      const names = new Set(existing.map(f => f.name.toLowerCase()))
      const added = s.noteFormats.filter(f => !names.has(f.name.toLowerCase()))
      const merged = [...existing, ...added].slice(0, MAX_CUSTOM_FORMATS)
      if (merged.length < existing.length + added.length) result.warnings.push(`Some ${word('activity')} formats were not added: you already have the most allowed.`)
      saveSetting.run('note_formats', JSON.stringify(merged))
    }
    // A letter of the same name stays yours: the file's is added as "Name 2" unless it's the same letter
    const lettersRenamed: Record<string, string> = Object.create(null) as Record<string, string>
    const letterNamed = db.prepare('SELECT content FROM letter_templates WHERE name = ?')
    for (const d of s.documentTemplates ?? []) {
      for (let n = 1; ; n++) {
        const name = n === 1 ? d.name : `${d.name} ${n}`
        const here = letterNamed.get(name) as { content: string } | undefined
        if (here && here.content !== d.content) continue
        // Every letter's name here, so a rule renamed from the same name can't send its lookup astray
        ownSet(lettersRenamed, d.name, name)
        if (here) break
        db.prepare("INSERT INTO letter_templates (name, description, content, is_system, created_at) VALUES (?, NULL, ?, 0, datetime('now'))").run(name, d.content)
        if (n > 1) result.warnings.push(`You already have a letter called "${d.name}", so this file's was added as "${name}".`)
        break
      }
    }

    // Help tips, for the help box to search, next to any of the template's already here
    addTemplateTips(db, s)

    // Which of these came from the file, and what they looked like, so a newer version can update them (6c)
    const layout = s.variants?.find(v => v.key === opts.variant) ?? s.variants?.[0]
    recordTemplateItems(db, s, layout?.key ?? null, chosen.map(l => l.key), result.gridIds, { ...result.renamed, ...lettersRenamed }, before)
  })()
  // A new column can take the id of one deleted for good: value edits read columns afresh
  invalidateColumnCache()

  // 8. Sample data separately, so the setup stays even if this part fails
  const sample = starterSampleData(s, opts.variant)
  if (opts.sampleData && sample) {
    try {
      loadSampleData(sample, result.gridIds, result.warnings, linkTypes, `${s.id}:${opts.variant ?? ''}`)
    } catch (err) {
      logger.error('starters', 'Sample data failed to load', { error: err instanceof Error ? err.message : String(err) })
      result.warnings.push("The lists were added, but the sample data couldn't be loaded.")
    }
  }
  logger.info('starters', 'Starter applied', { id: s.id, lists: Object.keys(result.gridIds).length, sample: opts.sampleData })
  return result
}

// ── Sample data ───────────────────────────────────────────────────────────────


function loadSampleData(sd: SampleDataSpec, gridIds: Record<string, number>, warnings: string[], linkTypes: Map<string, number>, seed: string): void {
  const db = getDb()
  db.transaction(() => {
    const rowIds: number[] = []
    const byRef = new Map<string, number>()
    const rowsByGrid = new Map<number, number[]>()
    const insRow = db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))")
    const insCell = db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    for (const [listKey, records] of Object.entries(sd.records)) {
      const gridId = ownGet(gridIds, listKey)
      if (!gridId) continue // that list wasn't added
      const cols = new Map((db.prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; name: string }>).map(c => [c.name, c.id]))
      // A summary or calculation is worked out; a value for one in the file is left out
      const workedOut = new Set((db.prepare("SELECT id FROM columns WHERE grid_id = ? AND column_type IN ('summary', 'formula')").all(gridId) as Array<{ id: number }>).map(c => c.id))
      let pos = (db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM rows WHERE grid_id = ?').get(gridId) as { p: number }).p
      const listRowIds: number[] = []
      records.forEach((rec, i) => {
        const rowId = Number(insRow.run(gridId, ++pos).lastInsertRowid)
        rowIds.push(rowId)
        listRowIds.push(rowId)
        byRef.set(`${listKey}#${i}`, rowId)
        for (const [colName, value] of Object.entries(rec)) {
          const colId = cols.get(colName)
          if (colId === undefined) { warnings.push(`Sample data names a column "${colName}" that isn't in the list.`); continue }
          if (value === null || workedOut.has(colId)) continue
          const text = typeof value === 'object'
            ? localDateString(new Date(new Date().setDate(new Date().getDate() + value.daysFromToday)))
            : String(value)
          insCell.run(rowId, colId, text)
        }
      })
      // Sample numbers are kept; records without one are numbered after them
      bumpAutoNumbersPastValues(gridId)
      assignAutoNumbers(gridId, listRowIds)
      if (hasDisplayFormat(gridId)) refreshDisplayNames(gridId, listRowIds)
      rowsByGrid.set(gridId, listRowIds)
    }
    const insNote = db.prepare("INSERT INTO case_log (row_id, content, log_type, minutes, miles, created_at, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now', ?), datetime('now', ?))")
    // A sample note of a type this workspace doesn't have becomes its first type
    const noteTypes = userTypeKeys()
    const fallbackType = noteTypes.has('note') ? 'note' : [...noteTypes][0] ?? 'note'
    for (const a of sd.activities ?? []) {
      const rowId = byRef.get(a.record)
      if (!rowId) continue
      const ago = `-${a.daysAgo} days`
      insNote.run(rowId, a.text, noteTypes.has(a.type) ? a.type : fallbackType, a.minutes ?? null, a.miles ?? null, ago, ago)
    }
    for (const sl of sd.links ?? []) {
      const typeId = linkTypes.get(`${sl.from.split('#')[0]}:${sl.link.toLowerCase()}`)
      const from = byRef.get(sl.from), to = byRef.get(sl.to)
      if (!typeId || !from || !to) continue // a list or link that wasn't added
      try { addLink(typeId, from, to, { quiet: true }) } catch { warnings.push(`A sample "${sl.link}" link couldn't be added.`) }
    }
    // Earlier values: one history entry per change, the cell left at the newest
    const findCol = db.prepare('SELECT c.id FROM columns c JOIN rows r ON r.grid_id = c.grid_id WHERE r.id = ? AND c.name = ?')
    const findCell = db.prepare('SELECT id, value FROM cells WHERE row_id = ? AND column_id = ?')
    const setCell = db.prepare('UPDATE cells SET value = ? WHERE id = ?')
    const insHist = db.prepare("INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, datetime('now', ?))")
    for (const h of sd.history ?? []) {
      const rowId = byRef.get(h.record)
      if (!rowId) continue
      const colId = (findCol.get(rowId, h.column) as { id: number } | undefined)?.id
      if (colId === undefined) { warnings.push(`Sample history names a column "${h.column}" that isn't in the list.`); continue }
      const latest = h.values[h.values.length - 1]!.value
      let cell = findCell.get(rowId, colId) as { id: number; value: string | null } | undefined
      if (!cell) cell = { id: Number(insCell.run(rowId, colId, latest).lastInsertRowid), value: latest }
      let prev: string | null = null
      for (const v of h.values) {
        insHist.run(cell.id, rowId, colId, prev, v.value, `-${v.daysAgo} days`)
        prev = v.value
      }
      if (cell.value !== latest) setCell.run(latest, cell.id)
    }
    // Steps done count from the record's own anchor date, like marking them done
    const seqCol = db.prepare(`SELECT c.id, r.rule_config FROM columns c JOIN rows w ON w.grid_id = c.grid_id
      JOIN alert_rules r ON r.id = CAST(json_extract(c.config, '$.alert_rule_id') AS INTEGER) AND r.kind = 'sequence'
      WHERE w.id = ? AND c.name = ?`)
    const insStep = db.prepare('INSERT OR REPLACE INTO deadline_progress (row_id, column_id, step, done_at, anchor_value) VALUES (?, ?, ?, ?, ?)')
    for (const done of sd.stepsDone ?? []) {
      const rowId = byRef.get(done.record)
      if (!rowId) continue
      const col = seqCol.get(rowId, done.column) as { id: number; rule_config: string | null } | undefined
      if (!col) { warnings.push(`Sample steps name "${done.column}", which isn't a step-by-step deadline in the list.`); continue }
      let anchorCol: number | 'self' | undefined
      try { anchorCol = (JSON.parse(col.rule_config || '{}') as { anchorColumnId?: number | 'self' }).anchorColumnId } catch { anchorCol = undefined }
      const anchor = anchorCol === undefined ? null
        : (findCell.get(rowId, anchorCol === 'self' ? col.id : anchorCol) as { value: string | null } | undefined)?.value ?? null
      if (!anchor) continue
      for (let step = 0; step < done.steps; step++) insStep.run(rowId, col.id, step, localDateString(), anchor)
    }
    loadSampleAppointments(sd.appointments ?? [], byRef, warnings)
    // About a year of everyday history, so reports have something to show
    addSampleHistory(seed, rowsByGrid)
    // Tracked once everything is in, so the fingerprints match what the user first sees
    markSampleRows(rowIds)
  })()
}

/** Sample appointments and weekly series; past ones are done unless the sample says otherwise */
function loadSampleAppointments(appts: NonNullable<SampleDataSpec['appointments']>, byRef: Map<string, number>, warnings: string[]): void {
  const db = getDb()
  const today = localDateString()
  const noteTypes = userTypeKeys()
  const setStatus = db.prepare('UPDATE appointments SET status = ? WHERE id = ?')
  const startOf = db.prepare('SELECT start_at FROM appointments WHERE id = ?')
  for (const a of appts) {
    const rowId = byRef.get(a.record)
    if (!rowId) continue
    const day = addDays(today, a.dayOffset)
    const start = a.time ? `${day}T${a.time}` : day
    try {
      const { ids } = createAppointment({
        row_id: rowId, title: a.title, start_at: start, all_day: !a.time,
        end_at: a.time && a.minutes ? addMinutes(start, a.minutes) : null,
        location: a.location ?? null,
        activity_type_key: a.type && noteTypes.has(a.type) ? a.type : null,
      }, a.repeatWeekly ? { freq: 'weekly', interval: 1, count: a.repeatWeekly } : null)
      for (const id of ids) {
        const past = (startOf.get(id) as { start_at: string }).start_at.slice(0, 10) < today
        const status = a.status ?? (past ? 'done' : 'scheduled')
        if (status !== 'scheduled') setStatus.run(status, id)
      }
    } catch {
      warnings.push(`A sample appointment "${a.title}" couldn't be added.`)
    }
  }
}

export { removeSampleData, getSampleRowIds as sampleRowIds } from './sample-data'

// ── Date rules from setup answers ─────────────────────────────────────────────

export type { DateRuleAnswer } from '../shared/ipc-contract'

/**
 * Setup's "Which of these dates repeat?": give each answered date column a
 * deadline rule (reusing an identical one) and link it. Columns must be date
 * columns of this list. Returns how many were linked.
 */
export function applyDateRules(gridId: number, answers: import('../shared/ipc-contract').DateRuleAnswer[]): number {
  const db = getDb()
  const col = db.prepare("SELECT id, name, width, is_name_column, config FROM columns WHERE id = ? AND grid_id = ? AND column_type = 'date'")
  const save = db.prepare('UPDATE columns SET config = ?, width = ? WHERE id = ?')
  const noteTypes = userTypeKeys(true)
  const touchedIds: number[] = []
  const linked = db.transaction(() => {
    let count = 0
    for (const a of answers) {
      const row = col.get(a.columnId, gridId) as { id: number; name: string; width: number | null; is_name_column: number; config: string | null } | undefined
      if (!row) throw new StarterError(`One of those dates isn't in this ${word('list', {}, gridId)}.`)
      const rule = ensureRule(db, a.repeat === 'due' ? STANDARD_RULES.due : ruleForInterval(a.n, a.unit), {})
      let cfg: Record<string, unknown> = {}
      try { cfg = JSON.parse(row.config || '{}') as Record<string, unknown> } catch { cfg = {} }
      // "Last Contact" follows Visit, Phone… notes, so logging one moves it (R4); only people's own note types
      const follows = [...new Set(a.followsNotes ?? [])].filter(t => noteTypes.has(t))
      const nextConfig = JSON.stringify({ ...cfg, alert_rule_id: rule.id, alert_rule_name: rule.name, log_changes: true, ...(follows.length ? { note_updates: follows } : {}) })
      const nextWidth = startingWidth('date', nextConfig, row.width ?? undefined, { name: row.name, isName: row.is_name_column === 1 })
      save.run(nextConfig, nextWidth, row.id)
      touchedIds.push(row.id)
      count++
    }
    return count
  })()
  for (const id of touchedIds) invalidateColumnCache(id)
  if (touchedIds.length > 0) invalidateGridStmtCache()
  return linked
}

