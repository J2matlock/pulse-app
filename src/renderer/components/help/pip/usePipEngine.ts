/**
 * Runs one Pip: keeps its timeline, drives the frame loop while it can be
 * seen, plays acts and schedules the odd fidget. With `animated` false
 * (reduced motion, tiny, hidden) it starts nothing at all.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { ACT_DURATIONS, drawsFor, type PipAct } from './repertoire'
import { composeFrame, enterMood, MOOD_HANDOVER_MS, newTimeline, type Composed, type PipTimeline } from './compose'
import { usePipEnv } from './env'
import type { PoseKey } from './poses'
import type { PipPose } from './types'
import { collectSlots, writeFrame, type PipSlots } from './writer'

/** A fidget comes 9–16 s after Pip last did anything */
export const FIDGET_MIN_MS = 9000
export const FIDGET_MAX_MS = 16000

export interface PipEngineOpts {
  animated: boolean
  poseKey: PoseKey
  rest: PipPose
  compact: boolean
  pointAngle: number
}

export interface PipActRun {
  kind: PipAct
  startMs: number
}

export interface PipEngine {
  svgRef: (el: SVGSVGElement | null) => void
  /** The act playing now, if any */
  act: PipAct | null
  /** Whether the frame loop is running (for tests and the data attribute) */
  running: boolean
  play: (kind: PipAct) => void
  onPointerMove: (e: React.PointerEvent<Element>) => void
  onPointerLeave: () => void
}

function documentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

export function usePipEngine(o: PipEngineOpts): PipEngine {
  const env = usePipEnv()
  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null)
  const [actRun, setActRun] = useState<PipActRun | null>(null)
  const [docVisible, setDocVisible] = useState<boolean>(documentVisible)
  const [onScreen, setOnScreen] = useState(true)
  const slotsRef = useRef<PipSlots | null>(null)
  const tlRef = useRef<PipTimeline | null>(null)
  const painted = useRef<Composed | null>(null)
  const appearedRef = useRef(false)
  const lastPaint = useRef<number | null>(null)
  // Where the pointer really is; the timeline's pointer eases toward it so eyes glide, not jump
  const pointerRef = useRef({ x: 0, y: 0, active: false })

  const paint = useCallback(() => {
    const tl = tlRef.current
    const slots = slotsRef.current
    if (!tl || !slots) return
    const now = env.now()
    const want = pointerRef.current
    const dt = Math.max(0, now - (lastPaint.current ?? (now - 16)))
    lastPaint.current = now
    // Same ease on a low-powered laptop and a high-refresh monitor.
    const catchUp = 1 - Math.exp(-Math.min(96, dt) / 74)
    const px = tl.pointer.x + (want.x - tl.pointer.x) * catchUp
    const py = tl.pointer.y + (want.y - tl.pointer.y) * catchUp
    tl.pointer = { x: px, y: py, active: want.active || Math.abs(px) + Math.abs(py) > 0.01 }
    const c = composeFrame(tl, now)
    writeFrame(slots, c.frame)
    painted.current = c
    if (c.morphDone) tl.morph = null
    if (c.actDone) {
      tl.act = null
      tl.prevAct = null
    }
    if (tl.prevMood && now - tl.prevMood.switchMs >= MOOD_HANDOVER_MS) tl.prevMood = null
  }, [env])

  // The timeline follows the props; the first animated showing assembles Pip
  useLayoutEffect(() => {
    if (!o.animated) {
      tlRef.current = null
      painted.current = null
      lastPaint.current = null
      pointerRef.current = { x: 0, y: 0, active: false }
      setActRun(null)
      return
    }
    const now = env.now()
    let tl = tlRef.current
    if (!tl) {
      tl = newTimeline(o.poseKey, o.rest, now, o.compact, o.pointAngle)
      tlRef.current = tl
      if (!appearedRef.current) {
        appearedRef.current = true
        tl.act = { kind: 'assemble', startMs: now }
        setActRun({ kind: 'assemble', startMs: now })
      }
    } else if (tl.rest !== o.rest || tl.poseKey !== o.poseKey) {
      enterMood(tl, o.poseKey, o.rest, now, painted.current)
      if (!tl.act) setActRun(null)
    }
    tl.compact = o.compact
    tl.pointAngle = o.pointAngle
    paint()
  }, [o.animated, o.poseKey, o.rest, o.compact, o.pointAngle, env, paint])

  useLayoutEffect(() => {
    slotsRef.current = o.animated && svgEl ? collectSlots(svgEl) : null
    paint()
  }, [svgEl, o.animated, o.compact, paint])

  useEffect(() => {
    if (!o.animated || typeof document === 'undefined') return
    const onVis = (): void => setDocVisible(documentVisible())
    onVis()
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [o.animated])

  // Where the browser can say, a Pip scrolled out of view stops too
  useEffect(() => {
    if (!o.animated || !svgEl || typeof IntersectionObserver !== 'function') return
    const io = new IntersectionObserver(entries => {
      const last = entries[entries.length - 1]
      if (last) setOnScreen(last.isIntersecting)
    })
    io.observe(svgEl)
    return () => {
      io.disconnect()
      setOnScreen(true)
    }
  }, [o.animated, svgEl])

  const running = o.animated && docVisible && onScreen && svgEl !== null

  useEffect(() => {
    if (!running) return
    let id = 0
    const tick = (): void => {
      paint()
      id = env.requestFrame(tick)
    }
    id = env.requestFrame(tick)
    return () => env.cancelFrame(id)
  }, [running, env, paint])

  const play = useCallback(
    (kind: PipAct) => {
      const tl = tlRef.current
      if (!tl) return
      const now = env.now()
      const cur = tl.act
      tl.prevAct = cur && (now - cur.startMs) / 1000 < ACT_DURATIONS[cur.kind] ? { ...cur, switchMs: now } : null
      tl.act = { kind, startMs: now }
      setActRun({ kind, startMs: now })
    },
    [env],
  )

  // The act's name stays on the element exactly as long as it plays
  useEffect(() => {
    if (!actRun) return
    const left = ACT_DURATIONS[actRun.kind] * 1000 - (env.now() - actRun.startMs)
    const id = setTimeout(() => setActRun(cur => (cur === actRun ? null : cur)), Math.max(0, left))
    return () => clearTimeout(id)
  }, [actRun, env])

  // Now and then, when nothing else is going on, a small fidget
  useEffect(() => {
    // A search can stay in the same mood across many keystrokes. Leave the
    // normal listening loop alone until the question has been put aside.
    if (!running || actRun || o.poseKey === 'guiding' || o.poseKey === 'thinking' ||
        o.poseKey === 'listening' || o.poseKey === 'puzzled') return
    const wait = FIDGET_MIN_MS + env.random() * (FIDGET_MAX_MS - FIDGET_MIN_MS)
    const id = setTimeout(() => {
      const draws = drawsFor(env)
      const idle = !o.compact && (o.poseKey === 'welcome' || o.poseKey === 'idle')
      play(idle ? draws.freeTime() : o.rest.eyes.length ? draws.idle() : draws.quiet())
    }, wait)
    return () => clearTimeout(id)
  }, [running, actRun, env, play, o.compact, o.poseKey, o.rest])

  const onPointerMove = useCallback(
    (e: React.PointerEvent<Element>) => {
      if (!tlRef.current) return
      const rect = e.currentTarget.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      pointerRef.current = {
        x: Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2)),
        y: Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2)),
        active: true,
      }
    },
    [],
  )

  const onPointerLeave = useCallback(() => {
    pointerRef.current = { x: 0, y: 0, active: false }
  }, [])

  const svgRef = useCallback((el: SVGSVGElement | null) => setSvgEl(el), [])

  return { svgRef, act: o.animated ? actRun?.kind ?? null : null, running, play, onPointerMove, onPointerLeave }
}
