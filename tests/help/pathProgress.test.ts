import { describe, it, expect } from 'vitest'
import { EMPTY_SETUP, type SetupSummary } from '../../src/shared/help/setup'
import { HELP_PATHS } from '../../src/shared/help/topics'
import { pathStepDone, summarizePath } from '../../src/shared/help/pathProgress'

describe('pathProgress', () => {
  it('marks trackable steps unfinished on an empty setup and picks list-new first', () => {
    const firstList = HELP_PATHS.find(p => p.id === 'path-first-list')!
    const summary = summarizePath(firstList, EMPTY_SETUP, 0, 0)
    expect(summary.trackableCount).toBeGreaterThanOrEqual(4)
    expect(summary.doneCount).toBe(0)
    expect(summary.nextTopicId).toBe('list-new')
  })

  it('only badges path-design as an untrackable Design guide; action paths have trackable steps', () => {
    for (const p of HELP_PATHS) {
      const summary = summarizePath(p, EMPTY_SETUP, 0, 0)
      if (p.id === 'path-design') {
        expect(summary.trackableCount, p.id).toBe(0)
      } else {
        expect(summary.trackableCount, p.id).toBeGreaterThan(0)
      }
    }
  })

  it('marks no step done that was not: a date column is not a dropdown, sample records are not added ones, Requirements on is not a requirement', () => {
    const setup: SetupSummary = {
      ...EMPTY_SETUP,
      lists: [{
        name: 'Members', kind: null, one: 'member', many: 'members', description: null,
        columns: ['Name', 'Due date'], dates: ['Due date'], choices: [], records: 4, ownRecords: 0,
        stage: null, rules: [], forms: [],
      }],
    }
    expect(pathStepDone('col-add', setup, 0, 1)).toBe(true)
    expect(pathStepDone('col-dropdown', setup, 0, 1)).toBe(false)
    expect(pathStepDone('rec-add', setup, 0, 1)).toBe(false)
    expect(pathStepDone('req-setup', setup, 0, 1, { features: { requirements: true } })).toBeNull()
    expect(pathStepDone('rec-add', { ...setup, lists: [{ ...setup.lists[0]!, ownRecords: 1 }] }, 0, 1)).toBe(true)
  })

  it('tracks progressive completion as lists, columns, records, links, forms, workedOut, and reports are built', () => {
    const setup: SetupSummary = {
      lists: [
        {
          name: 'Units',
          kind: 'thing',
          one: 'unit',
          many: 'units',
          description: null,
          columns: ['Name', 'Paid through', 'Status', 'Total paid', 'Balance'],
          dates: ['Paid through'],
          links: ['Customers'],
          choices: ['Status'],
          records: 3,
          workedOut: [
            { column: 'Total paid', kind: 'summary', how: 'Sum of Payments.Amount' },
            { column: 'Balance', kind: 'formula', how: '[Charges] - [Total paid]', expr: '[Charges] - [Total paid]' },
          ],
          stage: { column: 'Status', stages: [{ value: 'Vacant', done: false, onEnter: ['adds Clean unit'] }] },
          rules: [{ column: 'Paid through', rule: 'overdue', summary: 'Rent due', when: 'Status is Rented' }],
          forms: [{ name: 'Move-in', also: [] }],
        },
      ],
      reports: [{ name: 'Past due', list: 'Units', about: null }],
      checklists: [{ name: 'Clean unit', description: null, addedWhen: ['Vacant'] }],
      letters: [{ name: 'Late notice', forList: 'Units' }],
    }

    expect(pathStepDone('list-new', setup, 3, 1)).toBe(true)
    expect(pathStepDone('col-date', setup, 3, 1)).toBe(true)
    expect(pathStepDone('col-summary', setup, 3, 1)).toBe(true)
    expect(pathStepDone('col-calculated', setup, 3, 1)).toBe(true)
    // Nothing in a setup says a spreadsheet was brought in
    expect(pathStepDone('import-spreadsheet', setup, 3, 1)).toBeNull()
    expect(pathStepDone('dl-add-rule', setup, 3, 1)).toBe(true)
    expect(pathStepDone('link-setup', setup, 3, 1)).toBe(true)
    expect(pathStepDone('stage-setup', setup, 3, 1)).toBe(true)
    expect(pathStepDone('cl-template', setup, 3, 1)).toBe(true)
    expect(pathStepDone('form-make', setup, 3, 1)).toBe(true)
    expect(pathStepDone('letter-template', setup, 3, 1)).toBe(true)
    expect(pathStepDone('report-new', setup, 3, 1)).toBe(true)

    const firstList = HELP_PATHS.find(p => p.id === 'path-first-list')!
    const done = summarizePath(firstList, setup, 3, 1)
    expect(done.doneCount).toBe(done.trackableCount)
    expect(done.nextTopicId).toBeNull()
  })

  it('requires a second list for Step 1 of path-two-lists while keeping list-new true for path-first-list', () => {
    const oneListSetup: SetupSummary = {
      lists: [
        {
          name: 'Customers',
          kind: 'person',
          one: 'customer',
          many: 'customers',
          description: null,
          columns: ['Name'],
          stage: null,
          rules: [],
          forms: [],
        },
      ],
      reports: [],
      checklists: [],
      letters: [],
    }
    const twoListsPath = HELP_PATHS.find(p => p.id === 'path-two-lists')!
    const withOne = summarizePath(twoListsPath, oneListSetup, 0, 1)
    expect(withOne.steps[0]).toEqual({ topicId: 'list-new', done: false })
    expect(withOne.nextTopicId).toBe('list-new')

    const withTwo = summarizePath(twoListsPath, oneListSetup, 0, 2)
    expect(withTwo.steps[0]).toEqual({ topicId: 'list-new', done: true })
    expect(withTwo.nextTopicId).toBe('link-setup')
  })

  it('tracks path-notes and path-words-share progress from workspace features and custom words', () => {
    const notesPath = HELP_PATHS.find(p => p.id === 'path-notes')!
    const wordsPath = HELP_PATHS.find(p => p.id === 'path-words-share')!

    const notesOff = summarizePath(notesPath, EMPTY_SETUP, 0, 1, { features: {} })
    expect(notesOff.doneCount).toBe(0)
    expect(notesOff.nextTopicId).toBe('note-time')

    const notesOn = summarizePath(notesPath, EMPTY_SETUP, 0, 1, {
      features: { timeTracking: true, measures: true, requirements: true },
    })
    expect(notesOn.doneCount).toBe(notesOn.trackableCount)
    expect(notesOn.nextTopicId).toBeNull()

    const wordsDone = summarizePath(
      wordsPath,
      {
        ...EMPTY_SETUP,
        lists: [{ name: 'Jobs', kind: 'job', one: 'job', many: 'jobs', description: 'Work orders', columns: ['Job'], stage: null, rules: [], forms: [] }],
      },
      0,
      1,
      { features: { stages: true } },
    )
    expect(wordsDone.doneCount).toBe(wordsDone.trackableCount)
    expect(wordsDone.nextTopicId).toBeNull()
  })
})
