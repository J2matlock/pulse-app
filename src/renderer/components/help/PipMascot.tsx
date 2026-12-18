/**
 * Pip — Pulse's glowing constellation help companion: 16 stars and the lines
 * between them, one pose per mood. The stars spring between poses, each mood
 * has its own loop, a click plays a one-shot act (supernova, heart, whirl …),
 * and a pulse of light runs through the lines. Under reduced motion, at tiny
 * size or hidden, Pip is drawn once and nothing runs. The engine lives in ./pip/.
 */
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { motionReduced } from '../../utils/reducedMotion'
import { BOOP_QUIPS, drawsFor, type BoopAct } from './pip/repertoire'
import { usePipEnv } from './pip/env'
import { PipSvg } from './pip/PipSvg'
import { normalizeMood, poseKeyForMood, resolveTargetPose, type CanonicalMood, type PipMood } from './pip/poses'
import { usePipEngine } from './pip/usePipEngine'

export type { PipMood } from './pip/poses'

export interface PipMascotProps {
  mood?: PipMood
  speech?: string
  /** Turn off when the question box is already announcing the same answer. */
  announceSpeech?: boolean
  compact?: boolean
  tiny?: boolean
  /** Optional pointer angle in degrees for 'guiding' arrow pose (0=right, 90=down, 180=left, -90=up) */
  pointAngle?: number | null
}

const HIDE_KEY = 'pulse_hide_pip'
const HIDE_EVENT = 'pulse:pip-visibility'
const BOOP_CLEAR_MS = 3400
/** This many clicks this quickly and Pip gets dizzy */
export const DIZZY_CLICKS = 5
export const DIZZY_WINDOW_MS = 2500
const DEFAULT_SPEECH =
  "Hi, I'm Pip! Ask a question or choose Show me to follow a guide."

/** Each quip once (two acts never share one, but stay safe if they do) */
const QUIP_TEXTS: readonly string[] = [...new Set(Object.values(BOOP_QUIPS))]

// The user's setting and the operating system can both change mid-act.
function subscribeMotion(change: () => void): () => void {
  const observer = new MutationObserver(change)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  let query: MediaQueryList | undefined
  try {
    query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    query?.addEventListener?.('change', change)
  } catch {
    // motionReduced() already falls back to a still image.
  }
  return () => {
    observer.disconnect()
    query?.removeEventListener?.('change', change)
  }
}

export function usePipReducedMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, motionReduced, () => true)
}

function readHiddenPref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HIDE_KEY) === '1'
  } catch {
    return false
  }
}

function writeHiddenPref(hidden: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(HIDE_KEY, hidden ? '1' : '0')
  } catch {
    // ignore storage errors
  }
}

interface Quip {
  act: BoopAct
  /** Bumped on every click, so the clear timer restarts even for the same act */
  n: number
}

export function PipMascot({
  mood = 'idle',
  speech,
  announceSpeech = true,
  compact = false,
  tiny = false,
  pointAngle = null,
}: PipMascotProps): React.ReactElement {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const env = usePipEnv()
  const [hidden, setHidden] = useState<boolean>(() => readHiddenPref())
  const [quip, setQuip] = useState<Quip | null>(null)
  const clicksRef = useRef<number[]>([])

  const reduced = usePipReducedMotion()
  const activeMood: CanonicalMood = normalizeMood(mood)
  const poseKey = poseKeyForMood(activeMood)
  const rest = useMemo(() => resolveTargetPose(activeMood, pointAngle), [activeMood, pointAngle])
  const animated = !hidden && !reduced && !tiny

  const engine = usePipEngine({ animated, poseKey, rest, compact, pointAngle: pointAngle ?? 0 })

  // The floating window and Help page can be open at the same time.
  useEffect(() => {
    const sync = (event: Event) => setHidden(event instanceof CustomEvent ? Boolean(event.detail) : readHiddenPref())
    window.addEventListener(HIDE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(HIDE_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  useEffect(() => {
    setQuip(null)
    clicksRef.current = []
  }, [activeMood, speech, hidden, compact, tiny])

  // The quip clears 3.4 s after the latest click
  useEffect(() => {
    if (!quip) return
    const timer = setTimeout(() => setQuip(null), BOOP_CLEAR_MS)
    return () => clearTimeout(timer)
  }, [quip])

  function handleBoop(): void {
    if (compact && poseKey === 'guiding') {
      // A playful tap can light up a guide, never obscure its direction.
      engine.play('ringPulse')
      return
    }
    const now = env.now()
    const recent = [...clicksRef.current.filter(t => now - t < DIZZY_WINDOW_MS), now]
    let act: BoopAct
    if (recent.length >= DIZZY_CLICKS) {
      act = 'dizzy'
      clicksRef.current = []
    } else {
      act = drawsFor(env).hello()
      clicksRef.current = recent
    }
    if (!compact) setQuip(q => ({ act, n: (q?.n ?? 0) + 1 }))
    engine.play(act)
  }

  function toggleHidden(): void {
    const next = !hidden
    writeHiddenPref(next)
    window.dispatchEvent(new CustomEvent(HIDE_EVENT, { detail: next }))
  }

  const svgSize = tiny ? 24 : compact ? 40 : 66
  const svgEl = (
    <PipSvg
      uid={uid}
      size={svgSize}
      pose={rest}
      animated={animated}
      compact={compact}
      tiny={tiny}
      svgRef={engine.svgRef}
    />
  )
  const actAttr = engine.act ?? undefined

  if (tiny) {
    return hidden ? (
      <></>
    ) : (
      <span
        className="inline-flex items-center shrink-0"
        data-testid="pip-mascot-tiny"
        data-pip-mood={activeMood}
      >
        {svgEl}
      </span>
    )
  }

  if (compact) {
    return hidden ? (
      <></>
    ) : (
      // Decoration beside the words: not a Tab stop or something read out; a click still says hello
      <span
        aria-hidden="true"
        onClick={handleBoop}
        onPointerMove={engine.onPointerMove}
        onPointerLeave={engine.onPointerLeave}
        data-testid="pip-mascot-compact"
        data-pip-mood={activeMood}
        data-pip-act={actAttr}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full hover:bg-blue-50 dark:hover:bg-slate-800 p-1"
      >
        {svgEl}
      </span>
    )
  }

  if (hidden) {
    return (
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={toggleHidden}
          className="hit-44 min-h-11 inline-flex items-center gap-2 text-base text-slate-600 dark:text-slate-300 underline hover:no-underline rounded-lg px-2 py-1 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
        >
          <Eye className="w-4 h-4" aria-hidden="true" />
          Show companion
        </button>
      </div>
    )
  }

  const shownSpeech = quip ? BOOP_QUIPS[quip.act] : speech ?? DEFAULT_SPEECH

  return (
    <div
      data-testid="pip-mascot"
      data-pip-mood={activeMood}
      data-pip-act={actAttr}
      className="flex flex-wrap items-center gap-3 rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-slate-800/80 p-3"
    >
      <button
        type="button"
        data-allow-repeat=""
        onClick={handleBoop}
        onPointerMove={engine.onPointerMove}
        onPointerLeave={engine.onPointerLeave}
        aria-label="Say hello to Pip, your Pulse guide"
        className="hit-44 min-h-11 min-w-11 shrink-0 rounded-lg hover:bg-blue-100/70 dark:hover:bg-slate-700/70 p-1 transition-colors focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
      >
        {svgEl}
      </button>
      <div className="min-w-0 flex-[1_1_13rem] space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="text-base font-bold text-blue-700 dark:text-blue-300">
            Pip · your offline helper
          </span>
          <button
            type="button"
            onClick={toggleHidden}
            className="hit-44 min-h-11 inline-flex items-center gap-1 text-base text-slate-600 dark:text-slate-300 hover:text-slate-800 dark:hover:text-slate-200 rounded-lg px-2 py-1 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          >
            <EyeOff className="w-4 h-4" aria-hidden="true" />
            Hide companion
          </button>
        </div>
        {/* Every text Pip can say sits in the same cell, all but the showing one
            invisible, so the card is always as tall as the longest and a click
            never makes the help window jump */}
        <div className="grid wrap-anywhere" aria-live={quip || announceSpeech ? 'polite' : undefined} aria-atomic="true">
          {[speech ?? DEFAULT_SPEECH, ...QUIP_TEXTS].map((text, i) => {
            const shown = quip ? i > 0 && text === shownSpeech : i === 0
            return (
              <p
                key={i}
                data-pip-speech={shown ? 'shown' : 'reserve'}
                aria-hidden={shown ? undefined : true}
                className={`col-start-1 row-start-1 text-base leading-snug text-slate-800 dark:text-slate-100${shown ? '' : ' invisible'}`}
              >
                {text}
              </p>
            )
          })}
        </div>
      </div>
    </div>
  )
}
