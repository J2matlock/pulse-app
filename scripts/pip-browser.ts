/**
 * A browser-only host for Pip's SVG engine. No React runtime, Electron,
 * account, workspace or network access. The SVG comes from PipSvg at build.
 * Regenerate with npm run preview:pip from the Pulse sources.
 */
import { isPipAct, type PipAct } from '../src/renderer/components/help/pip/acts'
import { composeFrame, enterMood, newTimeline, MOOD_HANDOVER_MS, type Composed } from '../src/renderer/components/help/pip/compose'
import { clamp, restFrame } from '../src/renderer/components/help/pip/engine'
import { POSES, POSE_KEYS, type PoseKey } from '../src/renderer/components/help/pip/poses'
import { ACT_DURATIONS, BOOP_QUIPS, drawsFor } from '../src/renderer/components/help/pip/repertoire'
import { collectSlots, writeFrame } from '../src/renderer/components/help/pip/writer'

declare const __PIP_SVG__: string

const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
const players = new WeakMap<HTMLElement, (key: PoseKey, tip?: string) => void>()
const draws = drawsFor({ random: Math.random })
let id = 0

function makeSvg(container: HTMLElement, size: number) {
  // Only the numeric ID changes. No part of the page supplies markup.
  const skeleton = document.createElement('template')
  skeleton.innerHTML = __PIP_SVG__.replaceAll('PIPID', 'pip-' + ++id)
  const svg = skeleton.content.querySelector('svg')!
  svg.classList.add('pip-svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  container.append(svg)
  return collectSlots(svg)
}

function isPose(s: string | undefined): s is PoseKey {
  return s !== undefined && (POSE_KEYS as readonly string[]).includes(s)
}

function mount(host: HTMLElement): void {
  if (players.has(host)) return
  const interactive = host.dataset.interactive === 'true'
  const size = clamp(Number(host.dataset.size) || 66, 24, 256)
  const key = isPose(host.dataset.mood) ? host.dataset.mood : 'welcome'
  const fallback = newTimeline(key, POSES[key], performance.now(), size <= 40, 0)
  const surface = interactive ? document.createElement('button') : host
  if (interactive) {
    surface.setAttribute('type', 'button')
    surface.setAttribute('class', 'pip-hello')
    surface.setAttribute('aria-label', 'Say hello to Pip')
    host.append(surface)
  }
  const slots = makeSvg(surface, size)
  const tip = host.dataset.quipTarget ? document.querySelector<HTMLElement>(host.dataset.quipTarget) : null
  let words = tip?.textContent ?? ''
  let reset = 0
  let clicks: number[] = []
  let frame = 0
  let previous = 0
  let started = false
  let onscreen = !('IntersectionObserver' in window)
  let nextIdle = 0
  let painted: Composed | null = null
  const pointer = { x: 0, y: 0, active: false }
  host.dataset.mood = key

  const running = () => !document.hidden && onscreen && !motion.matches && host.isConnected && size > 24
  function reserveIdle(now: number) {
    nextIdle = now + 9000 + Math.random() * 7000
  }
  function play(kind: PipAct, now: number) {
    if (!running()) return
    const old = fallback.act
    fallback.prevAct = old && now - old.startMs < ACT_DURATIONS[old.kind] * 1000 ? { ...old, switchMs: now } : null
    fallback.act = { kind, startMs: now }
    host.dataset.pipAct = kind
    reserveIdle(now + ACT_DURATIONS[kind] * 1000)
  }

  function tick(now: number) {
    frame = 0
    if (!running()) return
    const t = 1 - Math.exp(-clamp(now - previous, 0, 96) / 74)
    previous = now
    const cursor = fallback.pointer
    cursor.x += (pointer.x - cursor.x) * t
    cursor.y += (pointer.y - cursor.y) * t
    cursor.active = pointer.active || Math.abs(cursor.x) + Math.abs(cursor.y) > 0.01
    if (now >= nextIdle && !fallback.act && !['guiding', 'thinking', 'listening', 'puzzled'].includes(fallback.poseKey)) {
      const idle = !fallback.compact && (fallback.poseKey === 'idle' || fallback.poseKey === 'welcome')
      play(idle ? draws.freeTime() : fallback.rest.eyes.length ? draws.idle() : draws.quiet(), now)
    }
    const result = composeFrame(fallback, now)
    writeFrame(slots, result.frame)
    painted = result
    if (result.morphDone) fallback.morph = null
    if (fallback.prevMood && now - fallback.prevMood.switchMs > MOOD_HANDOVER_MS) fallback.prevMood = null
    if (result.actDone && fallback.act) {
      fallback.act = null
      fallback.prevAct = null
      delete host.dataset.pipAct
    }
    frame = requestAnimationFrame(tick)
  }

  function refresh() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    const now = performance.now()
    if (!running()) {
      fallback.prevMood = null
      fallback.morph = null
      fallback.act = null
      fallback.prevAct = null
      delete host.dataset.pipAct
      painted = null
      writeFrame(slots, restFrame(fallback.rest))
      return
    }
    reserveIdle(now)
    if (!started) {
      started = true
      fallback.moodStartMs = now
      play('assemble', now)
    }
    tick(now)
  }

  if (interactive) {
    surface.addEventListener('click', () => {
      const now = performance.now()
      if (fallback.compact && fallback.poseKey === 'guiding') {
        play('ringPulse', now)
        return
      }
      clicks = [...clicks.filter(at => now - at < 2500), now]
      const kind = clicks.length >= 5 ? 'dizzy' : draws.hello()
      if (clicks.length >= 5) clicks = []
      play(kind, now)
      if (tip) {
        window.clearTimeout(reset)
        tip.textContent = BOOP_QUIPS[kind]
        reset = window.setTimeout(() => { tip.textContent = words }, 3400)
      }
    })
    surface.addEventListener('pointermove', ev => {
      const rect = surface.getBoundingClientRect()
      pointer.x = clamp((ev.clientX - rect.left) / rect.width * 2 - 1, -1, 1)
      pointer.y = clamp((ev.clientY - rect.top) / rect.height * 2 - 1, -1, 1)
      pointer.active = true
    })
    surface.addEventListener('pointerleave', () => Object.assign(pointer, { x: 0, y: 0, active: false }))
  }
  players.set(host, (mood, text) => {
    const now = performance.now()
    host.dataset.mood = mood
    window.clearTimeout(reset)
    if (text !== undefined) words = text
    if (tip) tip.textContent = words
    enterMood(fallback, mood, POSES[mood], now, painted)
    if (!fallback.act) delete host.dataset.pipAct
    refresh()
  })
  motion.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', refresh)
  if (typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(entries => {
      onscreen = entries.at(-1)?.isIntersecting ?? false
      refresh()
    }).observe(host)
  }
  refresh()
}

/** A still contact sheet. At most one entry plays at a time, on request. */
function sheet(root: HTMLElement) {
  const entries = new Map<HTMLElement, (p: number) => void>()
  const size = root.querySelector<HTMLSelectElement>('[data-size-control]')
  const mood = root.querySelector<HTMLSelectElement>('[data-mood-control]')
  const slider = root.querySelector<HTMLInputElement>('[data-frame-control]')
  let frame = 0
  let active: HTMLElement | null = null
  for (const btn of root.querySelectorAll<HTMLElement>('[data-preview-act]')) {
    const name = btn.dataset.previewAct
    if (!isPipAct(name)) continue
    const slots = makeSvg(btn.querySelector('span')!, 96)
    const draw = (p: number) => {
      const pose = isPose(mood?.value) ? mood.value : 'idle'
      // The entrance starts with the mood. Other cards show greetings
      // against a settled loop, as if the user waited before clicking.
      const tl = newTimeline(pose, POSES[pose], name === 'assemble' ? 0 : -4000, size?.value === '40', 0)
      tl.act = { kind: name, startMs: 0 }
      writeFrame(slots, composeFrame(tl, p * ACT_DURATIONS[name] * 1000).frame)
    }
    entries.set(btn, draw)
    btn.addEventListener('click', () => {
      stop()
      active = btn
      btn.setAttribute('aria-pressed', 'true')
      const words = root.querySelector<HTMLElement>('[data-preview-words]')
      if (words) words.textContent = name === 'assemble' ? 'Pip arrives when help opens.' : BOOP_QUIPS[name]
      if (motion.matches) return
      const start = performance.now()
      function step(now: number) {
        const p = (now - start) / (ACT_DURATIONS[name as PipAct] * 1000)
        if (p >= 1 || motion.matches || document.hidden) { stop(); return }
        draw(clamp(p))
        frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    })
  }
  const still = () => Number(slider?.value ?? '50') / 100
  function stop() {
    cancelAnimationFrame(frame)
    if (!active) return
    active.setAttribute('aria-pressed', 'false')
    entries.get(active)?.(still())
    active = null
  }
  const update = () => {
    stop()
    root.style.setProperty('--size', (size?.value ?? '96') + 'px')
    for (const draw of entries.values()) draw(still())
  }
  size?.addEventListener('change', update)
  mood?.addEventListener('change', update)
  slider?.addEventListener('input', update)
  document.addEventListener('visibilitychange', stop)
  motion.addEventListener('change', stop)
  update()
}

function mountAll() {
  document.querySelectorAll<HTMLElement>('[data-pip-web]').forEach(mount)
}
function setMood(selector: string, mood: PoseKey, text?: string) {
  const host = document.querySelector<HTMLElement>(selector)
  if (host && isPose(mood)) players.get(host)?.(mood, text)
}
Object.assign(window, { PulsePip: { mountAll, setMood } })
function start() {
  mountAll()
  const grid = document.querySelector<HTMLElement>('[data-pip-sheet]')
  if (grid) sheet(grid)
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
else start()
