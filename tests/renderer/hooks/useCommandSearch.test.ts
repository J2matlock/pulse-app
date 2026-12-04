/**
 * @vitest-environment jsdom
 */
/** Ctrl+K's records in the open list match what the list shows: a link by its records' names, never their ids. */
import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useMatchedRecords } from '../../../src/renderer/hooks/useCommandSearch'
import { LINK_FIELD_SEP, LINK_ITEM_SEP } from '../../../src/shared/links'
import type { Column, GridRow } from '../../../src/shared/types'

const columns = [
  { id: 1, grid_id: 3, name: 'Name', column_type: 'text', is_name_column: 1, config: '{}' },
  { id: 2, grid_id: 3, name: 'Unit', column_type: 'link', config: '{"link_type_id":5,"direction":"forward"}' },
  { id: 3, grid_id: 3, name: 'Address', column_type: 'address', config: '{}' },
] as Column[]
const link = (...items: Array<[number, string]>) => items.map(([id, name]) => `${id}${LINK_FIELD_SEP}${name}`).join(LINK_ITEM_SEP)
const rows = [
  { row_id: 1, col_1: 'Ada', col_2: link([1234, 'Unit 7']), col_3: '5 Elm St' },
  { row_id: 2, col_1: 'Bo', col_2: link([9, 'Locker 12']), col_3: '' },
] as unknown as GridRow[]

const names = (query: string) => renderHook(() => useMatchedRecords(query, rows, columns)).result.current.rows.map(r => r.row_id)

describe('useMatchedRecords', () => {
  it('finds a record by a linked record\'s name', () => {
    expect(names('Locker')).toEqual([2])
    expect(names('Unit 7')).toEqual([1])
  })

  it('never by the hidden id inside a link cell', () => {
    expect(names('1234')).toEqual([])
  })

  it('still finds other shown details', () => {
    expect(names('Elm')).toEqual([1])
  })
})

describe('useMatchedRecords reads money and phone numbers as the list search does', () => {
  const cols = [
    { id: 1, grid_id: 3, name: 'Name', column_type: 'text', is_name_column: 1, config: '{}' },
    { id: 4, grid_id: 3, name: 'Phone', column_type: 'phone', config: '{}' },
    { id: 5, grid_id: 3, name: 'Balance', column_type: 'currency', config: '{}' },
  ] as Column[]
  const people = [
    { row_id: 1, col_1: 'Ada', col_4: '(555) 555-0113', col_5: '' },
    { row_id: 2, col_1: 'Bo', col_4: '', col_5: '1200' },
  ] as unknown as GridRow[]
  const found = (query: string) => renderHook(() => useMatchedRecords(query, people, cols)).result.current.rows.map(r => r.row_id)

  it('finds a phone number by its digits', () => {
    expect(found('5550113')).toEqual([1])
  })

  it('finds an amount written plain, with a dollar sign or with commas', () => {
    expect(found('1200')).toEqual([2])
    expect(found('$1,200')).toEqual([2])
    expect(found('$1,200.00')).toEqual([2])
  })
})
