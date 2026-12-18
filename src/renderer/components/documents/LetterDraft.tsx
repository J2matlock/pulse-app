import React, { useMemo } from 'react'
import type { LetterTable } from '../../../shared/letterTable'
import { letterParts } from '../../../shared/letterParts'

/** Only the table rows need to stay on one line. Prose can still wrap normally. */
export function useLetterDraftLayout(text: string | null, tables: LetterTable[]) {
  const width = useMemo(() => {
    let longest = 0
    for (const table of tables) {
      if (table.empty) continue
      for (const row of table.text.split('\n')) longest = Math.max(longest, row.length)
    }
    return longest
  }, [tables])
  const columns = text === null ? 0 : width
  const changed = columns > 0 && text !== null &&
    letterParts(text, tables).filter(part => 'table' in part).length < tables.filter(t => !t.empty).length
  // Allow for the dialog and editor padding plus scrollbars. The dialog uses
  // the system font, so estimate its width here and use actual monospace
  // character widths on the editor. A narrow window scrolls just the draft.
  const maxWidth = columns ? `max(42rem, ${Math.ceil(columns * 0.625) + 8}rem)` : undefined
  const minWidth = columns ? `calc(${columns}ch + 4rem)` : undefined
  return { maxWidth, minWidth, changed }
}

export function LetterDraft({ layout, ...props }: React.ComponentPropsWithRef<'textarea'> & { layout: ReturnType<typeof useLetterDraftLayout> }): React.ReactElement {
  if (!layout.minWidth) return <textarea {...props} />
  const noteId = `${props.id}-table-note`
  return <>
    <div className="-mx-1 overflow-x-auto p-1">
      <textarea {...props} aria-describedby={layout.changed ? noteId : undefined} style={{ ...props.style, minWidth: layout.minWidth }} />
    </div>
    {layout.changed && (
      <p id={noteId} role="status" className="text-base text-amber-800 dark:text-amber-200">
        Edited tables appear as plain text in print and PDF. Check the amounts and totals after editing.
      </p>
    )}
  </>
}
