/**
 * What the open workspace is set up with, in plain words, for the help box's
 * "This setup" (src/shared/help/setup.ts turns it into topics). Read only.
 * Trashed and archived lists are left out; so are columns in the Trash.
 */
import { getDb } from './database'
import { liveGrid, liveRow } from '../shared/liveRecords'
import { ruleSummary, conditionWords } from '../shared/ruleSummary'
import { engineRuleFrom, type SequenceConfig } from '../shared/deadlineEngine'
import { stageColumnOf, stageConfigOf } from '../shared/stages'
import { describeAutoMove } from '../shared/autoMoves'
import { alsoList, alsoPhrase, choicesPhrase, clearPhrase, movePhrase, onPhrase, startPhrase, whenPhrase, type FormWhen } from '../shared/forms'
import { formulaText } from '../shared/formula'
import { formulaColumns, formulaConfigOf, isWorkedOutType, summaryConfigOf } from '../shared/workedOut'
import { parseVocab, resolveVocab } from '../shared/vocab'
import { FEATURES } from '../shared/features'
import {
  describeThresholds, scanLetterPlaceholders, summarizeReportConfig,
  type SetupList, type SetupSummary, type SetupWorkedOut,
} from '../shared/help/setup'
import { listForms, otherGridOf } from './forms'
import { listReports, otherReportLists, reportFields } from './report-builder'
import { getLetterTemplates } from './templates'
import { letterTemplateFits } from './letter-fit'
import { listActivityTypes } from './activity-types'
import { featureOn, workspaceVocab } from './vocab'
import { listPresets } from './bookkeeper-export'
import { workedOutInfo } from './worked-out-setup'
import { DESTINATIONS } from '../shared/bookkeeper'

interface GridRow { id: number; name: string; description: string | null; record_kind: string | null; vocab: string | null }
interface ColRow { id: number; grid_id: number; name: string; column_type: string; config: string | null }

function configOf(c: ColRow): Record<string, unknown> {
  try {
    const v = JSON.parse(c.config || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function setupSummary(): SetupSummary {
  const db = getDb()
  const grids = db.prepare(`SELECT id, name, description, record_kind, vocab FROM grids g WHERE ${liveGrid('g')} ORDER BY position, id`).all() as GridRow[]
  if (grids.length === 0) return { lists: [], reports: [], checklists: [], letters: [] }
  const columns = db.prepare('SELECT id, grid_id, name, column_type, config, description FROM columns ORDER BY grid_id, position').all() as Array<ColRow & { description: string | null }>
  const colById = new Map(columns.map(c => [c.id, c]))
  const gridById = new Map(grids.map(gr => [gr.id, gr]))
  const linkTypeById = new Map((db.prepare('SELECT id, from_grid_id, to_grid_id FROM link_types').all() as Array<{ id: number; from_grid_id: number; to_grid_id: number }>).map(lt => [lt.id, lt]))
  const pinnedReportIds = (() => {
    try {
      const raw = (db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string } | undefined)?.value
      const parsed = raw ? JSON.parse(raw) as unknown : []
      return new Set(Array.isArray(parsed) ? parsed.filter((x): x is number => Number.isInteger(x)) : [])
    } catch { return new Set<number>() }
  })()
  const workspace = workspaceVocab()
  const wordsOf = (gridId: number) => resolveVocab(workspace, parseVocab(gridById.get(gridId)?.vocab ?? null)).record
  const checklistNames = new Map((db.prepare('SELECT id, name, description FROM checklist_templates').all() as Array<{ id: number; name: string; description: string | null }>).map(c => [c.id, c]))
  const noteKinds = new Map(listActivityTypes(true).map(t => [t.key, t.label]))
  // Nothing moves by itself while Stages is off, and nothing adds a checklist while Checklists are (auto-moves.ts, stage-enter)
  const stagesOn = featureOn('stages')
  const checklistsOn = featureOn('checklists')
  const stagesOffWords = stagesOn ? '' : ` Nothing moves by itself while ${FEATURES.find(f => f.key === 'stages')!.label} is switched off.`
  const addedWhen = new Map<number, string[]>()
  const addWhen = (id: unknown, why: string) => {
    if (!checklistsOn || typeof id !== 'number' || !checklistNames.has(id)) return
    addedWhen.set(id, [...(addedWhen.get(id) ?? []), why])
  }

  const lists: SetupList[] = grids.map(gr => {
    const cols = columns.filter(c => c.grid_id === gr.id)
    const w = wordsOf(gr.id)
    const stageCol = stageColumnOf(cols)
    const stageCfg = stageCol ? stageConfigOf(stageCol) : null
    const stages = (stageCfg?.options ?? []).map(o => {
      const onEnter: string[] = []
      const e = o.onEnter
      if (e?.checklistTemplateId && checklistNames.has(e.checklistTemplateId)) {
        onEnter.push(checklistsOn
          ? `adds the checklist ${checklistNames.get(e.checklistTemplateId)!.name}`
          : `would add the checklist ${checklistNames.get(e.checklistTemplateId)!.name} (Checklists are switched off)`)
        addWhen(e.checklistTemplateId, `when a ${w.one} on ${gr.name} moves to ${o.value}`)
      }
      if (e?.stampColumnId && colById.has(e.stampColumnId)) onEnter.push(`fills in today's date in ${colById.get(e.stampColumnId)!.name}${e.restamp ? ', replacing one already there' : ''}`)
      if (e?.activityTypeKey) onEnter.push(`logs ${noteKinds.get(e.activityTypeKey) ?? 'a note'}`)
      return { value: o.value, done: !!o.done, onEnter }
    })
    const hasWorkedOut = cols.some(c => c.column_type === 'formula' || c.column_type === 'summary')
    const woInfo = hasWorkedOut ? workedOutInfo(gr.id) : {}
    const fc = hasWorkedOut ? formulaColumns(cols) : []
    const workedOut: SetupWorkedOut[] = []
    for (const c of cols) {
      if (c.column_type !== 'formula' && c.column_type !== 'summary') continue
      const info = woInfo[c.id]
      if (c.column_type === 'formula') {
        const fcfg = formulaConfigOf(c)
        const expr = fcfg ? formulaText(fcfg.expr, fc) : undefined
        workedOut.push({
          column: c.name, kind: 'formula',
          how: info?.how ?? "A calculation whose settings can't be read.",
          ...(expr ? { expr } : {}),
          problem: info?.problem ?? null,
        })
      } else {
        const scfg = summaryConfigOf(c)
        const lt = scfg && !scfg.notes && scfg.link_type_id ? linkTypeById.get(scfg.link_type_id) : undefined
        const otherGridId = lt && scfg?.direction ? (scfg.direction === 'forward' ? lt.to_grid_id : lt.from_grid_id) : undefined
        const sourceList = otherGridId !== undefined ? gridById.get(otherGridId)?.name : undefined
        workedOut.push({
          column: c.name, kind: 'summary',
          how: info?.how ?? "A summary whose settings can't be read.",
          ...(sourceList ? { sourceList } : {}),
          problem: info?.problem ?? null,
        })
      }
    }
    const rules: SetupList['rules'] = []
    for (const c of cols) {
      const cfg = configOf(c)
      addWhen(cfg.done_checklist_id, `when ${c.name} on ${gr.name} is marked done`)
      if (typeof cfg.alert_rule_id !== 'number') continue
      const rule = db.prepare('SELECT * FROM alert_rules WHERE id = ?').get(cfg.alert_rule_id) as ({ name: string; thresholds: string } & Parameters<typeof ruleSummary>[0]) | undefined
      if (!rule) continue
      const engine = engineRuleFrom(rule)
      const nameOf = (id: number) => colById.get(id)?.name
      const timing = describeThresholds(rule.thresholds)
      const watchedMoves = (stageCfg?.autoMoves ?? []).filter(m => m.columnId === c.id)
      const autoMove = watchedMoves.length
        ? watchedMoves.map(m => describeAutoMove(m, {
          column: c.name,
          ...(m.when === 'step' && engine.kind === 'sequence' ? { step: (engine.config as SequenceConfig | null)?.steps?.[m.step]?.label } : {}),
          record: w.one,
        })).join(' ') + stagesOffWords
        : undefined
      rules.push({
        column: c.name, rule: rule.name, summary: ruleSummary(rule, nameOf), kind: engine.kind,
        ...(isWorkedOutType(c.column_type) ? { workedOut: true } : {}),
        ...(engine.kind === 'missing' ? { missing: true } : {}),
        ...(engine.condition ? { when: conditionWords(engine.condition, nameOf) } : {}),
        ...(timing ? { timing } : {}),
        ...(autoMove ? { autoMove } : {}),
      })
    }
    const forms = listForms(gr.id).map(f => {
      const also: string[] = []
      const fields: string[] = []
      const prefills: string[] = []
      let hasLinkField = false
      const questionName = (id: number) => colById.get(id)?.name ?? 'an answer'
      const whenText = (when: FormWhen | undefined) => when && colById.has(when.columnId)
        ? whenPhrase(when, questionName(when.columnId), colById.get(when.columnId)!.column_type) : undefined
      for (const field of f.fields) {
        if (field.kind === 'note') {
          if (field.label.trim()) fields.push(field.label.trim())
          continue
        }
        if (field.kind !== 'column') continue
        const col = colById.get(field.columnId)
        const label = field.label?.trim() || col?.name
        if (label) fields.push(label)
        if (col?.column_type === 'link') hasLinkField = true
        for (const a of alsoList(field)) {
          const target = colById.get(a.columnId)
          if (target) also.push(alsoPhrase(a.how, target.name, wordsOf(target.grid_id).one, { self: a.linkColumnId === undefined, when: whenText(a.when) }))
        }
        const source = field.start ? colById.get(field.start.columnId) : undefined
        if (source) {
          const srcWord = wordsOf(source.grid_id).one
          also.push(`${questionName(field.columnId)}: ${startPhrase(source.name, srcWord)}`)
          prefills.push(`${label || questionName(field.columnId)} starts from ${source.name} on the linked ${srcWord}`)
        }
        const choices = choicesPhrase(field)
        if (choices) also.push(`${questionName(field.columnId)}: ${choices}`)
      }
      if (hasLinkField) prefills.push('Starting from a linked record pre-fills its link')
      // The other list's word for one of its records, through a link column of this list
      const linkedWord = (linkColumnId: number) => {
        const link = colById.get(linkColumnId)
        const other = link ? otherGridOf(link) : null
        return other !== null ? wordsOf(other).one : w.one
      }
      for (const m of f.moves ?? []) {
        const self = m.linkColumnId === undefined
        also.push(`${movePhrase(m, self ? w.one : linkedWord(m.linkColumnId!), { self, when: whenText(m.when) })}, ${onPhrase(m.on, w.one)}`)
      }
      for (const c of f.clears ?? []) {
        const self = c.linkColumnId === undefined
        const names = c.columnIds.map(id => colById.get(id)?.name).filter((n): n is string => !!n)
        if (names.length) also.push(`${clearPhrase(names, self ? w.one : linkedWord(c.linkColumnId!), { self, when: whenText(c.when) })}, ${onPhrase(c.on, w.one)}`)
      }
      return {
        name: f.name, also,
        ...(fields.length ? { fields } : {}),
        ...(prefills.length ? { prefills } : {}),
      }
    })
    const kind = gr.record_kind === 'person' || gr.record_kind === 'thing' || gr.record_kind === 'job' ? gr.record_kind : null
    return {
      name: gr.name, kind, one: w.one, many: w.many, description: gr.description,
      columns: cols.map(c => c.name),
      // "What this column is for", for the columns that say
      ...(cols.some(c => c.description?.trim()) ? { columnsAbout: cols.flatMap(c => c.description?.trim() ? [{ column: c.name, about: c.description.trim() }] : []) } : {}),
      ...(workedOut.length ? { workedOut } : {}),
      stage: stageCol && stageCfg ? {
        column: stageCol.name, stages,
        // Moves by themselves, in the words the board's settings use
        ...(stageCfg.autoMoves?.length ? { moves: [...stageCfg.autoMoves.map(m => describeAutoMove(m, { column: colById.get(m.columnId)?.name ?? 'a column that was removed', record: w.one })), ...(stagesOffWords ? [stagesOffWords.trim()] : [])] } : {}),
      } : null,
      rules, forms,
      // Saved "Export for your bookkeeper…" choices, with where each one goes
      exports: listPresets(gr.id, db).map(p => ({ name: p.name, destination: DESTINATIONS[p.destination].label })),
      // What a guide needs first (shared/help/needs.ts): a date column, a link, a record
      dates: cols.filter(c => c.column_type === 'date').map(c => c.name),
      links: cols.filter(c => c.column_type === 'link').map(c => c.name),
      records: (db.prepare(`SELECT COUNT(*) AS n FROM rows r WHERE r.grid_id = ? AND ${liveRow('r')}`).get(gr.id) as { n: number }).n,
      choices: cols.filter(c => c.column_type === 'dropdown' || c.column_type === 'status').map(c => c.name),
      // A template's sample records don't count as the person having added one
      ownRecords: (db.prepare(`SELECT COUNT(*) AS n FROM rows r WHERE r.grid_id = ? AND ${liveRow('r')} AND r.id NOT IN (SELECT row_id FROM sample_rows)`).get(gr.id) as { n: number }).n,
    }
  })

  const reports = listReports().filter(r => gridById.has(r.grid_id)).map(r => {
    const fields = reportFields(r.grid_id, r.config.source, otherReportLists(r.grid_id, r.config))
    const fieldLabel = (id: string) => fields.find(f => f.id === id)?.label ?? id
    const summary = summarizeReportConfig(r.config, fieldLabel)
    const cfgExtra = r.config as Record<string, unknown>
    const about = cfgExtra.about
    const pinned = pinnedReportIds.has(r.id) || Boolean(cfgExtra.dashboard || cfgExtra.showOnDashboard)
    return {
      name: r.name,
      list: gridById.get(r.grid_id)?.name ?? null,
      about: typeof about === 'string' && about.trim() ? about : null,
      ...summary,
      pinned,
    }
  })
  const checklists = [...checklistNames.values()].map(c => ({ name: c.name, description: c.description, addedWhen: addedWhen.get(c.id) ?? [] }))
  // Which list each letter is written for: one pass over the first list says "here" or names the list it fits
  const first = grids[0]!
  const letters = getLetterTemplates().length === 0 ? [] : letterTemplateFits(first.id, null).map(f => {
    const scanned = scanLetterPlaceholders(f.template.content)
    return {
      name: f.template.name,
      forList: f.fit === 'here' ? first.name : f.fit === 'other' ? f.list_name : null,
      ...(scanned.placeholders.length ? { placeholders: scanned.placeholders } : {}),
      ...(scanned.tables.length ? { tables: scanned.tables } : {}),
    }
  })
  return { lists, reports, checklists, letters }
}
