/**
 * One-shot acts: short timelines laid over whatever pose Pip is in. Each act
 * gets the frame built so far and the seconds since it began; its effect falls
 * to nothing by its last moment, and from its duration on it changes nothing,
 * so Pip always ends exactly on its resting pose.
 */
import {
  bodyToWorld,
  bump,
  clamp,
  cloneFrame,
  easeInCubic,
  easeOutCubic,
  hash01,
  lerp,
  mixColor,
  smoothstep,
  springEase,
} from './engine'
import { addBurst, addDot, addGlint, addPulse, addRing, addStreak } from './particles'
import { AMBER, BLUE, CYAN, ROSE, VIEW_CENTER, WHITE, type ActFn, type PipCtx, type PipFrame, type PipPose } from './types'

import { CONSTELLATIONS } from './constellations'
import { GESTURES } from './gestures'
import { LIGHT_PLAY } from './lightPlay'
import { ACT_DURATIONS, PIP_ACTS, type PipAct } from './repertoire'

export { ACT_DURATIONS, ACT_OWNS_EYES, BOOP_ACTS, BOOP_QUIPS, FIDGET_ACTS, PIP_ACTS, type PipAct, type BoopAct } from './repertoire'
export { cameoAssignment } from './constellations'

const TAU = Math.PI * 2
const C = VIEW_CENTER

function scaleAboutCenter(f: PipFrame, s: number, cx = C, cy = C): void {
  for (const n of f.nodes) {
    n.x = cx + (n.x - cx) * s
    n.y = cy + (n.y - cy) * s
  }
}

function eyesOf(ctx: PipCtx): readonly number[] {
  return ctx.rest.eyes
}

/** The brightest star, for poses without eyes */
function leadStar(ctx: PipCtx): number {
  let best = 0
  ctx.rest.nodes.forEach((n, i) => {
    if (n.r > (ctx.rest.nodes[best]?.r ?? 0)) best = i
  })
  return best
}

// ── assemble: stars streak in from outside and join up line by line ─────────

function arrival(i: number): { start: number; end: number } {
  const start = hash01(i * 5.3 + 0.7) * 0.22
  return { start, end: start + 0.34 }
}

const assemble: ActFn = (f, t, _p, ctx) => {
  const restNodes = ctx.rest.nodes
  f.nodes.forEach((n, i) => {
    const rest = restNodes[i] ?? n
    let dx = rest.x - C
    let dy = rest.y - C
    const len = Math.hypot(dx, dy)
    if (len < 0.5) {
      dx = Math.cos(i)
      dy = Math.sin(i)
    } else {
      dx /= len
      dy /= len
    }
    const swing = (hash01(i * 2.1) - 0.5) * 0.9
    const ox = dx * Math.cos(swing) - dy * Math.sin(swing)
    const oy = dx * Math.sin(swing) + dy * Math.cos(swing)
    // From the rim, so each one is seen the moment it sets off
    const sx = C + ox * 44
    const sy = C + oy * 44
    const { start } = arrival(i)
    const q = (t - start) / 0.34
    if (q <= 0) {
      n.opacity = 0
      n.r = 0
      return
    }
    const e = springEase(q, 0.64)
    const at = (k: number): [number, number] => {
      const arc = Math.sin(k * Math.PI) * 0.18
      return [sx + (n.x - sx) * k - (n.y - sy) * arc, sy + (n.y - sy) * k + (n.x - sx) * arc]
    }
    const [x, y] = at(e)
    if (q < 1) {
      const [tx, ty] = at(springEase(Math.max(0, q - 0.23), 0.64))
      addStreak(f, tx, ty, x, y, { width: Math.max(0.8, n.r * 0.8), color: mixColor(WHITE, n.color, 0.4), opacity: 0.95 * bump(q, 0, 1), local: true })
    }
    n.x = x
    n.y = y
    n.r *= smoothstep(0, 0.2, q) * (1 + 0.38 * bump(q, 0.64, 1.48))
  })
  // Lines draw only once both their stars have landed
  const count = f.edges.length
  f.edges.forEach((e, k) => {
    const ready = Math.max(arrival(e.from).end, arrival(e.to).end, 0.38 + (k * 0.3) / Math.max(1, count))
    const d = easeOutCubic((t - ready) / 0.12)
    e.draw = Math.min(e.draw, d)
    e.anchorFrom = true
    e.glow = Math.max(e.glow, bump(t - ready, 0, 0.25))
  })
  f.aura.intensity *= smoothstep(0, 0.6, t)
}

// ── supernova: collapse to a point, hold, burst out past the pose and settle ─

const supernova: ActFn = (f, t, _p, ctx) => {
  const BURST = 0.56
  let s: number
  if (t < 0.12) s = 1 + 0.08 * easeOutCubic(t / 0.12)
  else if (t < 0.42) s = lerp(1.08, 0.04, easeInCubic((t - 0.12) / 0.3))
  else if (t < BURST) s = 0.04
  else s = 0.04 + 0.96 * springEase((t - BURST) / (1.55 - BURST), 0.48)
  const tremble = 0.52 * Math.sin(t * 56) * bump(t, 0.4, BURST)
  scaleAboutCenter(f, s, C + tremble, C)
  const collapsed = clamp((1 - s) / 0.9)
  for (const n of f.nodes) {
    n.color = mixColor(n.color, WHITE, collapsed * 0.8)
    n.r *= 1 - 0.4 * collapsed
  }
  for (const e of f.edges) e.weight *= clamp((s - 0.1) / 0.4)
  // The core gathers light while everything falls in
  const core = t < BURST ? smoothstep(0.2, BURST, t) : 1 - smoothstep(BURST, BURST + 0.1, t)
  if (core > 0) addDot(f, C, C, { r: 1.5 + 4 * core + 0.5 * Math.sin(t * 24) * core, color: WHITE, opacity: core, local: true })
  const age = t - BURST
  if (age >= 0) {
    addBurst(f, {
      cx: C,
      cy: C,
      age,
      count: ctx.compact ? 8 : 16,
      speed: 120,
      life: 0.85,
      drag: 3.2,
      colors: [CYAN, AMBER, WHITE],
      seed: 7,
      r: ctx.compact ? 1.8 : 1.3,
      width: ctx.compact ? 1.7 : 1.3,
      local: true,
    })
    const k = clamp(age / 0.6)
    addRing(f, { cx: C, cy: C, r: 3 + 44 * easeOutCubic(k), color: '#a5f3fc', opacity: 0.95 * (1 - k), width: 0.6 + 3.4 * (1 - k) })
    // A single flare (rise in 60 ms, fall over half a second)
    const flare = age < 0.06 ? age / 0.06 : clamp(1 - (age - 0.06) / 0.5)
    f.aura.intensity += 1.1 * flare
    f.aura.scale *= 1 + 0.35 * flare
    f.aura.warm = Math.max(f.aura.warm, 0.5 * flare)
    f.rim += 0.7 * flare
  }
}

// ── shooting star: a comet crosses the backdrop and Pip watches it go ────────

const COMET_FROM: readonly [number, number] = [4, 40]
const COMET_TO: readonly [number, number] = [92, 30]
/** How far the comet's path bows up over Pip's head */
const COMET_ARC = 22

const shootingStar: ActFn = (f, t, _p, ctx) => {
  const q = clamp((t - 0.08) / 0.72)
  const at = (k: number): [number, number] => [
    lerp(COMET_FROM[0], COMET_TO[0], k),
    lerp(COMET_FROM[1], COMET_TO[1], k) - COMET_ARC * Math.sin(Math.PI * k),
  ]
  const [hx, hy] = at(q)
  const env = bump(t, 0, 1.3)
  const lit = smoothstep(0, 0.09, q) * (1 - smoothstep(0.91, 1, q))
  if (q > 0 && q < 1) {
    // The tail bends along the path: a faint long stretch, then a bright short one
    const [ux, uy] = at(Math.max(0, q - 0.3))
    const [vx, vy] = at(Math.max(0, q - 0.12))
    addStreak(f, ux, uy, vx, vy, { width: 1.2, color: CYAN, opacity: 0.45 * lit })
    addStreak(f, vx, vy, hx, hy, { r: 2.4, width: 2, color: WHITE, opacity: 0.95 * lit })
    const dots = ctx.compact ? 2 : 4
    for (let k = 1; k <= dots; k += 1) {
      const [x, y] = at(Math.max(0, q - 0.06 * k))
      addDot(f, x, y + Math.sin(k * 2 + t * 30) * 0.8, { r: 1.6 - k * 0.25, color: k % 2 ? CYAN : AMBER, opacity: (0.8 - k * 0.15) * lit })
    }
  }
  // Glitter dropped from the tail drifts down and winks out
  const drops = ctx.compact ? [0.35, 0.65] : [0.25, 0.45, 0.65, 0.85]
  drops.forEach((d, k) => {
    const born = 0.08 + d * 0.72
    const age = t - born
    if (age <= 0 || age > 0.55) return
    const [x, y] = at(d)
    addGlint(f, x, y + age * 14, 2.4 * bump(age, 0, 0.55), { color: k % 2 ? AMBER : WHITE, opacity: 1 - age / 0.55, spin: age * 200 })
  })
  // Eyes (or the whole figure) follow the comet; stars near it light up
  const eyes = eyesOf(ctx)
  for (const i of eyes) {
    const n = f.nodes[i]
    if (!n) continue
    const d = Math.hypot(hx - n.x, hy - n.y) || 1
    n.x += ((hx - n.x) / d) * 1.8 * env
    n.y += ((hy - n.y) / d) * 1.5 * env
  }
  f.body.rot += 6 * (q - 0.5) * env
  if (eyes.length === 0) f.body.tx += 2 * (q - 0.5) * env
  for (const n of f.nodes) {
    const [wx, wy] = bodyToWorld(f.body, n.x, n.y)
    const near = clamp(1 - Math.hypot(wx - hx, wy - hy) / 14) * lit
    n.r *= 1 + 0.45 * near
    n.color = mixColor(n.color, WHITE, 0.6 * near)
  }
}

// ── heartbeat: an ECG trace sweeps through, and each star jumps as it passes ─

/** The shape of one heartbeat on a monitor, u ∈ [0, 1] */
export function ecg(u: number): number {
  if (u <= 0 || u >= 1) return 0
  if (u < 0.2) return 0.18 * bump(u, 0.05, 0.18)
  if (u < 0.29) return -0.18 * bump(u, 0.24, 0.29)
  if (u < 0.37) return bump(u, 0.29, 0.37)
  if (u < 0.45) return -0.4 * bump(u, 0.37, 0.44)
  return 0.3 * bump(u, 0.55, 0.75)
}

const ECG_WIDTH = 40
const ECG_AMP = 11
const TRACE_AMP = 19
/** How far the front travels: far enough that the trace has left the backdrop by the end */
const FRONT_SPAN = 160
/** Where the waveform turns (u along one beat), then a flat run behind it */
const TRACE_KEYS = [0, 0.05, 0.115, 0.18, 0.24, 0.265, 0.29, 0.33, 0.37, 0.405, 0.44, 0.55, 0.65, 0.75, 1, 1.4]
const TRACE_KEYS_COMPACT = [0, 0.24, 0.29, 0.33, 0.37, 0.405, 0.44, 0.65, 1, 1.4]

const heartbeat: ActFn = (f, _t, p, ctx) => {
  const front = -6 + p * FRONT_SPAN
  const wave = (x: number): number => ecg((front - x) / ECG_WIDTH)
  for (const n of f.nodes) {
    const w = wave(n.x)
    n.y -= ECG_AMP * w
    const lift = Math.max(0, w)
    n.r *= 1 + 0.3 * lift
    n.color = mixColor(n.color, ROSE, 0.6 * lift)
  }
  // The trace itself, drawn through the waveform's own corners so the spike
  // stays sharp however few segments there are
  const keys = ctx.compact ? TRACE_KEYS_COMPACT : TRACE_KEYS
  const clipX = (x: number): number => Math.max(8, Math.min(88, x))
  for (let k = 0; k < keys.length - 1; k += 1) {
    const u1 = keys[k] ?? 0
    const u2 = keys[k + 1] ?? 0
    const xa = front - u1 * ECG_WIDTH
    const xb = front - u2 * ECG_WIDTH
    if (xa < 8 || xb > 88) continue
    const a = clipX(xb)
    const b = clipX(xa)
    const along = u1 / (keys[keys.length - 1] ?? 1)
    addStreak(f, a, C - TRACE_AMP * ecg((front - a) / ECG_WIDTH), b, C - TRACE_AMP * ecg((front - b) / ECG_WIDTH), {
      width: ctx.compact ? 2.6 : 2.2,
      color: mixColor(ROSE, CYAN, along),
      opacity: 0.95 * (1 - along * 0.8),
      r: k === 0 ? 2 : 0,
    })
  }
  // Lub-dub as the spike crosses the middle
  const atMiddle = (C + 0.33 * ECG_WIDTH + 6) / FRONT_SPAN
  const lub = 0.08 * bump(p, atMiddle - 0.05, atMiddle + 0.04) + 0.05 * bump(p, atMiddle + 0.07, atMiddle + 0.15)
  f.body.sx *= 1 + lub
  f.body.sy *= 1 + lub
  f.aura.intensity += 1.6 * lub
  f.aura.warm = Math.max(f.aura.warm, 3 * lub)
}

// ── whirl: a wind-up, a full spin with light trails, and a springy stop ──────

function whirlAngle(t: number): number {
  // A short counter-turn, a single sweep and a small damped overshoot.
  return -23 * smoothstep(0, 0.21, t) + 395 * smoothstep(0.19, 0.93, t)
    - 14 * smoothstep(0.92, 1.11, t) + 2 * smoothstep(1.11, 1.25, t)
}

const whirl: ActFn = (f, t, p, ctx) => {
  const theta = whirlAngle(t)
  const s = 1 - 0.12 * bump(p, 0.15, 0.85)
  f.body.sx *= s
  f.body.sy *= s
  const base = { ...f.body }
  f.body.rot += theta
  const speed = clamp(Math.abs(theta - whirlAngle(t - 0.05)) / 31)
  if (speed < 0.04) return
  const count = ctx.compact ? 2 : 4
  // A chain of diminishing arcs follows the outer stars.
  for (const i of ctx.rest.ambient.slice(0, ctx.compact ? 9 : 10)) {
    const n = f.nodes[i]!
    let [hx, hy] = bodyToWorld(f.body, n.x, n.y)
    for (let j = 0; j < count; j++) {
      const a = whirlAngle(t - 0.105 * (j + 1) / count)
      const [tx, ty] = bodyToWorld({ ...base, rot: base.rot + a }, n.x, n.y)
      const tail = 1 - j / count
      addStreak(f, tx, ty, hx, hy, { width: 0.8 + n.r * tail, color: n.color, opacity: 0.72 * tail * speed })
      hx = tx
      hy = ty
    }
  }
}

// ── wink ────────────────────────────────────────────────────────────────────

const wink: ActFn = (f, t, _p, ctx) => {
  const env = smoothstep(0.05, 0.18, t) * (1 - smoothstep(0.6, 0.8, t))
  const eyes = eyesOf(ctx)
  f.body.rot += 6 * env
  if (eyes.length >= 2) {
    const shut = f.nodes[eyes[1] ?? 1]
    if (shut) {
      shut.r *= 1 - 0.85 * env
      // The closed eye becomes a happy "^"
      const w = 3.2
      addStreak(f, shut.x - w, shut.y + 1, shut.x, shut.y - 1.6, { width: 1.5, color: CYAN, opacity: env, local: true })
      addStreak(f, shut.x + w, shut.y + 1, shut.x, shut.y - 1.6, { width: 1.5, color: CYAN, opacity: env, local: true })
      const g = bump(t, 0.2, 0.6)
      addGlint(f, shut.x + 6, shut.y - 6, 3.8 * g, { color: WHITE, opacity: g, local: true, spin: t * 160 })
    }
    const open = f.nodes[eyes[0] ?? 0]
    if (open) open.r *= 1 + 0.15 * env
    const mouth = ctx.rest.mouth
    const first = mouth[0]
    const last = mouth[mouth.length - 1]
    mouth.forEach(i => {
      const n = f.nodes[i]
      if (!n) return
      n.y += i === first || i === last ? -2 * env : 0.7 * env
    })
    return
  }
  const lead = f.nodes[leadStar(ctx)]
  if (lead) {
    const g = bump(t, 0.1, 0.7)
    lead.r *= 1 + 0.6 * g
    addGlint(f, lead.x, lead.y, 6 * g, { color: WHITE, opacity: g, local: true, spin: 45 })
  }
}

// ── nod and shake ───────────────────────────────────────────────────────────

const nod: ActFn = (f, _t, p) => {
  const dip = bump(p, 0.04, 0.53) ** 2 + 0.53 * bump(p, 0.48, 0.95) ** 2
  f.body.ty += 4.2 * dip
  f.body.sy *= 1 - 0.05 * dip
  f.body.rot += 2 * Math.sin(TAU * p) * (1 - p)
  for (const n of f.nodes) n.y += 1.2 * dip * ((n.y - C) / 40)
}

const shake: ActFn = (f, _t, p, ctx) => {
  const decay = smoothstep(0, 0.12, p) * (1 - p) ** 1.4
  const w = TAU * 2.5 * p
  f.body.tx += 4.5 * Math.sin(w) * decay
  f.body.rot += 5 * Math.sin(w - 0.6) * decay
  // The outer stars swing behind, like loose hair
  for (const i of ctx.rest.ambient) {
    const n = f.nodes[i]
    if (n) n.x -= 1.6 * Math.sin(w - 1) * decay
  }
}

// ── hop: squash, stretch, a hang in the air, and a landing that kicks up dust

const hop: ActFn = (f, t, p, ctx) => {
  // Scale about the feet without changing the current pose's pivot.
  // Continuous curves keep both the takeoff and the first landing frame
  // in place. The outer points trail velocity through the apex.
  const q = clamp((p - 0.19) / 0.51)
  const ty = -12 * (4 * q * (1 - q))
  const crouch = bump(p, 0, 0.21) ** 2
  const extend = bump(p, 0.13, 0.4) ** 2
  const land = bump(p, 0.65, 0.86) ** 2
  const settle = bump(p, 0.81, 1) ** 2
  const stretch = -0.17 * crouch + 0.1 * extend - 0.15 * land + 0.04 * settle
  f.body.ty += ty - (82 - f.body.py) * stretch
  f.body.sy *= 1 + stretch
  f.body.sx /= 1 + stretch * 0.86
  for (const i of ctx.rest.ambient) {
    const n = f.nodes[i]
    if (n) n.y += 2.4 * Math.sin(TAU * q) - 1.2 * land
  }
  const apex = bump(p, 0.33, 0.6)
  if (apex > 0) addGlint(f, C + 14, 14 + ty * 0.6, 3.5 * apex, { color: AMBER, opacity: apex, spin: t * 180 })
  // Dust puffs out sideways on landing
  const age = t - 0.7 * 1.1
  if (age > 0 && age < 0.33) {
    const k = age / 0.33
    const puffs = ctx.compact ? 2 : 3
    for (let j = 0; j < puffs; j += 1) {
      for (const side of [-1, 1]) {
        const d = 6 + j * 4 + 10 * easeOutCubic(k)
        addDot(f, C + side * d, 84 - 4 * Math.sin(Math.PI * k) * (1 - j * 0.25), { r: 1.4 - j * 0.3, color: BLUE, opacity: (1 - k) * 0.85 })
      }
    }
  }
}

// ── sparkle cascade: glitter rains down and lights each star as it passes ───

const sparkleCascade: ActFn = (f, t, p, ctx) => {
  const count = ctx.compact ? 6 : 13
  for (let j = 0; j < count; j += 1) {
    const born = j * 0.48 / (count - 1)
    const age = t - born
    if (age <= 0 || age > 1) continue
    const x = 14 + hash01(j * 3.7) * 68 + Math.sin(age * 6 + j) * 3
    const y = 4 + 82 * (age * (0.55 + 0.45 * age))
    const tw = Math.abs(Math.sin(age * Math.PI * 1.5 + j))
    addGlint(f, x, y, (ctx.compact ? 4 : 3.4) * (0.4 + 0.6 * tw) * bump(age, 0, 1), {
      color: j % 3 === 0 ? AMBER : j % 3 === 1 ? WHITE : CYAN,
      opacity: bump(age, 0, 1),
      spin: age * 120 + j * 20,
    })
  }
  const front = -8 + p * 112
  const lit = (y: number): number => clamp(1 - Math.abs(y - front) / 9)
  for (const n of f.nodes) {
    const a = lit(n.y)
    n.r *= 1 + 0.75 * a
    n.color = mixColor(n.color, WHITE, 0.6 * a)
    n.opacity = Math.min(1, n.opacity + 0.3 * a)
  }
  for (const e of f.edges) {
    const a = f.nodes[e.from]
    const b = f.nodes[e.to]
    if (a && b) e.glow = Math.max(e.glow, Math.min(lit(a.y), lit(b.y)) * 1.2)
  }
  f.aura.warm = Math.max(f.aura.warm, 0.35 * bump(p, 0, 1))
}

// ── small fidgets ───────────────────────────────────────────────────────────

const glance: ActFn = (f, _t, p, ctx) => {
  const look = -1.9 * bump(p, 0.02, 0.42) + 1.9 * bump(p, 0.45, 0.9)
  const eyes = eyesOf(ctx)
  if (eyes.length) {
    for (const i of eyes) {
      const n = f.nodes[i]
      if (n) n.x += look
    }
    for (const i of ctx.rest.mouth) {
      const n = f.nodes[i]
      if (n) n.x += look * 0.35
    }
  } else {
    f.body.tx += look * 0.8
  }
  f.body.rot += look * 1.2
}

/** The outer stars in order round the middle, for a pulse to run through */
const ringCache = new WeakMap<PipPose, number[]>()
export function outerRing(rest: PipPose): number[] {
  const hit = ringCache.get(rest)
  if (hit) return hit
  const ring = rest.nodes
    .map((n, i) => ({ i, d: Math.hypot(n.x - C, n.y - C), a: Math.atan2(n.y - C, n.x - C) }))
    .filter(o => o.d > 18)
    .sort((a, b) => a.a - b.a)
    .map(o => o.i)
  const made = ring.length ? [...ring, ring[0] ?? 0] : []
  ringCache.set(rest, made)
  return made
}

const ringPulse: ActFn = (f, _t, p, ctx) => {
  const ring = outerRing(ctx.rest)
  if (ring.length < 3) return
  const s = smoothstep(0, 1, p)
  addPulse(f, ring, s, { trail: ctx.compact ? 3 : 6, spread: 0.1, size: 1.6 })
  const at = s * (ring.length - 1)
  ring.forEach((i, k) => {
    const n = f.nodes[i]
    if (!n) return
    const pop = clamp(1 - Math.abs(at - k) / 0.9) * bump(p, 0, 1)
    n.r *= 1 + 0.6 * pop
    n.color = mixColor(n.color, WHITE, 0.6 * pop)
  })
}

// ── dizzy: too many clicks ──────────────────────────────────────────────────

const dizzy: ActFn = (f, t, p, ctx) => {
  const decay = smoothstep(0, 0.1, p) * (1 - p) ** 1.2
  f.body.rot += 22 * Math.sin(TAU * 2.2 * p) * decay
  f.body.tx += 3 * Math.sin(TAU * 1.1 * p) * decay
  f.nodes.forEach((n, i) => {
    n.x += 1.3 * Math.sin(9 * t + i) * decay
    n.y += 1.3 * Math.cos(8 * t + i * 1.7) * decay
  })
  // Eyes roll round and round
  const env = smoothstep(0, 0.12, p) * (1 - smoothstep(0.75, 1, p))
  eyesOf(ctx).forEach((i, k) => {
    const n = f.nodes[i]
    if (!n) return
    n.x += 1.9 * Math.cos(14 * t + k * Math.PI) * env
    n.y += 1.9 * Math.sin(14 * t + k * Math.PI) * env
  })
  // Little stars circle overhead
  const stars = ctx.compact ? 2 : 3
  for (let k = 0; k < stars; k += 1) {
    const a = 5.5 * t + (TAU * k) / stars
    const x = C + Math.cos(a) * 16
    const y = 19 + Math.sin(a) * 4.5
    const front = 0.77 + Math.sin(a) * 0.23
    addGlint(f, x, y, (ctx.compact ? 4 : 3.4) * front, { color: AMBER, opacity: env * front, spin: a * 57 })
  }
}

const ACT_FNS: Record<PipAct, ActFn> = {
  assemble,
  supernova,
  shootingStar,
  heartbeat,
  whirl,
  wink,
  nod,
  shake,
  hop,
  sparkleCascade,
  ...CONSTELLATIONS,
  ...GESTURES,
  ...LIGHT_PLAY,
  glance,
  ringPulse,
  dizzy,
}

/** Lays an act over the frame in place; from its duration on it does nothing */
export function applyActInPlace(kind: PipAct, f: PipFrame, tSec: number, ctx: PipCtx): void {
  const dur = ACT_DURATIONS[kind]
  if (tSec >= dur || tSec < 0) return
  ACT_FNS[kind](f, tSec, tSec / dur, ctx)
}

/** The same, on a copy (for tests and previews) */
export function applyAct(kind: PipAct, f: PipFrame, tSec: number, ctx: PipCtx): PipFrame {
  const out = cloneFrame(f)
  applyActInPlace(kind, out, tSec, ctx)
  return out
}

export function isPipAct(v: unknown): v is PipAct {
  return typeof v === 'string' && (PIP_ACTS as readonly string[]).includes(v)
}
