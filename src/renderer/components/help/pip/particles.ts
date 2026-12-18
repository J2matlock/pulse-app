/**
 * Pip's effects layer: sparks, comet tails, glints, rings and the pulse of
 * light that runs along its lines. Particles are worked out from the time
 * (where a spark thrown at t0 is at t), never simulated step by step, so any
 * frame can be recomputed and tested on its own.
 */
import { clamp, edgeKey, lerp, smoothstep } from './engine'
import { POOL, WHITE, type PipFrame, type Ring } from './types'

interface DotOpts {
  r?: number
  color?: string
  opacity?: number
  local?: boolean
}

export function addDot(f: PipFrame, x: number, y: number, o: DotOpts = {}): void {
  const opacity = o.opacity ?? 1
  if (opacity <= 0.01) return
  f.particles.push({
    x,
    y,
    r: o.r ?? 1.2,
    color: o.color ?? WHITE,
    opacity,
    tx: null,
    ty: null,
    width: 0,
    local: o.local ?? false,
  })
}

interface StreakOpts extends DotOpts {
  width?: number
}

/** A line from (tx, ty) to (x, y) with a dot at the head */
export function addStreak(f: PipFrame, tx: number, ty: number, x: number, y: number, o: StreakOpts = {}): void {
  const opacity = o.opacity ?? 1
  if (opacity <= 0.01) return
  f.particles.push({
    x,
    y,
    r: o.r ?? 0,
    color: o.color ?? WHITE,
    opacity,
    tx,
    ty,
    width: o.width ?? 1,
    local: o.local ?? false,
  })
}

/** A four-pointed twinkle: two crossing lines, `size` from the centre to a tip */
export function addGlint(
  f: PipFrame,
  x: number,
  y: number,
  size: number,
  o: DotOpts & { spin?: number } = {},
): void {
  if (size <= 0.05) return
  const a = ((o.spin ?? 0) * Math.PI) / 180
  const c = Math.cos(a) * size
  const s = Math.sin(a) * size
  const common = { color: o.color ?? WHITE, opacity: o.opacity ?? 1, local: o.local ?? false, width: Math.max(0.7, size * 0.28) }
  addStreak(f, x - c, y - s, x + c, y + s, common)
  addStreak(f, x + s * 0.8, y - c * 0.8, x - s * 0.8, y + c * 0.8, { ...common, r: Math.max(0.6, size * 0.26) })
}

export function addRing(f: PipFrame, ring: Ring): void {
  if (ring.opacity <= 0.01 || ring.r <= 0) return
  f.rings.push(ring)
}

export interface BurstOpts {
  cx: number
  cy: number
  /** Seconds since the burst */
  age: number
  count: number
  speed: number
  life: number
  colors: readonly string[]
  gravity?: number
  /** Air drag: sparks slow as they fly (per second) */
  drag?: number
  seed: number
  r?: number
  width?: number
  local?: boolean
}

/** Sparks thrown out from one point, with tails along their flight */
export function addBurst(f: PipFrame, o: BurstOpts): void {
  if (o.age < 0 || o.age > o.life) return
  const drag = o.drag ?? 2.2
  const g = o.gravity ?? 0
  const travel = (t: number): number => (drag > 0 ? (1 - Math.exp(-drag * t)) / drag : t)
  const fade = (1 - o.age / o.life) ** 1.3
  for (let j = 0; j < o.count; j += 1) {
    const jitter = Math.sin(o.seed * 13.7 + j * 7.1) * 0.5 + 0.5
    const ang = (Math.PI * 2 * j) / o.count + jitter * 0.5
    const v = o.speed * (0.75 + 0.5 * (Math.sin(o.seed * 3.3 + j * 2.9) * 0.5 + 0.5))
    const at = (t: number): [number, number] => {
      const d = v * travel(t)
      return [o.cx + Math.cos(ang) * d, o.cy + Math.sin(ang) * d + 0.5 * g * t * t]
    }
    const [x, y] = at(o.age)
    const [tx, ty] = at(Math.max(0, o.age - 0.1))
    addStreak(f, tx, ty, x, y, {
      r: o.r ?? 1.1,
      width: o.width ?? 1.1,
      color: o.colors[j % o.colors.length] ?? WHITE,
      opacity: fade,
      local: o.local,
    })
  }
}

/** A point `s` (0..1) of the way along the polyline through these stars */
export function pointOnPath(f: PipFrame, path: readonly number[], s: number): [number, number] {
  const segs = path.length - 1
  if (segs <= 0) {
    const n = f.nodes[path[0] ?? 0]
    return [n?.x ?? 48, n?.y ?? 48]
  }
  const u = clamp(s) * segs
  const k = Math.min(segs - 1, Math.floor(u))
  const a = f.nodes[path[k] ?? 0]
  const b = f.nodes[path[k + 1] ?? 0]
  if (!a || !b) return [48, 48]
  const w = u - k
  return [lerp(a.x, b.x, w), lerp(a.y, b.y, w)]
}

interface PulseOpts {
  color?: string
  trail?: number
  size?: number
  /** How far back the trail reaches, as a share of the path */
  spread?: number
  glow?: number
}

/**
 * The signature: a bead of light running through the stars along `path`,
 * with a fading trail, lighting each line it runs along.
 */
export function addPulse(f: PipFrame, path: readonly number[], s: number, o: PulseOpts = {}): void {
  if (s <= 0 || s >= 1 || path.length < 2) return
  const segs = path.length - 1
  const trail = o.trail ?? 4
  const spread = o.spread ?? 0.12
  const size = o.size ?? 1.6
  const color = o.color ?? WHITE
  const fade = smoothstep(0, 0.045, s) * (1 - smoothstep(0.91, 1, s))
  const [hx, hy] = pointOnPath(f, path, s)
  const [bx, by] = pointOnPath(f, path, Math.max(0, s - spread * 0.5))
  addStreak(f, bx, by, hx, hy, { r: size, width: size * 1.1, color, opacity: 0.95 * fade, local: true })
  for (let k = 1; k <= trail; k += 1) {
    const back = s - (spread * k) / trail
    if (back <= 0) break
    const [x, y] = pointOnPath(f, path, back)
    addDot(f, x, y, { r: size * (1 - k / (trail + 1)), color, opacity: 0.7 * fade * (1 - k / (trail + 1)), local: true })
  }
  const u = s * segs
  const byKey = new Map(f.edges.map(e => [e.key, e]))
  for (let k = 0; k < segs; k += 1) {
    const g = clamp(1 - Math.abs(u - (k + 0.5)) / 1.1) * (o.glow ?? 1) * fade
    if (g <= 0) continue
    const e = byKey.get(edgeKey(path[k] ?? 0, path[k + 1] ?? 0))
    if (e) e.glow = Math.max(e.glow, g)
  }
}

/** Keep within the pool the SVG has: the newest effects matter least, so drop from the end */
export function capEffects(f: PipFrame, compact: boolean): void {
  const pMax = compact ? POOL.particles.compact : POOL.particles.full
  if (f.particles.length > pMax) f.particles.length = pMax
  const rMax = compact ? POOL.rings.compact : POOL.rings.full
  if (f.rings.length > rMax) f.rings.length = rMax
  if (f.edges.length > POOL.edges) {
    f.edges.sort((a, b) => b.weight * b.draw - a.weight * a.draw)
    f.edges.length = POOL.edges
  }
}
