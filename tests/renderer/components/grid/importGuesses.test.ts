import { describe, it, expect } from 'vitest'
import { planImport, needsAdvancedFor, newDateColumns, guessDateAnswers, contactNoteTypes, NEEDS_ADVANCED_REASON } from '../../../../src/renderer/components/grid/importGuesses'
import type { ImportPreview, ColumnMapping } from '../../../../src/renderer/components/grid/importWizardShared'
import type { Column } from '../../../../src/shared/types'

function preview(over: Partial<ImportPreview> = {}): ImportPreview {
  return {
    previewId: 'a'.repeat(64), sheets: ['Sheet1'], activeSheet: 0,
    headers: ['First Name', 'Last Name', 'DOB', 'Phone', 'Last visit', 'Annual review', 'Notes'],
    rows: [['Maria', 'Garcia', '1980-01-02', '(555) 123-4567', '2026-09-01', '2026-03-04', 'Prefers mornings']],
    detectedColumns: [
      { index: 0, originalName: 'First Name', detectedType: 'text', samples: ['Maria'] },
      { index: 1, originalName: 'Last Name', detectedType: 'text', samples: ['Garcia'] },
      { index: 2, originalName: 'DOB', detectedType: 'date', samples: ['1980-01-02'] },
      { index: 3, originalName: 'Phone', detectedType: 'phone', samples: ['(555) 123-4567'] },
      { index: 4, originalName: 'Last visit', detectedType: 'date', samples: ['2026-09-01'] },
      { index: 5, originalName: 'Annual review', detectedType: 'date', samples: ['2026-03-04'] },
      { index: 6, originalName: 'Notes', detectedType: 'text', samples: ['Prefers mornings'] },
    ],
    detectedHeaderRow: 0, headerDetectionConfidence: 'high', rawRowCount: 81, dataRowCount: 80,
    ...over,
  }
}

const nameCol = { id: 7, name: 'Name', column_type: 'text', is_name_column: 1 } as Column
/** What autoMatchColumns gives a fresh list: the name column takes the first file column, the rest are new */
const detected: ColumnMapping[] = [
  { sourceIndex: 0, action: 7 },
  ...[1, 2, 3, 4, 5, 6].map(i => ({ sourceIndex: i, action: 'create' as const, newName: preview().headers[i] })),
]

describe('planImport', () => {
  it('puts first and last names together, keeps notes whole and types the new columns', () => {
    const plan = planImport(preview(), detected, [nameCol], 0)
    expect(plan.combineNames).toBe(true)
    expect(plan.mappings[0]).toEqual({ sourceIndex: 0, action: 7 })
    expect(plan.mappings[1]).toEqual({ sourceIndex: 1, action: 'skip' })
    expect(plan.mappings[6]).toEqual({ sourceIndex: 6, action: 'create', newName: 'Notes', newType: 'notes' })
    expect(plan.mappings[4]).toMatchObject({ action: 'create', newType: 'date' })
    expect(plan).toMatchObject({ cleanData: true, skipHiddenRows: false, flipNames: true, needsAdvanced: null })
  })

  it('a group word in front of the name columns still combines them', () => {
    const p = preview({ headers: ['Client First Name', 'Client Last Name'], detectedColumns: [
      { index: 0, originalName: 'Client First Name', detectedType: 'text', samples: ['Maria'] },
      { index: 1, originalName: 'Client Last Name', detectedType: 'text', samples: ['Garcia'] },
    ] })
    expect(planImport(p, detected.slice(0, 2), [nameCol], 0).combineNames).toBe(true)
  })

  it('a "Client ID" first in the file doesn\'t take the name: the whole name goes there, the ID gets its own column', () => {
    const p = preview({ headers: ['Client ID', 'First', 'Last'], detectedColumns: [
      { index: 0, originalName: 'Client ID', detectedType: 'text', samples: ['C-1'] },
      { index: 1, originalName: 'First', detectedType: 'text', samples: ['Maria'] },
      { index: 2, originalName: 'Last', detectedType: 'text', samples: ['Garcia'] },
    ] })
    // autoMatchColumns' fallback gives the name column to the first new column
    const fallback: ColumnMapping[] = [{ sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 'create', newName: 'First' }, { sourceIndex: 2, action: 'create', newName: 'Last' }]
    const plan = planImport(p, fallback, [nameCol], 0)
    expect(plan.combineNames).toBe(true)
    expect(plan.mappings).toEqual([
      { sourceIndex: 0, action: 'create', newName: 'Client ID', newType: 'text' },
      { sourceIndex: 1, action: 7 },
      { sourceIndex: 2, action: 'skip' },
    ])
  })

  it('a real name column in the file keeps the name, and first and last stay apart', () => {
    const p = preview({ headers: ['Client name', 'First', 'Last'], detectedColumns: [
      { index: 0, originalName: 'Client name', detectedType: 'text', samples: ['Maria Garcia'] },
      { index: 1, originalName: 'First', detectedType: 'text', samples: ['Maria'] },
      { index: 2, originalName: 'Last', detectedType: 'text', samples: ['Garcia'] },
    ] })
    const plan = planImport(p, [{ sourceIndex: 0, action: 7 }, { sourceIndex: 1, action: 'create', newName: 'First' }, { sourceIndex: 2, action: 'create', newName: 'Last' }], [nameCol], 0)
    expect(plan.combineNames).toBe(false)
    expect(plan.mappings.map(m => m.action)).toEqual([7, 'create', 'create'])
  })

  it('duplicates: none for an empty list, by name and birth date when one comes in, by name otherwise', () => {
    expect(planImport(preview(), detected, [nameCol], 0).duplicateStrategy).toBe('none')
    expect(planImport(preview(), detected, [nameCol], 12).duplicateStrategy).toBe('name_and_dob')
    const noDob = detected.map(m => m.sourceIndex === 2 ? { sourceIndex: 2, action: 'skip' as const } : m)
    expect(planImport(preview(), noDob, [nameCol], 12).duplicateStrategy).toBe('by_name')
  })

  it('prefers the first plain text column over a leading date or currency column when falling back to Name', () => {
    const p = preview({
      headers: ['Order Date', 'Amount', 'Subcontractor'],
      detectedColumns: [
        { index: 0, originalName: 'Order Date', detectedType: 'date', samples: ['2026-01-15'] },
        { index: 1, originalName: 'Amount', detectedType: 'currency', samples: ['$1,200.00'] },
        { index: 2, originalName: 'Subcontractor', detectedType: 'text', samples: ['Acme Plumbing'] },
      ],
    })
    const fallback: ColumnMapping[] = [
      { sourceIndex: 0, action: 7 },
      { sourceIndex: 1, action: 'create', newName: 'Amount' },
      { sourceIndex: 2, action: 'create', newName: 'Subcontractor' },
    ]
    const plan = planImport(p, fallback, [nameCol], 0)
    expect(plan.mappings).toEqual([
      { sourceIndex: 0, action: 'create', newName: 'Order Date', newType: 'date' },
      { sourceIndex: 1, action: 'create', newName: 'Amount', newType: 'currency' },
      { sourceIndex: 2, action: 7 },
    ])
  })
})

describe('when the quick path stops at a step', () => {
  it('a header row it isn\'t sure of', () => {
    expect(needsAdvancedFor(preview({ headerDetectionConfidence: 'low' }))).toBe('header')
    expect(needsAdvancedFor(preview({ headerDetectionConfidence: 'medium' }))).toBeNull()
  })

  it('a one- or two-column file with plain names on row 1 goes on, though it can\'t score as a header', () => {
    const two = preview({ headers: ['Name', 'Phone'], headerDetectionConfidence: 'low', detectedColumns: preview().detectedColumns.slice(0, 2) })
    expect(needsAdvancedFor(two)).toBeNull()
    expect(needsAdvancedFor({ ...two, headers: ['12', 'Phone'] })).toBe('header')
  })

  it('an empty first sheet in a file with more sheets, and a sheet with nothing in it', () => {
    expect(needsAdvancedFor(preview({ sheets: ['Cover', 'Data'], rows: [], dataRowCount: 0, detectedColumns: [] }))).toBe('sheet')
    expect(needsAdvancedFor(preview({ rows: [], dataRowCount: 0, detectedColumns: [] }))).toBe('noColumns')
  })

  it('says why in one sentence', () => {
    expect(NEEDS_ADVANCED_REASON.header).toMatch(/^We weren't sure which row has the column names\./)
  })
})

describe('the dates the import makes', () => {
  it('keyed by place in the file and guessed from their names', () => {
    const plan = planImport(preview(), detected, [nameCol], 0)
    expect(newDateColumns(plan.mappings, preview())).toEqual([{ id: 2, name: 'DOB' }, { id: 4, name: 'Last visit' }, { id: 5, name: 'Annual review' }])
    expect(guessDateAnswers(plan.mappings, preview())).toEqual({
      2: { repeat: 'no' },
      4: { repeat: 'every', n: 1, unit: 'months' },
      5: { repeat: 'every', n: 1, unit: 'years' },
    })
  })

  it('a Last Contact column follows the contact note types there are (persona study R4)', () => {
    const p = preview({ headers: ['First Name', 'Last Name', 'DOB', 'Phone', 'Last Contact', 'Annual review', 'Notes'] })
    const withName = { ...p, detectedColumns: p.detectedColumns.map(c => c.index === 4 ? { ...c, originalName: 'Last Contact' } : c) }
    const det = detected.map(m => m.sourceIndex === 4 ? { ...m, newName: 'Last Contact' } : m)
    const plan = planImport(withName, det, [nameCol], 0)
    const types = [{ key: 'note' }, { key: 'email' }, { key: 'visit' }, { key: 'phone' }, { key: 'meeting', is_archived: 1 }]
    const answers = guessDateAnswers(plan.mappings, withName, types)
    expect(answers[4]).toEqual({ repeat: 'every', n: 1, unit: 'months', followsNotes: ['visit', 'phone', 'email'] })
    expect(answers[5]!.followsNotes).toBeUndefined()
    // Without note types, or none that are contacts, nothing follows
    expect(guessDateAnswers(plan.mappings, withName)[4]!.followsNotes).toBeUndefined()
    expect(guessDateAnswers(plan.mappings, withName, [{ key: 'inspection' }])[4]!.followsNotes).toBeUndefined()
    expect(contactNoteTypes(types)).toEqual(['visit', 'phone', 'email'])
  })

  it('reads the dates the preview parsed: mostly future is a due date (persona study R4)', () => {
    const future = ['2099-12-04', '2099-11-27', '2099-01-02', '2099-03-04', '2020-01-01']
    const p = preview()
    const withDates = preview({ detectedColumns: p.detectedColumns.map(c => c.index === 5 ? { ...c, dateValues: future } : c) })
    const plan = planImport(withDates, detected, [nameCol], 0)
    expect(guessDateAnswers(plan.mappings, withDates)[5]).toEqual({ repeat: 'due' })
  })
})
