/**
 * The help window: inside the app, movable, resizable, minimisable to a
 * small bar and closable. It stays open while the person works (it isn't
 * modal), remembers its size and place, and steps aside while a guide runs so
 * it never covers what the guide points at.
 */
import React, { useEffect, useMemo } from 'react'
import { HelpCircle, Minus, X, ChevronUp, Grip } from 'lucide-react'
import { useHelpStore, findTopic, type HelpRect } from '../../stores/helpStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useVocab } from '../../hooks/useVocab'
import { isOn } from '../../../shared/features'
import { helpOffer, suggestionMessage } from '../../../shared/featureSuggestions'
import type { HelpScreen } from '../../../shared/help/types'
import { IconButton } from '../ui/Button'
import { LAYER } from '../ui/layers'
import { FeatureOffer } from '../shared/FeatureOffer'
import { HelpAsk } from './HelpAsk'
import { SetupSection } from './SetupSection'
import { BuildPathsSection } from './BuildPathsSection'
import { HelpNoteEditor } from './HelpNoteEditor'
import { PipMascot, type PipMood } from './PipMascot'
import { TopicView } from './TopicView'
import { useHereScreen } from './findTarget'
import { topicsForScreen, useHelpResults, searchSpeech } from './helpSearch'
import { clampBox, EDGE } from './guidePlacement'

const MIN_W = 340
const MIN_H = 320
const KEY_STEP = 24

export function defaultRect(vw: number, vh: number): HelpRect {
  const w = Math.min(440, vw - 32)
  const h = Math.min(640, vh - 112)
  return { x: vw - w - 24, y: 72, w, h }
}

/** Keeps the window on screen and at least its smallest size */
export function fitRect(r: HelpRect, vw: number, vh: number): HelpRect {
  const w = Math.min(Math.max(MIN_W, r.w), vw - 2 * EDGE)
  const h = Math.min(Math.max(MIN_H, r.h), vh - 2 * EDGE)
  const b = clampBox({ x: r.x, y: r.y, w, h }, vw, vh)
  return { x: b.x, y: b.y, w, h }
}

export function HelpWindow(): React.ReactElement | null {
  const { f } = useVocab(null)
  const features = useWorkspaceStore(s => s.features)
  const open = useHelpStore(s => s.open)
  const minimized = useHelpStore(s => s.minimized)
  const topicId = useHelpStore(s => s.topicId)
  const section = useHelpStore(s => s.section)
  const query = useHelpStore(s => s.query)
  const stored = useHelpStore(s => s.rect)
  const guiding = useHelpStore(s => !!s.guide)
  const hasLists = useHelpStore(s => s.setup.lists.length > 0)
  const noteDraft = useHelpStore(s => s.noteDraft)
  const pipFlash = useHelpStore(s => s.pipFlash)
  const { setQuery, openTopic, backToResults, close, minimize, restore, setRect, loadRuntime } = useHelpStore.getState()
  const screen = useHereScreen()
  const hits = useHelpResults(query)
  const [vp, setVp] = React.useState({ w: window.innerWidth, h: window.innerHeight })

  const searching = query.trim().length > 0
  const suggested = useMemo(
    () => searching ? helpOffer(query, f, hits.find(h => !h.readyMade)?.topic.feature, k => !isOn(features, k)) : null,
    [searching, query, f, features, hits],
  )
  const topic = topicId ? findTopic(topicId) : undefined
  const [thinking, setThinking] = React.useState(false)
  const pipMood = (
    thinking ? 'thinking' :
    pipFlash ? pipFlash :
    noteDraft || topic ? 'eureka' :
    searching && hits.length === 0 ? 'puzzled' :
    searching ? 'listening' :
    !hasLists ? 'welcome' :
    'idle'
  ) as PipMood
  const pipSpeech =
    thinking ? "I'm working on that step." :
    pipFlash ? "You've reached the end of that step." :
    noteDraft ? 'Write down how your team handles this — I will keep it right with your setup.' :
    topic?.guide.length ? 'Choose “Show me” for a guided walk. You decide which steps to take.' :
    topic ? "Here's what I found. Choose “Back to the answers” to ask another question." :
    searching ? searchSpeech(hits) :
    !hasLists ? "Hi, I'm Pip! Ask a question or open Build it yourself to start from scratch." :
    "Hi, I'm Pip! I look for answers on this computer. Your questions stay here."

  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])


  if (!open || guiding) return null
  const rect = fitRect(stored ?? defaultRect(vp.w, vp.h), vp.w, vp.h)
  if (minimized) {
    return (
      <div role="region" aria-label="Help, minimised" data-help-window=""
        className={`fixed left-4 bottom-4 max-w-[calc(100vw-2rem)] ${LAYER.help} flex items-center gap-2 rounded-lg border-2 border-slate-700 dark:border-slate-300 bg-white dark:bg-slate-900 shadow-2xl pl-3`}
        style={{ bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
        <PipMascot mood={pipMood} tiny />
        <HelpCircle className="w-4 h-4 text-blue-700 dark:text-blue-300" aria-hidden="true" />
        <span className="text-base font-semibold text-slate-900 dark:text-slate-50 max-w-64 truncate">
          {noteDraft ? 'Writing a help note' : topic ? f(topic.title) : 'How do I…?'}
        </span>
        <IconButton label="Show the help window again" icon={<ChevronUp className="w-4 h-4" />} onClick={restore} />
        <IconButton label="Close help" icon={<X className="w-4 h-4" />} onClick={close} />
      </div>
    )
  }

  function drag(e: React.PointerEvent, mode: 'move' | 'resize') {
    if (mode === 'move' && (e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const sx = e.clientX
    const sy = e.clientY
    const from = rect
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx
      const dy = ev.clientY - sy
      setRect(fitRect(mode === 'move' ? { ...from, x: from.x + dx, y: from.y + dy } : { ...from, w: from.w + dx, h: from.h + dy }, window.innerWidth, window.innerHeight))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  /** Keyboard: on the title bar the arrows move the window; on the corner they resize it */
  function keys(e: React.KeyboardEvent, mode: 'move' | 'resize') {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!d) return
    e.preventDefault()
    const [dx, dy] = [d[0]! * KEY_STEP, d[1]! * KEY_STEP]
    setRect(fitRect(mode === 'move' ? { ...rect, x: rect.x + dx, y: rect.y + dy } : { ...rect, w: rect.w + dx, h: rect.h + dy }, vp.w, vp.h))
  }

  return (
    <div
      role="dialog"
      aria-labelledby="help-window-title"
      data-help-window=""
      onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close() } }}
      className={`fixed ${LAYER.help} flex flex-col rounded-lg border-2 border-slate-700 dark:border-slate-300 bg-white dark:bg-slate-900 shadow-2xl`}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      <div
        className="flex items-center gap-2 pl-3 pr-1 border-b border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 rounded-t-lg select-none"
        style={{ cursor: 'move', touchAction: 'none' }}
        onPointerDown={e => drag(e, 'move')}
      >
        <HelpCircle className="w-4 h-4 text-blue-700 dark:text-blue-300 shrink-0" aria-hidden="true" />
        <h2 id="help-window-title" className="flex-1 text-base font-semibold text-slate-900 dark:text-slate-50 py-2"
          tabIndex={0} aria-describedby="help-window-move-hint" onKeyDown={e => keys(e, 'move')}>
          How do I…?
        </h2>
        <span id="help-window-move-hint" className="sr-only">Use the arrow keys here to move the help window.</span>
        <IconButton label="Minimise help" icon={<Minus className="w-4 h-4" />} onClick={minimize} />
        <IconButton label="Close help" icon={<X className="w-4 h-4" />} onClick={close} />
      </div>
      <div className="flex-1 overflow-y-auto p-4 pb-8 space-y-4 [overflow-wrap:anywhere]">
        <PipMascot mood={pipMood} speech={pipSpeech} announceSpeech={!searching || !!topic || !!noteDraft || !!pipFlash} />
        {noteDraft ? (
          <HelpNoteEditor draft={noteDraft} />
        ) : topic ? (
          <TopicView key={topic.id} onThinking={setThinking} topicId={topic.id} section={section} onBack={backToResults} />
        ) : (
          <div className="space-y-4">
            {suggested && (
              <FeatureOffer
                feature={suggested}
                always
                message={f(suggestionMessage(suggested, 'help'))}
                onDone={() => void loadRuntime()}
              />
            )}
            <HelpAsk query={query} onQuery={setQuery} onPick={(id, section) => openTopic(id, section)} autoFocus>
              <ScreenSuggestions screen={screen} onPick={id => openTopic(id)} />
            </HelpAsk>
            {/* What this workspace is set up to do; on a blank one, where to begin */}
            <SetupSection startOpen={!query.trim()} />
            <BuildPathsSection compact startOpen={!hasLists && !query.trim()} />
          </div>
        )}
      </div>
      <button
        type="button"
        aria-label="Resize the help window (arrow keys)"
        className="absolute right-0 bottom-0 w-6 h-6 flex items-center justify-center text-slate-500 dark:text-slate-400 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 hit-44"
        style={{ cursor: 'nwse-resize', touchAction: 'none' }}
        onPointerDown={e => drag(e, 'resize')}
        onKeyDown={e => keys(e, 'resize')}
      >
        <Grip className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  )
}

function ScreenSuggestions({ screen, onPick }: { screen: HelpScreen | null; onPick: (id: string) => void }): React.ReactElement | null {
  const { f } = useVocab(null)
  const topics = topicsForScreen(screen)
  if (topics.length === 0) return null
  return (
    <section aria-labelledby="help-screen-suggestions" className="space-y-2">
      <h3 id="help-screen-suggestions" className="text-base font-semibold text-slate-800 dark:text-slate-100">Often asked on this screen</h3>
      <ul className="space-y-1">
        {topics.map(t => (
          <li key={t.id}>
            <button type="button" onClick={() => onPick(t.id)}
              className="hit-44 text-left text-base text-blue-700 dark:text-blue-300 underline hover:no-underline rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
              {f(t.title)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
