/**
 * Whether a column's values can go into a same-named column of another list
 * when a record is moved or copied there. Shared by the move itself (main) and
 * the dialog that says what carries over, so the two can't disagree.
 */
import { columnTraits } from './columnTraits'

/**
 * - `same`: the same kind of column; values go across as they are.
 * - `convert`: a different kind that takes typed values; each value goes across only
 *   if it fits there (a date in a date column, a number in a number column, one of a
 *   dropdown's choices), the others stay behind.
 * - `no`: nothing can go there, or come from there: the column works its value out (an auto number, an age,
 *   a summary), shows links or files, or holds a deadline's last-done date.
 */
export type CarryKind = 'same' | 'convert' | 'no'

export function carryKind(fromType: string, toType: string): CarryKind {
  const to = columnTraits(toType)
  const from = columnTraits(fromType)
  if (!to.storesCells || !from.storesCells) return 'no'
  if (fromType === toType) return 'same'
  // Worked out by Pulse, or a deadline's last-done date: only the same kind of column
  // Nor from one: an auto number carried into a text column would come back over the text
  // that column held before, on a move back ("ABC-123" lost to "J-0042")
  if (to.readOnly || !to.typed || from.readOnly || !from.typed) return 'no'
  return 'convert'
}
