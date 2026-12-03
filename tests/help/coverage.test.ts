/**
 * Build it yourself: everything a template file uses must have a help topic
 * that says how to make it by hand (or, for the few things only a file can
 * bring, says that plainly). Reads the invented fixtures here and, when
 * PULSE_TEMPLATES_DIR names a folder, every .pulse file in it, so the real
 * templates can be checked without being in this repo.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'fs'
import { join } from 'path'
import { FEATURE_TOPICS, FILE_ONLY_FEATURES, explainUncovered, placeholderKinds, templateFeatures, uncoveredFeatures } from '../../src/shared/help/coverage'
import { helpTopic } from '../../src/shared/help/topics'

function pulseFiles(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.pulse')).map(f => join(dir, f)) : []
}

const files = [
  ...pulseFiles(join(__dirname, '../fixtures/templates')),
  ...(process.env.PULSE_TEMPLATES_DIR ? pulseFiles(process.env.PULSE_TEMPLATES_DIR) : []),
]

describe('template features have help topics', () => {
  it('finds the template files', () => {
    expect(files.length).toBeGreaterThan(3)
  })

  it.each(files.map(f => [f.split('/').pop()!, f]))('%s: every feature it uses has a topic', (_name, file) => {
    const features = templateFeatures(JSON.parse(readFileSync(file, 'utf8')))
    expect(features.length).toBeGreaterThan(5)
    // Each line says which key and where to add its topic
    expect(uncoveredFeatures(features).map(explainUncovered)).toEqual([])
  })

  it('every mapped topic exists, and file-only features lead to a topic that says so', () => {
    const missing = Object.entries(FEATURE_TOPICS).flatMap(([f, ids]) => ids.filter(id => !helpTopic(id)).map(id => `${f} → ${id}`))
    expect(missing).toEqual([])
    for (const f of FILE_ONLY_FEATURES) {
      const ids = FEATURE_TOPICS[f] ?? []
      expect(ids.some(id => helpTopic(id)?.fileOnly), f).toBe(true)
    }
  })

  it('reads features from nested settings, so a new key shows up uncovered', () => {
    const features = templateFeatures({
      pulse_template: '2.0', type: 'workspace', brandNew: true,
      lists: [{ key: 'a', name: 'A', kind: 'thing', columns: [{ name: 'Due', column_type: 'date', position: 0, config: '{"alert_rule_name":"R","newSetting":1}' }],
        alertRules: [{ name: 'R', thresholds: '[]', kind: 'sequence', rule_config: '{"kind":"sequence","steps":[]}', rule_condition: '{"columnId":{"column":"S"},"op":"is","values":["x"],"whenFalse":"hide"}' }] }],
      documentTemplates: [{ name: 'L', content: 'Dear {{name}}, {{linked:Owner.Phone}} {{my_name}} {{field:Due}}' }],
    })
    expect(features).toEqual(expect.arrayContaining(['column:date', 'column.config.alert_rule_name', 'rule:sequence', 'rule.config.steps', 'rule.condition.whenFalse:hide', 'letter.placeholder:linked', 'letter.placeholder:me']))
    expect(uncoveredFeatures(features)).toEqual(['column.config.newSetting', 'file.brandNew'])
  })

  it('a feature with no topic fails with the key and where to add one', () => {
    const [line] = uncoveredFeatures(templateFeatures({ pulse_template: '2.0', type: 'workspace', brandNew: true })).map(explainUncovered)
    expect(line).toContain('"file.brandNew"')
    expect(line).toContain('FEATURE_TOPICS in src/shared/help/coverage.ts')
    expect(line).toContain('docs/help-topics.md')
  })

  it('reads the second round of form settings, the year start and tips, and each has a topic', () => {
    const features = templateFeatures({
      pulse_template: '2.0', type: 'workspace', yearStartsIn: 7, helpTips: [{ title: 'T', body: 'B' }],
      lists: [{ key: 'a', name: 'A', kind: 'job', columns: [{ name: 'Paid', column_type: 'currency', position: 0, config: '{"required":true}' }],
        forms: [{
          name: 'Job done',
          fields: [
            { kind: 'column', column: 'Kind', fixed: 'Rental' },
            { kind: 'column', column: 'Pick', offer: ['A', 'B'] },
            { kind: 'column', column: 'Rate', start: { link: 'Unit', column: 'Rate' } },
            { kind: 'column', column: 'Paid', also: [{ column: 'Total', how: 'add' }, { link: 'Unit', column: 'Paid', how: 'copy', when: { column: 'Kind', is: ['Rental'] } }] },
          ],
          move: [{ stage: 'Done', on: 'first', when: { column: 'Passed', is: ['ticked'] } }, { link: 'Unit', stage: 'Free', onlyFrom: ['Rented'], on: 'every' }],
          clear: { link: 'Unit', columns: ['Renter'], on: 'add' },
        }] }],
      reports: [{ name: 'R', list: 'a', description: 'D', config: { source: 'records', groupBy: [{ field: 'col:Due', bucket: 'quarter' }], dateRange: { field: 'col:Due', preset: 'year_to_date' } } }],
    })
    expect(features).toEqual(expect.arrayContaining([
      'file.yearStartsIn', 'file.helpTips', 'column.config.required',
      'form.move:self', 'form.move:linked', 'form.move.several', 'form.move.when', 'form.move.on', 'form.move.onlyFrom', 'form.on:first', 'form.on:every', 'form.on:add',
      'form.clear', 'form.clear.on', 'form.field.fixed', 'form.field.offer', 'form.field.start',
      'form.also.self', 'form.also.linked', 'form.also.several', 'form.also.when', 'form.also:add', 'form.also:copy',
      'report.description', 'report.bucket:quarter', 'report.dateRange:year_to_date',
    ]))
    expect(uncoveredFeatures(features).map(explainUncovered)).toEqual([])
  })

  it('reads the second round of rules, summaries, calculations, reports, letter tables and bookkeeper exports, and each has a topic', () => {
    const features = templateFeatures({
      pulse_template: '2.0', type: 'workspace',
      lists: [{
        key: 'a', name: 'A', kind: 'thing',
        columns: [
          { name: 'Comp', column_type: 'date', position: 0, config: '{"alert_rule_name":"Comp"}' },
          { name: 'Held', column_type: 'summary', position: 1, config: JSON.stringify({ summary: { link: 'P', show: 'count', where: { column: 'Kind', op: 'is', values: ['L'] }, and: { column: 'State', op: 'is_not', values: ['R'] } } }) },
          { name: 'In plan', column_type: 'summary', position: 2, config: JSON.stringify({ summary: { link: 'P', show: 'count', within: { column: 'On', period: 'between', from: 'Start', to: 'End' } } }) },
          { name: 'Last', column_type: 'summary', position: 3, config: JSON.stringify({ summary: { link: 'P', show: 'last_value', column: 'Amount', by: 'On' } }) },
          { name: 'Lessons', column_type: 'summary', position: 4, config: JSON.stringify({ summary: { notes: { types: ['lesson'] }, show: 'count' } }) },
          { name: 'Owed', column_type: 'formula', position: 5, config: JSON.stringify({ formula: { text: '[A] + [B]', result: 'currency', decimals: 2, blank_zero: true } }) },
          { name: 'Late', column_type: 'formula', position: 6, config: JSON.stringify({ formula: { text: 'today - [Due]', result: 'number', decimals: 0 } }) },
        ],
        alertRules: [
          { name: 'Comp', thresholds: '[]', kind: 'missing', rule_config: '{"kind":"missing","allowDays":14,"fromColumnId":{"column":"Hired"}}' },
          { name: 'Has one', thresholds: '[]', kind: 'missing', rule_config: '{"kind":"missing","fewerThan":1}' },
          { name: 'Svc', thresholds: '[]', kind: 'meter', rule_config: '{"kind":"meter","every":5000,"unit":"mi","everyColumnId":{"column":"Every"},"timeEveryColumnId":{"column":"Months"},"timeUnit":"months"}' },
          { name: 'Notice', thresholds: '[]', kind: 'relative', rule_config: '{"kind":"relative","anchorColumnId":{"column":"End"},"offset":{"days":60,"direction":"before"},"offsetColumnId":{"column":"Days"}}',
            rule_condition: '{"columnId":{"column":"Owed"},"op":"gt","number":0,"whenFalse":"hide","and":{"columnId":{"column":"Mailed"},"op":"has_date"}}' },
          { name: 'Low', thresholds: '[]', rule_condition: '{"columnId":{"column":"Owed"},"op":"lte","number":5,"whenFalse":"pause","and":{"columnId":{"column":"Owed"},"op":"gte","number":1}}' },
          { name: 'Eq', thresholds: '[]', rule_condition: '{"columnId":{"column":"Owed"},"op":"lt","number":5,"whenFalse":"pause","and":{"columnId":{"column":"Owed"},"op":"eq","number":1}}' },
        ],
        stage: { column: 'Stage', options: [{ value: 'Back', onEnter: { stampColumn: 'Comp', restamp: true } }] },
        bookkeeperExports: [{ name: 'Monthly', destination: 'plain', columns: { date: 'Comp', amount: 'Owed' } }],
      }],
      documentTemplates: [{ name: 'L', content: '{{used:Package}} used, {{left:Package}} left {{table: Charges | show Date, Amount | total Amount}}' }],
      reports: [
        { name: 'R', list: 'a', config: { source: 'records', filters: [], anyOf: [{ field: 'col:Comp', operator: 'is_empty', value: '' }], groupBy: [{ field: 'col:Late', ranges: [30, 60] }], values: [{ fn: 'count' }] } },
        { name: 'D', list: 'a', config: { source: 'deadlines', filters: [], groupBy: [], values: [{ fn: 'count' }], dateRange: { field: 'dl:due', preset: 'due_n_days', days: 30 } } },
      ],
    })
    expect(features).toEqual(expect.arrayContaining([
      'rule:missing', 'rule.config.allowDays', 'rule.config.fromColumnId', 'rule.config.fewerThan',
      'rule.config.everyColumnId', 'rule.config.timeEveryColumnId', 'rule.config.timeUnit', 'rule.config.offsetColumnId',
      'rule.condition.and', 'rule.condition.op:gt', 'rule.condition.op:gte', 'rule.condition.op:lt', 'rule.condition.op:lte', 'rule.condition.op:eq', 'rule.condition.op:has_date',
      'column.summary.and', 'column.summary.within:between', 'column.summary.show:last_value', 'column.summary.notes',
      'column.formula.blank_zero', 'column.formula.today', 'stage.onEnter.restamp',
      'letter.placeholder:used', 'letter.placeholder:left', 'letter.placeholder:table', 'list.bookkeeperExports',
      'report.config.anyOf', 'report.dateRange:due_n_days', 'report.groupBy.ranges',
    ]))
    expect(uncoveredFeatures(features).map(explainUncovered)).toEqual([])
  })

  it('reads moves by themselves, next-due summaries and a column\'s description and starting value, each with an in-app topic', () => {
    const features = templateFeatures({
      lists: [{
        key: 'u', name: 'Units',
        columns: [
          { name: 'Status', column_type: 'dropdown', description: 'Where the unit is', default_value: 'Vacant' },
          { name: 'Next due', column_type: 'summary', config: { summary: { show: 'next_due', link: 'Units', column: 'Due' } } },
        ],
        stage: { column: 'Status', options: [{ value: 'Vacant' }, { value: 'Rented' }], autoMoves: [
          { when: 'overdue', column: 'Due', to: 'Rented', from: ['Vacant'] },
          { when: 'number', column: 'Owed', op: 'lte', number: 0, to: 'Rented', from: ['Vacant'] },
          { when: 'step', column: 'Notices', step: 'Second', to: 'Rented' },
        ] },
      }],
    })
    const wanted = ['column.description', 'column.default_value', 'column.summary.show:next_due', 'stage.autoMoves:overdue', 'stage.autoMoves:number', 'stage.autoMoves:step', 'stage.autoMoves.from']
    expect(features).toEqual(expect.arrayContaining(wanted))
    expect(uncoveredFeatures(features)).toEqual([])
    // Made by hand in the app now, so not "only a file brings this"
    for (const f of wanted) expect(FILE_ONLY_FEATURES as readonly string[]).not.toContain(f)
  })

  it('names each kind of placeholder', () => {
    expect(placeholderKinds('{{ name }} {{today:long}} {{deadline:Review}} {{date_of_birth}} {{appointment.time}}').sort())
      .toEqual(['appointment', 'column', 'deadline', 'name', 'today'])
  })
})
