/**
 * The guide checker (scripts/starters/check_guide.ts): on the invented kiln
 * studio fixture, whose guide covers everything, and on copies of it with
 * the guide broken in each way it reports.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { checkGuide, guideProblems, guideReportLines, guideThings } from '../../src/shared/help/guideCheck'
import { parseStarter } from '../../src/shared/starters/schema'
import { runtimeTopicProblems, setupFromStarter, tipTopic } from '../../src/shared/help/setup'

const FILE = join(__dirname, '../fixtures/templates/kiln-studio-guide.pulse')
const kiln = () => JSON.parse(readFileSync(FILE, 'utf8')) as { helpTips: Array<Record<string, unknown>>; [k: string]: unknown }

describe('the guide checker', () => {
  it('finds nothing to fix in a file whose guide covers every form, report, stage, rule, letter and checklist', () => {
    const data = kiln()
    expect(parseStarter(data).ok).toBe(true)
    expect(guideThings(data).map(t => `${t.kind}:${t.name}`)).toEqual([
      'form:Book a firing', 'stage:Loading', 'stage:Firing', 'stage:Cooling', 'stage:Unloaded', 'rule:Glaze test every 3 months',
      'checklist:Unloading', 'report:Firings by month', 'letter:Firing done notice',
    ])
    const r = checkGuide(data)
    expect(r).toMatchObject({ tips: 5, fullTopics: 5, uncovered: [], badTargets: [], fewAsks: [] })
    expect(r.standard.every(s => s.tip)).toBe(true)
    expect(guideProblems(r)).toBe(0)
    // Each tip is a whole runtime topic against the file's own setup
    const setup = setupFromStarter(data)
    expect(data.helpTips.flatMap((t, i) => runtimeTopicProblems(tipTopic(t as never, i), setup).filter(p => p !== 'no guide steps' && p !== 'no steps').map(p => `${String(t.title)}: ${p}`))).toEqual([])
  })

  it('reports what no tip explains, targets the file lacks, too few ways of asking and missing standard topics', () => {
    const data = kiln()
    const tips = data.helpTips
    tips[2] = { ...tips[2], covers: ['Firings by month'], steps: [{ do: 'Look.', why: 'Why.', next: 'Then.', target: { list: 'Firings', column: 'Glazes' } }] }
    tips[3] = { ...tips[3], title: 'Limits', asks: ['limits'] }
    tips[4] = { ...tips[4], steps: [{ do: 'Open it.', why: 'Why.', next: 'Then.', target: { list: 'Kilns', form: 'Book a firing' } }] }
    const r = checkGuide(data)
    expect(r.uncovered.map(x => `${x.kind}:${x.name}`)).toEqual(['rule:Glaze test every 3 months', 'letter:Firing done notice'])
    expect(r.badTargets).toEqual([
      { tip: 'Each month: test the glazes and count the firings', problem: 'step 1: no column called "Glazes" on Firings' },
      { tip: 'Firing a bisque load before glazing', problem: 'step 1: no list called "Kilns"' },
    ])
    expect(r.fewAsks).toEqual([{ tip: 'Limits', asks: 1 }])
    expect(r.standard.find(s => s.topic === 'not')).toEqual({ topic: 'not', tip: null, needed: true })
    expect(guideProblems(r)).toBe(6)
    expect(guideReportLines(r).join('\n')).toContain('MISSING  "What this does not do"')
  })

  it('knows moves a record makes by itself and next-due summaries: each needs a tip that names its column, or the summary its own description', () => {
    const storage = JSON.parse(readFileSync(join(__dirname, '../fixtures/templates/storage-auto-moves.pulse'), 'utf8')) as Record<string, unknown> & { lists: Array<{ columns: Array<Record<string, unknown>> }> }
    expect(guideThings(storage).filter(t => t.kind === 'move' || t.kind === 'next-due').map(t => `${t.kind}:${t.name}`)).toEqual([
      'move:Rent due date → Past due', 'move:Notices → Past due', 'move:Rent owed → rented', 'next-due:Next rent due',
    ])
    const lines = guideReportLines(checkGuide(storage)).join('\n')
    expect(lines).toContain('move by itself "Rent due date → Past due" (Lockers): name "Rent due date" in "covers"')
    // A tip naming the watched columns, and a description on the summary, explain them all
    storage.helpTips = [{ title: 'When a locker goes to Past due', body: 'Lockers move by themselves.', covers: ['Rent due date', 'Notices'], steps: [{ do: 'Look at Rent owed.', why: 'It moves a locker back.', next: 'Then.', target: { list: 'Lockers', column: 'Rent owed' } }] }]
    storage.lists[1]!.columns[1]!.description = 'The soonest rent due among this renter\'s lockers'
    expect(checkGuide(storage).uncovered.filter(t => t.kind === 'move' || t.kind === 'next-due')).toEqual([])
    // This setup says the moves and what the columns are for, from the file as from the database
    const setup = setupFromStarter(storage)
    expect(setup.lists[0]!.stage?.moves).toEqual([
      'When Rent due date becomes overdue, move the record to "Past due", only when it is now in "Rented".',
      'When "Second notice" of Notices comes due, move the record to "Past due", only when it is now in "Rented".',
      'When Rent owed reaches or goes below 0, move the record to "rented", only when it is now in "Past due".',
    ])
    expect(setup.lists[1]!.columnsAbout).toEqual([{ column: 'Next rent due', about: 'The soonest rent due among this renter\'s lockers' }])
  })

  it('asks for a month-end routine only where the setup has such work', () => {
    const data = kiln()
    data.helpTips = data.helpTips.filter(t => t.when !== 'each-month')
    expect(checkGuide(data).standard.find(s => s.topic === 'period-end')).toMatchObject({ tip: null, needed: true })
    data.reports = []
    expect(checkGuide(data).standard.find(s => s.topic === 'period-end')).toMatchObject({ tip: null, needed: false })
  })

  it('never throws on a file that is not one, and counts a plain tip as not a full topic', () => {
    expect(guideProblems(checkGuide(null))).toBe(3)
    expect(checkGuide({ helpTips: [{ title: 'T', body: 'B' }] })).toMatchObject({ tips: 1, fullTopics: 0, fewAsks: [] })
  })

  it('runs as a script: the report, and exit 1 when there is something to fix', () => {
    const out = execFileSync('npx', ['tsx', 'scripts/starters/check_guide.ts', FILE], { encoding: 'utf8', cwd: join(__dirname, '../..') })
    expect(out).toContain('The guide covers this setup.')
    let code = 0
    try {
      execFileSync('npx', ['tsx', 'scripts/starters/check_guide.ts', join(__dirname, '../fixtures/templates/puppet-workshop-v2.pulse')], { encoding: 'utf8', cwd: join(__dirname, '../..') })
    } catch (e) { code = (e as { status: number }).status }
    expect(code).toBe(1)
  }, 60_000)
})
