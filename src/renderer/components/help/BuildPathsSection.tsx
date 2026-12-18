/**
 * "Build it yourself" interactive checklist: reads workspace progress from
 * SetupSummary so each path shows what is already built, offers a step-by-step
 * starter launchpad and goal picker, and lets the user jump straight into
 * the next "Show me" guide or optional "Do this step for me" action.
 */
import React, { useEffect, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, Circle, Compass, MousePointer2, Route, Wand2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { FEATURES, isOn } from '../../../shared/features'
import { useVocab } from '../../hooks/useVocab'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { useHelpStore } from '../../stores/helpStore'
import { useGridStore } from '../../stores/gridStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { HELP_PATHS, helpTopic } from '../../../shared/help/topics'
import { summarizePath } from '../../../shared/help/pathProgress'
import type { SetupSummary } from '../../../shared/help/setup'
import type { GuideQuickAction } from '../../../shared/help/types'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { EverydayModeBanner } from './everydayModeHelp'
import { currentSession } from '../../utils/workspaceSession'
import { changesSetup, runQuickAction } from './quickActions'

interface Props {
  compact?: boolean
  startOpen?: boolean
}

/** The launchpad's steps, in order; any after the first can be skipped */
const LAUNCHPAD_STEPS = ['list', 'columns', 'stages', 'rule', 'link', 'form', 'output'] as const
type LaunchpadStepId = (typeof LAUNCHPAD_STEPS)[number]

/** Steps the person said they don't need, kept on this computer (cleared by "Erase everything" with the other pulse-* keys) */
const SKIPPED_KEY = 'pulse-launchpad-skipped'

function readSkipped(): Set<LaunchpadStepId> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(SKIPPED_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? LAUNCHPAD_STEPS.filter(id => raw.includes(id)) : [])
  } catch {
    return new Set()
  }
}

function writeSkipped(skipped: ReadonlySet<LaunchpadStepId>): void {
  try { window.localStorage.setItem(SKIPPED_KEY, JSON.stringify([...skipped])) } catch { /* private mode or full: the skip lasts this session */ }
}

interface LaunchpadNextStep {
  /** null once every step is done or skipped */
  id: LaunchpadStepId | null
  label: string
  description: string
  topicId: string
  quickAction: GuideQuickAction | null
}

const GOAL_CARDS = [
  {
    id: 'customers-payments',
    title: 'Track charges, payments and who owes',
    description: 'Keep people in one {list} and payments in a linked {list}; totals and what is still owed work themselves out.',
    topicId: 'start-blueprint-customers-payments',
  },
  {
    id: 'renewals',
    title: 'Track renewals & expirations',
    description: 'Put one Date column per deadline with color warnings before it comes due.',
    topicId: 'start-blueprint-renewals',
  },
  {
    id: 'board',
    title: 'Schedule jobs on a board',
    description: 'Move jobs step by step across {stage:many} on a visual Board.',
    topicId: 'start-blueprint-pipeline',
  },
  {
    id: 'papers',
    title: 'Keep staff or equipment papers',
    description: 'Bring in an existing spreadsheet and turn dates into renewal reminders.',
    topicId: 'start-blueprint-spreadsheet',
  },
  {
    id: 'worked-out',
    title: 'Work out totals and numbers',
    description: 'Let a column add, subtract or count for you: a balance, days since, a total of linked {record:many}.',
    topicId: 'col-calculated',
  },
  {
    id: 'letters',
    title: 'Send letters filled in for each {record}',
    description: 'Write a letter once and Pulse fills in names, dates and amounts every time.',
    topicId: 'letter-template',
  },
  {
    id: 'checklists',
    title: 'Keep a checklist of steps',
    description: 'A list of steps to tick off on each {record}, which can come back on a schedule.',
    topicId: 'cl-template',
  },
  {
    id: 'words',
    title: 'Use your own words',
    description: 'Call {record:many}, {list:many} and notes what you call them at work.',
    topicId: 'set-words',
  },
  {
    id: 'dashboard',
    title: 'Choose what the dashboard shows',
    description: 'Pick the cards you see first each morning, and their order.',
    topicId: 'dash-customize',
  },
] as const

const LINK = 'hit-44 text-left text-base text-blue-700 dark:text-blue-300 underline hover:no-underline rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500'

function nextLaunchpadStep(setup: SetupSummary, listCount: number, skipped: ReadonlySet<LaunchpadStepId> = new Set()): LaunchpadNextStep {
  const totalLists = Math.max(listCount, setup.lists.length)
  const hasKeyColumns = setup.lists.some(l => l.columns.length >= 2)
  const hasStage = setup.lists.some(l => !!l.stage)
  const hasRules = setup.lists.some(l => l.rules.length > 0)
  const hasLinks = setup.lists.some(l => (l.links?.length ?? 0) > 0)
  const hasForms = setup.lists.some(l => l.forms.length > 0)
  const hasOutputs = setup.letters.length > 0 || setup.reports.length > 0

  if (totalLists === 0) {
    return {
      id: 'list',
      label: 'Step 1 of 7: Make your first {list}',
      description: 'Start with one {list} for the main people, things, or jobs you track.',
      topicId: 'list-new',
      quickAction: { kind: 'create-starter-list', summary: 'Create a starter {list} for you right now.' },
    }
  }
  if (!hasKeyColumns && !skipped.has('columns')) {
    return {
      id: 'columns',
      label: 'Step 2 of 7: Add your key columns',
      description: 'Add columns for dates, amounts, phone numbers, or other details you keep.',
      topicId: 'col-add',
      quickAction: { kind: 'add-date-column', summary: 'Add a Due date column to your {list}.' },
    }
  }
  if (!hasStage && !skipped.has('stages')) {
    return {
      id: 'stages',
      label: 'Step 3 of 7: Add status {stage:many} & a board',
      description: 'Track where each {record} stands (New, Waiting, Done) and view it as a board.',
      topicId: 'stage-setup',
      quickAction: { kind: 'add-stage-column', summary: 'Turn on Stages and board and add a starter Status column.' },
    }
  }
  if (!hasRules && !skipped.has('rule')) {
    return {
      id: 'rule',
      label: 'Step 4 of 7: Add your first deadline rule',
      description: 'Make due dates change color ahead of time and show up on your Dashboard.',
      topicId: 'dl-add-rule',
      quickAction: { kind: 'open-deadline-rule', summary: 'Open the rule editor, adding a Due date column if needed.' },
    }
  }
  if (!hasLinks && !skipped.has('link')) {
    return {
      id: 'link',
      label: 'Step 5 of 7: Link a sub-{list}',
      description: 'Connect a second {list} (like payments, jobs, or inspections) to each {record}.',
      topicId: 'link-setup',
      quickAction: { kind: 'open-link-setup', summary: 'Turn on Linked lists and open Link setup.' },
    }
  }
  if (!hasForms && !skipped.has('form')) {
    return {
      id: 'form',
      label: 'Step 6 of 7: Make a one-step form',
      description: 'Create a clean form to add or update {a record} in one step.',
      topicId: 'form-make',
      quickAction: { kind: 'open-new-form', summary: 'Turn on Forms and open the new form builder.' },
    }
  }
  if (!hasOutputs && !skipped.has('output')) {
    return {
      id: 'output',
      label: 'Step 7 of 7: Add a letter or report',
      description: 'Turn your setup into printable letters or summary reports.',
      topicId: 'report-new',
      quickAction: { kind: 'open-new-report', summary: 'Open the report builder to create a new report.' },
    }
  }
  return {
    id: null,
    label: skipped.size > 0 ? 'All 7 starter steps are done or skipped' : 'All 7 starter building blocks are in place',
    description: skipped.size > 0
      ? 'Pick a goal below, or ask Pip about anything else you want to add.'
      : 'You have lists, columns, stages, rules, links, forms, and outputs ready to refine.',
    topicId: 'report-new',
    quickAction: null,
  }
}

export function BuildPathsSection({ compact = false, startOpen = false }: Props): React.ReactElement {
  const { f } = useVocab(null)
  const everydayMode = useEverydayMode()
  const setup = useHelpStore(s => s.setup)
  const features = useWorkspaceStore(s => s.features)
  const vocab = useWorkspaceStore(s => s.vocab)
  // Made-up sample records don't count as having added one
  const rowsCount = useGridStore(s => s.rows.filter(r => !(r.row_id in s.sampleRows)).length)
  const listCount = useGridStore(s => s.grids?.length ?? 0)
  const { openTopic, startGuide, flashPip } = useHelpStore.getState()
  const [open, setOpen] = useState(startOpen)
  const [quickBusy, setQuickBusy] = useState(false)
  const [quickDone, setQuickDone] = useState<string | null>(null)
  const [skipped, setSkipped] = useState<Set<LaunchpadStepId>>(readSkipped)

  useEffect(() => {
    if (startOpen) setOpen(true)
  }, [startOpen])

  const totalLists = Math.max(listCount, setup.lists.length)
  const hasRules = setup.lists.some(l => l.rules.length > 0)
  const hasForms = setup.lists.some(l => l.forms.length > 0)
  const nextStep = nextLaunchpadStep(setup, listCount, skipped)
  // The second list is part of step 5. Keep the remaining steps available even after a rule exists.
  const laterStep = nextStep.id === 'link' || nextStep.id === 'form' || nextStep.id === 'output'
  const [showSteps, setShowSteps] = useState(false)
  const showLaunchpad = totalLists <= 1 || (!hasRules && !hasForms) || laterStep || skipped.size > 0 || showSteps

  function skip(id: LaunchpadStepId | null) {
    if (!id) return
    const next = new Set(skipped).add(id)
    setSkipped(next)
    writeSkipped(next)
    setQuickDone(null)
  }

  function unskip() {
    const none = new Set<LaunchpadStepId>()
    setSkipped(none)
    writeSkipped(none)
  }

  async function runLaunchpadQuick(action: GuideQuickAction) {
    const active = currentSession()
    setQuickBusy(true)
    setQuickDone(null)
    try {
      const res = await runQuickAction(action)
      if (!active()) return
      if (res.ok) {
        flashPip('thumbs-up', 1800)
        setQuickDone(res.message)
        toast.success(res.message)
      } else {
        toast.error(res.message)
      }
    } finally {
      setQuickBusy(false)
    }
  }

  const launchpadCard = !showLaunchpad ? (
    <SecondaryButton onClick={() => setShowSteps(true)}>Show all setup steps and goals</SecondaryButton>
  ) : (
    <div
      data-testid="diy-launchpad"
      className="rounded-lg border-2 border-blue-200 dark:border-blue-700 bg-blue-50/70 dark:bg-slate-800 p-4 space-y-3"
    >
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-50 flex items-center gap-2">
          <Wand2 className="w-4 h-4 text-blue-700 dark:text-blue-300 shrink-0" aria-hidden="true" />
          <span>Build your own setup, step by step</span>
        </h3>
        <p className="text-base font-medium text-blue-800 dark:text-blue-200">{f(nextStep.label)}</p>
        <p className="text-base text-slate-700 dark:text-slate-200">{f(nextStep.description)}</p>
      </div>
      {quickDone && (
        <p role="status" className="text-base rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-100 px-3 py-2">
          Done — {quickDone}
        </p>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        {nextStep.id && (
          <PrimaryButton
            size="compact"
            icon={<MousePointer2 className="w-4 h-4" />}
            onClick={() => startGuide(nextStep.topicId)}
          >
            Show me
          </PrimaryButton>
        )}
        {nextStep.quickAction && !(everydayMode && changesSetup(nextStep.quickAction.kind)) && (
          <>
            <SecondaryButton
              size="compact"
              disabled={quickBusy}
              onClick={() => void runLaunchpadQuick(nextStep.quickAction!)}
            >
              Do this step for me
            </SecondaryButton>
            <span className="text-base text-slate-700 dark:text-slate-200">{f(nextStep.quickAction.summary)}</span>
          </>
        )}
        {nextStep.id && nextStep.id !== 'list' && (
          // Not every setup needs a board, a link or a form: skipping moves on to the next step
          <button type="button" className={LINK} onClick={() => skip(nextStep.id)}>
            I don&apos;t need this, skip it
          </button>
        )}
        {skipped.size > 0 && (
          <button type="button" className={LINK} onClick={unskip}>
            Show skipped steps again
          </button>
        )}
      </div>
    </div>
  )

  const goalsBlock = showLaunchpad && (
    <div className="space-y-2" data-testid="diy-goal-picker">
      <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
        <Compass className="w-4 h-4 text-blue-700 dark:text-blue-300 shrink-0" aria-hidden="true" />
        <span>Build by picking a goal</span>
      </h3>
      <div className={compact ? 'grid gap-2 grid-cols-1' : 'grid gap-3 sm:grid-cols-2'}>
        {GOAL_CARDS.map(goal => (
          <button
            key={goal.id}
            type="button"
            onClick={() => openTopic(goal.topicId)}
            className="hit-44 w-full text-left rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-500 dark:hover:border-blue-400 hover:bg-blue-50/50 dark:hover:bg-slate-700/70 p-3 space-y-1 transition-colors focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          >
            <span className="block text-base font-semibold text-slate-900 dark:text-slate-50">{f(goal.title)}</span>
            <span className="block text-base text-slate-600 dark:text-slate-300">{f(goal.description)}</span>
          </button>
        ))}
      </div>
    </div>
  )

  const renderCard = (p: (typeof HELP_PATHS)[number]) => {
    const prog = summarizePath(p, setup, rowsCount, listCount, { features, vocab })
    const nextTopic = prog.nextTopicId ? helpTopic(prog.nextTopicId) : undefined
    const offFeature = nextTopic?.feature && !isOn(features, nextTopic.feature) ? nextTopic.feature : null
    const offFeatureDef = offFeature ? FEATURES.find(x => x.key === offFeature) : undefined
    const badge = prog.trackableCount === 0
      ? 'Design guide'
      : prog.doneCount === 0
        ? 'Ready to start'
        : prog.doneCount === prog.trackableCount
          ? `${prog.doneCount} of ${prog.trackableCount} in place`
          : `${prog.doneCount} of ${prog.trackableCount} done`

    return (
      <div key={p.id} data-build-path={p.id}
        className="bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2">
        <h3 className="flex items-start justify-between gap-2 flex-wrap text-base font-semibold text-slate-900 dark:text-slate-50">
          <span className="flex items-center gap-2">
            <Route className="w-4 h-4 text-blue-600 dark:text-blue-300 shrink-0" aria-hidden="true" />
            <span>{f(p.title)}</span>
          </span>
          <span className="text-base font-medium px-2 py-1 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
            {badge}
          </span>
        </h3>
        <p className="text-base text-slate-600 dark:text-slate-300">{f(p.intro)}</p>
        <ul className="space-y-1">
          {prog.steps.map(step => {
            const topic = helpTopic(step.topicId)
            if (!topic) return null
            return (
              <li key={step.topicId} className="flex items-center gap-2">
                {step.done ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-label="In place" />
                ) : (
                  <Circle className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" aria-hidden="true" />
                )}
                <button type="button" onClick={() => openTopic(step.topicId)} className={LINK}>
                  {f(topic.title)}
                </button>
              </li>
            )
          })}
        </ul>
        {nextTopic && (
          <div className="pt-1 flex items-center gap-2 flex-wrap">
            <SecondaryButton
              size="compact"
              icon={<MousePointer2 className="w-4 h-4" />}
              aria-label={`Next step: Show me ${f(nextTopic.title)}`}
              onClick={() => startGuide(nextTopic.id)}
            >
              Next step: Show me
            </SecondaryButton>
            {offFeature && offFeatureDef && !everydayMode && (
              <SecondaryButton
                size="compact"
                icon={<Wand2 className="w-4 h-4" />}
                disabled={quickBusy}
                onClick={() =>
                  void runLaunchpadQuick({
                    kind: 'enable-feature',
                    feature: offFeature,
                    featureKey: offFeature,
                    label: `Turn on ${offFeatureDef.label}`,
                    summary: `Turns on ${offFeatureDef.label} for this workspace.`,
                  })
                }
              >
                Turn on {f(offFeatureDef.label)}
              </SecondaryButton>
            )}
          </div>
        )}
      </div>
    )
  }

  if (compact) {
    return (
      <section aria-labelledby="help-build-paths" className="rounded-lg border border-slate-300 dark:border-slate-600">
        <h3 id="help-build-paths" className="text-base font-semibold">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
            className="min-h-11 w-full flex items-center gap-2 px-3 text-left text-slate-900 dark:text-slate-50 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          >
            {open ? <ChevronDown className="w-4 h-4" aria-hidden="true" /> : <ChevronRight className="w-4 h-4" aria-hidden="true" />}
            Build it yourself (step by step)
          </button>
        </h3>
        {open && (
          <div className="px-3 pb-3 space-y-3">
            <p className="text-base text-slate-700 dark:text-slate-200">
              {showLaunchpad
                ? 'Follow these in order to build a setup of your own. Steps light up green as you add each piece.'
                : 'Want to customize this setup or add something new? Green checks show what is already in place.'}
            </p>
            {everydayMode && <EverydayModeBanner />}
            {launchpadCard}
            {goalsBlock}
            <div className="space-y-2">
              {HELP_PATHS.map(renderCard)}
            </div>
          </div>
        )}
      </section>
    )
  }

  return (
    <section aria-labelledby="help-paths" className="space-y-3">
      <h2 id="help-paths" className="text-xl font-semibold text-slate-800 dark:text-slate-100">Build it yourself</h2>
      <p className="text-base text-slate-600 dark:text-slate-300">
        {showLaunchpad
          ? 'Follow these in order and you end up with a working setup of your own, the same pieces a template file brings.'
          : 'Want to customize this setup or add something new? Green checks show what is already in place.'}
      </p>
      {everydayMode && <EverydayModeBanner />}
      {launchpadCard}
      {goalsBlock}
      <div className="grid gap-3 sm:grid-cols-2">
        {HELP_PATHS.map(renderCard)}
      </div>
    </section>
  )
}
