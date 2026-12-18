/**
 * Pip's motion maths: easing, springs, colour mixing and the move from one
 * pose to the next. Everything here is a pure function of its inputs and the
 * time, so it can be tested without a DOM or a clock.
 */
import { VIEW_CENTER, type Body, type FrameEdge, type Particle, type PipFrame, type PipNode, type PipPose } from './types'

export function clamp(v: number, lo = 0, hi = 1): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function easeOutCubic(t: number): number {
  const c = clamp(t)
  return 1 - (1 - c) ** 3
}

export function easeInCubic(t: number): number {
  const c = clamp(t)
  return c * c * c
}

export function easeInOutCubic(t: number): number {
  const c = clamp(t)
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

/** 0 → 1 → 0 over [start, end], smooth at both ends; 0 outside */
export function bump(t: number, start: number, end: number): number {
  if (t <= start || t >= end) return 0
  return Math.sin((Math.PI * (t - start)) / (end - start))
}

/**
 * A damped spring's step response squeezed into p ∈ [0, 1]: it overshoots
 * (about 16 % at zeta 0.5, 30 % at 0.35) and rings back, and is exactly 1 from
 * p = 1 on, so anything driven by it lands precisely on its target.
 */
export function springEase(p: number, zeta = 0.5): number {
  if (p <= 0) return 0
  if (p >= 1) return 1
  const z = clamp(zeta, 0.05, 0.95)
  const omega = 4.6 / z
  const wd = omega * Math.sqrt(1 - z * z)
  const decay = Math.exp(-z * omega * p)
  const raw = 1 - decay * (Math.cos(wd * p) + ((z * omega) / wd) * Math.sin(wd * p))
  // The last 1 % of ringing is faded out rather than cut, so there is no snap
  return 1 + (raw - 1) * (1 - smoothstep(0.8, 1, p))
}

/** A repeatable 0..1 value for any number (no state, so frames can be recomputed) */
export function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

const rgbCache = new Map<string, readonly [number, number, number]>()
function rgb(hex: string): readonly [number, number, number] {
  const hit = rgbCache.get(hex)
  if (hit) return hit
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const num = Number.parseInt(clean, 16)
  const out = [(num >> 16) & 255, (num >> 8) & 255, num & 255] as const
  // The writer also mixes intermediate gradient colors. Keep a small
  // working palette instead of retaining every blended shade for hours.
  if (rgbCache.size >= 512) rgbCache.clear()
  rgbCache.set(hex, out)
  return out
}

export function mixColor(a: string, b: string, t: number): string {
  if (a === b || t <= 0) return a
  if (t >= 1) return b
  const [r1, g1, b1] = rgb(a)
  const [r2, g2, b2] = rgb(b)
  const r = Math.round(lerp(r1, r2, t))
  const g = Math.round(lerp(g1, g2, t))
  const bl = Math.round(lerp(b1, b2, t))
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`
}

export function rotateAbout(x: number, y: number, deg: number, cx: number, cy: number): [number, number] {
  if (!deg) return [x, y]
  const rad = (deg * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const dx = x - cx
  const dy = y - cy
  return [cx + dx * c - dy * s, cy + dx * s + dy * c]
}

export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`
}

export function identityBody(): Body {
  return { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1, px: VIEW_CENTER, py: VIEW_CENTER }
}

/** Where a point in Pip's body space ends up on screen */
export function bodyToWorld(b: Body, x: number, y: number): [number, number] {
  const lx = (x - b.px) * b.sx
  const ly = (y - b.py) * b.sy
  const [rx, ry] = rotateAbout(lx, ly, b.rot, 0, 0)
  return [rx + b.px + b.tx, ry + b.py + b.ty]
}

export function restEdges(pose: PipPose): FrameEdge[] {
  return pose.edges.map(([a, b, w]) => ({
    key: edgeKey(a, b),
    from: Math.min(a, b),
    to: Math.max(a, b),
    weight: w,
    draw: 1,
    anchorFrom: true,
    glow: 0,
  }))
}

export function restFrame(pose: PipPose): PipFrame {
  return {
    nodes: pose.nodes.map(n => ({ ...n })),
    edges: restEdges(pose),
    particles: [],
    rings: [],
    body: identityBody(),
    aura: { x: VIEW_CENTER, y: VIEW_CENTER, scale: 1, intensity: 1, warm: 0 },
    rim: 0,
  }
}

export function cloneFrame(f: PipFrame): PipFrame {
  return {
    nodes: f.nodes.map(n => ({ ...n })),
    edges: f.edges.map(e => ({ ...e })),
    particles: f.particles.map(p => ({ ...p })),
    rings: f.rings.map(r => ({ ...r })),
    body: { ...f.body },
    aura: { ...f.aura },
    rim: f.rim,
  }
}

// ── Moving between poses ─────────────────────────────────────────────────────

/** How long one star takes to reach its new place */
export const MORPH_NODE_MS = 560
/** The wait between one star setting off and the next (a sweep, not a jump) */
export const MORPH_STAGGER_MS = 16
/** How long an arriving line takes to draw from one star to the other */
export const EDGE_DRAW_MS = 240
const EDGE_DRAW_START_MS = MORPH_NODE_MS * 0.3
const EDGE_DRAW_GAP_MS = 26
const EDGE_RETRACT_MS = MORPH_NODE_MS * 0.45

/** What was on screen when a move began */
export interface MorphSource {
  nodes: readonly PipNode[]
  edges: readonly FrameEdge[]
}

/** Stars set off in a clockwise sweep from the top of their new place */
function sweepRanks(to: PipPose): number[] {
  const order = to.nodes
    .map((n, i) => ({ i, a: (Math.atan2(n.y - VIEW_CENTER, n.x - VIEW_CENTER) + Math.PI * 2.5) % (Math.PI * 2) }))
    .sort((p, q) => p.a - q.a)
  const ranks: number[] = new Array<number>(to.nodes.length).fill(0)
  order.forEach((o, rank) => {
    ranks[o.i] = rank
  })
  return ranks
}

const rankCache = new WeakMap<PipPose, number[]>()
function ranksFor(to: PipPose): number[] {
  const hit = rankCache.get(to)
  if (hit) return hit
  const made = sweepRanks(to)
  rankCache.set(to, made)
  return made
}

export function morphDurationMs(from: MorphSource, to: PipPose): number {
  const fromKeys = new Set(from.edges.map(e => e.key))
  const arriving = to.edges.filter(([a, b]) => !fromKeys.has(edgeKey(a, b))).length
  const nodesDone = MORPH_NODE_MS + (to.nodes.length - 1) * MORPH_STAGGER_MS
  const edgesDone = arriving > 0 ? EDGE_DRAW_START_MS + (arriving - 1) * EDGE_DRAW_GAP_MS + EDGE_DRAW_MS : 0
  return Math.max(nodesDone, edgesDone)
}

/**
 * The constellation `ms` into a move from `from` to `to`. Each star springs to
 * its place on its own clock (overshoot and settle) along a slight arc and
 * swells in flight; lines that stay re-weight, lines that arrive draw from one
 * star to the other, lines that go shrink into their far star.
 */
export function sampleMorph(
  from: MorphSource,
  to: PipPose,
  ms: number,
): { nodes: PipNode[]; edges: FrameEdge[]; done: boolean } {
  if (ms >= morphDurationMs(from, to)) {
    return { nodes: to.nodes.map(n => ({ ...n })), edges: restEdges(to), done: true }
  }
  const ranks = ranksFor(to)
  const nodes = to.nodes.map((t, i) => {
    const f = from.nodes[i] ?? t
    const local = (ms - (ranks[i] ?? 0) * MORPH_STAGGER_MS) / MORPH_NODE_MS
    const e = springEase(local, 0.52)
    const lin = clamp(local)
    const dx = t.x - f.x
    const dy = t.y - f.y
    // Perpendicular, always the same hand, so the whole figure swirls into place
    const arc = Math.sin(Math.PI * lin) * 0.2
    const ec = clamp(e)
    return {
      x: f.x + dx * e - dy * arc,
      y: f.y + dy * e + dx * arc,
      r: lerp(f.r, t.r, ec) * (1 + 0.32 * Math.sin(Math.PI * lin)),
      color: mixColor(f.color, t.color, ec),
      opacity: lerp(f.opacity, t.opacity, ec),
    }
  })

  const fromByKey = new Map(from.edges.map(e => [e.key, e]))
  const toKeys = new Set<string>()
  const edges: FrameEdge[] = []
  let arrivingIdx = 0
  const shared = clamp(ms / MORPH_NODE_MS)
  for (const [a, b, w] of to.edges) {
    const key = edgeKey(a, b)
    toKeys.add(key)
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const prev = fromByKey.get(key)
    if (prev) {
      const wPrev = prev.weight * prev.draw
      edges.push({ key, from: lo, to: hi, weight: lerp(wPrev, w, shared), draw: 1, anchorFrom: true, glow: 0 })
      continue
    }
    const start = EDGE_DRAW_START_MS + arrivingIdx * EDGE_DRAW_GAP_MS
    arrivingIdx += 1
    const draw = easeOutCubic((ms - start) / EDGE_DRAW_MS)
    if (draw <= 0) continue
    edges.push({ key, from: lo, to: hi, weight: w, draw, anchorFrom: true, glow: 0 })
  }
  const retract = 1 - easeInCubic(ms / EDGE_RETRACT_MS)
  if (retract > 0) {
    for (const e of from.edges) {
      if (toKeys.has(e.key)) continue
      edges.push({ ...e, weight: e.weight * e.draw, draw: retract, anchorFrom: false, glow: 0 })
    }
  }
  return { nodes, edges, done: false }
}

// ── Blending two frames (one act handing over to the next) ───────────────────

function lerpAngle(a: number, b: number, t: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180
  return a + d * t
}

function fadeParticles(ps: readonly Particle[], k: number): Particle[] {
  return ps.map(p => ({ ...p, opacity: p.opacity * k }))
}

export function blendFrames(a: PipFrame, b: PipFrame, w: number): PipFrame {
  const t = clamp(w)
  if (t >= 1) return b
  const nodes = b.nodes.map((nb, i) => {
    const na = a.nodes[i] ?? nb
    return {
      x: lerp(na.x, nb.x, t),
      y: lerp(na.y, nb.y, t),
      r: lerp(na.r, nb.r, t),
      color: mixColor(na.color, nb.color, t),
      opacity: lerp(na.opacity, nb.opacity, t),
    }
  })
  const fromA = new Map(a.edges.map(e => [e.key, e]))
  const byKey = new Map<string, FrameEdge>()
  for (const e of b.edges) {
    const prev = fromA.get(e.key)
    byKey.set(
      e.key,
      prev
        ? { ...e, weight: lerp(prev.weight, e.weight, t), draw: lerp(prev.draw, e.draw, t), glow: lerp(prev.glow, e.glow, t) }
        : { ...e, weight: e.weight * t },
    )
  }
  for (const e of a.edges) {
    if (!byKey.has(e.key)) byKey.set(e.key, { ...e, weight: e.weight * (1 - t) })
  }
  return {
    nodes,
    edges: [...byKey.values()],
    particles: [...fadeParticles(a.particles, 1 - t), ...fadeParticles(b.particles, t)],
    rings: [...a.rings.map(r => ({ ...r, opacity: r.opacity * (1 - t) })), ...b.rings.map(r => ({ ...r, opacity: r.opacity * t }))],
    body: {
      tx: lerp(a.body.tx, b.body.tx, t),
      ty: lerp(a.body.ty, b.body.ty, t),
      rot: lerpAngle(a.body.rot, b.body.rot, t),
      sx: lerp(a.body.sx, b.body.sx, t),
      sy: lerp(a.body.sy, b.body.sy, t),
      px: lerp(a.body.px, b.body.px, t),
      py: lerp(a.body.py, b.body.py, t),
    },
    aura: {
      x: lerp(a.aura.x, b.aura.x, t),
      y: lerp(a.aura.y, b.aura.y, t),
      scale: lerp(a.aura.scale, b.aura.scale, t),
      intensity: lerp(a.aura.intensity, b.aura.intensity, t),
      warm: lerp(a.aura.warm, b.aura.warm, t),
    },
    rim: lerp(a.rim, b.rim, t),
  }
}
