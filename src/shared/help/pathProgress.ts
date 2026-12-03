/**
 * Live progress tracking for "Build it yourself" DIY paths: inspects the
 * workspace's SetupSummary to tell which build steps are already in place
 * and which step comes next.
 */
import type { SetupSummary } from './setup'
import type { HelpPath } from './types'

export interface PathStepProgress {
  topicId: string
  /** true = done, false = trackable and not yet done, null = guidance/informational */
  done: boolean | null
}

export interface PathProgress {
  doneCount: number
  trackableCount: number
  steps: PathStepProgress[]
  nextTopicId: string | null
}

/**
 * Returns whether a topic's concrete workspace artifact already exists, or null
 * when the topic is advice/settings rather than an observable structural milestone.
 */
export function pathStepDone(
  topicId: string,
  setup: SetupSummary,
  rowsCount: number,
  listCount: number,
): boolean | null {
  const lists = setup.lists
  const totalLists = Math.max(listCount, lists.length)
  const totalRows = Math.max(rowsCount, lists.reduce((n, l) => n + (l.records ?? 0), 0))

  switch (topicId) {
    case 'list-new':
      return totalLists > 0
    case 'col-add':
    case 'col-dropdown':
      return lists.some(l => l.columns.length >= 2)
    case 'col-status':
      return lists.some(l => !!l.stage)
    case 'col-date':
      return lists.some(l => (l.dates?.length ?? 0) > 0 || l.rules.length > 0)
    case 'import-spreadsheet':
    case 'rec-add':
      return totalRows > 0
    case 'dl-add-rule':
    case 'dl-make-rule':
      return lists.some(l => l.rules.length > 0)
    case 'dl-only-when':
      return lists.some(l => l.rules.some(r => !!r.when))
    case 'link-setup':
      return lists.some(l => (l.links?.length ?? 0) > 0)
    case 'stage-setup':
    case 'stage-board':
      return lists.some(l => !!l.stage)
    case 'stage-on-enter':
      return lists.some(l => !!l.stage?.stages.some(s => s.onEnter.length > 0))
    case 'cl-template':
      return setup.checklists.length > 0
    case 'form-make':
      return lists.some(l => l.forms.length > 0)
    case 'letter-template':
      return setup.letters.length > 0
    case 'report-new':
      return setup.reports.length > 0
    default:
      return null
  }
}

export function summarizePath(
  path: HelpPath,
  setup: SetupSummary,
  rowsCount: number,
  listCount: number,
): PathProgress {
  const steps: PathStepProgress[] = path.topics.map(topicId => ({
    topicId,
    done: pathStepDone(topicId, setup, rowsCount, listCount),
  }))
  const trackable = steps.filter(s => s.done !== null)
  const doneCount = trackable.filter(s => s.done === true).length
  const nextUnfinished = steps.find(s => s.done === false)?.topicId ?? null
  const nextTopicId = trackable.length === 0 ? (path.topics[0] ?? null) : nextUnfinished

  return {
    doneCount,
    trackableCount: trackable.length,
    steps,
    nextTopicId,
  }
}
