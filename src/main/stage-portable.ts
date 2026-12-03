/**
 * Stages in starters and shared files (W06 §8). A stage's on-enter actions
 * point at a checklist and a date column by id, which means nothing in
 * another database; in files they point by name and are resolved on apply.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { saveStageConfig, StageError } from './stages'
import type { PortableStage, StageConfig } from '../shared/stages'
import type { AutoMove, PortableAutoMove } from '../shared/autoMoves'
import { engineRuleFrom, type SequenceConfig } from '../shared/deadlineEngine'

/** The steps of the rule on a column, by label, when it is a series of steps */
function stepLabels(db: Database, columnId: number): string[] {
  const c = db.prepare('SELECT config FROM columns WHERE id = ?').get(columnId) as { config: string | null } | undefined
  let ruleId = NaN
  try { ruleId = Number((JSON.parse(c?.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id) } catch { ruleId = NaN }
  const r = Number.isInteger(ruleId) ? db.prepare('SELECT id, kind, rule_config FROM alert_rules WHERE id = ?').get(ruleId) as Parameters<typeof engineRuleFrom>[0] | undefined : undefined
  const parsed = r ? engineRuleFrom(r) : null
  return parsed?.kind === 'sequence' ? ((parsed.config as SequenceConfig | null)?.steps ?? []).map(s => s.label) : []
}

/** A list's automatic moves for a file, by names; a move whose column or step can't be named is left out */
function portableAutoMoves(moves: AutoMove[] | undefined, db: Database, gridId: number): PortableAutoMove[] {
  const name = db.prepare('SELECT name FROM columns WHERE id = ? AND grid_id = ?')
  const out: PortableAutoMove[] = []
  for (const m of moves ?? []) {
    const column = (name.get(m.columnId, gridId) as { name: string } | undefined)?.name
    if (!column) continue
    const from = m.from?.length ? { from: m.from } : {}
    if (m.when === 'overdue') out.push({ when: 'overdue', column, to: m.to, ...from })
    else if (m.when === 'step') {
      const step = stepLabels(db, m.columnId)[m.step]
      if (step) out.push({ when: 'step', column, step, to: m.to, ...from })
    } else out.push({ when: 'number', column, op: m.op, number: m.number, to: m.to, from: m.from })
  }
  return out
}

/** A file's automatic moves on this list, by ids; warnings for the ones that can't be set up */
function resolveAutoMoves(db: Database, gridId: number, listName: string, moves: PortableAutoMove[], stages: string[]): { moves: AutoMove[]; warnings: string[] } {
  // A stage named in another case is the same stage
  const byLow = new Map(stages.map(v => [v.trim().toLowerCase(), v]))
  const st = (v: string) => byLow.get(v.trim().toLowerCase()) ?? v
  moves = moves.map(m => ({ ...m, to: st(m.to), ...(m.from ? { from: m.from.map(st) } : {}) }) as PortableAutoMove)
  const col = db.prepare("SELECT id FROM columns WHERE grid_id = ? AND column_type != 'link' AND LOWER(TRIM(name)) = LOWER(TRIM(?))")
  const out: AutoMove[] = []
  const warnings: string[] = []
  for (const m of moves) {
    const c = col.get(gridId, m.column) as { id: number } | undefined
    if (!c) { warnings.push(`The column "${m.column}" a move to "${m.to}" watches isn't in ${listName}, so that move isn't set up.`); continue }
    const from = m.from?.length ? { from: m.from } : {}
    if (m.when === 'overdue') out.push({ when: 'overdue', columnId: c.id, to: m.to, ...from })
    else if (m.when === 'step') {
      const i = stepLabels(db, c.id).findIndex(l => l.trim().toLowerCase() === m.step.trim().toLowerCase())
      if (i < 0) { warnings.push(`The rule on "${m.column}" in ${listName} has no step "${m.step}", so the move to "${m.to}" isn't set up.`); continue }
      out.push({ when: 'step', columnId: c.id, step: i, to: m.to, ...from })
    } else out.push({ when: 'number', columnId: c.id, op: m.op, number: m.number, to: m.to, from: m.from })
  }
  return { moves: out, warnings }
}

/** A stage's settings for a file, by name */
export function portableStage(cfg: StageConfig, db: Database, gridId: number): PortableStage {
  const checklist = db.prepare('SELECT name FROM checklist_templates WHERE id = ?')
  const column = db.prepare('SELECT name FROM columns WHERE id = ? AND grid_id = ?')
  return {
    options: cfg.options.map(o => {
      const e = o.onEnter
      const names = e ? Object.fromEntries(Object.entries({
        checklist: e.checklistTemplateId !== undefined ? (checklist.get(e.checklistTemplateId) as { name: string } | undefined)?.name : undefined,
        stampColumn: e.stampColumnId !== undefined ? (column.get(e.stampColumnId, gridId) as { name: string } | undefined)?.name : undefined,
        activityType: e.activityTypeKey,
      }).filter(([, v]) => v !== undefined)) : undefined
      // "Replace a date already there" goes with the date it stamps
      const onEnter = names && names.stampColumn && e?.restamp ? { ...names, restamp: true } : names
      return { value: o.value, ...(o.color ? { color: o.color } : {}), ...(o.done ? { done: true } : {}), ...(onEnter && Object.keys(onEnter).length ? { onEnter } : {}) }
    }),
    ...(cfg.hideDoneAfterDays !== undefined ? { hideDoneAfterDays: cfg.hideDoneAfterDays } : {}),
    ...(() => { const a = portableAutoMoves(cfg.autoMoves, db, gridId); return a.length ? { autoMoves: a } : {} })(),
  }
}

/**
 * Make a column of this list the stage from a file's settings. Actions whose
 * checklist, column or note type can't be found are left out; returns
 * warnings for those and for a stage that couldn't be set up at all.
 */
export function applyPortableStage(db: Database, gridId: number, listName: string, columnName: string, stage: PortableStage): string[] {
  const warnings: string[] = []
  const col = db.prepare('SELECT id FROM columns WHERE grid_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))').get(gridId, columnName) as { id: number } | undefined
  if (!col) return [`The stage column "${columnName}" isn't in ${listName}, so it has no stage.`]
  const checklist = db.prepare('SELECT id FROM checklist_templates WHERE name = ? ORDER BY is_system, id LIMIT 1')
  const dateCol = db.prepare("SELECT id FROM columns WHERE grid_id = ? AND column_type IN ('date', 'deadline') AND LOWER(TRIM(name)) = LOWER(TRIM(?))")
  const noteType = db.prepare('SELECT 1 FROM activity_types WHERE key = ?')
  const autoMoves = stage.autoMoves?.length ? resolveAutoMoves(db, gridId, listName, stage.autoMoves, stage.options.map(o => o.value)) : null
  if (autoMoves) warnings.push(...autoMoves.warnings)
  const config: StageConfig = {
    options: stage.options.map(o => {
      const e = o.onEnter
      const checklistTemplateId = e?.checklist ? (checklist.get(e.checklist) as { id: number } | undefined)?.id : undefined
      const stampColumnId = e?.stampColumn ? (dateCol.get(gridId, e.stampColumn) as { id: number } | undefined)?.id : undefined
      const activityTypeKey = e?.activityType && noteType.get(e.activityType) ? e.activityType : undefined
      if (e?.checklist && checklistTemplateId === undefined) warnings.push(`The checklist "${e.checklist}" for "${o.value}" in ${listName} wasn't found, so it isn't added on entering.`)
      if (e?.stampColumn && stampColumnId === undefined) warnings.push(`The date "${e.stampColumn}" for "${o.value}" in ${listName} wasn't found, so it isn't filled in on entering.`)
      const restamp = e?.restamp === true && stampColumnId !== undefined ? true : undefined
      const onEnter = Object.fromEntries(Object.entries({ checklistTemplateId, stampColumnId, restamp, activityTypeKey }).filter(([, v]) => v !== undefined))
      const color = o.color && /^(#[0-9a-fA-F]{6}|slate|blue|green|purple|orange|teal|amber|red)$/.test(o.color) ? o.color : undefined
      return { value: o.value, ...(color ? { color: color as StageConfig['options'][number]['color'] } : {}), ...(o.done ? { done: true } : {}), ...(Object.keys(onEnter).length ? { onEnter } : {}) }
    }),
    ...(stage.hideDoneAfterDays !== undefined ? { hideDoneAfterDays: stage.hideDoneAfterDays } : {}),
    ...(autoMoves?.moves.length ? { autoMoves: autoMoves.moves } : {}),
  }
  try {
    saveStageConfig(col.id, config)
  } catch (err) {
    if (!(err instanceof StageError)) throw err
    // Moves that can't be set up (a loop, a stage that isn't one) don't cost the board
    if (config.autoMoves) {
      const { autoMoves: _dropped, ...board } = config
      try {
        saveStageConfig(col.id, board)
        warnings.push(`The moves by themselves in ${listName} weren't set up: ${err.message}`)
        return warnings
      } catch (again) { if (!(again instanceof StageError)) throw again }
    }
    warnings.push(`${listName} has no stage: ${err.message}`)
  }
  return warnings
}
