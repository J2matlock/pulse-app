/**
 * Every topic works on a blank, fresh workspace (owner, 2026-11-27): each
 * declares what it needs first, every need has a topic whose guide makes it,
 * and running each topic's guide logic from (a) a brand-new workspace (no
 * lists, no records, only the features a blank workspace starts with) and
 * (b) one with a single empty list either completes or leads through its
 * prerequisites to completion, with no dead end.
 */
import { describe, it, expect } from 'vitest'
import { HELP_TOPICS, helpTopic } from '../../src/shared/help/topics'
import { GUIDE_NEEDS } from '../../src/shared/help/types'
import { FEATURES } from '../../src/shared/features'
import { FEATURE_TOPIC, NEED_TOPIC, blankState, needStateOf, planGuide, unmetPrereqs, type NeedState } from '../../src/shared/help/needs'
import { EMPTY_SETUP } from '../../src/shared/help/setup'

const BLANK_FEATURES = new Set(FEATURES.filter(f => f.blankDefault).map(f => f.key))
const blank = blankState(BLANK_FEATURES)
const oneEmptyList: NeedState = { ...blank, lists: 1 }

function runAll(start: NeedState) {
  const done: string[] = []
  const led: string[] = []
  const dead: string[] = []
  for (const t of HELP_TOPICS) {
    const plan = planGuide(t.id, start, helpTopic)
    if (!plan.ok) dead.push(`${t.id}: ${plan.deadEnd}`)
    else if (plan.path.length === 1) done.push(t.id)
    else led.push(t.id)
    // The topic itself is always the last guide run
    if (plan.ok) expect(plan.path.at(-1)).toBe(t.id)
  }
  return { done, led, dead }
}

describe('a blank, fresh workspace', () => {
  it('every built-in topic declares what it needs first, from the known needs', () => {
    expect(HELP_TOPICS.filter(t => !Array.isArray(t.needs)).map(t => t.id)).toEqual([])
    expect(HELP_TOPICS.flatMap(t => (t.needs ?? []).filter(n => !GUIDE_NEEDS.includes(n)).map(n => `${t.id}: ${n}`))).toEqual([])
  })

  it('declared needs cover what the guide itself shows: a step on a record\'s page needs a record, the open list needs a list', () => {
    const wrong: string[] = []
    for (const t of HELP_TOPICS) {
      const needs = t.needs ?? []
      const onPage = t.go.screen === 'profile' || t.guide.some(g => g.place?.screen === 'profile')
      if (onPage && !needs.some(n => n === 'record' || n === 'recordPage')) wrong.push(`${t.id}: its guide is on a record's page`)
      // A guide on the open list (its toolbar, columns or cells) needs one, or something that needs one
      const onList = t.go.screen === 'grid' && t.guide.some(g => 'tour' in g.target ? !['sidebar', 'add-grid'].includes(g.target.tour) : 'label' in g.target)
      if (onList && needs.length === 0 && t.area !== 'start' && t.area !== 'keyboard' && t.id !== 'set-sidebar' && t.id !== 'list-new') wrong.push(`${t.id}: its guide is on the open list`)
    }
    expect(wrong).toEqual([])
  })

  it('every need and every feature has a topic whose guide makes it, and that topic does not need the same thing', () => {
    for (const need of GUIDE_NEEDS) {
      const t = helpTopic(NEED_TOPIC[need])
      expect(t, need).toBeDefined()
      expect(t!.guide.length, need).toBeGreaterThan(0)
      if (need !== 'secondList') expect(t!.needs ?? [], need).not.toContain(need)
    }
    expect(helpTopic(FEATURE_TOPIC)?.guide.length).toBeGreaterThan(0)
    expect(helpTopic(FEATURE_TOPIC)?.needs).toEqual([])
  })

  it('(a) with nothing at all: every topic completes or leads through its prerequisites, no dead end', () => {
    const r = runAll(blank)
    expect(r.dead).toEqual([])
    expect(r.done.length + r.led.length).toBe(HELP_TOPICS.length)
    // Most need something first on a blank workspace; Settings, backups and the like don't
    expect(r.led.length).toBeGreaterThan(100)
    expect(r.done).toEqual(expect.arrayContaining(['list-new', 'backup-how', 'set-features', 'start-template-file']))
    if (process.env.HELP_BLANK_REPORT) console.log(`blank: ${r.done.length} complete, ${r.led.length} lead through prerequisites, ${r.dead.length} dead ends`)
  })

  it('(b) with one empty list: the same, and list topics no longer need anything first', () => {
    const r = runAll(oneEmptyList)
    expect(r.dead).toEqual([])
    expect(r.done).toEqual(expect.arrayContaining(['col-add', 'rec-add', 'list-sort']))
    expect(r.led).toEqual(expect.arrayContaining(['rec-edit', 'link-setup', 'form-fill']))
    if (process.env.HELP_BLANK_REPORT) console.log(`one empty list: ${r.done.length} complete, ${r.led.length} lead through prerequisites, ${r.dead.length} dead ends`)
  })

  it('a chain is walked in order: a form that moves a linked record needs Forms on, two lists, a link, a board and a form', () => {
    const plan = planGuide('form-move', blank, helpTopic)
    expect(plan).toEqual({ ok: true, path: ['set-features', 'list-new', 'form-make', 'set-features', 'list-new', 'link-setup', 'set-features', 'stage-setup', 'form-move'] })
  })

  it('reads what is there from This setup: nothing on a blank one, a date column and a record once they exist', () => {
    const none = needStateOf(EMPTY_SETUP, BLANK_FEATURES, 0)
    expect(unmetPrereqs(helpTopic('dl-add-rule')!, none)).toEqual([{ need: 'dateColumn' }])
    const one = needStateOf({ ...EMPTY_SETUP, lists: [{ name: 'Units', kind: null, one: 'unit', many: 'units', description: null, columns: ['Unit', 'Due'], stage: null, rules: [], forms: [], dates: ['Due'], records: 0 }] }, BLANK_FEATURES, 0)
    expect(unmetPrereqs(helpTopic('dl-add-rule')!, one)).toEqual([])
    expect(unmetPrereqs(helpTopic('rec-edit')!, one)).toEqual([{ need: 'record' }])
  })

  it('declares accurate feature switches, column prerequisites, and all 21 column types in col-add', () => {
    expect(helpTopic('report-monthly')?.feature).toBe('requirements')
    expect(helpTopic('report-totals')?.feature).toBe('timeTracking')
    expect(helpTopic('req-setup')?.needs).toEqual(['list'])
    expect(helpTopic('col-age')?.needs).toEqual(['dateColumn'])
    expect(helpTopic('dl-kind-missing')?.needs).toEqual(['dateColumn'])

    const colAddOptions = (helpTopic('col-add')?.sections?.options ?? []).map(o => o.label)
    expect(colAddOptions.length).toBe(21)
    expect(colAddOptions).toEqual(
      expect.arrayContaining([
        'Email',
        'Web link',
        'Address',
        'Age',
        'Days until',
        'Link to another {list}…',
        'Files (how many)',
        'Summary of linked {record:many}',
      ]),
    )
  })
})
