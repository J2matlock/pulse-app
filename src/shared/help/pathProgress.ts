/**
 * Live progress tracking for "Build it yourself" DIY paths: inspects the
 * workspace's SetupSummary (and optional feature/word state) to tell which
 * build steps are already in place and which step comes next.
 */
import { FEATURES, isOn, type FeatureMap } from '../features'
import { GENERIC_VOCAB, type Vocab, type VocabKey } from '../vocab'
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

export interface PathProgressOptions {
  /** Path context (e.g. 'path-two-lists' expects a second list for 'list-new') */
  pathId?: string
  /** Current workspace feature switches, when available */
  features?: FeatureMap | null
  /** Current workspace custom words, when available */
  vocab?: Partial<Vocab> | null
}

function hasCustomWords(vocab: Partial<Vocab> | null | undefined, setup: SetupSummary): boolean {
  if (vocab) {
    for (const k of Object.keys(GENERIC_VOCAB) as VocabKey[]) {
      const term = vocab[k]
      if (term && (term.one !== GENERIC_VOCAB[k].one || term.many !== GENERIC_VOCAB[k].many)) {
        return true
      }
    }
  }
  return setup.lists.some(
    l => l.one.toLowerCase() !== GENERIC_VOCAB.record.one || l.many.toLowerCase() !== GENERIC_VOCAB.record.many,
  )
}

function hasCustomizedFeatures(features: FeatureMap | null | undefined, setup: SetupSummary): boolean {
  if (features && FEATURES.some(f => isOn(features, f.key) !== f.blankDefault)) {
    return true
  }
  return (
    setup.lists.some(l => !!l.stage || (l.links?.length ?? 0) > 0 || l.forms.length > 0) ||
    setup.letters.length > 0
  )
}

/**
 * Returns whether a topic's concrete workspace artifact already exists, or null
 * when the topic is advice/design rather than an observable milestone.
 */
export function pathStepDone(
  topicId: string,
  setup: SetupSummary,
  rowsCount: number,
  listCount: number,
  opts?: PathProgressOptions,
): boolean | null {
  const lists = setup.lists
  const totalLists = Math.max(listCount, lists.length)
  const totalRows = Math.max(rowsCount, lists.reduce((n, l) => n + (l.ownRecords ?? l.records ?? 0), 0))
  const features = opts?.features

  switch (topicId) {
    case 'list-new':
      return opts?.pathId === 'path-two-lists' ? totalLists >= 2 : totalLists > 0
    case 'col-add':
      return lists.some(l => l.columns.length >= 2)
    case 'col-dropdown':
      return lists.some(l => (l.choices?.length ?? 0) > 0)
    case 'col-status':
      return lists.some(l => !!l.stage)
    case 'col-date':
      return lists.some(l => (l.dates?.length ?? 0) > 0 || l.rules.length > 0)
    case 'col-summary':
      return lists.some(l => (l.workedOut ?? []).some(w => w.kind === 'summary'))
    case 'col-calculated':
      return lists.some(l => (l.workedOut ?? []).some(w => w.kind === 'formula'))
    case 'rec-add':
      return totalRows > 0
    // Nothing in the setup says whether a spreadsheet was brought in, or a requirement set
    case 'import-spreadsheet':
    case 'req-setup':
      return null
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
    case 'stage-auto-overdue':
      return lists.some(l => l.rules.some(r => !!r.autoMove))
    case 'stage-auto-figure':
      return lists.some(l => (l.stage?.moves?.length ?? 0) > 0)
    case 'cl-template':
      return setup.checklists.length > 0
    case 'form-make':
      return lists.some(l => l.forms.length > 0)
    case 'form-also':
      return lists.some(l => l.forms.some(f => f.also.length > 0))
    case 'letter-template':
      return setup.letters.length > 0
    case 'report-new':
      return setup.reports.length > 0
    case 'report-pin':
      return setup.reports.some(r => !!r.pinned)
    case 'note-time':
      return isOn(features, 'timeTracking')
    case 'note-measures':
      return isOn(features, 'measures')
    case 'report-totals':
      return totalLists > 0 && (isOn(features, 'timeTracking') || isOn(features, 'mileage') || isOn(features, 'measures'))
    case 'set-words':
      return hasCustomWords(opts?.vocab, setup)
    case 'list-settings':
      return lists.some(l => l.kind !== null || !!l.description?.trim() || l.one.toLowerCase() !== GENERIC_VOCAB.record.one)
    case 'set-features':
      return hasCustomizedFeatures(features, setup)
    default:
      return null
  }
}

export function summarizePath(
  path: HelpPath,
  setup: SetupSummary,
  rowsCount: number,
  listCount: number,
  opts?: Omit<PathProgressOptions, 'pathId'>,
): PathProgress {
  const stepOpts: PathProgressOptions = { ...opts, pathId: path.id }
  const steps: PathStepProgress[] = path.topics.map(topicId => ({
    topicId,
    done: pathStepDone(topicId, setup, rowsCount, listCount, stepOpts),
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
