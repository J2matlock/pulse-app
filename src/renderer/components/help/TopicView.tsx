/**
 * One help topic: what it is, the steps, "Take me there", "Show me",
 * optional "Do this step for me", and where a screen has choices, every one
 * of them explained.
 */
import React, { useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, MapPin, MousePointer2, Wand2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { useVocab } from '../../hooks/useVocab'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useGridStore } from '../../stores/gridStore'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { useHelpStore, findTopic, needStateFrom } from '../../stores/helpStore'
import { prereqWords, unmetPrereqs } from '../../../shared/help/needs'
import { modHelp } from '../../utils/keys'
import { FEATURES, isOn } from '../../../shared/features'
import { HELP_AREA_LABELS, TIP_WHEN_LABELS, type GuideQuickAction, type HelpPlace, type SectionKind } from '../../../shared/help/types'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { featureOnMessage } from '../shared/FeatureOffer'
import { EverydayModeBanner, isSetupBuilderTopic } from './everydayModeHelp'
import { bestGridForTopic, ensureFirstRecordOpen, gridNamed, placeHash, type GridFeatureNeed } from './findTarget'
import { faqFor } from './helpSearch'
import { catalogPage, catalogTopic } from '../../../shared/help/catalog'
import { SetupLibraryLink } from '../starters/SetupLibraryLink'
import { TopicSections } from './TopicSections'
import { useDelayedFlag } from '../../hooks/useBusyAction'
import { currentSession } from '../../utils/workspaceSession'
import { changesSetup, quickActionForNeed, runQuickAction } from './quickActions'

/**
 * "Take me there" keeps the current record open when possible. Never
 * read the previous list's rows while another list is loading.
 */
export async function goToPlace(place: HelpPlace, needs?: readonly GridFeatureNeed[], isCancelled?: () => boolean): Promise<boolean> {
  if (place.screen === 'profile') {
    if (!place.list && window.location.hash.startsWith('#/profile/')) return true
    const grid = place.list ? gridNamed(place.list) : bestGridForTopic([...(needs ?? []), 'recordPage'])
    if (place.list && !grid) return false
    return ensureFirstRecordOpen(grid?.id, isCancelled)
  }
  if (place.list) {
    const grid = gridNamed(place.list)
    if (!grid) return false
    if (useGridStore.getState().activeGridId !== grid.id) void useGridStore.getState().loadGrid(grid.id)
    if (place.screen === 'grid') { window.location.hash = '#/grid'; return true }
  } else if (place.screen === 'grid' && needs?.length) {
    const best = bestGridForTopic(needs)
    const gs = useGridStore.getState()
    if (best && best.id !== gs.activeGridId && (gs.activeGridId != null || gs.rows.length === 0)) {
      void gs.loadGrid(best.id)
    }
  }
  const hash = placeHash(place)
  if (!hash) return false
  window.location.hash = hash
  return true
}

const andWords = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

interface Props {
  topicId: string
  section: SectionKind | null
  onBack?: () => void
  onThinking?: (thinking: boolean) => void
}

export function TopicView({ topicId, section, onBack, onThinking }: Props): React.ReactElement | null {
  const { f, t } = useVocab(null)
  const features = useWorkspaceStore(s => s.features)
  const updateWorkspace = useWorkspaceStore(s => s.update)
  const { startGuide, flashPip } = useHelpStore.getState()
  const [moreOpen, setMoreOpen] = useState(false)
  const [listNameInput, setListNameInput] = useState('')
  const [quickBusy, setQuickBusy] = useState(false)
  const thinking = useDelayedFlag(quickBusy)
  useEffect(() => {
    if (!thinking || !onThinking) return
    onThinking(true)
    return () => onThinking(false)
  }, [thinking, onThinking])
  const [quickDone, setQuickDone] = useState<string | null>(null)
  const [quickError, setQuickError] = useState<string | null>(null)
  const setup = useHelpStore(s => s.setup)
  const rows = useGridStore(s => s.rows.length)
  const sidebarLists = useGridStore(s => s.grids?.length ?? 0)
  const everydayMode = useEverydayMode()
  const topic = findTopic(topicId)
  const heading = React.useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (!section) heading.current?.focus() }, [topicId, section])

  useEffect(() => {
    setQuickDone(null)
    setQuickError(null)
    setListNameInput('')
  }, [topicId])

  if (!topic) return null
  const catalogUrl = catalogTopic(topicId) === topic ? catalogPage(topicId) : undefined
  const off = topic.feature && !isOn(features, topic.feature) ? topic.feature : null
  // What it needs that isn't here yet (a list, a date column, a record …); a feature is said below
  const missing = unmetPrereqs(topic, needStateFrom(setup, features, rows, sidebarLists)).filter(p => 'need' in p)
  const firstMissingNeed = missing[0] && 'need' in missing[0] ? missing[0].need : null
  // Everyday mode hides every shortcut that changes setup; the banner offers the way to switch it off
  const offered = (action: GuideQuickAction | null | undefined): GuideQuickAction | null =>
    action && !(everydayMode && changesSetup(action.kind)) ? action : null
  const needQuickAction = offered(firstMissingNeed ? quickActionForNeed(firstMissingNeed) : null)
  // Once it has run, the shortcut goes: a second click would make a second list or column
  const topicQuickAction = quickDone ? null : offered(topic.quickAction)
  const showEverydayBanner = everydayMode && (isSetupBuilderTopic(topic, f) || !!off)
  const faq = faqFor(topic.id)

  async function turnOn(key: NonNullable<typeof off>) {
    try {
      const active = currentSession()
      await updateWorkspace({ features: { [key]: true } })
      if (!active()) return
      void useHelpStore.getState().loadRuntime()
      toast.success(featureOnMessage(key, f))
    } catch {
      toast.error("We couldn't turn that on. Try Settings → Words & features.")
    }
  }

  async function takeMeThere() {
    if (!topic) return
    const active = currentSession()
    const cancelled = () => !active() || !heading.current?.isConnected
    if (await goToPlace(topic.go, topic.needs, cancelled) || cancelled()) return
    if (topic.go.list && !gridNamed(topic.go.list)) toast(`There's no ${t('list')} called "${topic.go.list}" in this setup any more.`)
    else toast(`Add ${t('record', { article: true })} first; its page is where this is.`)
  }

  async function handleQuickAction(action: GuideQuickAction) {
    const active = currentSession()
    setQuickBusy(true)
    setQuickError(null)
    try {
      const res = await runQuickAction(action, {
        listName: action.kind === 'create-starter-list' ? listNameInput : undefined,
      })
      if (!active()) return
      if (res.ok) {
        setQuickDone(res.message)
        flashPip('thumbs-up', 1800)
        toast.success(res.message)
      } else {
        setQuickError(res.message)
        toast.error(res.message)
      }
    } finally {
      setQuickBusy(false)
    }
  }

  return (
    <article className="space-y-4" aria-labelledby={`help-topic-${topic.id}`}>
      {onBack && (
        <SecondaryButton size="compact" icon={<ArrowLeft className="w-4 h-4" />} onClick={onBack}>Back to the answers</SecondaryButton>
      )}
      <div>
        <p className="text-base text-slate-600 dark:text-slate-300">{f(HELP_AREA_LABELS[topic.area])}</p>
        <h2 ref={heading} tabIndex={-1} id={`help-topic-${topic.id}`} className="rounded-lg focus-visible:ring-3 focus-visible:ring-blue-500 text-xl font-semibold text-slate-900 dark:text-slate-50">{f(topic.title)}</h2>
      </div>
      {topic.intro.split(/\n\s*\n/).map((para, i) => (
        <p key={i} className="text-base leading-relaxed text-slate-800 dark:text-slate-100">{modHelp(f(para))}</p>
      ))}
      {(catalogUrl || topicId === 'start-template-file') && <SetupLibraryLink key={topicId} page={catalogUrl} />}
      {topic.when && (
        <p className="text-base text-slate-700 dark:text-slate-200"><span className="font-semibold">When you would do this: </span>{TIP_WHEN_LABELS[topic.when]}</p>
      )}

      {topic.fileOnly && (
        <p className="text-base rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950 text-slate-900 dark:text-slate-50 px-3 py-2">
          Only a template file brings this: there is no way to make it by hand in Pulse yet.
        </p>
      )}

      {showEverydayBanner && <EverydayModeBanner />}

      {off && (
        <div className="rounded-lg border border-slate-300 dark:border-slate-600 px-3 py-2 space-y-2">
          <p className="text-base text-slate-800 dark:text-slate-100">This is switched off right now.</p>
          {!everydayMode && (
            <PrimaryButton size="compact" onClick={() => void turnOn(off)}>Turn on {f(FEATURES.find(x => x.key === off)?.label ?? '')}</PrimaryButton>
          )}
        </div>
      )}

      {missing.length > 0 && (
        <div className="rounded-lg border border-slate-300 dark:border-slate-600 px-3 py-2 space-y-2" data-help-needs="">
          <p className="text-base text-slate-800 dark:text-slate-100">
            Before this, you need {f(andWords(missing.map(prereqWords)))} so the guide has something real to point at. &ldquo;Show me how to do that first&rdquo; shows you that, then carries on with this.
          </p>
          <div className="flex gap-2 flex-wrap">
            <PrimaryButton size="compact" icon={<MousePointer2 className="w-4 h-4" />} disabled={topic.guide.length === 0} onClick={() => startGuide(topic.id)}>Show me how to do that first</PrimaryButton>
            {needQuickAction && (
              <>
                <SecondaryButton size="compact" icon={<Wand2 className="w-4 h-4" />} disabled={quickBusy} onClick={() => void handleQuickAction(needQuickAction)}>
                  Set up a starter one for me
                </SecondaryButton>
                <p className="text-base text-slate-700 dark:text-slate-200">{f(needQuickAction.summary)}</p>
              </>
            )}
          </div>
        </div>
      )}

      {topic.steps.length > 0 && (
        <ol className="list-decimal pl-6 space-y-2 text-base leading-relaxed text-slate-800 dark:text-slate-100">
          {topic.steps.map((s, i) => <li key={i}>{modHelp(f(s))}</li>)}
        </ol>
      )}

      {topicQuickAction?.kind === 'create-starter-list' && (
        <div className="space-y-1">
          <label htmlFor={`help-quick-list-name-${topic.id}`} className="block text-base font-medium text-slate-700 dark:text-slate-200">
            Optional {t('list')} name
          </label>
          <input
            id={`help-quick-list-name-${topic.id}`}
            type="text"
            value={listNameInput}
            onChange={e => setListNameInput(e.target.value)}
            placeholder="Leave blank for a starter name"
            className="w-full min-h-11 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-base text-slate-900 dark:text-slate-50 focus:outline-hidden focus:ring-3 focus:ring-blue-500"
          />
        </div>
      )}

      {quickDone && (
        <div role="status" className="rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 px-3 py-2 space-y-2">
          <p className="text-base font-medium text-emerald-900 dark:text-emerald-100 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Done — want to see where it went?</span>
          </p>
          <p className="text-base text-emerald-900 dark:text-emerald-100">{quickDone}</p>
          <SecondaryButton size="compact" icon={<MapPin className="w-4 h-4" />} onClick={() => void takeMeThere()}>
            Show me where it went
          </SecondaryButton>
        </div>
      )}

      {quickError && (
        <p role="alert" className="text-base rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/60 text-red-900 dark:text-red-100 px-3 py-2">
          {quickError}
        </p>
      )}

      <div className="space-y-2">
        <div className="flex gap-2 flex-wrap">
          {topic.guide.length > 0 && (
            <PrimaryButton icon={<MousePointer2 className="w-4 h-4" />} onClick={() => startGuide(topic.id)}>Show me</PrimaryButton>
          )}
          {!off && (
            <SecondaryButton icon={<MapPin className="w-4 h-4" />} onClick={() => void takeMeThere()}>Take me there</SecondaryButton>
          )}
          {topicQuickAction && (
            <SecondaryButton icon={<Wand2 className="w-4 h-4" />} disabled={quickBusy} onClick={() => void handleQuickAction(topicQuickAction)}>
              {topicQuickAction.label ? f(topicQuickAction.label) : 'Do this step for me'}
            </SecondaryButton>
          )}
        </div>
        {topicQuickAction && (
          <p className="text-base text-slate-600 dark:text-slate-300">
            Optional shortcut: {f(topicQuickAction.summary)}
          </p>
        )}
      </div>

      {faq.length > 0 && (
        <section className="border-t border-slate-200 dark:border-slate-700 pt-4 space-y-2">
          <SecondaryButton size="compact" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)}>
            {moreOpen ? 'Less about this' : 'More about this'}
          </SecondaryButton>
          {moreOpen && faq.map(item => (
            <div key={item.id} className="space-y-2">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-50">{f(item.question)}</h3>
              <p className="text-base leading-relaxed text-slate-800 dark:text-slate-100">{modHelp(f(item.answer))}</p>
              {item.demo}
            </div>
          ))}
        </section>
      )}

      {/* The deeper parts, each opened on its own; the short version above stands without them */}
      <TopicSections topic={topic} initial={section} />
    </article>
  )
}
