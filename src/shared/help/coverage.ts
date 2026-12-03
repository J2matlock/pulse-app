/**
 * Build-it-yourself coverage: everything a template file can use, and the
 * help topic that says how to make it by hand. `templateFeatures` lists what
 * one file uses, read generically (every key it holds), so a key added to the
 * format later shows up as a feature with no topic until one is written.
 *
 * Things only a file can bring map to topics marked `fileOnly`, which say so
 * plainly instead of pretending they can be built by hand.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
/** A JSON string inside the file (column config, rule settings), or the value itself */
function json(v: unknown): unknown {
  if (typeof v !== 'string') return v
  try { return JSON.parse(v) as unknown } catch { return undefined }
}

/** The kind of each `{{…}}` placeholder in a letter */
export function placeholderKinds(content: string): string[] {
  const kinds = new Set<string>()
  for (const m of content.matchAll(/\{\{\s*(table\s*:[^{}\n]{1,1500}?|[^{}\n]{1,200}?)\s*\}\}/gi)) {
    const key = m[1]!.trim()
    const prefix = key.includes(':') ? key.split(':')[0]! : ''
    if (prefix === 'table') {
      // A column one link away ("show Date, System.Address") and a balance carried forward
      if (/\|\s*show\s+[^|]*[A-Za-z0-9]\.[A-Za-z]/i.test(key)) kinds.add('table.far')
      if (/\|\s*carried forward\b/i.test(key)) kinds.add('table.carried')
    }
    if (prefix === 'field' || prefix === 'deadline' || prefix === 'linked' || prefix === 'used' || prefix === 'left' || prefix === 'table') kinds.add(prefix)
    else if (key.startsWith('my_') || key.startsWith('case_manager_')) kinds.add('me')
    else if (key.startsWith('today')) kinds.add('today')
    else if (key === 'name' || key === 'client_name') kinds.add('name')
    else if (key.startsWith('appointment.')) kinds.add('appointment')
    else kinds.add('column')
  }
  return [...kinds]
}

/** Every feature one template file uses, as stable keys ("column:date", "rule.config.steps", …) */
export function templateFeatures(data: unknown): string[] {
  const out = new Set<string>()
  if (!isObj(data)) return []
  for (const key of Object.keys(data)) if (key !== 'lists') out.add(`file.${key}`)

  // A layout file (the older one-list format) is itself the list
  const lists = [...arr(data.lists), ...arr(data.variants).flatMap(v => (isObj(v) ? arr(v.lists) : [])), ...(Array.isArray(data.columns) ? [data] : [])]
  for (const l of lists) {
    if (!isObj(l)) continue
    if (l !== data) for (const key of Object.keys(l)) out.add(`list.${key}`)
    if (typeof l.kind === 'string') out.add(`list.kind:${l.kind}`)
    for (const c of arr(l.columns)) {
      if (!isObj(c)) continue
      out.add(`column:${String(c.column_type)}`)
      for (const key of ['is_required', 'is_name_column', 'is_identifier', 'default_value', 'description', 'width'] as const) {
        if (c[key] !== undefined && c[key] !== null && c[key] !== 0 && c[key] !== '') out.add(`column.${key}`)
      }
      const config = json(c.config)
      if (isObj(config)) {
        for (const key of Object.keys(config)) out.add(`column.config.${key}`)
        const summary = config.summary
        if (isObj(summary)) {
          if (typeof summary.show === 'string') out.add(`column.summary.show:${summary.show}`)
          if (summary.where) out.add('column.summary.where')
          if (summary.and) out.add('column.summary.and')
          if (summary.within) out.add('column.summary.within')
          if (isObj(summary.within) && summary.within.period === 'between') out.add('column.summary.within:between')
          if (summary.notes) out.add('column.summary.notes')
          if (summary.andWithin) out.add('column.summary.andWithin')
          if (summary.archived) out.add('column.summary.archived')
        }
        const formula = config.formula
        if (isObj(formula)) {
          if (formula.blank_zero === true) out.add('column.formula.blank_zero')
          const text = typeof formula.text === 'string' ? formula.text : typeof formula.expr === 'string' ? formula.expr : ''
          if (/\btoday\b/i.test(text)) out.add('column.formula.today')
        }
      }
    }
    for (const r of [...arr(l.alertRules), ...arr(l.alert_rules)]) {
      if (!isObj(r)) continue
      out.add(`rule:${typeof r.kind === 'string' ? r.kind : 'interval'}`)
      for (const key of ['interval_days', 'interval_months', 'end_of_month', 'business_days', 'description'] as const) {
        if (r[key] !== undefined && r[key] !== null && r[key] !== 0) out.add(`rule.${key}`)
      }
      out.add('rule.thresholds')
      const cfg = json(r.rule_config)
      if (isObj(cfg)) for (const key of Object.keys(cfg)) if (key !== 'kind') out.add(`rule.config.${key}`)
      const cond = json(r.rule_condition)
      if (isObj(cond)) {
        out.add('rule.condition')
        if (typeof cond.op === 'string') out.add(`rule.condition.op:${cond.op}`)
        if (typeof cond.whenFalse === 'string') out.add(`rule.condition.whenFalse:${cond.whenFalse}`)
        if (isObj(cond.and)) {
          out.add('rule.condition.and')
          if (typeof cond.and.op === 'string') out.add(`rule.condition.op:${cond.and.op}`)
        }
      }
    }
    for (const ch of arr(l.checklists)) {
      if (!isObj(ch)) continue
      out.add('checklist')
      if (ch.is_recurring) out.add('checklist.recurring')
    }
    for (const req of arr(l.requirements)) if (isObj(req)) out.add(`requirement.period:${typeof req.period === 'string' ? req.period : 'month'}`)
    for (const link of arr(l.links)) {
      if (!isObj(link)) continue
      out.add(`link.cardinality:${typeof link.cardinality === 'string' ? link.cardinality : 'many_to_one'}`)
      if (link.showOnOther === false) out.add('link.showOnOther')
    }
    const stage = l.stage
    if (isObj(stage)) {
      out.add('stage')
      if (stage.hideDoneAfterDays) out.add('stage.hideDoneAfterDays')
      for (const o of arr(stage.options)) {
        if (!isObj(o)) continue
        if (o.done) out.add('stage.done')
        if (o.color) out.add('stage.color')
        if (isObj(o.onEnter)) for (const key of Object.keys(o.onEnter)) out.add(`stage.onEnter.${key}`)
      }
      // Moves by themselves (6b-3): each kind, and "only from"
      for (const m of arr(stage.autoMoves)) {
        if (!isObj(m)) continue
        out.add(`stage.autoMoves:${typeof m.when === 'string' ? m.when : 'unknown'}`)
        if (Array.isArray(m.from) && m.from.length) out.add('stage.autoMoves.from')
      }
    }
    for (const f of arr(l.forms)) {
      if (!isObj(f)) continue
      out.add('form')
      // Every key a form holds, so one added to the format later shows up with no topic
      for (const key of Object.keys(f)) if (f[key] !== undefined && f[key] !== null) out.add(`form.${key}`)
      // A move: one, or a list; to this record (no link) or the linked one; when to do it; only when an answer says so
      const moves = Array.isArray(f.move) ? f.move : isObj(f.move) ? [f.move] : []
      if (moves.length > 1) out.add('form.move.several')
      for (const m of moves) {
        if (!isObj(m)) continue
        out.add(m.link === undefined ? 'form.move:self' : 'form.move:linked')
        for (const key of Object.keys(m)) if (key !== 'link' && key !== 'stage') out.add(`form.move.${key}`)
        if (typeof m.on === 'string') out.add(`form.on:${m.on}`)
      }
      // An emptying: one, or a list; on a linked record or this one; when to do it; only when an answer says so
      const clears = Array.isArray(f.clear) ? f.clear : isObj(f.clear) ? [f.clear] : []
      if (clears.length > 1) out.add('form.clear.several')
      for (const c of clears) {
        if (!isObj(c)) continue
        out.add(c.link === undefined ? 'form.clear:self' : 'form.clear:linked')
        for (const key of Object.keys(c)) if (key !== 'link' && key !== 'columns') out.add(`form.clear.${key}`)
        if (typeof c.on === 'string') out.add(`form.on:${c.on}`)
      }
      for (const field of arr(f.fields)) {
        if (!isObj(field)) continue
        out.add(`form.field:${String(field.kind)}`)
        for (const key of Object.keys(field)) if (key !== 'kind' && key !== 'column' && key !== 'title' && key !== 'text' && field[key] !== undefined) out.add(`form.field.${key}`)
        // One place the answer also goes, or several; on a linked record or this one; only when an answer says so
        const alsos = Array.isArray(field.also) ? field.also : isObj(field.also) ? [field.also] : []
        if (alsos.length > 1) out.add('form.also.several')
        for (const a of alsos) {
          if (!isObj(a)) continue
          out.add(`form.also:${String(a.how)}`)
          out.add(a.link === undefined ? 'form.also.self' : 'form.also.linked')
          if (a.when !== undefined) out.add('form.also.when')
        }
      }
    }
  }
  for (const d of arr(data.documentTemplates)) {
    if (!isObj(d)) continue
    out.add('letter')
    for (const kind of placeholderKinds(typeof d.content === 'string' ? d.content : '')) out.add(`letter.placeholder:${kind}`)
  }
  for (const r of arr(data.reports)) {
    if (!isObj(r)) continue
    out.add('report')
    for (const key of Object.keys(r)) if (key !== 'config' && r[key] !== undefined && r[key] !== false) out.add(`report.${key}`)
    const cfg = r.config
    if (!isObj(cfg)) continue
    if (typeof cfg.source === 'string') out.add(`report.source:${cfg.source}`)
    for (const key of Object.keys(cfg)) if (key !== 'source') out.add(`report.config.${key}`)
    if (isObj(cfg.dateRange) && typeof cfg.dateRange.preset === 'string') out.add(`report.dateRange:${cfg.dateRange.preset}`)
    for (const g of arr(cfg.groupBy)) if (isObj(g) && typeof g.bucket === 'string') out.add(`report.bucket:${g.bucket}`)
    for (const g of arr(cfg.groupBy)) if (isObj(g) && Array.isArray(g.ranges)) out.add('report.groupBy.ranges')
    const fields = [...arr(cfg.columns), ...arr(cfg.filters).map(x => (isObj(x) ? x.field : null)), ...arr(cfg.groupBy).map(x => (isObj(x) ? x.field : null))]
    if (fields.some(x => typeof x === 'string' && x.startsWith('lnk:'))) out.add('report.linkedColumn')
  }
  const sample = data.sampleData
  const variantSamples = arr(data.variants).map(v => (isObj(v) ? v.sampleData : null))
  for (const s of [sample, ...variantSamples]) if (isObj(s)) for (const key of Object.keys(s)) out.add(`sample.${key}`)
  return [...out].sort()
}

/** Each feature → the topics that say how to make it by hand (or, for file-only ones, that say so) */
export const FEATURE_TOPICS: Record<string, string[]> = {
  // The file itself: what it's called and who it's for, and choosing its parts when it's opened
  'file.pulse_template': ['start-template-file'], 'file.type': ['start-template-file'], 'file.id': ['start-template-file'],
  'file.name': ['start-template-file'], 'file.description': ['start-template-file'], 'file.icon': ['start-template-file', 'tpl-file-only'],
  'file.group': ['start-template-file', 'tpl-file-only'], 'file.keywords': ['start-template-file', 'tpl-file-only'], 'file.created': ['start-template-file'],
  'file.variants': ['start-template-file', 'tpl-file-only'], 'file.variantQuestion': ['start-template-file', 'tpl-file-only'],
  'file.columns': ['col-add'], 'file.alert_rules': ['dl-make-rule'], 'file.checklists': ['cl-template'],
  'file.madeFor': ['tpl-made-for', 'tpl-file-only'], 'file.terms': ['tpl-made-for', 'tpl-file-only'], 'file.version': ['tpl-update', 'tpl-made-for', 'tpl-file-only'], 'file.changes': ['tpl-update', 'tpl-file-only'],
  'file.vocab': ['set-words'], 'file.suggestedFeatures': ['set-features'], 'file.activityTypes': ['note-kinds'],
  'file.measures': ['note-measures'], 'file.noteFormats': ['note-formats'], 'file.documentTemplates': ['letter-template'],
  'file.dashboardCards': ['dash-customize'], 'file.reports': ['report-new'], 'file.helpTips': ['tpl-tips', 'tpl-help-note'],
  'file.yearStartsIn': ['set-year-start'],
  'file.sampleData': ['tpl-sample-data'],
  // A list and its words
  'list.key': ['list-new'], 'list.name': ['list-new', 'list-settings'], 'list.description': ['list-settings'],
  'list.kind': ['list-new'], 'list.kind:person': ['list-new'], 'list.kind:thing': ['list-new'], 'list.kind:job': ['list-new'],
  'list.vocab': ['list-settings'], 'list.displayFormat': ['list-name-format'], 'list.columns': ['col-add'],
  'list.alertRules': ['dl-make-rule'], 'list.checklists': ['cl-template'], 'list.requirements': ['req-setup'],
  'list.links': ['link-setup'], 'list.stage': ['stage-setup'], 'list.forms': ['form-make'],
  'list.bookkeeperExports': ['export-bookkeeper', 'export-bookkeeper-again'],
  // Columns, each kind and setting
  'column:text': ['col-text'], 'column:notes': ['col-text'], 'column:number': ['col-number'], 'column:currency': ['col-number'],
  'column:date': ['col-date'], 'column:checkbox': ['col-checkbox'], 'column:dropdown': ['col-dropdown'], 'column:status': ['col-status'],
  'column:tag': ['col-tag'], 'column:phone': ['col-contact-types'], 'column:email': ['col-contact-types'], 'column:url': ['col-contact-types'],
  'column:address': ['col-contact-types'], 'column:age_from_dob': ['col-age'], 'column:calculated_days': ['col-days-until'],
  'column:auto_number': ['col-auto-number'], 'column:deadline': ['col-deadline-type'], 'column:link': ['col-link', 'col-move'],
  'column:file_count': ['col-file-count'], 'column:summary': ['col-summary'], 'column:formula': ['col-calculated'],
  'column.is_required': ['col-required'], 'column.is_name_column': ['col-name-column'], 'column.width': ['list-column-width'],
  'column.is_identifier': ['col-default-description'], 'column.default_value': ['col-default'],
  'column.description': ['col-description'],
  'column.config.alert_rule_name': ['dl-add-rule'], 'column.config.done_checklist_name': ['col-done-checklist'],
  'column.config.log_changes': ['col-history'], 'column.config.required': ['col-required'], 'column.config.note_updates': ['col-update-from-notes'],
  'column.config.options': ['col-dropdown'], 'column.config.prefix': ['col-auto-number'], 'column.config.pad': ['col-auto-number'],
  'column.config.formula': ['col-calculated'], 'column.config.summary': ['col-summary'],
  'column.config.date_only': ['col-settings'], 'column.config.calendar': ['cal-columns'], 'column.config.source_column_id': ['col-age', 'col-days-until'],
  'column.summary.show:count': ['col-summary'], 'column.summary.show:total': ['col-summary'],
  'column.summary.show:earliest': ['col-summary'], 'column.summary.show:latest': ['col-summary'],
  'column.summary.where': ['col-summary'], 'column.summary.within': ['col-summary'],
  'column.summary.and': ['col-summary-and'], 'column.summary.within:between': ['col-summary-between'],
  'column.summary.andWithin': ['col-summary-and-within'],
  'column.summary.archived': ['col-summary'],
  'column.summary.show:last_value': ['col-summary-last-value'], 'column.summary.notes': ['col-summary-own-notes'],
  'column.formula.blank_zero': ['col-calc-blank-zero'], 'column.formula.today': ['col-calc-today'],
  // Deadline rules: each kind and setting
  'rule:interval': ['dl-kind-after'], 'rule:relative': ['dl-kind-from'], 'rule:calendar': ['dl-kind-fixed'],
  'rule:meter': ['dl-kind-usage'], 'rule:quota': ['dl-kind-limited'], 'rule:sequence': ['dl-kind-steps'],
  'rule:missing': ['dl-kind-missing'], 'rule.config.allowDays': ['dl-kind-missing'], 'rule.config.fromColumnId': ['dl-kind-missing'],
  'rule.config.fewerThan': ['dl-missing-count'],
  'rule.config.timeEveryColumnId': ['dl-usage-per-record'], 'rule.config.timeUnit': ['dl-usage-per-record'],
  'rule.config.offsetColumnId': ['dl-offset-column'],
  'rule.config.missingWhenEmpty': ['dl-missing-when-empty'], 'rule.config.missingAllowDays': ['dl-missing-when-empty'], 'rule.config.missingFromColumnId': ['dl-missing-when-empty'],
  'rule.config.missingWhen': ['dl-missing-when-empty'],
  'rule.condition.and': ['dl-only-when-two'], 'rule.condition.op:has_date': ['dl-only-when-number'],
  'rule.condition.op:gt': ['dl-only-when-number'], 'rule.condition.op:gte': ['dl-only-when-number'], 'rule.condition.op:lt': ['dl-only-when-number'],
  'rule.condition.op:lte': ['dl-only-when-number'], 'rule.condition.op:eq': ['dl-only-when-number'],
  'rule.interval_days': ['dl-kind-after'], 'rule.interval_months': ['dl-kind-after'], 'rule.end_of_month': ['dl-end-of-month'],
  'rule.business_days': ['dl-days-off'], 'rule.description': ['dl-make-rule'], 'rule.thresholds': ['dl-colors'],
  'rule.condition': ['dl-only-when'], 'rule.condition.op:is': ['dl-only-when'], 'rule.condition.op:is_not': ['dl-only-when'],
  'rule.condition.op:not_empty': ['dl-only-when'], 'rule.condition.op:empty': ['dl-only-when'],
  'rule.condition.whenFalse:hide': ['dl-only-when'], 'rule.condition.whenFalse:pause': ['dl-only-when'],
  'rule.config.anchorColumnId': ['dl-kind-from', 'dl-kind-steps'], 'rule.config.offset': ['dl-kind-from'],
  'rule.config.months': ['dl-kind-fixed'], 'rule.config.day': ['dl-kind-fixed'], 'rule.config.fromColumnMonth': ['dl-kind-fixed'],
  'rule.config.lead': ['dl-kind-fixed', 'dl-colors'],
  'rule.config.readingColumnId': ['dl-kind-usage'], 'rule.config.lastServiceReadingColumnId': ['dl-kind-usage'],
  'rule.config.every': ['dl-kind-usage'], 'rule.config.unit': ['dl-kind-usage', 'dl-how-often-column'],
  'rule.config.typicalPerDay': ['dl-kind-usage'], 'rule.config.timeFallback': ['dl-kind-usage'],
  'rule.config.activityTypes': ['dl-kind-limited'], 'rule.config.countColumnId': ['dl-kind-limited'],
  'rule.config.limitColumnId': ['dl-kind-limited'], 'rule.config.limit': ['dl-kind-limited'],
  'rule.config.startColumnId': ['dl-kind-limited'], 'rule.config.endColumnId': ['dl-kind-limited'],
  'rule.config.warnRemaining': ['dl-kind-limited'], 'rule.config.warnDaysBeforeEnd': ['dl-kind-limited'],
  'rule.config.steps': ['dl-kind-steps'], 'rule.config.repeatLast': ['dl-kind-steps'],
  'rule.config.everyColumnId': ['dl-how-often-column', 'dl-usage-per-record'],
  // Checklists, requirements, links, stages
  'checklist': ['cl-template', 'cl-add'], 'checklist.recurring': ['cl-recurring'],
  'requirement.period:week': ['req-setup'], 'requirement.period:month': ['req-setup'],
  'requirement.period:quarter': ['req-setup'], 'requirement.period:year': ['req-setup'],
  'link.cardinality:many_to_one': ['link-setup'], 'link.cardinality:one_to_one': ['link-setup'],
  'link.cardinality:one_to_many': ['link-setup'], 'link.cardinality:many_to_many': ['link-setup'], 'link.showOnOther': ['link-setup'],
  'stage': ['stage-setup', 'stage-board'], 'stage.done': ['stage-setup'], 'stage.color': ['stage-setup'],
  'stage.hideDoneAfterDays': ['stage-setup'], 'stage.onEnter.checklist': ['stage-on-enter'],
  'stage.onEnter.stampColumn': ['stage-on-enter'], 'stage.onEnter.activityType': ['stage-on-enter'], 'stage.onEnter.restamp': ['stage-on-enter'],
  // Forms, each kind of question
  'form': ['form-make', 'form-fill'], 'form.intro': ['form-make'], 'form.log_activity_type': ['form-note'],
  'form.field:column': ['form-make'], 'form.field:section': ['form-make'], 'form.field:note': ['form-note'],
  'form.field.required': ['form-make'], 'form.field.width': ['form-make'], 'form.field.help': ['form-make'], 'form.field.label': ['form-make'],
  'form.name': ['form-make'], 'form.fields': ['form-make'],
  'form.also:copy': ['form-also'], 'form.also:later': ['form-also'], 'form.also:subtract': ['form-also'], 'form.also:add': ['form-also'],
  'form.field.also': ['form-also'], 'form.also.linked': ['form-also'], 'form.also.self': ['form-also-self'],
  'form.also.several': ['form-also-several'], 'form.also.when': ['form-only-when'],
  'form.field.start': ['form-start'], 'form.field.fixed': ['form-fix-limit'], 'form.field.offer': ['form-fix-limit'],
  'form.move': ['form-move', 'form-move-self'], 'form.move:linked': ['form-move'], 'form.move:self': ['form-move-self'],
  'form.move.several': ['form-move-self', 'form-move'], 'form.move.onlyFrom': ['form-move'], 'form.move.when': ['form-only-when'],
  'form.move.on': ['form-when-to-do-it'], 'form.move.dateFrom': ['form-move'], 'form.clear': ['form-clear', 'form-clear-self'], 'form.clear.on': ['form-when-to-do-it'],
  'form.clear:linked': ['form-clear'], 'form.clear:self': ['form-clear-self'], 'form.clear.when': ['form-only-when', 'form-clear-self'], 'form.clear.several': ['form-clear-self', 'form-clear'],
  'form.on:add': ['form-when-to-do-it'], 'form.on:first': ['form-when-to-do-it'], 'form.on:every': ['form-when-to-do-it'],
  // Letters and each kind of placeholder
  'letter': ['letter-template', 'letter-make', 'letter-batch'], 'letter.placeholder:name': ['letter-placeholders'],
  'letter.placeholder:field': ['letter-placeholders'], 'letter.placeholder:deadline': ['letter-placeholders'],
  'letter.placeholder:linked': ['letter-linked'], 'letter.placeholder:me': ['letter-my-details'],
  'letter.placeholder:today': ['letter-placeholders'], 'letter.placeholder:appointment': ['letter-placeholders'],
  'letter.placeholder:column': ['letter-placeholders'],
  'letter.placeholder:used': ['letter-used-left'], 'letter.placeholder:left': ['letter-used-left'],
  'letter.placeholder:table': ['letter-table', 'letter-table-balance', 'letter-table-dates'],
  'letter.placeholder:table.far': ['letter-table-far'], 'letter.placeholder:table.carried': ['letter-table-carried'],
  // Reports and each option
  'report': ['report-new'], 'report.pinned': ['report-pin'], 'report.linkedColumn': ['report-list'],
  'report.name': ['report-new'], 'report.list': ['report-new'], 'report.description': ['report-new'],
  'report.config.about': ['report-new'], 'report.config.includeArchived': ['report-new'],
  'report.source:records': ['report-new'], 'report.source:activities': ['report-new'], 'report.source:appointments': ['report-new'],
  'report.source:deadlines': ['report-new'], 'report.config.filters': ['report-filter'], 'report.config.match': ['report-filter'],
  'report.config.groupBy': ['report-group'], 'report.config.values': ['report-values'], 'report.config.columns': ['report-list'],
  'report.config.anyOf': ['report-any-of'], 'report.dateRange:due_n_days': ['report-overdue-next'], 'report.groupBy.ranges': ['report-ranges'],
  'report.config.dateRange': ['report-dates'], 'report.config.sort': ['report-list'], 'report.config.lists': ['report-multi-list'],
  'report.dateRange:this_month': ['report-dates'], 'report.dateRange:last_month': ['report-dates'], 'report.dateRange:this_quarter': ['report-dates'],
  'report.dateRange:this_year': ['report-dates'], 'report.dateRange:last_year': ['report-dates'], 'report.dateRange:next_7_days': ['report-dates'],
  'report.dateRange:next_30_days': ['report-dates'], 'report.dateRange:next_90_days': ['report-dates'],
  'report.bucket:day': ['report-group'], 'report.bucket:week': ['report-group'], 'report.bucket:month': ['report-group'],
  'report.bucket:quarter': ['report-group', 'set-year-start'], 'report.bucket:year': ['report-group', 'set-year-start'],
  'report.dateRange:next_n_days': ['report-dates'], 'report.dateRange:last_n_days': ['report-dates'], 'report.dateRange:year_to_date': ['report-dates'], 'report.dateRange:between': ['report-dates'],
  // Sample data only a file brings
  'sample.records': ['tpl-sample-data'], 'sample.activities': ['tpl-sample-data'], 'sample.links': ['tpl-sample-data'],
  'sample.history': ['tpl-sample-data', 'tpl-file-only'], 'sample.stepsDone': ['tpl-sample-data'], 'sample.appointments': ['tpl-sample-data'],
  // A record moves along its board by itself (6b-3)
  'stage.autoMoves:overdue': ['stage-auto-overdue'], 'stage.autoMoves:step': ['stage-auto-overdue'],
  'stage.autoMoves:number': ['stage-auto-figure'], 'stage.autoMoves.from': ['stage-auto-overdue', 'stage-auto-figure'],
  // The next due date among linked deadlines
  'column.summary.show:next_due': ['col-summary-next-due'],
}

/** Features nobody can make by hand in the app yet; each maps to a topic that says so */
export const FILE_ONLY_FEATURES = [
  'file.madeFor', 'file.terms', 'file.version', 'file.changes', 'file.variants', 'file.variantQuestion', 'file.keywords', 'file.icon', 'file.group',
  'column.is_identifier',
  'sample.records', 'sample.activities', 'sample.links', 'sample.history', 'sample.stepsDone', 'sample.appointments',
] as const

/** Features a file uses that no topic covers */
export function uncoveredFeatures(features: readonly string[]): string[] {
  return features.filter(f => !FEATURE_TOPICS[f]?.length)
}

/**
 * What to do about a feature no topic covers, said where the test fails, so
 * whoever adds a template-file field sees the fix without reading this file.
 */
export function explainUncovered(feature: string): string {
  return `"${feature}": a template file uses this and no help topic says how to make it by hand. `
    + `Add "${feature}": ['<topic id>'] to FEATURE_TOPICS in src/shared/help/coverage.ts, pointing at a topic in src/shared/help/topics/ `
    + `that explains it (write one if none does). If only a file can bring it, also add it to FILE_ONLY_FEATURES and point it at a topic marked fileOnly. `
    + 'See docs/help-topics.md.'
}

