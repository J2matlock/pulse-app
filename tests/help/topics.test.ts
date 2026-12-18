/**
 * The help topics are whole and findable: every topic has its parts, every
 * way of asking finds that topic first, and the links between topics point
 * at topics that exist.
 */
import { describe, it, expect } from 'vitest'
import { HELP_TOPICS, HELP_PATHS, helpTopic } from '../../src/shared/help/topics'
import { HELP_AREAS } from '../../src/shared/help/types'
import { buildIndex, rankTopics } from '../../src/shared/help/rank'
import { topicDocs } from '../../src/shared/help/search'
import { QUESTIONS } from './questions'

/** The share of real questions whose right topic must come first, and in the top three (raise as it improves) */
const REPLAY_FLOOR = 508 / 536
const REPLAY_TOP3_FLOOR = 1

describe('help topics', () => {
  it('finds ways to greet or quiet Pip and control a guide in progress', () => {
    const index = buildIndex(topicDocs(HELP_TOPICS))
    for (const prompt of ['how do I greet Pip', 'stop Pip moving', 'pause the guide', 'show this step again']) {
      expect(rankTopics(index, prompt)[0]?.id, prompt).toBe('start-ask')
    }
    const tips = helpTopic('start-ask')!.sections!.fits!.join(' ')
    for (const term of ['Tab', 'Enter', 'rarer', 'Less movement', 'Keep going by itself', 'Pause', 'Carry on', 'Press R']) {
      expect(tips).toContain(term)
    }
  })

  it('ids are unique and every area has topics', () => {
    const ids = HELP_TOPICS.map(t => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    // "This setup" is made at runtime from the workspace (tests/help/runtimeTopics.test.ts)
    for (const area of HELP_AREAS.filter(a => a !== 'setup')) expect(HELP_TOPICS.some(t => t.area === area), area).toBe(true)
  })

  it('every topic has an intro, steps, three ways of asking, a place and a guide', () => {
    const short = HELP_TOPICS.filter(t => !t.intro.trim() || t.steps.length === 0 || t.asks.length < 3 || t.guide.length === 0 || !t.go.screen)
    expect(short.map(t => t.id)).toEqual([])
    const blankStep = HELP_TOPICS.filter(t => t.guide.some(g => !g.do.trim() || !g.why.trim() || !g.next.trim()))
    expect(blankStep.map(t => t.id)).toEqual([])
  })

  it('related topics, paths and recipes point at topics that exist', () => {
    const missing = [
      ...HELP_TOPICS.flatMap(t => (t.related ?? []).filter(id => !helpTopic(id)).map(id => `${t.id} → ${id}`)),
      ...HELP_TOPICS.flatMap(t => (t.sections?.examples ?? []).flatMap(r => r.tryTopic && !helpTopic(r.tryTopic) ? [`${t.id} recipe → ${r.tryTopic}`] : [])),
      ...HELP_PATHS.flatMap(p => p.topics.filter(id => !helpTopic(id)).map(id => `${p.id} → ${id}`)),
    ]
    expect(missing).toEqual([])
  })

  it('each way of asking finds its own topic first', () => {
    const index = buildIndex(topicDocs(HELP_TOPICS))
    const wrong: string[] = []
    for (const t of HELP_TOPICS) {
      for (const ask of [t.title, ...t.asks]) {
        const first = rankTopics(index, ask)[0]
        if (first?.id !== t.id) wrong.push(`"${ask}" (${t.id}) → ${first?.id ?? 'nothing'}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('replaying real questions finds the right topic first often enough', () => {
    expect(QUESTIONS.length).toBeGreaterThanOrEqual(500)
    for (const [, id] of QUESTIONS) expect(helpTopic(id), id).toBeDefined()
    const index = buildIndex(topicDocs(HELP_TOPICS))
    const misses = QUESTIONS.filter(([q, id]) => rankTopics(index, q)[0]?.id !== id)
    const inTop3 = QUESTIONS.filter(([q, id]) => rankTopics(index, q).slice(0, 3).some(h => h.id === id)).length
    const share = (QUESTIONS.length - misses.length) / QUESTIONS.length
    if (process.env.HELP_REPLAY_REPORT) {
      console.log(`help replay: ${QUESTIONS.length - misses.length}/${QUESTIONS.length} first (${Math.round(share * 100)}%), ${inTop3} in the top 3`)
      console.log(misses.map(([q, id]) => `  "${q}" want ${id} got ${rankTopics(index, q).slice(0, 2).map(h => h.id).join(', ')}`).join('\n'))
    }
    expect(share).toBeGreaterThanOrEqual(REPLAY_FLOOR)
    expect(inTop3 / QUESTIONS.length).toBeGreaterThanOrEqual(REPLAY_TOP3_FLOOR)
  })

  it('deadline recipes each say what to set and show a worked example', () => {
    const recipes = helpTopic('dl-recipes')?.sections?.examples ?? []
    expect(recipes.length).toBeGreaterThanOrEqual(6)
    for (const r of recipes) {
      expect(r.steps.length).toBeGreaterThan(0)
      expect(r.example.length).toBeGreaterThan(0)
    }
  })

  it('at least 120 topics have deeper sections beyond options and examples (the pattern for the rest)', () => {
    const deep = HELP_TOPICS.filter(t => ['why', 'fits', 'mistakes', 'not'].some(k => (t.sections?.[k as 'why'] ?? []).length > 0))
    expect(deep.length).toBeGreaterThanOrEqual(120)
  })
})

describe('help says what tasks, snippets and repeating checklists do', () => {
  const text = (id: string) => { const t = helpTopic(id)!; return [t.intro, ...t.steps, ...t.guide.flatMap(g => [g.do, g.why, g.next])].join(' ') }

  it('a snippet goes in with / and its trigger (a bare trigger and Tab only moves on)', () => {
    expect(text('snippet-use')).toContain('type / and the trigger')
    expect(text('snippet-use')).not.toMatch(/type the trigger\./i)
  })

  it('Repeat… and Snooze… are found in the task\'s ⋯ menu', () => {
    expect(text('task-repeat')).toContain('⋯')
    expect(text('task-snooze')).toContain('⋯')
  })

  it('a repeating checklist counts the next date from the last due date', () => {
    expect(text('cl-recurring')).toContain('after the last due date')
    expect(text('cl-recurring')).not.toContain('adds itself again')
  })
})

describe('help for changes that can affect existing work', () => {
  it('distinguishes a refused import from a saved spreadsheet after a lock', () => {
    const advice = helpTopic('import-spreadsheet')!.sections!.mistakes!.join(' ')
    expect(advice).toContain('nothing was imported')
    expect(advice).toContain('Your spreadsheet is already here')
    expect(advice).toContain('click "Finish"')
    expect(advice).not.toContain('If Pulse locked, choose the file again')
  })

  it('explains why an earlier payment or date can stop updating a cleared value', () => {
    for (const id of ['form-clear', 'form-clear-self']) {
      const { intro } = helpTopic(id)!
      expect(intro).toContain('even if you restore them from the Trash')
      expect(intro).toContain('Undoing the form')
    }
    const topic = helpTopic('form-also-in-step')!
    expect(topic.intro).toContain('stops at zero')
    const limits = topic.sections!.not!.join(' ')
    expect(limits).toContain('one-time copy')
    expect(limits).toContain('only if the date is still the one that entry set')
  })

  it('keeps the fee intact when a calculation already subtracts linked payments', () => {
    const steps = helpTopic('start-blueprint-customers-payments')!.steps.join(' ')
    expect(steps).toContain('leave the full fee alone')
    expect(steps).not.toContain('Take this amount off')
  })
})

describe('sections in the search', () => {
  const docs = topicDocs([
    { id: 'a', area: 'records', title: 'Add a thing', intro: 'Adds one.', steps: ['x'], asks: ['add a thing', 'new thing', 'make a thing'], go: { screen: 'grid' }, guide: [],
      sections: { mistakes: ['Pressed the wrong button: the pumpkin undo brings it back.'] } },
    { id: 'b', area: 'records', title: 'Pumpkin colors', intro: 'Colors.', steps: ['x'], asks: ['pumpkin colors', 'color a pumpkin', 'orange pumpkin'], go: { screen: 'grid' }, guide: [] },
  ])
  const index = buildIndex(docs)

  it('a question partly found in a section names that section; one found in the ways of asking does not', () => {
    expect(rankTopics(index, 'add a thing but pressed the wrong button')[0]).toMatchObject({ id: 'a', section: 'mistakes' })
    expect(rankTopics(index, 'add a thing')[0]).toEqual({ id: 'a', score: expect.any(Number) })
  })

  it('counts a section word for less than the same word in the ways of asking', () => {
    expect(rankTopics(index, 'pumpkin')[0]?.id).toBe('b')
  })
})
