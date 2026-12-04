/**
 * Builds one frame of Pip from its timeline and the time: the move between
 * poses, the mood's loop, any act on top, blinking and the pointer. Pure: the
 * same timeline and time always give the same frame.
 */
import { ACT_DURATIONS, ACT_OWNS_EYES, applyActInPlace, type PipAct } from './acts'
import { blendFrames, bodyToWorld, bump, clamp, cloneFrame, identityBody, restEdges, sampleMorph, smoothstep, type MorphSource } from './engine'
import { MOOD_LOOPS } from './moods'
import { capEffects } from './particles'
import type { PoseKey } from './poses'
import { VIEW_CENTER, type PipCtx, type PipFrame, type PipPointer, type PipPose } from './types'

/** How long one act hands over to the next when clicked mid-way */
export const ACT_HANDOVER_MS = 180
/** How long the old mood's loop takes to fade into the new one */
export const MOOD_HANDOVER_MS = 420

export interface PipTimeline {
  poseKey: PoseKey
  rest: PipPose
  moodStartMs: number
  /** The mood that was showing before, fading out */
  prevMood: { poseKey: PoseKey; rest: PipPose; startMs: number; switchMs: number } | null
  morph: { from: MorphSource; startMs: number } | null
  act: { kind: PipAct; startMs: number } | null
  /** The act a new one replaced, still fading out */
  prevAct: { kind: PipAct; startMs: number; switchMs: number } | null
  pointer: PipPointer
  compact: boolean
  pointAngle: number
}

export function newTimeline(poseKey: PoseKey, rest: PipPose, now: number, compact: boolean, pointAngle: number): PipTimeline {
  return {
    poseKey,
    rest,
    moodStartMs: now,
    prevMood: null,
    morph: null,
    act: null,
    prevAct: null,
    pointer: { x: 0, y: 0, active: false },
    compact,
    pointAngle,
  }
}

export interface Composed {
  frame: PipFrame
  /** The stars before loops and acts: where the next move starts from */
  base: MorphSource
  morphDone: boolean
  actDone: boolean
}

/** How closed the eyes are (0..1): a blink every 4.1 s, a double one every third time */
export function blinkAmount(tSec: number): number {
  const period = 4.1
  const u = tSec % period
  const k = Math.floor(tSec / period)
  const single = bump(u, 3.85, 4.05)
  const second = k % 3 === 2 ? bump(u, 3.55, 3.75) : 0
  return Math.max(single, second)
}

function withLoop(base: MorphSource, poseKey: PoseKey, tSec: number, ctx: PipCtx): PipFrame {
  const f: PipFrame = {
    nodes: base.nodes.map(n => ({ ...n })),
    edges: base.edges.map(e => ({ ...e })),
    particles: [],
    rings: [],
    body: identityBody(),
    aura: { x: VIEW_CENTER, y: VIEW_CENTER, scale: 1, intensity: 1, warm: 0 },
    rim: 0,
  }
  MOOD_LOOPS[poseKey](f, Math.max(0, tSec), ctx)
  return f
}

function layAct(f: PipFrame, kind: PipAct, tSec: number, ctx: PipCtx): PipFrame {
  const out = cloneFrame(f)
  const loopCount = out.particles.length
  applyActInPlace(kind, out, tSec, ctx)
  // The act's effects go first, so the pool drops the loop's before the act's
  out.particles = [...out.particles.slice(loopCount), ...out.particles.slice(0, loopCount)]
  return out
}

export function composeFrame(tl: PipTimeline, now: number): Composed {
  let nodes: PipFrame['nodes']
  let edges: PipFrame['edges']
  let morphDone = true
  if (tl.morph) {
    const s = sampleMorph(tl.morph.from, tl.rest, now - tl.morph.startMs)
    nodes = s.nodes
    edges = s.edges
    morphDone = s.done
  } else {
    nodes = tl.rest.nodes.map(n => ({ ...n }))
    edges = restEdges(tl.rest)
  }
  const base: MorphSource = { nodes, edges }
  const ctx: PipCtx = { compact: tl.compact, pointer: tl.pointer, pointAngle: tl.pointAngle, rest: tl.rest }

  let f = withLoop(base, tl.poseKey, (now - tl.moodStartMs) / 1000, ctx)
  if (tl.prevMood) {
    const w = (now - tl.prevMood.switchMs) / MOOD_HANDOVER_MS
    if (w < 1) {
      const old = withLoop(base, tl.prevMood.poseKey, (now - tl.prevMood.startMs) / 1000, { ...ctx, rest: tl.prevMood.rest })
      f = blendFrames(old, f, smoothstep(0, 1, w))
    }
  }

  let actDone = true
  let ownsEyes = false
  if (tl.act) {
    const tA = (now - tl.act.startMs) / 1000
    if (tA < ACT_DURATIONS[tl.act.kind]) {
      actDone = false
      ownsEyes = ACT_OWNS_EYES[tl.act.kind]
      const withAct = layAct(f, tl.act.kind, tA, ctx)
      const prev = tl.prevAct
      const hw = prev ? (now - prev.switchMs) / ACT_HANDOVER_MS : 1
      if (prev && hw < 1 && (now - prev.startMs) / 1000 < ACT_DURATIONS[prev.kind]) {
        const old = layAct(f, prev.kind, (now - prev.startMs) / 1000, ctx)
        f = blendFrames(old, withAct, smoothstep(0, 1, hw))
      } else {
        f = withAct
      }
    }
  }

  const eyes = tl.rest.eyes
  if (!ownsEyes && eyes.length) {
    const closed = blinkAmount((now - tl.moodStartMs) / 1000)
    for (const i of eyes) {
      const n = f.nodes[i]
      if (!n) continue
      n.r *= 1 - 0.72 * closed
      n.opacity *= 1 - 0.4 * closed
      if (tl.pointer.active) {
        n.x += tl.pointer.x * 1.8
        n.y += tl.pointer.y * 1.5
      }
    }
  }
  if (tl.pointer.active) {
    f.body.tx += tl.pointer.x * 1.1
    f.body.ty += tl.pointer.y * 1.1
    f.aura.x += tl.pointer.x * 3.5
    f.aura.y += tl.pointer.y * 3.5
  }

  for (const p of f.particles) {
    if (!p.local) continue
    const [x, y] = bodyToWorld(f.body, p.x, p.y)
    p.x = x
    p.y = y
    if (p.tx !== null && p.ty !== null) {
      const [tx, ty] = bodyToWorld(f.body, p.tx, p.ty)
      p.tx = tx
      p.ty = ty
    }
    p.local = false
  }
  capEffects(f, tl.compact)
  f.aura.intensity = Math.max(0, f.aura.intensity)
  f.aura.warm = clamp(f.aura.warm)
  return { frame: f, base, morphDone, actDone }
}
