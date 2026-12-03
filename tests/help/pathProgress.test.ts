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

  it('tracks progressive completion as lists, columns, records, links, forms, and reports are built', () => {
    const setup: SetupSummary = {
      lists: [
        {
          name: 'Units',
          kind: 'thing',
          one: 'unit',
          many: 'units',
          description: null,
          columns: ['Name', 'Paid through', 'Status'],
          dates: ['Paid through'],
          links: ['Customers'],
          records: 3,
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
    expect(pathStepDone('import-spreadsheet', setup, 3, 1)).toBe(true)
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
})
