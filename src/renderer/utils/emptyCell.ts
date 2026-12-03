import { isNotTypedColumnType, type Column } from '../../shared/types'

/**
 * A typed-in column with nothing in it. Worked-out columns (age, days, links,
 * file counts) always have something to show, so they never count as empty.
 * Shared by the record page's details block and its "(4 filled)" title.
 */
export function isEmptyCell(col: Pick<Column, 'column_type'>, value: string | null | undefined): boolean {
  return (value == null || value === '') && !isNotTypedColumnType(col.column_type)
}

/**
 * A column a person types into that has something in it: the record page's
 * "(4 filled)". Worked-out columns (links, files, summaries, ages) don't count,
 * or the count could never be 0.
 */
export function isFilledIn(col: Pick<Column, 'column_type'>, value: string | null | undefined): boolean {
  return !isNotTypedColumnType(col.column_type) && !isEmptyCell(col, value)
}
