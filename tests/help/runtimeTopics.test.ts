/**
 * Topics made at runtime: "This setup" (from the workspace itself) and the
 * topics a template can bring. They have the built-in topics' shape, and
 * they're data: each is checked against the setup it is for (every named
 * list, column, form, stage and report is there; ways of asking are there),
 * not against the app's own topics.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync, statSync } from 'fs'
import { join } from 'path'
import { summarizeReportConfig, runtimeTopicProblems, setupFromStarter, setupTopics, tipTopic, type SetupSummary } from '../../src/shared/help/setup'
import { HELP_TOPICS } from '../../src/shared/help/topics'
import type { HelpTopic } from '../../src/shared/help/types'
import { buildIndex, rankTopics, tokens } from '../../src/shared/help/rank'
import { topicDocs, workspaceWords } from '../../src/shared/help/search'
import { GENERIC_VOCAB } from '../../src/shared/vocab'

const FIXTURES = join(__dirname, '../fixtures/templates')
const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))
const pulseFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.pulse')).map(f => join(dir, f)) : [])

/** Labels the app shows, from its source (for label targets that aren't a name in the setup) */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(name) ? [p] : []
  })
}
const corpus = sourceFiles(join(__dirname, '../../src/renderer')).map(f => readFileSync(f, 'utf8')).join('\n')
const appHasLabel = (label: string): boolean => corpus.includes(label)

const SETUP: SetupSummary = {
  lists: [{
    name: 'Units', kind: 'thing', one: 'unit', many: 'units', description: 'Storage units for rent.', columns: ['Unit', 'Status', 'Paid through'],
    stage: { column: 'Status', stages: [{ value: 'Free', done: false, onEnter: ['adds the checklist Move-out'] }, { value: 'Rented', done: false, onEnter: ["fills in today's date in Rented on"] }, { value: 'Closed', done: true, onEnter: [] }] },
    rules: [{ column: 'Paid through', rule: 'Rent due', summary: 'this date is the deadline' }],
    forms: [{ name: 'Take a payment', also: ['Also moves Paid through on the unit when this date is later'] }],
  }],
  reports: [{ name: 'Rent owed', list: 'Units', about: 'Who owes rent, and how much.' }],
  checklists: [{ name: 'Move-out', description: null, addedWhen: ['when a unit on Units moves to Free'] }],
  letters: [{ name: 'Late notice', forList: 'Units' }],
}

describe('"This setup", made from the workspace', () => {
  const topics = setupTopics(SETUP)
  const byPrefix = (p: string) => topics.find(t => t.id.startsWith(p))!

  it('describes every list, board, rule, form, report, checklist and letter, each with a place to go', () => {
    expect(topics.map(t => t.id.split(':')[1])).toEqual(['list', 'board', 'rule', 'form', 'report', 'checklist', 'letter'])
    for (const t of topics) expect(runtimeTopicProblems(t, SETUP, appHasLabel)).toEqual([])
  })

  it('says the board\'s stages in order and what entering each does', () => {
    const board = byPrefix('setup:board:')
    expect(board.intro).toContain('Free: moving here adds the checklist Move-out')
    expect(board.intro).toContain('Closed (counts as done)')
    expect(board.guide.slice(1).map(g => 'list' in g.target ? g.target.stage : null)).toEqual(['Free', 'Rented', 'Closed'])
  })

  it('puts the rule, the form\'s carried answers, the report\'s question, the checklist\'s trigger and the letter\'s list in plain words', () => {
    expect(byPrefix('setup:rule:').intro).toContain('"Rent due": this date is the deadline')
    expect(byPrefix('setup:form:').intro).toContain('Also moves Paid through on the unit when this date is later')
    expect(byPrefix('setup:report:').intro).toContain('Who owes rent, and how much.')
    expect(byPrefix('setup:checklist:').intro).toContain('when a unit on Units moves to Free')
    expect(byPrefix('setup:letter:').intro).toContain('written for Units')
  })

  it("names the toolbar's Add button with the list's own word, not the workspace's", () => {
    expect(byPrefix('setup:list:').steps.join(' ')).toContain('Click "Add Unit"')
    expect(byPrefix('setup:list:').steps.join(' ')).not.toContain('{Record}')
  })

  it('says what is done about each kind of rule in the words its card uses', () => {
    const withRules = (rules: SetupSummary['lists'][number]['rules']): string[] =>
      setupTopics({ ...SETUP, lists: [{ ...SETUP.lists[0]!, rules }] }).filter(t => t.id.startsWith('setup:rule:')).map(t => `${t.intro} ${t.steps.join(' ')}`)
    const [quota] = withRules([{ column: 'Visits', rule: 'Monthly visits', summary: '4 visits', kind: 'quota' }])
    expect(quota).not.toContain('Mark one done')
    expect(quota).not.toContain('turns yellow, orange and red')
    expect(quota).toContain('Renew…')
    const [meter] = withRules([{ column: 'Service', rule: 'Oil', summary: 'every 5000 miles', kind: 'meter' }])
    expect(meter).toContain('asks for the reading')
    const [worked] = withRules([{ column: 'Covered through', rule: 'Rent', summary: 'this date is the deadline', kind: 'interval', workedOut: true }])
    expect(worked).toContain('nothing to mark done')
    const [plain] = withRules([{ column: 'Paid through', rule: 'Rent due', summary: 'this date is the deadline', kind: 'interval' }])
    expect(plain).toContain('Mark one done')
  })

  it('keeps distinct runtime topics for punctuation, non-Latin text and repeated names', () => {
    const names = ['Café', 'Café B', 'Café-B', '勤務', '登録', '登録']
    const made = setupTopics({ ...SETUP, reports: names.map(name => ({ name, list: 'Units', about: null })) })
    expect(new Set(made.map(t => t.id)).size).toBe(made.length)
    const index = buildIndex(topicDocs(made))
    for (const [query, name] of [['勤務', '勤務'], ['Cafe\u0301', 'Café'], ['Café-B', 'Café-B'], ['  café  B ', 'Café B']]) {
      const hit = rankTopics(index, query!)[0]!
      expect(made.find(t => t.id === hit.id)?.title).toBe(`The ${name} report`)
    }
  })

  it('finds an exact setup name even when small words or custom vocabulary would erase it', () => {
    const names = ['The Who', 'Bikes', 'Bikes & Co.', 'Bikes Co']
    const made = setupTopics({ ...SETUP, reports: names.map(name => ({ name, list: 'Units', about: null })) })
    const index = buildIndex(topicDocs([...made, ...HELP_TOPICS]))
    const words = workspaceWords({ ...GENERIC_VOCAB, record: { one: 'bike', many: 'bikes', article: 'a' } })
    for (const name of names) {
      const hit = rankTopics(index, name, { screen: 'grid', words })[0]
      expect(made.find(t => t.id === hit?.id)?.title).toBe(`The ${name} report`)
    }
    expect(rankTopics(index, '  ', { words })).toEqual([])
    expect(rankTopics(index, 'add a bike', { words })[0]?.id).toBe('rec-add')
  })

  it('searches a custom word for a multi-word term as the same words the topics use', () => {
    const words = workspaceWords({
      ...GENERIC_VOCAB,
      priority: { one: 'tier', many: 'tiers', article: 'a' },
      activityLog: { one: 'service journal', many: 'service journals', article: 'a' },
    })
    expect(tokens('add a tier', words)).toEqual(tokens('add a priority level'))
    expect(tokens('find the service journal', words)).toEqual(tokens('find the activity log'))
  })

  it('checks every phrase starting with the same word, longest first, after workspace words', () => {
    expect(tokens('one to one and one to many')).toEqual(tokens('oneonly onemany'))
    expect(tokens('add a to-do list')).toEqual(tokens('add a task'))
    expect(tokens('get it back, then get rid of it')).toEqual(tokens('restore then delete'))
    expect(tokens('my errands', [{ from: ['errands'], to: 'to do list' }])).toEqual(tokens('task'))
  })

  it('explains both filter groups and the archived switch without joining alternatives with and', () => {
    const { filters } = summarizeReportConfig({
      match: 'any', includeArchived: true,
      filters: ['East', 'South'].map(value => ({ field: 'Region', operator: 'equals', value })),
      anyOf: ['Phone', 'Email'].map(field => ({ field, operator: 'is_empty', value: '' })),
    }, key => key)
    expect(filters).toEqual(['(Region is East or Region is South)', '(Phone is empty or Email is empty)', 'including archived {record:many}'])
  })

  it('is found by search alongside the built-in topics', () => {
    const index = buildIndex([...topicDocs(topics), ...topicDocs(HELP_TOPICS)])
    expect(rankTopics(index, 'take a payment form')[0]?.id).toBe('setup:form:units:take-a-payment')
    expect(rankTopics(index, 'rent owed report')[0]?.id).toBe('setup:report:rent-owed')
  })

  it('finds an existing form or its instructions when record is a verb, keeping exact names first', () => {
    const docs = topicDocs([...topics, ...HELP_TOPICS])
    const forms = buildIndex(docs)
    expect(rankTopics(forms, 'record a payment')[0]?.id).toBe('setup:form:units:take-a-payment')
    const tips = [
      tipTopic({ title: 'Receipts and deposits', body: 'Use the form.', asks: ['enter a payment'] }, 1),
      tipTopic({ title: 'Visits', body: 'Use the log.', asks: ['log an inspection'], own: true }, 2),
    ]
    const withTips = buildIndex([...docs, ...topicDocs(tips)])
    for (const q of ['record a payment', 'How do I record a payment?', 'log a payment']) {
      expect(rankTopics(withTips, q, { screen: 'grid' })[0]?.id).toBe(tips[0]!.id)
    }
    expect(rankTopics(withTips, 'where can I record an inspection?')[0]?.id).toBe(tips[1]!.id)
    expect(rankTopics(withTips, 'Take a payment')[0]?.id).toBe('setup:form:units:take-a-payment')
    for (const q of ['give a record a priority', 'link a payment to a student', 'record a payment on another list']) {
      expect(rankTopics(withTips, q)[0]?.id).toBe(rankTopics(forms, q)[0]?.id)
    }
  })

  it.each([...pulseFiles(FIXTURES), ...(process.env.PULSE_TEMPLATES_DIR ? pulseFiles(process.env.PULSE_TEMPLATES_DIR) : [])].map(f => [f.split('/').pop()!, f]))(
    '%s: every topic made from its setup is whole and points at things it has', (_n, file) => {
      const setup = setupFromStarter(read(file))
      const made = setupTopics(setup)
      const bad = made.flatMap(t => runtimeTopicProblems(t, setup, appHasLabel).map(p => `${t.id}: ${p}`))
      expect(bad).toEqual([])
    })
})

describe('topics a template brings', () => {
  const fixture = read(join(FIXTURES, 'help-box-topics.json')) as { template: string; topics: HelpTopic[] }
  const setup = setupFromStarter(read(join(FIXTURES, fixture.template)))

  it('the fixture\'s topics resolve against its template: lists, columns, forms, stages and reports by name', () => {
    expect(fixture.topics.length).toBeGreaterThan(1)
    for (const t of fixture.topics) expect(runtimeTopicProblems(t, setup, appHasLabel), t.id).toEqual([])
  })

  it('names that are not in the setup, and too few ways of asking, are caught', () => {
    const broken: HelpTopic = {
      ...fixture.topics[1]!,
      asks: ['retire'],
      go: { screen: 'grid', list: 'Marionettes' },
      guide: [
        { target: { list: 'Puppets', form: 'Retire now' }, do: 'a', why: 'b', next: 'c' },
        { target: { list: 'Puppets', column: 'Value' }, do: 'a', why: 'b', next: 'c' },
        { target: { list: 'Puppets', stage: 'Lost' }, do: 'a', why: 'b', next: 'c' },
        { target: { report: 'Puppets by colour' }, do: 'a', why: 'b', next: 'c' },
        { target: { list: 'Props' }, do: 'a', why: 'b', next: '' },
      ],
    }
    expect(runtimeTopicProblems(broken, setup, appHasLabel)).toEqual([
      'fewer than three ways of asking',
      'no form called "Retire now" on Puppets',
      'no column called "Value" on Puppets',
      'no stage called "Lost" on Puppets',
      'no report called "Puppets by colour"',
      'a guide step without what to do, what it is for and what happens next',
      'no list called "Props"',
      '"Take me there" names no list called "Marionettes"',
    ])
  })

  it('are searched like the built-in topics', () => {
    const index = buildIndex([...topicDocs(fixture.topics), ...topicDocs(HELP_TOPICS)])
    expect(rankTopics(index, 'send a puppet on tour')[0]?.id).toBe('tpl:send-on-tour')
  })
})

describe('template tips as topics', () => {
  it('a title and body read as a topic with no guide; a tip with more is a whole topic', () => {
    const plain = tipTopic({ title: 'Spring launch order', body: 'Launch the boats in the order they were hauled.' }, 0)
    expect(plain).toMatchObject({ id: 'tip:0', area: 'setup', title: 'Spring launch order', intro: 'Launch the boats in the order they were hauled.', steps: [], guide: [] })
    const full = tipTopic({
      id: 7, title: 'End of season', body: 'Close the season.', when: 'end-of-season',
      asks: ['close the season', 'end of season', 'season is over'],
      steps: [
        { do: 'Open Boats.', why: 'Every boat is there.', next: 'The list opens.', target: { list: 'Boats' } },
        { do: 'Look at Hauled out.', why: 'It says which are out of the water.', next: 'Its colors show what is left.', target: { list: 'Boats', column: 'Hauled out' } },
        { do: 'Print what is due.', why: 'A list to work from.', next: 'A PDF is made.' },
      ],
      sections: { mistakes: ['Marking one done twice: Undo puts it back.'] },
      covers: ['Hauled out'],
    }, 3)
    expect(full).toMatchObject({ id: 'tip:7', when: 'end-of-season', steps: ['Open Boats.', 'Look at Hauled out.', 'Print what is due. A list to work from. A PDF is made.'], go: { screen: 'grid', list: 'Boats' }, words: ['Hauled out'] })
    // Only the steps that point at something are in "Show me"
    expect(full.guide.map(x => x.target)).toEqual([{ list: 'Boats' }, { list: 'Boats', column: 'Hauled out' }])
    expect(full.sections?.mistakes).toEqual(['Marking one done twice: Undo puts it back.'])
    const boats = setupFromStarter({ lists: [{ key: 'boats', name: 'Boats', columns: [{ name: 'Hauled out' }] }] })
    expect(runtimeTopicProblems(full, boats, appHasLabel)).toEqual([])
    expect(runtimeTopicProblems(full, setupFromStarter({}), appHasLabel)).toEqual(['no list called "Boats"', 'no list called "Boats"', '"Take me there" names no list called "Boats"'])
    // A note written in the app has its own kind of id
    expect(tipTopic({ id: 2, own: true, title: 'How we take a deposit', body: 'Half up front.' }, 0).id).toBe('note:2')
  })

  it('starts a list review at its first report and preserves written cautions outside the guide', () => {
    const report = { report: 'Missing dates' }
    const correction = { list: 'Repairs', column: 'Due' }
    const topic = tipTopic({
      title: 'Review imports', body: 'Check for missing dates.', list: 'Repairs',
      steps: [
        { do: 'Check samples first.', why: 'Removing them clears Undo.', next: 'Review the counts.' },
        { do: 'Open Missing dates.', why: 'Find gaps.', next: 'Check against the original.', target: report },
        { do: 'Correct the date.', why: 'An entry already exists.', next: 'Verify it.', target: correction },
        { do: 'Run the report again.', why: 'Check your changes.', next: 'Keep uncertain dates blank.', target: report },
      ],
    }, 4)
    expect(topic.go).toEqual({ screen: 'reports' })
    expect(topic.guide[0]?.place).toEqual(topic.go)
    expect(topic.guide.map(s => s.target)).toEqual([report, correction, report])
    expect(topic.steps[0]).toBe('Check samples first. Removing them clears Undo. Review the counts.')
  })
})

describe('deep live Q&A introspection', () => {
  const DEEP_SETUP: SetupSummary = {
    lists: [
      {
        name: 'Units', kind: 'thing', one: 'unit', many: 'units', description: 'Storage units.',
        columns: ['Unit', 'Status', 'Paid through', 'Monthly rate', 'Months', 'Total due', 'Payments'],
        columnsAbout: [{ column: 'Total due', about: 'Monthly rate multiplied by months.' }],
        workedOut: [
          {
            column: 'Total due', kind: 'formula',
            how: 'Worked out from [Monthly rate] × [Months], as money.',
            expr: '[Monthly rate] × [Months]',
            problem: null,
          },
          {
            column: 'Payments', kind: 'summary',
            how: 'The total of “Amount” on the payments linked through “Payments”.',
            sourceList: 'Receipts',
            problem: null,
          },
        ],
        stage: { column: 'Status', stages: [{ value: 'Rented', done: false, onEnter: [] }, { value: 'Past due', done: false, onEnter: [] }] },
        rules: [
          {
            column: 'Paid through', rule: 'Rent due', summary: 'this date is the deadline',
            missing: true, when: 'only when Status is Rented',
            timing: 'turns yellow 14 days before, orange 7 days before, red on the due date',
            autoMove: 'When Paid through becomes overdue, move the unit to "Past due", only when it is now in "Rented".',
          },
        ],
        forms: [
          {
            name: 'Take payment',
            fields: ['Unit', 'Amount', 'Paid on'],
            prefills: ['Amount starts from Monthly rate on the linked unit', 'Starting from a linked record pre-fills its link'],
            also: ['Also moves Paid through on the unit when this date is later'],
          },
        ],
      },
    ],
    reports: [
      {
        name: 'Rent owed', list: 'Units', about: 'Unpaid units.',
        filters: ['Status is Rented', 'Total due is more than 0'],
        groupBy: 'Status',
        sort: 'Total due (highest/newest first)',
        pinned: true,
      },
    ],
    checklists: [],
    letters: [
      {
        name: 'Account statement', forList: 'Units',
        placeholders: ['record name', 'Total due', 'Paid through'],
        tables: ['Charges', 'Payments'],
      },
    ],
  }

  const topics = setupTopics(DEEP_SETUP)
  const byId = (id: string) => topics.find(t => t.id === id)!

  it('emits valid calc topics for formula and summary workedOut columns', () => {
    for (const t of topics) expect(runtimeTopicProblems(t, DEEP_SETUP, appHasLabel)).toEqual([])
    const formulaTopic = byId('setup:calc:units:total-due')
    expect(formulaTopic.title).toBe('How Total due is worked out (Units)')
    expect(formulaTopic.intro).toContain('Worked out from [Monthly rate] × [Months], as money.')
    expect(formulaTopic.intro).toContain('Monthly rate multiplied by months.')
    expect(formulaTopic.asks).toContain('how is Total due worked out')
    expect(formulaTopic.words).toContain('formula')

    const summaryTopic = byId('setup:calc:units:payments')
    expect(summaryTopic.title).toBe('How Payments is worked out (Units)')
    expect(summaryTopic.intro).toContain('Reads from Receipts.')
    expect(summaryTopic.words).toEqual(expect.arrayContaining(['Receipts', 'summary', 'rollup']))
  })

  it('enriches rule, form, letter and report topics with timing, autoMove, fields/prefills, placeholders/tables and filters/pinned', () => {
    const rule = byId('setup:rule:units:paid-through')
    expect(rule.intro).toContain('turns yellow 14 days before, orange 7 days before, red on the due date')
    expect(rule.intro).toContain('only when Status is Rented')
    expect(rule.intro).toContain('move the unit to "Past due"')
    expect(rule.asks).toContain('when does Paid through turn red')
    expect(rule.asks).toContain('why does Paid through show missing')
    expect(rule.sections?.fits?.join(' ')).toContain('turns yellow 14 days before')

    const form = byId('setup:form:units:take-payment')
    expect(form.intro).toContain('It asks for Unit, Amount and Paid on.')
    expect(form.intro).toContain('Amount starts from Monthly rate on the linked unit.')
    expect(form.intro).toContain('Starting from a linked record pre-fills its link.')
    expect(form.asks).toContain('what does Take payment form update')

    const letter = byId('setup:letter:account-statement')
    expect(letter.intro).toContain('It fills in record name, Total due and Paid through.')
    expect(letter.intro).toContain('It includes tables of linked Charges and Payments.')
    expect(letter.sections?.fits).toEqual([
      'Fields filled in: record name, Total due and Paid through.',
      'Linked tables: Charges and Payments.',
    ])

    const report = byId('setup:report:rent-owed')
    expect(report.intro).toContain('Filters: Status is Rented and Total due is more than 0.')
    expect(report.intro).toContain('Grouped by Status.')
    expect(report.intro).toContain('Sorted by Total due (highest/newest first).')
    expect(report.intro).toContain('Pinned to the dashboard.')
  })

  it('extracts workedOut, rules, forms, letters and reports cleanly from .pulse templates via setupFromStarter', () => {
    const worked = setupFromStarter(read(join(FIXTURES, 'worked-out-columns.pulse')))
    const members = worked.lists.find(l => l.name === 'Members')!
    expect(members.workedOut?.map(w => [w.column, w.kind, w.sourceList])).toEqual([
      ['Visits this year', 'summary', 'Visits'],
      ['Visits left', 'formula', undefined],
      ['Unpaid', 'summary', 'Charges'],
      ['Covered through', 'summary', 'Cards'],
      ['Bill', 'formula', undefined],
      ['Days on plan', 'formula', undefined],
    ])
    expect(members.rules.find(r => r.column === 'Covered through')?.timing).toContain('turns yellow 30 days before')
    expect(worked.reports[0]?.filters).toEqual(['Unpaid is more than 0'])

    const forms = setupFromStarter(read(join(FIXTURES, 'forms-second-round.pulse')))
    const trips = forms.lists.find(l => l.name === 'Trips')!
    const ret = trips.forms.find(f => f.name === 'Return a bike')!
    expect(ret.fields).toEqual(['Trip', 'Bike', 'Kind', 'Rate', 'Condition', 'Odometer at return'])
    expect(ret.prefills).toEqual([
      'Rate starts from Rate with tax on the linked Bike',
      'Starting from a linked record pre-fills its link',
    ])

    const letters = setupFromStarter(read(join(FIXTURES, 'letter-statement-two-lists.pulse')))
    const stmt = letters.letters.find(lt => lt.name === 'Statement')!
    expect(stmt.placeholders).toEqual(['record name', 'Discount'])
    expect(stmt.tables).toEqual(['Charges', 'Payments'])
  })
})
