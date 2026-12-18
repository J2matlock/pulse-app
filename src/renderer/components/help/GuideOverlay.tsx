/**
 * "Show me": a guide on the real screen. The screen dims around the actual
 * control, a pointer glides slowly to it, and a bubble beside it says what to
 * do, what it is for and what happens next. One step at a time: nothing moves
 * on unless the person presses Next, or turns on "Keep going by itself".
 *
 * The pointer never clicks. An optional quick action runs only when the
 * person explicitly requests it. Everything but the bubble lets
 * clicks through, so the person does each step themselves. When a step's
 * target isn't on screen it says what to do first, or takes them there
 * (navigation only).
 *
 * One mechanism for every guide: help topics' "Show me" and the tour.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MousePointer2, Wand2 } from 'lucide-react'
import { useHelpStore, findTopic, GLIDE_MS, AUTO_STEP_MS, BUBBLE_SCALE_MAX, BUBBLE_SCALE_MIN, type GuideState } from '../../stores/helpStore'
import { useGridStore } from '../../stores/gridStore'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { useVocab } from '../../hooks/useVocab'
import { featureNow } from '../../hooks/useFeature'
import { useDelayedFlag } from '../../hooks/useBusyAction'
import { currentSession } from '../../utils/workspaceSession'
import { modHelp } from '../../utils/keys'
import { FEATURES } from '../../../shared/features'
import type { GuideQuickAction, GuideStep, HelpPlace, HelpTopic, NamedTarget } from '../../../shared/help/types'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { Toggle } from '../ui/Toggle'
import { LAYER } from '../ui/layers'
import { EVERYDAY_MODE_HELP_TEXT, isEverydayLockedTarget, turnOffEverydayModeFromHelp } from './everydayModeHelp'
import { atPlace, bestGridForTopic, coveringLayer, ensureFirstRecordOpen, findTarget, gridNamed, isNamed, namedProblem, normLabel, placeHash, prepareNamed, resolveGuideTarget, screenOfHash, type GridFeatureNeed, type ResolveContext } from './findTarget'
import { goToPlace } from './TopicView'
import { FEATURE_TOPIC } from '../../../shared/help/needs'
import { EDGE, pointerSpot, placeBubble, type Box, type Side } from './guidePlacement'
import { PipMascot, usePipReducedMotion, type PipMood } from './PipMascot'
import { OPENS_BUILDER_ACTIONS, changesSetup, runQuickAction } from './quickActions'

/** The bubble's width at its normal size */
const BUBBLE_W = 380
/** Said when the step's target was pointed at and a dialog or menu now covers it: the person did the step */
const OPENED_HINT = 'That\'s it open. Press "Next" when you\'re ready.'
const OPENED_LAST_HINT = 'That\'s it open. Press "Done" when you\'re ready.'
/** Said when the step's target was clicked and has gone, or moved out of sight, as a result */
const DONE_HINT = 'That\'s done. Press "Next" when you\'re ready.'
const DONE_LAST_HINT = 'That\'s done. Press "Done" to finish.'
/** Said when what is open (a menu, a box) doesn't have the step's target in it */
const NOT_IN_OPEN_TEXT = 'I can\'t see it in what is open now. Close it, then open the one that has it.'
/** Said when the step's target has been scrolled out of sight */
const OUT_OF_SIGHT_HINT = 'It is scrolled out of sight. Scroll back to it, or press Back and then Next and I will find it again.'
/** Said when what the step points at is under a box that is open on top of it */
const COVERED_TEXT = 'What this step points at is behind the box that is open now. Finish or close that box, and I will point at it.'
/** How long scrolling to a target may take before the bubble says it is out of sight */
const OUT_OF_SIGHT_AFTER_MS = 800
/** How long a step waits for its target before saying what to do first */
const MISSING_AFTER_MS = 1200
/**
 * After a step's target is first found, the page may still be filling in above it (the dashboard's
 * counts, a list's records) and push it off the screen: for this long it is scrolled back into view
 * whenever it is out of sight, and only then left where the person scrolls.
 */
const SCROLL_SETTLE_MS = 3000
/** Shift+arrow moves the bubble this far */
const MOVE_STEP = 24
/** A press that moves less than this is a click, not a drag */
const DRAG_SLOP = 5

const IS_JSDOM = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)

/** Visible rect clipped by any scroll/overflow ancestors and the viewport so spotlights never bleed over chrome */
function visibleBoxOf(el: Element): Box | null {
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0 && IS_JSDOM) {
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  let left = Math.max(0, r.left)
  let top = Math.max(0, r.top)
  let right = Math.min(vw, r.right)
  let bottom = Math.min(vh, r.bottom)

  if (!IS_JSDOM && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    let p = el.parentElement
    while (p && p !== document.documentElement) {
      const cs = window.getComputedStyle(p)
      const clipX = /hidden|auto|scroll|clip/.test(cs.overflowX)
      const clipY = /hidden|auto|scroll|clip/.test(cs.overflowY)
      if (clipX || clipY) {
        const pr = p.getBoundingClientRect()
        if (clipX) { left = Math.max(left, pr.left); right = Math.min(right, pr.right) }
        if (clipY) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom) }
      }
      p = p.parentElement
    }
  }

  if (right <= left || bottom <= top) return null
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/** Whether an element needs scrolling into view because it is outside the viewport or clipped by a scroll parent */
function needsScrollIntoView(el: Element, clipped: Box | null): boolean {
  if (IS_JSDOM) return false
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) return false
  if (!clipped) return true
  if (clipped.w < Math.min(r.width * 0.5, 20) || clipped.h < Math.min(r.height * 0.5, 20)) return true
  return r.top < 64 || r.bottom > window.innerHeight - 32 || r.left < 16 || r.right > window.innerWidth - 16
}

function effectiveScreenOf(steps: GuideStep[], idx: number, topicGo?: HelpPlace): HelpPlace['screen'] | null {
  let screen: HelpPlace['screen'] | null = topicGo?.screen ?? null
  for (let i = 0; i <= idx; i++) {
    const p = steps[i]?.place
    if (p) screen = p.screen
  }
  return screen
}

function letterListFor(topic: HelpTopic | undefined): string | null {
  if (topic?.area !== 'letters') return null
  return useHelpStore.getState().setup.letters.find(l => l.forList)?.forList ?? null
}

function inferredGridNeeds(topic: HelpTopic | undefined, steps: GuideStep[], index: number, fill: (s: string) => string): GridFeatureNeed[] {
  const out = new Set<GridFeatureNeed>(topic?.needs ?? [])
  for (const s of steps.slice(index)) {
    if ('label' in s.target) {
      const lbl = normLabel(fill(s.target.label))
      if (lbl === "how it's worked out" || lbl === 'and also where' || lbl === 'and also a second date' || lbl === 'between two dates of this one') {
        out.add('summary')
        out.add('calc')
      } else if (lbl === 'deadline rule' || lbl === 'new rule' || lbl === 'remove from this column') {
        out.add('rule')
      } else if (lbl === 'link settings') {
        out.add('link')
      } else if (lbl === 'stage settings' || lbl === 'use as the stage' || lbl === 'use as the status' || lbl === normLabel(fill('Use as the {stage}')) || lbl === normLabel(fill('{Stage} settings')) || lbl === 'when moved here' || lbl === 'add a move' || lbl === 'board') {
        out.add('stage')
      } else if (lbl === 'edit the choices') {
        out.add('dropdown')
      }
    } else if (isNamed(s.target)) {
      if ('stage' in s.target && s.target.stage !== undefined) out.add('stage')
      if ('form' in s.target && s.target.form !== undefined) out.add('form')
    }
  }
  if (topic?.area === 'letters') out.add('letter')
  return [...out]
}

export function GuideOverlay(): React.ReactElement | null {
  const guide = useHelpStore(s => s.guide)
  if (!guide) return null
  return <GuideRun guide={guide} />
}

function GuideRun({ guide }: { guide: GuideState }): React.ReactElement {
  const { f, t } = useVocab()
  const everydayMode = useEverydayMode()
  const speed = useHelpStore(s => s.speed)
  const scale = useHelpStore(s => s.bubbleScale)
  const { next, back, again, stop, setAuto, setPaused, setSpeed, setBubbleAt, setBubbleScale } = useHelpStore.getState()
  const step = guide.steps[guide.index]!
  const topic = guide.topicId ? findTopic(guide.topicId) : undefined
  const last = guide.index === guide.steps.length - 1
  // This guide is what another one needs first ("Show me how to do that first")
  const afterThis = guide.then?.[0] ? findTopic(guide.then[0]) : undefined
  const reduced = usePipReducedMotion()

  const [target, setTarget] = useState<Box | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  /** The step's target is there but under a dialog or menu that isn't part of it */
  const [covered, setCovered] = useState<'own' | 'opener' | null>(null)
  // A thing named by a runtime topic that this workspace doesn't have (any more)
  const [gone, setGone] = useState<string | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number }>(() => ({ x: window.innerWidth / 2, y: window.innerHeight / 2 }))
  const [arrived, setArrived] = useState(false)
  const [jiggling, setJiggling] = useState(false)
  const [size, setSize] = useState({ w: BUBBLE_W, h: 260 })
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight })
  const [pipFlash, setPipFlash] = useState<'thumbs-up' | 'celebrate' | null>(null)
  const [quickBusy, setQuickBusy] = useState(false)
  const thinking = useDelayedFlag(quickBusy)
  const [quickDoneMsg, setQuickDoneMsg] = useState<string | null>(null)
  const [quickErrMsg, setQuickErrMsg] = useState<string | null>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const pipRef = useRef<HTMLSpanElement>(null)
  const [pointAngle, setPointAngle] = useState(0)
  const innerRef = useRef<HTMLDivElement>(null)
  const scrolledFor = useRef<string>('')
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stepPlace = step.place ?? (guide.index === 0 ? topic?.go : undefined)
  const stepKey = `${guide.topicId ?? ''}:${guide.index}:${guide.replay}`
  const hasAnyStepQuickAction = guide.steps.some(s => !!s.quickAction)
  const stepQuickAction = step.quickAction ?? (guide.index === 0 && !hasAnyStepQuickAction ? topic?.quickAction : undefined)

  const flashLocalPip = useCallback((mood: 'thumbs-up' | 'celebrate', ms = 1100) => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    setPipFlash(mood)
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null
      setPipFlash(null)
    }, ms)
  }, [])

  useEffect(() => {
    setQuickDoneMsg(null)
    setQuickErrMsg(null)
    setQuickBusy(false)
    if (advanceTimerRef.current) { clearTimeout(advanceTimerRef.current); advanceTimerRef.current = null }
  }, [guide.index, guide.topicId, guide.steps])

  useEffect(() => () => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current)
  }, [])

  // Each step (and "Show this step again"): go to its place first, then track its target in real time
  useEffect(() => {
    setMissing(false)
    setCovered(null)
    setGone(null)
    setHint(null)
    setArrived(false)
    setTarget(null)
    let cancelled = false
    // The person clicked what this step pointed at: a dialog over it now is what that click opened
    let usedTarget = false
    // Whether the box is on this step's own target, not on an earlier step's opener
    let boxOnOwn = false

    const needs = inferredGridNeeds(topic, guide.steps, guide.index, f)
    const letterList = letterListFor(topic)
    const bestGrid = bestGridForTopic(needs, letterList)

    if (isNamed(step.target)) {
      prepareNamed(step.target, () => cancelled)
    } else if (stepPlace?.screen === 'profile') {
      if (!window.location.hash.startsWith('#/profile/')) {
        const targetGrid = stepPlace.list ? gridNamed(stepPlace.list) : bestGridForTopic([...needs, 'recordPage'], letterList)
        void ensureFirstRecordOpen(targetGrid?.id, () => cancelled)
      }
    } else if (stepPlace?.list) {
      void goToPlace(stepPlace, needs)
    } else if (stepPlace) {
      if (stepPlace.screen === 'grid') {
        const gs = useGridStore.getState()
        if (bestGrid && bestGrid.id !== gs.activeGridId && (gs.activeGridId != null || gs.rows.length === 0)) {
          void gs.loadGrid(bestGrid.id)
        }
      }
      if (!atPlace(stepPlace, window.location.hash)) {
        const hash = placeHash(stepPlace)
        if (hash) window.location.hash = hash
      }
    }

    const started = Date.now()
    let activeEl: HTMLElement | null = null
    let elObserver: ResizeObserver | null = null
    let rafId = 0
    let settleRaf = 0
    let foundAt = 0

    // Follow-through auto-advance: only when a real user click/Enter/Space causes the next step's target to appear
    const nextStep = guide.index < guide.steps.length - 1 ? guide.steps[guide.index + 1] : undefined
    let userAction: { until: number; wasVisible: boolean; wasOnProfile: boolean } | null = null
    const recordUserAction = (evTarget: EventTarget | null) => {
      if (activeEl && boxOnOwn && evTarget instanceof Node && activeEl.contains(evTarget)) usedTarget = true
      if (!nextStep) return
      if (evTarget instanceof Element && evTarget.closest('[data-help-layer]')) return
      const nextCtx: ResolveContext = {
        nextTarget: guide.steps[guide.index + 2]?.target,
        laterTargets: guide.steps.slice(guide.index + 2).map(s => s.target),
        topicNeeds: topic?.needs,
      }
      userAction = {
        until: Date.now() + 900,
        wasVisible: findTarget(nextStep.target, f, document, nextCtx) !== null,
        wasOnProfile: window.location.hash.startsWith('#/profile/'),
      }
    }
    const onDocClick = (e: MouseEvent) => recordUserAction(e.target)
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') recordUserAction(e.target)
    }
    document.addEventListener('click', onDocClick, true)
    document.addEventListener('keydown', onDocKeyDown, true)

    const stopSettle = () => {
      if (settleRaf) { cancelAnimationFrame(settleRaf); settleRaf = 0 }
    }

    const syncBox = (el: HTMLElement) => {
      const b = visibleBoxOf(el)
      if (b) {
        setTarget(prev => (prev && prev.x === b.x && prev.y === b.y && prev.w === b.w && prev.h === b.h ? prev : b))
      } else {
        setTarget(null)
      }
    }

    // Follows the target every frame while it has one: a sidebar sliding shut, a row the list moves,
    // an animation or a change of text size moves it without any event the box could listen to
    const runSettleLoop = () => {
      stopSettle()
      if (IS_JSDOM || typeof requestAnimationFrame === 'undefined') return
      let last = ''
      const tick = () => {
        if (cancelled || !activeEl) { settleRaf = 0; return }
        if (!activeEl.isConnected) { settleRaf = 0; scheduleSync(); return }
        const r = activeEl.getBoundingClientRect()
        const now = `${r.left},${r.top},${r.width},${r.height},${window.innerWidth},${window.innerHeight}`
        if (now !== last) {
          last = now
          // Moved under a dialog or menu: no box there; the next look says why
          if (coveringLayer(activeEl)) { setTarget(null); settleRaf = 0; scheduleSync(); return }
          syncBox(activeEl)
        }
        settleRaf = requestAnimationFrame(tick)
      }
      settleRaf = requestAnimationFrame(tick)
    }

    const look = () => {
      if (cancelled) return
      if (nextStep && userAction) {
        if (Date.now() > userAction.until) {
          userAction = null
        } else if (!userAction.wasVisible) {
          const nextCtx: ResolveContext = {
            nextTarget: guide.steps[guide.index + 2]?.target,
            laterTargets: guide.steps.slice(guide.index + 2).map(s => s.target),
            topicNeeds: topic?.needs,
          }
          const nextNowVisible = findTarget(nextStep.target, f, document, nextCtx) !== null
          const nextScreen = effectiveScreenOf(guide.steps, guide.index + 1, topic?.go)
          const movedToProfile = !userAction.wasOnProfile && window.location.hash.startsWith('#/profile/') && nextScreen === 'profile'
          if (nextNowVisible || movedToProfile) {
            userAction = null
            flashLocalPip('thumbs-up', 1100)
            next()
            return
          }
        }
      }

      if (isNamed(step.target)) {
        const problem = namedProblem(step.target)
        setGone(problem)
        if (problem) {
          setHint(null)
          setTarget(null)
          activeEl = null
          elObserver?.disconnect()
          return
        }
      }
      const ctx: ResolveContext = {
        nextTarget: nextStep?.target,
        laterTargets: guide.steps.slice(guide.index + 1).map(s => s.target),
        topicNeeds: topic?.needs,
      }
      const res = resolveGuideTarget(step.target, f, document, ctx)
      let el = res.el
      let resolvedHint: string | null = res.hint ?? null

      // Live preceding-step opener spotlight: if current target isn't on screen yet, point to the latest visible opener on this screen
      // Once its own target has been clicked, the step is done: don't point back at an earlier opener
      if (!el && !usedTarget && guide.index > 0 && (!stepPlace || atPlace(stepPlace, window.location.hash))) {
        const curScreen = effectiveScreenOf(guide.steps, guide.index, topic?.go)
        for (let k = guide.index - 1; k >= 0; k--) {
          const prevStep = guide.steps[k]!
          const prevScreen = effectiveScreenOf(guide.steps, k, topic?.go)
          if (curScreen && prevScreen && prevScreen !== curScreen) continue
          const prevCtx: ResolveContext = {
            nextTarget: guide.steps[k + 1]?.target,
            laterTargets: guide.steps.slice(k + 1).map(s => s.target),
            topicNeeds: topic?.needs,
          }
          const prevRes = resolveGuideTarget(prevStep.target, f, document, prevCtx)
          if (prevRes.el) {
            el = prevRes.el
            resolvedHint = `First: ${modHelp(f(prevStep.do))}`
            break
          }
        }
      }

      // Never point at something a dialog or menu covers: the box would sit on whatever is over it
      const cover = el ? coveringLayer(el) : null
      // What is covered: this step's own target, or only the opener of an earlier step (then
      // what is open doesn't have this step's target in it)
      const coveredWhat = cover ? (el === res.el ? 'own' : 'opener') : null
      if (cover) {
        el = null
        resolvedHint = usedTarget ? (nextStep ? OPENED_HINT : OPENED_LAST_HINT) : null
      }
      setCovered(cover && !usedTarget ? coveredWhat : null)
      // Clicked, and gone with what the click did (a menu closing, a choice folding away)
      const doneAndGone = !el && !cover && usedTarget
      if (doneAndGone) resolvedHint = nextStep ? DONE_HINT : DONE_LAST_HINT
      // A click counts as doing the step only on the step's own target, not on an opener for it
      boxOnOwn = !!el && el === res.el && !res.hint

      if (el) {
        const clipped = visibleBoxOf(el)
        if (activeEl !== el) foundAt = Date.now()
        const settling = Date.now() - foundAt < SCROLL_SETTLE_MS
        // Scrolled away after it was found: say so rather than show nothing
        // Out of sight: clicked, it is done; otherwise say so once scrolling to it hasn't brought it back
        if (!clipped && !IS_JSDOM && usedTarget) resolvedHint = nextStep ? DONE_HINT : DONE_LAST_HINT
        else if (!clipped && !IS_JSDOM && (!settling || Date.now() - foundAt > OUT_OF_SIGHT_AFTER_MS)) resolvedHint = OUT_OF_SIGHT_HINT
        setHint(resolvedHint)
        if ((scrolledFor.current !== stepKey || settling) && needsScrollIntoView(el, clipped)) {
          scrolledFor.current = stepKey
          el.scrollIntoView?.({ block: 'center', inline: 'center' })
          if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(() => { if (!cancelled && activeEl === el && !coveringLayer(el)) syncBox(el) })
        } else if (scrolledFor.current !== stepKey && !settling) {
          scrolledFor.current = stepKey
        }
        if (activeEl !== el) {
          activeEl = el
          elObserver?.disconnect()
          if (typeof ResizeObserver !== 'undefined') {
            elObserver = new ResizeObserver(() => syncBox(el))
            elObserver.observe(el)
          }
          runSettleLoop()
        }
        syncBox(el)
        setMissing(false)
      } else {
        setHint(resolvedHint)
        activeEl = null
        elObserver?.disconnect()
        stopSettle()
        setTarget(null)
        if ((cover || doneAndGone) && usedTarget) setMissing(false)
        else if ((everydayMode && isEverydayLockedTarget(step.target, f)) || Date.now() - started > MISSING_AFTER_MS) setMissing(true)
      }
    }

    const scheduleSync = () => {
      if (rafId) return
      if (typeof requestAnimationFrame === 'undefined') { look(); return }
      rafId = requestAnimationFrame(() => {
        rafId = 0
        look()
      })
    }

    look()
    const timer = setInterval(look, 250)
    window.addEventListener('scroll', scheduleSync, true)
    window.addEventListener('resize', scheduleSync)
    window.addEventListener('hashchange', scheduleSync)
    let mo: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined' && document.body) {
      mo = new MutationObserver(scheduleSync)
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'open', 'hidden', 'aria-hidden', 'aria-expanded', 'aria-selected'],
      })
    }
    return () => {
      cancelled = true
      clearInterval(timer)
      if (rafId && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId)
      stopSettle()
      elObserver?.disconnect()
      mo?.disconnect()
      document.removeEventListener('click', onDocClick, true)
      document.removeEventListener('keydown', onDocKeyDown, true)
      window.removeEventListener('scroll', scheduleSync, true)
      window.removeEventListener('resize', scheduleSync)
      window.removeEventListener('hashchange', scheduleSync)
    }
  }, [guide.index, guide.replay, guide.steps, step, stepPlace, stepKey, f, topic, next, flashLocalPip, everydayMode])

  // The pointer glides to the target (jumps with reduced motion), then the step counts as shown
  useEffect(() => {
    if (!target) {
      setArrived(false)
      return
    }
    const spot = pointerSpot(target)
    // "Show this step again" starts the glide over from the middle of the window
    setPointer(p => (p.x === spot.x && p.y === spot.y ? p : spot))
    const ms = reduced ? 0 : GLIDE_MS[speed]
    const timer = setTimeout(() => setArrived(true), ms)
    return () => clearTimeout(timer)
  }, [target, speed, reduced])

  useEffect(() => {
    if (guide.replay === 0) return
    setPointer({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
  }, [guide.replay])

  // "Keep going by itself": move on a while after the pointer arrives, unless paused
  useEffect(() => {
    if (!guide.auto || guide.paused || !arrived || quickBusy) return
    const timer = setTimeout(() => next(), AUTO_STEP_MS[speed])
    return () => clearTimeout(timer)
  }, [guide.auto, guide.paused, arrived, speed, next, guide.index, quickBusy])

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // At high zoom, reflow before scaling. Measure the full content so a
  // temporary height limit near one target doesn't stick on later steps.
  const width = Math.min(BUBBLE_W, (viewport.w - 2 * EDGE) / scale)
  const contentRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (contentRef.current) contentRef.current.scrollTop = 0 }, [stepKey])
  useLayoutEffect(() => {
    const el = innerRef.current
    if (!el) return
    const measure = () => setSize({ w: Math.round(width * scale), h: Math.ceil((el.offsetHeight + 4) * scale) || 260 })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [scale, width, guide.index, missing, hint, quickDoneMsg, quickErrMsg, stepQuickAction])

  // Keyboard users land in the bubble when the guide starts; F6 comes back to it from the app
  useEffect(() => {
    const timer = setTimeout(() => bubbleRef.current?.focus(), 60)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F6') { e.preventDefault(); bubbleRef.current?.focus() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { clearTimeout(timer); window.removeEventListener('keydown', onKey, true) }
  }, [])

  const { box, tail } = placeBubble(target, size, viewport.w, viewport.h, guide.bubbleAt, guide.bubbleAtStep === guide.index)

  // The arrow lives in the top corner. The centre of a tall bubble can
  // be well below Pip, especially after zooming or dragging the guide.
  useLayoutEffect(() => {
    const pip = pipRef.current
    const content = contentRef.current
    if (!pip || !content || !target) return
    const aim = () => {
      const r = pip.getBoundingClientRect()
      const dx = target.x + target.w / 2 - (r.left + r.width / 2)
      const dy = target.y + target.h / 2 - (r.top + r.height / 2)
      setPointAngle(Math.round(Math.atan2(dy, dx) * 180 / Math.PI))
    }
    aim()
    content.addEventListener('scroll', aim)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(aim)
    observer?.observe(pip)
    return () => {
      observer?.disconnect()
      content.removeEventListener('scroll', aim)
    }
  }, [target, box.x, box.y, scale])

  const moveBy = useCallback((dx: number, dy: number) => {
    setBubbleAt({ x: box.x + dx, y: box.y + dy })
  }, [box.x, box.y, setBubbleAt])

  function onKeyDown(e: React.KeyboardEvent) {
    // Keys typed into the bubble's own switch or buttons stay theirs, apart from these
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const k = e.key
    // At high zoom the directions can be taller than the space next to
    // the target. Scroll them without moving the highlighted page.
    const content = contentRef.current
    if (content && content.scrollHeight > content.clientHeight && (k === 'PageUp' || k === 'PageDown' || k === 'Home' || k === 'End')) {
      const page = Math.max(1, content.clientHeight - 24)
      if (k === 'Home' || k === 'End') content.scrollTop = k === 'Home' ? 0 : content.scrollHeight
      else content.scrollTop += k === 'PageUp' ? -page : page
      e.preventDefault()
      e.stopPropagation()
      return
    }
    let handled = true
    if (e.shiftKey && k.startsWith('Arrow')) {
      moveBy(k === 'ArrowLeft' ? -MOVE_STEP : k === 'ArrowRight' ? MOVE_STEP : 0, k === 'ArrowUp' ? -MOVE_STEP : k === 'ArrowDown' ? MOVE_STEP : 0)
    } else if (k === 'ArrowRight' || k === 'n' || k === 'N') next()
    else if (k === 'ArrowLeft' || k === 'b' || k === 'B') back()
    else if (k === 'r' || k === 'R') again()
    else if (k === 'Escape') stop()
    else if (k === '+' || k === '=') setBubbleScale(scale + 0.1)
    else if (k === '-' || k === '_') setBubbleScale(scale - 0.1)
    else if ((k === 'p' || k === 'P') && guide.auto) setPaused(!guide.paused)
    else handled = false
    if (handled) { e.preventDefault(); e.stopPropagation() }
  }

  // Drag the bubble anywhere; a press that doesn't move is a click, answered with a jiggle
  function onPointerDown(e: React.PointerEvent) {
    if ((e.target as HTMLElement).closest('button, input, select, a, [data-corner]')) return
    const content = contentRef.current
    if (content && content.scrollHeight > content.clientHeight && content.contains(e.target as Node) &&
        (e.pointerType === 'touch' || e.clientX >= content.getBoundingClientRect().left + content.clientWidth * scale)) return
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const from = { x: box.x, y: box.y }
    let dragged = false
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!dragged && Math.hypot(dx, dy) < DRAG_SLOP) return
      dragged = true
      setBubbleAt({ x: from.x + dx, y: from.y + dy })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (!dragged) {
        // Off, then on in the next frame, so a second click jiggles again
        setJiggling(false)
        requestAnimationFrame(() => setJiggling(true))
        setTimeout(() => setJiggling(false), 260)
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Resize from a corner: the bubble grows in proportion, its text with it
  function onCornerDown(e: React.PointerEvent, corner: 'tl' | 'tr' | 'bl' | 'br') {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startScale = scale
    const sign = corner === 'tr' || corner === 'br' ? 1 : -1
    const anchor = { x: box.x, y: box.y, w: box.w, h: box.h }
    const move = (ev: PointerEvent) => {
      const next = Math.min(BUBBLE_SCALE_MAX, Math.max(BUBBLE_SCALE_MIN, startScale * (anchor.w + sign * (ev.clientX - startX)) / anchor.w))
      setBubbleScale(next)
      // Dragging a left corner keeps the right edge where it was
      if (sign < 0) setBubbleAt({ x: anchor.x + anchor.w - BUBBLE_W * next, y: corner === 'tl' ? anchor.y + anchor.h - anchor.h * next / startScale : anchor.y })
      else if (corner === 'tr') setBubbleAt({ x: anchor.x, y: anchor.y + anchor.h - anchor.h * next / startScale })
      else setBubbleAt({ x: anchor.x, y: anchor.y })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const glide = reduced ? 'none' : `transform ${GLIDE_MS[speed]}ms cubic-bezier(0.33, 0, 0.2, 1)`
  const what = missingMessage()
  const pipMood = (
    thinking ? 'thinking' :
    pipFlash ? pipFlash :
    what ? (what.calm ? 'calm' : 'puzzled') :
    !target ? 'calm' :
    last && !hint && arrived ? 'celebrate' :
    'guiding'
  ) as PipMood

  function handleNext() {
    if (last && !what && !hint) useHelpStore.getState().flashPip('celebrate', 1600)
    next()
  }

  async function handleStepQuickAction(action: GuideQuickAction) {
    const active = currentSession()
    const sameStep = () => {
      const now = useHelpStore.getState().guide
      return active() && now?.steps === guide.steps && now.index === guide.index
    }
    setQuickBusy(true)
    setQuickErrMsg(null)
    try {
      const res = await runQuickAction(action)
      if (!sameStep()) return
      if (!res.ok) {
        setQuickErrMsg(res.message)
        return
      }
      if (OPENS_BUILDER_ACTIONS.has(action.kind)) {
        useHelpStore.getState().flashPip('thumbs-up', 1800)
        useHelpStore.getState().completeGuide()
        return
      }
      setQuickDoneMsg(res.message)
      if (last || guide.topicId !== 'start-what-first') {
        flashLocalPip('celebrate', 1100)
        useHelpStore.getState().flashPip('celebrate', 1800)
      } else {
        flashLocalPip('thumbs-up', 1100)
      }
      if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = setTimeout(() => {
        advanceTimerRef.current = null
        if (!sameStep()) return
        if (guide.topicId === 'start-what-first' && guide.index === 0) {
          next()
        } else {
          useHelpStore.getState().completeGuide()
        }
      }, 1100)
    } finally {
      if (sameStep()) setQuickBusy(false)
    }
  }

  function missingMessage(): { text: string; calm?: boolean; action?: { label: string; run: () => void } } | null {
    if (gone) return { text: `${gone} ${last ? 'Choose “Done” to finish.' : 'You can carry on with “Next”.'}` }
    if (!missing) return null
    const label = 'label' in step.target ? f(step.target.label) : ''
    if (covered === 'own') return { text: COVERED_TEXT }
    if (covered === 'opener') return { text: label ? `I can't see "${label}" in what is open now. Close it, then open the one that has it.` : NOT_IN_OPEN_TEXT }
    const feature = topic?.feature
    if (feature && !featureNow(feature)) {
      const name = f(FEATURES.find(x => x.key === feature)?.label ?? '')
      return {
        text: `This is switched off. Turn on "${name}" in Settings, Words & features, first.`,
        action: {
          label: 'Show me how to do that first',
          run: () =>
            guide.topicId
              ? useHelpStore.getState().startGuide(guide.topicId, { then: guide.then })
              : useHelpStore.getState().startGuide(FEATURE_TOPIC, { then: (guide.then ?? []).filter(Boolean) }),
        },
      }
    }
    const needs = topic?.needs ?? []
    const onProfile = window.location.hash.startsWith('#/profile/')
    // Only a loaded list can be said to have no records: just after an unlock its records aren't read yet
    const grid = useGridStore.getState()
    const listLoaded = grid.activeGridId !== null && grid.loadedGridId === grid.activeGridId
    if ((needs.includes('record') || needs.includes('recordPage')) && listLoaded && grid.rows.length === 0 && !onProfile) {
      return { text: `This ${t('list')} has no ${t('record', { many: true })} yet. Add one first.`, action: { label: `Show me how to add ${t('record', { article: true })}`, run: () => useHelpStore.getState().startGuide('rec-add', { then: [guide.topicId ?? '', ...(guide.then ?? [])].filter(Boolean) }) } }
    }
    if ((needs.includes('recordPage') || stepPlace?.screen === 'profile') && !onProfile) {
      return { text: `This is on ${t('record', { article: true })}'s page. Open one first.`, action: { label: `Open ${t('record', { article: true })}'s page`, run: () => { void ensureFirstRecordOpen(bestGridForTopic([...needs, 'recordPage'], letterListFor(topic))?.id) } } }
    }
    if (stepPlace && !atPlace(stepPlace, window.location.hash)) {
      return { text: 'This is on another screen.', action: { label: 'Take me there', run: () => { const h = placeHash(stepPlace); if (h) window.location.hash = h } } }
    }
    const curScreen = screenOfHash(window.location.hash)?.screen
    if (curScreen === 'profile' && guide.topicId === 'file-open') {
      return { calm: true, text: 'I cannot see a file to open here. Check the Files section or open {a record} that already has a file.' }
    }
    if (curScreen === 'reports' && (guide.topicId === 'report-export' || guide.topicId === 'report-pin') && !document.querySelector('#report-preview, [data-help-report]')) {
      return { calm: true, text: 'I cannot see a report yet. If there are no saved reports, choose “New report” and set up the report you need first.' }
    }
    if (curScreen === 'trash' && typeof document !== 'undefined' && document.body.textContent?.includes('The Trash is empty')) {
      return {
        calm: true,
        text: `The Trash is empty right now — there are no deleted ${t('record', { many: true })}, ${t('list', { many: true })}, columns, or files to ${normLabel(label) === 'empty the trash' ? 'remove' : 'restore'}.`,
      }
    }
    if (curScreen === 'dashboard') {
      const nLabel = normLabel(label)
      if (nLabel === 'see what moved') {
        return {
          calm: true,
          text: `Look for “See what moved” when ${t('record', { many: true })} move automatically. If nothing has moved or the card is hidden, this button won't appear.`,
        }
      }
      if (nLabel === 'done' || nLabel === 'extend' || nLabel === 'select several') {
        return {
          calm: true,
          text: `I can't see “${label}” here. Check what's due and any filters on the dashboard. If you're all caught up, this action may be hidden.`,
        }
      }
    }
    const onGrid = !window.location.hash || window.location.hash === '#/' || window.location.hash.startsWith('#/grid') || stepPlace?.screen === 'grid'
    if (onGrid) {
      const viewMode = useGridStore.getState().viewMode
      if (viewMode === 'board' && isTableOnlyTarget(step.target, f)) {
        return {
          text: 'Columns and row actions are in Table view (you are looking at the Board right now).',
          action: { label: 'Switch to Table view', run: () => useGridStore.getState().setViewMode('table') },
        }
      }
      if (viewMode !== 'board' && isNamed(step.target) && 'stage' in step.target && step.target.stage !== undefined) {
        return {
          text: `The "${step.target.stage}" lane is in Board view.`,
          action: { label: 'Switch to Board view', run: () => useGridStore.getState().setViewMode('board') },
        }
      }
    }
    // Only a setup control Everyday mode hides; anything else is missing for another reason
    if (everydayMode && isEverydayLockedTarget(step.target, f)) {
      return {
        text: EVERYDAY_MODE_HELP_TEXT,
        action: {
          label: 'Turn off Everyday mode',
          run: () => { void turnOffEverydayModeFromHelp() },
        },
      }
    }
    if (isNamed(step.target)) {
      const instruction = last ? 'Choose “Done” to finish.' : 'Press “Next” to carry on.'
      return { text: `I can't see ${namedWords(step.target)} on the screen yet. It may have been renamed or removed. ${instruction}` }
    }
    const backAction = guide.index > 0 ? { label: `Go back to Step ${guide.index}`, run: () => back() } : undefined
    // A first step has no step before it to point back to
    if (guide.index === 0) {
      return {
        text: label
          ? `I can't see "${label}" on this screen. It may have been renamed or removed${guide.steps.length > 1 ? ': press Next to carry on' : ''}.`
          : `I can't see it on this screen. It may have been renamed or removed${guide.steps.length > 1 ? ': press Next to carry on' : ''}.`,
      }
    }
    return {
      text: label
        ? `I can't see "${label}" on the screen yet. Do the step before it first (press Back to see it), then press "Show this step again".`
        : 'I can\'t see it on the screen yet. Do the step before it first, then press "Show this step again".',
      action: backAction,
    }
  }

  const cutout = target ? {
    left: Math.max(2, target.x - 6),
    top: Math.max(2, target.y - 6),
    width: Math.max(12, Math.min(viewport.w - 4, target.x + target.w + 6) - Math.max(2, target.x - 6)),
    height: Math.max(12, Math.min(viewport.h - 4, target.y + target.h + 6) - Math.max(2, target.y - 6)),
  } : null

  return (
    <div className={`fixed inset-0 ${LAYER.guide} pointer-events-none`} data-help-guide="">
      {/* The dim, with a hole over the target; it lets every click through */}
      {cutout ? (
        <div aria-hidden="true" className="fixed rounded-lg" data-guide-box={target ? `${target.x},${target.y},${target.w},${target.h}` : undefined}
          style={{
            left: cutout.left,
            top: cutout.top,
            width: cutout.width,
            height: cutout.height,
            boxShadow: '0 0 0 3px #3b82f6, 0 0 0 6px rgb(59 130 246 / 0.25), 0 0 0 9999px rgb(15 23 42 / 0.52)',
          }} />
      ) : (
        <div aria-hidden="true" className="fixed inset-0 bg-slate-900/55" />
      )}

      {/* The pointer: its tip lands cleanly at (pointer.x, pointer.y); it only points, never clicks */}
      {target && (
        <div aria-hidden="true" data-testid="guide-pointer" className="fixed left-0 top-0"
          style={{ transform: `translate(${pointer.x}px, ${pointer.y}px)`, transition: glide }}>
          <MousePointer2 className="w-10 h-10 text-white fill-blue-600 drop-shadow-lg" style={{ transform: 'translate(-6px, -6px)' }} strokeWidth={1.5} />
        </div>
      )}

      {/* The bubble: solid, in front of everything, draggable and resizable */}
      <div
        ref={bubbleRef}
        role="dialog"
        aria-label={`Show me: ${f(guide.title)}`}
        aria-describedby="guide-step-text"
        tabIndex={-1}
        data-help-bubble=""
        data-moved={guide.bubbleAt ? '' : undefined}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        className="fixed pointer-events-auto outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-lg"
        style={{ left: box.x, top: box.y, width: box.w, height: box.h, cursor: 'grab', touchAction: 'pan-y' }}
      >
        <div
          data-jiggling={jiggling ? '' : undefined}
          className={`relative rounded-lg border-2 border-slate-700 dark:border-slate-300 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-2xl ${jiggling ? 'motion-jiggle' : ''}`}
          style={{ width, transform: `scale(${scale})`, transformOrigin: 'top left' }}
        >
          {tail && <Tail side={tail} target={target} box={box} scale={scale} />}
          <div ref={contentRef} data-guide-content="" className="overflow-y-auto overscroll-contain rounded-lg" style={{ maxHeight: box.h / scale - 4 }}>
            <div ref={innerRef} className="p-4 space-y-3 [overflow-wrap:anywhere]">
              <div className="flex items-center gap-3 min-w-0">
                <span ref={pipRef} className="inline-flex shrink-0 empty:hidden">
                  <PipMascot mood={pipMood} pointAngle={pointAngle} compact />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold text-blue-700 dark:text-blue-300">
                    Step {guide.index + 1} of {guide.steps.length}
                  </p>
                  <p className="text-base text-slate-600 dark:text-slate-300 truncate">{f(guide.title)}</p>
                </div>
              </div>
              {afterThis && (
                <p className="text-base rounded-lg bg-blue-50 dark:bg-slate-800 text-slate-900 dark:text-slate-50 px-3 py-2" data-guide-then="">
                  First this: it is needed for &ldquo;{f(afterThis.title)}&rdquo;. At the end, &ldquo;Done, carry on&rdquo; goes back to it.
                </p>
              )}
              <div id="guide-step-text" className="space-y-2 text-base leading-relaxed" aria-live="polite">
                {what ? (
                  <>
                    <p className="font-semibold" data-guide-why="">{f(what.text)}</p>
                    <p className="text-slate-600 dark:text-slate-300">{modHelp(f(step.do))}</p>
                  </>
                ) : (
                  <>
                    {hint && (
                      <p className="rounded-lg bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-blue-700 text-blue-900 dark:text-blue-100 px-3 py-2 font-medium" data-guide-hint="">
                        {hint}
                      </p>
                    )}
                    <p className="font-semibold">{modHelp(f(step.do))}</p>
                    <p>{modHelp(f(step.why))}</p>
                    <p className="text-slate-700 dark:text-slate-200">{modHelp(f(step.next))}</p>
                  </>
                )}
              </div>
              {what?.action && (
                <SecondaryButton className="w-full" onClick={what.action.run}>{f(what.action.label)}</SecondaryButton>
              )}
              {quickDoneMsg && (
                <p role="status" className="text-base rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-100 px-3 py-2">
                  {quickDoneMsg}
                </p>
              )}
              {quickErrMsg && (
                <p role="alert" className="text-base rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/60 text-red-900 dark:text-red-100 px-3 py-2">
                  {quickErrMsg}
                </p>
              )}
              {stepQuickAction && !quickDoneMsg && !(everydayMode && changesSetup(stepQuickAction.kind)) && (
                <div className="space-y-1">
                  <SecondaryButton
                    size="compact"
                    className="w-full"
                    icon={<Wand2 className="w-4 h-4" />}
                    disabled={quickBusy}
                    onClick={() => void handleStepQuickAction(stepQuickAction)}
                    onMouseDown={e => e.preventDefault()}
                  >
                    {stepQuickAction.label ? f(stepQuickAction.label) : 'Do this step for me'}
                  </SecondaryButton>
                  <p className="text-base text-slate-700 dark:text-slate-200">{f(stepQuickAction.summary)}</p>
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <SecondaryButton onClick={back} disabled={guide.index === 0} data-allow-repeat="" onMouseDown={e => e.preventDefault()}>Back</SecondaryButton>
                <SecondaryButton onClick={again} data-allow-repeat="" onMouseDown={e => e.preventDefault()}>Show this step again</SecondaryButton>
                <PrimaryButton onClick={handleNext} data-allow-repeat="" onMouseDown={e => e.preventDefault()}>{last ? (afterThis ? 'Done, carry on' : 'Done') : 'Next'}</PrimaryButton>
                <SecondaryButton onClick={stop} onMouseDown={e => e.preventDefault()}>Stop</SecondaryButton>
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap border-t border-slate-200 dark:border-slate-700 pt-3">
                <div className="flex items-center gap-2 text-base">
                  <Toggle checked={guide.auto} onChange={setAuto} labelId="guide-auto-label" showState={false} />
                  <span id="guide-auto-label">Keep going by itself</span>
                </div>
                {guide.auto && (
                  <SecondaryButton size="compact" onClick={() => setPaused(!guide.paused)} onMouseDown={e => e.preventDefault()}>
                    {guide.paused ? 'Carry on' : 'Pause'}
                  </SecondaryButton>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Pointer speed">
                <span className="text-base text-slate-700 dark:text-slate-200">Pointer:</span>
                <SecondaryButton size="compact" disabled={speed === 'slower'} onClick={() => setSpeed(speed === 'faster' ? 'normal' : 'slower')} onMouseDown={e => e.preventDefault()}>Slower</SecondaryButton>
                <SecondaryButton size="compact" disabled={speed === 'faster'} onClick={() => setSpeed(speed === 'slower' ? 'normal' : 'faster')} onMouseDown={e => e.preventDefault()}>Faster</SecondaryButton>
              </div>
              <p className="text-base text-slate-600 dark:text-slate-300">
                Keys: → Next · ← Back · R again · Esc stop · Shift+arrows move · + or − size · F6 comes back here
              </p>
            </div>
          </div>
          {(['tl', 'tr', 'bl', 'br'] as const).map(c => (
            <span key={c} data-corner={c} aria-hidden="true" onPointerDown={e => onCornerDown(e, c)}
              // On the corner itself, half outside, so it never covers the text (a drag there moves the bubble)
              className={`absolute w-5 h-5 ${c[0] === 't' ? '-top-2' : '-bottom-2'} ${c[1] === 'l' ? '-left-2' : '-right-2'}`}
              style={{ cursor: c === 'tl' || c === 'br' ? 'nwse-resize' : 'nesw-resize' }} />
          ))}
        </div>
      </div>
    </div>
  )
}

/** Targets that only appear when the grid is in Table view (hidden on Board view) */
function isTableOnlyTarget(target: GuideStepTarget, fill: (text: string) => string): boolean {
  if ('css' in target) return target.css.includes('columnheader') || target.css.includes('gridcell')
  if ('tour' in target) return target.tour === 'grouping-btn' || target.tour === 'row-select' || target.tour === 'row-star' || target.tour === 'profile-icon'
  if ('label' in target) {
    const n = normLabel(fill(target.label))
    return n === 'column options' || n.startsWith('more actions for this')
  }
  return false
}

type GuideStepTarget = import('../../../shared/help/types').GuideTarget

/** A named target in words, for "I can't see …" */
function namedWords(t: NamedTarget): string {
  if ('report' in t) return `the report "${t.report}"`
  if (t.column !== undefined) return `the column "${t.column}" on ${t.list}`
  if (t.stage !== undefined) return `the ${t.stage} lane of the board (choose Board in the toolbar)`
  if (t.form !== undefined) return `the form "${t.form}" (click "Use a form" first)`
  if (t.firstRecord) return `a line in ${t.list}`
  return `${t.list} in the sidebar`
}

/** The small tail on the bubble's side facing the target */
function Tail({ side, target, box, scale }: { side: Side; target: Box | null; box: Box; scale: number }): React.ReactElement | null {
  if (!target) return null
  // Along the edge, as close to the target's middle as the bubble allows (in the unscaled bubble's units)
  const along = side === 'left' || side === 'right'
    ? Math.max(16, Math.min((target.y + target.h / 2 - box.y) / scale, box.h / scale - 32))
    : Math.max(16, Math.min((target.x + target.w / 2 - box.x) / scale, box.w / scale - 32))
  const pos: React.CSSProperties =
    side === 'left' ? { left: -11, top: along - 10 }
      : side === 'right' ? { right: -11, top: along - 10 }
        : side === 'above' ? { top: -11, left: along - 10 }
          : { bottom: -11, left: along - 10 }
  return (
    <span aria-hidden="true" data-testid="guide-tail"
      className="absolute w-5 h-5 rotate-45 bg-white dark:bg-slate-900 border-slate-700 dark:border-slate-300"
      style={{ ...pos, borderStyle: 'solid', borderWidth: side === 'left' ? '0 0 2px 2px' : side === 'right' ? '2px 2px 0 0' : side === 'above' ? '2px 0 0 2px' : '0 2px 2px 0' }} />
  )
}
