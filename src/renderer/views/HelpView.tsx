/**
 * HelpView: the Help page, the large form of the help box. Ask a question in
 * your own words, follow a "Build it yourself" path, browse every topic by
 * area, or take the tour. Topics open in the help window, so there is one
 * place that answers; the old FAQ is folded into the topics.
 */
import React, { useMemo } from 'react'
import { BookOpen, Sparkles, ShieldCheck, Heart } from 'lucide-react'
import { useVocab } from '../hooks/useVocab'
import { IPC } from '../../shared/ipc-channels'
import { SUPPORT_PROJECT_URL } from '../../shared/constants'
import { safeInvoke } from '../utils/safeInvoke'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useHelpStore } from '../stores/helpStore'
import { pulseEvents } from '../events'
import { isOn } from '../../shared/features'
import { helpOffer, suggestionMessage } from '../../shared/featureSuggestions'
import { HELP_TOPICS } from '../../shared/help/topics'
import { HELP_AREAS, HELP_AREA_LABELS, type HelpTopic } from '../../shared/help/types'
import { PurposeLine } from '../components/shared/PurposeLine'
import { Tooltip } from '../components/shared/Tooltip'
import { FeatureOffer } from '../components/shared/FeatureOffer'
import { SecuritySummaryDialog } from '../components/shared/SecuritySummaryDialog'
import { HelpAsk } from '../components/help/HelpAsk'
import { BuildPathsSection } from '../components/help/BuildPathsSection'
import { SetupSection } from '../components/help/SetupSection'
import { PipMascot, type PipMood } from '../components/help/PipMascot'
import { useHelpResults } from '../components/help/helpSearch'
import { tourGuideSteps } from '../components/help/tourGuide'

const LINK = 'hit-44 inline-flex items-center gap-2 text-base text-blue-700 dark:text-blue-300 underline hover:no-underline rounded-lg focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500'

export default function HelpView(): React.ReactElement {
  const { t, f } = useVocab(null)
  const features = useWorkspaceStore(s => s.features)
  const query = useHelpStore(s => s.query)
  const hasLists = useHelpStore(s => s.setup.lists.length > 0)
  const windowShowingSetup = useHelpStore(s => s.open && !s.minimized && !s.topicId && !s.noteDraft)
  const pipFlash = useHelpStore(s => s.pipFlash)
  const { setQuery, openTopic, startSteps, loadRuntime } = useHelpStore.getState()
  const [showSecuritySummary, setShowSecuritySummary] = React.useState(false)
  const searching = query.trim().length > 0
  const hits = useHelpResults(query)
  // This setup's own topics are searched here too
  React.useEffect(() => { void loadRuntime() }, [loadRuntime])

  const pipMood = (
    pipFlash ? pipFlash :
    searching && hits.length === 0 ? 'puzzled' :
    searching ? 'listening' :
    !hasLists ? 'welcome' :
    'idle'
  ) as PipMood
  const pipSpeech =
    pipFlash ? 'Nice! That is all set up for you.' :
    searching && hits.length === 0 ? 'Hmm, I did not spot that wording yet — try a shorter phrase or pick a Build it yourself path below.' :
    searching ? `Found ${hits.length} close ${hits.length === 1 ? 'answer' : 'answers'} as you type.` :
    !hasLists ? "Hi, I'm Pip! Brand-new workspace? Follow the step-by-step launchpad below, pick a goal, or click Take the tour." :
    "Hi, I'm Pip! Ask in plain words, check This setup below for how your workflows run, or click Take the tour."

  // A search for a switched-off feature says so first, with a way to turn it on (Q1b)
  const suggested = useMemo(
    () => searching ? helpOffer(query, f, hits.find(h => !h.readyMade)?.topic.feature, k => !isOn(features, k)) : null,
    [searching, query, f, features, hits],
  )

  const isOff = (topic: HelpTopic) => !!topic.feature && !isOn(features, topic.feature)
  const offTopics = HELP_TOPICS.filter(isOff)

  function startTour() {
    const steps = tourGuideSteps()
    if (steps.length > 0) startSteps('The tour of Pulse', steps)
  }

  const topicButton = (topic: HelpTopic) => (
    <li key={topic.id}>
      <button type="button" onClick={() => openTopic(topic.id)} data-help-topic={topic.id}
        className="hit-44 w-full text-left px-4 py-2 text-base text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/50 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-lg"
        style={{ minHeight: 44 }}>
        {f(topic.title)}
      </button>
    </li>
  )

  return (
    <div className="h-full overflow-y-auto bg-slate-50 dark:bg-slate-900">
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-6">
        <div>
          <div className="flex items-center gap-3">
            <BookOpen className="w-6 h-6 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <h1 className="text-2xl font-semibold text-slate-800 dark:text-slate-100">Help Center</h1>
          </div>
          <PurposeLine className="mt-1">Ask in your own words, or pick a topic below. F1 opens the same box from anywhere.</PurposeLine>
        </div>

        <div className="bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 p-4 space-y-4">
          <PipMascot
            mood={pipMood}
            speech={pipSpeech}
          />
          {suggested && (
            <div className="mb-3">
              <FeatureOffer feature={suggested} always message={f(suggestionMessage(suggested, 'help'))} />
            </div>
          )}
          <HelpAsk query={query} onQuery={setQuery} onPick={(id, section) => openTopic(id, section)} autoFocus />
        </div>

        {!searching && (
          <>
            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap">
              <button type="button" className={LINK} onClick={startTour}>
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                Take the tour
              </button>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <button type="button" className={LINK} onClick={() => pulseEvents.emit('whats-new:open')}>
                What&apos;s new
              </button>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <Tooltip content={`A one-page, plain-English summary of how Pulse protects ${t('record')} information, for your supervisor or IT`}>
                <button type="button" className={LINK} onClick={() => setShowSecuritySummary(true)}>
                  <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                  Security and privacy summary
                </button>
              </Tooltip>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <Tooltip content="Voluntary sponsorship to support ongoing open-source development">
                <button type="button" className={LINK} onClick={() => void safeInvoke(IPC.APP_OPEN_EXTERNAL, SUPPORT_PROJECT_URL)}>
                  <Heart className="w-4 h-4" aria-hidden="true" />
                  Support development
                </button>
              </Tooltip>
            </div>

            {hasLists && !windowShowingSetup && <SetupSection startOpen />}

            <BuildPathsSection />

            {HELP_AREAS.map(area => {
              const topics = HELP_TOPICS.filter(tp => tp.area === area && !isOff(tp))
              if (topics.length === 0) return null
              return (
                <section key={area} aria-labelledby={`help-area-${area}`} className="space-y-1">
                  <h2 id={`help-area-${area}`} className="text-base font-semibold text-slate-600 dark:text-slate-300 px-1 pt-2">{f(HELP_AREA_LABELS[area])}</h2>
                  <ul className="bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-700">
                    {topics.map(topicButton)}
                  </ul>
                </section>
              )
            })}

            {offTopics.length > 0 && (
              <section aria-labelledby="help-area-off" className="space-y-1">
                <h2 id="help-area-off" className="text-base font-semibold text-slate-600 dark:text-slate-300 px-1 pt-2">More features you can turn on</h2>
                <ul className="bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-700">
                  {offTopics.map(topicButton)}
                </ul>
              </section>
            )}
          </>
        )}
        <SecuritySummaryDialog open={showSecuritySummary} onClose={() => setShowSecuritySummary(false)} />
        <div className="h-8" />
      </div>
    </div>
  )
}
