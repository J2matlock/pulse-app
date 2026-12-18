import React, { useState } from 'react'
import { letterPartsToReview, PROFILE_HOLES, type EmptyProfileField } from '../../../shared/letterReview'
import type { PlaceholderProblem } from '../shared/UnknownPlaceholders'
import { SecondaryButton } from '../ui/Button'

/** Both letter editors review the current draft. An edit or a new draft cancels consent. */
export function useLetterReview(
  source: string, text: string | null, ref: React.RefObject<HTMLTextAreaElement | null>,
  unknown: string[], empty: EmptyProfileField[], problems: PlaceholderProblem[],
) {
  const [approved, setApproved] = useState<string | null>(null)
  if (approved !== null && approved !== text) setApproved(null)

  const draft = text ?? ''
  const parts = letterPartsToReview(source, draft, empty, unknown)
  const pending = {
    unknown: unknown.filter(tag => draft.includes(tag)),
    empty: empty.filter(field => draft.includes(PROFILE_HOLES[field])),
    problems: problems.filter(p => draft.includes(p.placeholder)),
  }

  function selectNext() {
    const box = ref.current
    if (!box) return
    const part = parts.find(p => p.start >= box.selectionEnd) ?? parts[0]
    if (!part) return
    box.setSelectionRange(part.start, part.end)
    box.focus()
  }

  const notice = parts.length > 0 && (
    <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-base text-amber-900 dark:text-amber-100">
      <p role="status">
        {parts.length === 1 ? 'One part needs review.' : `${parts.length} parts need review.`} Select each part, then type over it or delete it.
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2">
        <SecondaryButton onClick={selectNext}>Select next part</SecondaryButton>
        <label className="flex items-center gap-2 min-h-[44px] cursor-pointer">
          <input type="checkbox" className="h-5 w-5 shrink-0 focus-visible:ring-3 focus-visible:ring-blue-500"
            checked={approved === text} onChange={e => setApproved(e.target.checked ? text : null)} />
          Keep these parts as written when I print, copy or save
        </label>
      </div>
    </div>
  )
  return { pending, notice, blocked: parts.length > 0 && approved !== text }
}
