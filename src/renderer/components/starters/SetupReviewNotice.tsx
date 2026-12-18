import React from 'react'
import type { SetupReview } from '../../../shared/starters/update'

interface Props {
  review: SetupReview
  madeFor?: string | null
  terms?: string | null
  reviewed?: string
  onReview: (token?: string) => void
}

/** Both adding a file and updating from it can affect future exports. */
export function SetupReviewNotice({ review, madeFor, terms, reviewed, onReview }: Props): React.ReactElement {
  const { currentName, currentTerms, token } = review
  const description = React.useId()
  return (
    <section className="rounded-lg border border-amber-400 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 px-4 pt-3 pb-1 text-base text-amber-950 dark:text-amber-100 space-y-2 break-words">
      <h3 className="font-semibold">Check this file before you continue</h3>
      {currentName && currentName !== madeFor && (
        madeFor
          ? <p id={`${description}-name`}>This changes the name under “Made for” from <bdi>{currentName}</bdi> to <bdi>{madeFor}</bdi>.</p>
          : <p id={`${description}-name`}>This file has no name under “Made for”. Your setup will still say <bdi>{currentName}</bdi>. If you expected a file made for you, cancel and check with the person who sent it.</p>
      )}
      {currentTerms && terms && currentTerms !== terms && (
        <>
          <p id={`${description}-terms`}>The license terms in this file will replace the ones saved in Pulse.</p>
          <details>
            <summary className="cursor-pointer min-h-11 py-2 rounded-lg underline focus-visible:outline-3 focus-visible:outline-offset-2">Read your current terms</summary>
            <p tabIndex={0} className="max-h-40 overflow-y-auto whitespace-pre-line rounded-lg focus-visible:outline-3">{currentTerms}</p>
          </details>
        </>
      )}
      <p id={description}>Pulse uses one name and one set of terms for the whole workspace, including copies you save as template files.</p>
      <label className="flex items-center min-h-11 gap-3 font-medium cursor-pointer">
        <input type="checkbox" className="w-5 h-5 shrink-0 rounded-sm focus-visible:outline-3 focus-visible:outline-offset-2"
          aria-describedby={[
            currentName && currentName !== madeFor && `${description}-name`,
            currentTerms && terms && currentTerms !== terms && `${description}-terms`,
            description,
          ].filter(Boolean).join(' ')}
          checked={reviewed === token} onChange={e => onReview(e.target.checked ? token : undefined)} />
        I checked the name and terms and want to continue.
      </label>
    </section>
  )
}
