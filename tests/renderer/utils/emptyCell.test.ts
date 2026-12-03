/** The record page's "(N filled)" counts only columns a person fills in, so it can say 0. */
import { describe, it, expect } from 'vitest'
import { isEmptyCell, isFilledIn } from '../../../src/renderer/utils/emptyCell'

describe('isFilledIn', () => {
  it('counts a typed-in column with a value, not an empty one', () => {
    expect(isFilledIn({ column_type: 'text' }, 'Ada')).toBe(true)
    expect(isFilledIn({ column_type: 'text' }, '')).toBe(false)
    expect(isFilledIn({ column_type: 'date' }, null)).toBe(false)
  })

  it('never counts worked-out columns, which are never "empty" either', () => {
    for (const t of ['link', 'file_count', 'summary', 'formula', 'age_from_dob', 'calculated_days', 'deadline', 'auto_number'] as const) {
      expect(isFilledIn({ column_type: t }, null)).toBe(false)
      expect(isEmptyCell({ column_type: t }, null)).toBe(false)
    }
  })
})
