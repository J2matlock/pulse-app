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
  easeInOutCubic,
  easeOutCubic,
  hash01,
  lerp,
  mixColor,
  smoothstep,
  springEase,
} from './engine'
import { addBurst, addDot, addGlint, addPulse, addRing, addStreak } from './particles'
import { AMBER, BLUE, CYAN, GREEN, ROSE, VIEW_CENTER, WHITE, type FrameEdge, type PipCtx, type PipFrame, type PipPose } from './types'

export const PIP_ACTS = [
  'assemble',
  'supernova',
  'shootingStar',
  'heartbeat',
  'whirl',
  'wink',
  'nod',
  'shake',
  'hop',
  'sparkleCascade',
  'heart',
  'star',
  'tick',
  'glance',
  'ringPulse',
  'dizzy',
] as const
export type PipAct = (typeof PIP_ACTS)[number]

/** What a click plays, in turn: the showiest first, a small one now and then for rhythm */
export const BOOP_ACTS = [
  'supernova',
  'heart',
  'whirl',
  'heartbeat',
  'hop',
  'sparkleCascade',
  'star',
  'shootingStar',
  'tick',
  'wink',
] as const satisfies readonly PipAct[]
export type BoopAct = (typeof BOOP_ACTS)[number] | 'dizzy'

/** What Pip says with each click act */
export const BOOP_QUIPS: Record<BoopAct, string> = {
  supernova: 'Boom! A little starlight, just for you.',
  heart: 'Thanks for stopping by!',
  whirl: 'Wheee! Point me at anything you want to build!',
  heartbeat: "That's the pulse in Pulse.",
  hop: 'Boing! Press F1 any time to find me.',
  sparkleCascade: '100% offline: what you type here never leaves this computer.',
  star: "You're doing great.",
  shootingStar: 'Make a wish, then ask me how to do it.',
  tick: 'Press the guide button on any topic and I will point right to the real control!',
  wink: 'Psst: I work without the internet.',
  dizzy: 'Whoa, the stars are spinning! Give me a second.',
}

/** Small things Pip does on its own now and then */
export const FIDGET_ACTS = ['glance', 'wink', 'shootingStar', 'ringPulse'] as const satisfies readonly PipAct[]

/** Seconds each act lasts; the big ones stay at or under 1.6 s */
export const ACT_DURATIONS: Record<PipAct, number> = {
  assemble: 0.9,
  supernova: 1.55,
  shootingStar: 1.3,
  heartbeat: 1.5,
  whirl: 1.25,
  wink: 0.85,
  nod: 0.9,
  shake: 0.85,
  hop: 1.1,
  sparkleCascade: 1.5,
  heart: 1.6,
  star: 1.6,
  tick: 1.4,
  glance: 1.1,
  ringPulse: 1.3,
  dizzy: 1.6,
}

/** Acts that move the eyes themselves (blinking and pointer-following wait) */
export const ACT_OWNS_EYES: Record<PipAct, boolean> = {
  assemble: true,
  supernova: true,
  shootingStar: true,
  heartbeat: false,
  whirl: false,
  wink: true,
  nod: false,
  shake: false,
  hop: false,
  sparkleCascade: false,
  heart: true,
  star: true,
  tick: true,
  glance: true,
  ringPulse: false,
  dizzy: true,
}

type ActFn = (f: PipFrame, t: number, p: number, ctx: PipCtx) => void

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
    const e = springEase(q, 0.5)
    const at = (k: number): [number, number] => [sx + (n.x - sx) * k, sy + (n.y - sy) * k]
    const [x, y] = at(e)
    if (q < 1) {
      const [tx, ty] = at(springEase(Math.max(0, q - 0.3), 0.5))
      addStreak(f, tx, ty, x, y, { width: Math.max(0.8, n.r * 0.8), color: mixColor(WHITE, n.color, 0.4), opacity: 0.9 * (1 - q * 0.6), local: true })
    }
    n.x = x
    n.y = y
    n.r *= 1 + 0.9 * bump(q, 0.9, 1.5)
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
  else s = 0.04 + 0.96 * springEase((t - BURST) / (1.55 - BURST), 0.3)
  const tremble = t > 0.4 && t < BURST ? 0.6 * Math.sin(t * 110) : 0
  scaleAboutCenter(f, s, C + tremble, C)
  const collapsed = clamp((1 - s) / 0.9)
  for (const n of f.nodes) {
    n.color = mixColor(n.color, WHITE, collapsed * 0.8)
    n.r *= 1 - 0.4 * collapsed
  }
  for (const e of f.edges) e.weight *= clamp((s - 0.1) / 0.4)
  // The core gathers light while everything falls in
  const core = t < BURST ? smoothstep(0.2, BURST, t) : 1 - smoothstep(BURST, BURST + 0.1, t)
  if (core > 0) addDot(f, C, C, { r: 1.5 + 4 * core + 0.8 * Math.sin(t * 40) * core, color: WHITE, opacity: core, local: true })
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
  if (q > 0 && q < 1) {
    // The tail bends along the path: a faint long stretch, then a bright short one
    const [ux, uy] = at(Math.max(0, q - 0.3))
    const [vx, vy] = at(Math.max(0, q - 0.12))
    addStreak(f, ux, uy, vx, vy, { width: 1.2, color: CYAN, opacity: 0.45 })
    addStreak(f, vx, vy, hx, hy, { r: 2.4, width: 2, color: WHITE, opacity: 0.95 })
    const dots = ctx.compact ? 2 : 4
    for (let k = 1; k <= dots; k += 1) {
      const [x, y] = at(Math.max(0, q - 0.06 * k))
      addDot(f, x, y + Math.sin(k * 2 + t * 30) * 0.8, { r: 1.6 - k * 0.25, color: k % 2 ? CYAN : AMBER, opacity: 0.8 - k * 0.15 })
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
    const near = clamp(1 - Math.hypot(wx - hx, wy - hy) / 14) * (q > 0 && q < 1 ? 1 : 0)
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
const FRONT_SPAN = 152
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
  if (t <= 0) return 0
  if (t < 0.2) return -24 * easeOutCubic(t / 0.2)
  return -24 + 384 * springEase((t - 0.2) / 1.05, 0.45)
}

const whirl: ActFn = (f, t, p, ctx) => {
  const theta = whirlAngle(t)
  const s = 1 - 0.1 * bump(p, 0.15, 0.85)
  f.body.sx *= s
  f.body.sy *= s
  const base = { ...f.body }
  f.body.rot += theta
  const lag = theta - whirlAngle(t - 0.09)
  if (Math.abs(lag) < 2) return
  const ghosts = 1
  f.nodes.forEach((n, i) => {
    if (ctx.compact && i % 2) return
    const [hx, hy] = bodyToWorld(f.body, n.x, n.y)
    for (let g = 1; g <= ghosts; g += 1) {
      const [tx, ty] = bodyToWorld({ ...base, rot: base.rot + theta - lag * g }, n.x, n.y)
      addStreak(f, tx, ty, hx, hy, {
        width: Math.max(0.9, n.r * (1.2 - g * 0.35)),
        color: n.color,
        opacity: clamp(Math.abs(lag) / 40) * (0.7 - g * 0.25),
      })
    }
  })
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
  const dip = Math.sin(TAU * p) ** 2 * (1 - p * 0.4)
  f.body.ty += 4.2 * dip
  f.body.sy *= 1 - 0.05 * dip
  f.body.rot += 2 * Math.sin(TAU * p) * (1 - p)
  for (const n of f.nodes) n.y += 1.2 * dip * ((n.y - C) / 40)
}

const shake: ActFn = (f, _t, p, ctx) => {
  const decay = (1 - p) ** 1.4
  const w = TAU * 3.5 * p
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
  f.body.px = C
  f.body.py = 82
  let ty = 0
  let sy = 1
  let sx = 1
  if (p < 0.17) {
    const a = easeOutCubic(p / 0.17)
    sy = 1 - 0.17 * a
    sx = 1 + 0.12 * a
  } else if (p < 0.45) {
    const q = (p - 0.17) / 0.28
    ty = -11 * easeOutCubic(q)
    sy = lerp(1.15, 1, q)
    sx = lerp(0.9, 1, q)
  } else if (p < 0.7) {
    const q = (p - 0.45) / 0.25
    ty = -11 * (1 - easeInCubic(q))
    sy = lerp(1, 1.1, q)
    sx = lerp(1, 0.93, q)
  } else if (p < 0.84) {
    const q = (p - 0.7) / 0.14
    sy = lerp(1.1, 1, smoothstep(0, 0.3, q)) - 0.17 * Math.sin(Math.PI * q)
    sx = lerp(0.93, 1, smoothstep(0, 0.3, q)) + 0.13 * Math.sin(Math.PI * q)
  } else {
    const q = (p - 0.84) / 0.16
    sy = 1 + 0.045 * Math.sin(TAU * q) * (1 - q)
    sx = 1 - 0.03 * Math.sin(TAU * q) * (1 - q)
  }
  f.body.ty += ty
  f.body.sy *= sy
  f.body.sx *= sx
  // Outer stars trail the jump a little
  const vel = p > 0.17 && p < 0.7 ? Math.sin(Math.PI * ((p - 0.17) / 0.53)) : 0
  for (const i of ctx.rest.ambient) {
    const n = f.nodes[i]
    if (n) n.y += 2.4 * vel * (p < 0.45 ? 1 : -1)
  }
  const apex = bump(p, 0.33, 0.6)
  if (apex > 0) addGlint(f, C + 14, 14 + ty * 0.6, 3.5 * apex, { color: AMBER, opacity: apex, spin: t * 180 })
  // Dust puffs out sideways on landing
  const age = t - 0.7 * 1.1
  if (age > 0 && age < 0.4) {
    const k = age / 0.4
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
  const count = ctx.compact ? 5 : 10
  for (let j = 0; j < count; j += 1) {
    const born = j * 0.08
    const age = t - born
    if (age <= 0 || age > 1) continue
    const x = 14 + hash01(j * 3.7) * 68 + Math.sin(age * 6 + j) * 3
    const y = 4 + 82 * (age * (0.55 + 0.45 * age))
    const tw = Math.abs(Math.sin(age * Math.PI * 1.5 + j))
    addGlint(f, x, y, (ctx.compact ? 3.4 : 2.6) * (0.4 + 0.6 * tw) * bump(age, 0, 1), {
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

// ── cameos: the 16 stars form a shape, hold it, and relax back ──────────────

interface CameoShape {
  points: readonly (readonly [number, number])[]
  edges: readonly (readonly [number, number])[]
  color: string
}

function ringEdges(n: number, closed: boolean): [number, number][] {
  const out: [number, number][] = []
  for (let k = 0; k < n - 1; k += 1) out.push([k, k + 1])
  if (closed) out.push([n - 1, 0])
  return out
}

function heartShape(): CameoShape {
  const points: [number, number][] = []
  for (let k = 0; k < 16; k += 1) {
    const a = (TAU * k) / 16
    const x = 16 * Math.sin(a) ** 3
    const y = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))
    points.push([C + x * 1.7, 47 + y * 1.55])
  }
  return { points, edges: ringEdges(16, true), color: ROSE }
}

function starShape(): CameoShape {
  const points: [number, number][] = []
  for (let k = 0; k < 10; k += 1) {
    const a = -Math.PI / 2 + (Math.PI * k) / 5
    const r = k % 2 ? 13 : 32
    points.push([C + Math.cos(a) * r, 50 + Math.sin(a) * r])
  }
  for (let k = 0; k < 5; k += 1) {
    const a = -Math.PI / 2 + (TAU * k) / 5 + Math.PI / 5
    points.push([C + Math.cos(a) * 6, 50 + Math.sin(a) * 6])
  }
  points.push([C, 50])
  return { points, edges: ringEdges(10, true), color: AMBER }
}

function tickShape(): CameoShape {
  const [ax, ay, bx, by, cx, cy] = [24, 50, 41, 67, 73, 29]
  const first = Math.hypot(bx - ax, by - ay)
  const second = Math.hypot(cx - bx, cy - by)
  const points: [number, number][] = []
  for (let k = 0; k < 16; k += 1) {
    const d = ((first + second) * k) / 15
    if (d <= first) {
      const w = d / first
      points.push([lerp(ax, bx, w), lerp(ay, by, w)])
    } else {
      const w = (d - first) / second
      points.push([lerp(bx, cx, w), lerp(by, cy, w)])
    }
  }
  return { points, edges: ringEdges(16, false), color: GREEN }
}

const SHAPES = { heart: heartShape(), star: starShape(), tick: tickShape() } as const
type ShapeName = keyof typeof SHAPES

/**
 * Which star takes which point of the shape: points far from the middle pick
 * first, each the nearest star still free, so nobody crosses the whole figure.
 * Worked out from the resting pose, so it never changes partway through.
 */
const assignCache = new WeakMap<PipPose, Map<ShapeName, number[]>>()
export function cameoAssignment(rest: PipPose, name: ShapeName): number[] {
  let byShape = assignCache.get(rest)
  if (!byShape) {
    byShape = new Map()
    assignCache.set(rest, byShape)
  }
  const hit = byShape.get(name)
  if (hit) return hit
  const shape = SHAPES[name]
  const order = shape.points
    .map((pt, k) => ({ k, d: Math.hypot(pt[0] - C, pt[1] - C) }))
    .sort((a, b) => b.d - a.d)
  const free = new Set(rest.nodes.map((_, i) => i))
  const out: number[] = new Array<number>(shape.points.length).fill(0)
  for (const { k } of order) {
    const pt = shape.points[k]
    if (!pt) continue
    let best = -1
    let bestD = Infinity
    for (const i of free) {
      const n = rest.nodes[i]
      if (!n) continue
      const d = Math.hypot(n.x - pt[0], n.y - pt[1])
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    if (best >= 0) {
      out[k] = best
      free.delete(best)
    }
  }
  byShape.set(name, out)
  return out
}

/** Ease out past the target and back, ending exactly on it with no speed */
function backOut(p: number, s = 1.9): number {
  const c = clamp(p) - 1
  return 1 + (s + 1) * c * c * c + s * c * c
}

interface CameoOpts {
  /** Moves a shape point while it is held (spin, beat) */
  move?: (x: number, y: number, hold: number) => [number, number]
}

function cameo(f: PipFrame, p: number, ctx: PipCtx, name: ShapeName, o: CameoOpts = {}): number {
  const shape = SHAPES[name]
  const asg = cameoAssignment(ctx.rest, name)
  const IN = 0.36
  const OUT = 0.7
  const e = p < IN ? backOut(p / IN) : p < OUT ? 1 : 1 - springEase((p - OUT) / (1 - OUT), 0.5)
  const ec = clamp(e)
  const hold = clamp((p - IN) / (OUT - IN))
  shape.points.forEach((pt, k) => {
    const n = f.nodes[asg[k] ?? 0]
    if (!n) return
    const [px, py] = o.move ? o.move(pt[0], pt[1], hold) : [pt[0], pt[1]]
    n.x += (px - n.x) * e
    n.y += (py - n.y) * e
    n.r = lerp(n.r, 2.4, ec)
    n.color = mixColor(n.color, shape.color, ec)
    n.opacity = lerp(n.opacity, 1, ec)
  })
  for (const edge of f.edges) edge.weight *= 1 - ec
  const extra: FrameEdge[] = []
  shape.edges.forEach(([a, b], k) => {
    const draw = p < IN ? easeOutCubic((p - 0.1 - (0.24 * k) / shape.edges.length) / 0.1) : 1
    if (draw <= 0 || ec <= 0.02) return
    extra.push({
      key: `cameo-${name}-${k}`,
      from: asg[a] ?? 0,
      to: asg[b] ?? 0,
      weight: 0.95 * ec,
      draw,
      anchorFrom: true,
      glow: 0.5 * bump(hold, 0, 1),
    })
  })
  f.edges.push(...extra)
  return hold
}

const heart: ActFn = (f, _t, p, ctx) => {
  const hold = cameo(f, p, ctx, 'heart', {
    move: (x, y, h) => {
      const beat = 1 + 0.09 * bump(h, 0.05, 0.35) + 0.06 * bump(h, 0.4, 0.65)
      return [C + (x - C) * beat, 47 + (y - 47) * beat]
    },
  })
  f.aura.warm = Math.max(f.aura.warm, 0.4 * bump(p, 0, 1))
  // Little rose sparks float up from the top of the heart while it beats
  const n = ctx.compact ? 2 : 4
  for (let j = 0; j < n; j += 1) {
    const age = hold - j * 0.18
    if (age <= 0 || age > 0.6) continue
    const k = age / 0.6
    addDot(f, C + (j % 2 ? 10 : -10) + Math.sin(k * 8 + j) * 2, 28 - 20 * k, { r: 1.5, color: ROSE, opacity: 1 - k })
  }
}

const star: ActFn = (f, t, p, ctx) => {
  const hold = cameo(f, p, ctx, 'star', {
    move: (x, y, h) => {
      const spin = 72 * easeInOutCubic(h)
      const rad = (spin * Math.PI) / 180
      const dx = x - C
      const dy = y - 50
      return [C + dx * Math.cos(rad) - dy * Math.sin(rad), 50 + dx * Math.sin(rad) + dy * Math.cos(rad)]
    },
  })
  f.aura.warm = Math.max(f.aura.warm, 0.6 * bump(p, 0, 1))
  const asg = cameoAssignment(ctx.rest, 'star')
  const g = bump(hold, 0.3, 1)
  if (g > 0) {
    for (let k = 0; k < 10; k += 2) {
      if (ctx.compact && k % 4) continue
      const n = f.nodes[asg[k] ?? 0]
      if (n) addGlint(f, n.x, n.y, 3.6 * g, { color: WHITE, opacity: g, local: true, spin: t * 90 })
    }
  }
}

const tick: ActFn = (f, t, p, ctx) => {
  const hold = cameo(f, p, ctx, 'tick')
  const asg = cameoAssignment(ctx.rest, 'tick')
  // Light runs along the tick as it is drawn, then the end glints
  const q = (p - 0.1) / 0.4
  if (q > 0 && q < 1) addPulse(f, asg, q, { color: WHITE, trail: 4, spread: 0.2, size: 1.9 })
  const end = f.nodes[asg[asg.length - 1] ?? 0]
  const g = bump(hold, 0.05, 0.8)
  if (end && g > 0) addGlint(f, end.x + 3, end.y - 3, 6 * g, { color: WHITE, opacity: g, local: true, spin: t * 120 })
  f.body.ty -= 2.5 * bump(p, 0.3, 0.55)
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
  const s = easeInOutCubic(p)
  addPulse(f, ring, s, { trail: ctx.compact ? 3 : 6, spread: 0.1, size: 1.6 })
  const at = s * (ring.length - 1)
  ring.forEach((i, k) => {
    const n = f.nodes[i]
    if (!n) return
    const pop = clamp(1 - Math.abs(at - k) / 0.9)
    n.r *= 1 + 0.6 * pop
    n.color = mixColor(n.color, WHITE, 0.6 * pop)
  })
}

// ── dizzy: too many clicks ──────────────────────────────────────────────────

const dizzy: ActFn = (f, t, p, ctx) => {
  const decay = (1 - p) ** 1.2
  f.body.rot += 22 * Math.sin(TAU * 2.2 * p) * decay
  f.body.tx += 3 * Math.sin(TAU * 1.1 * p) * decay
  f.nodes.forEach((n, i) => {
    n.x += 1.3 * Math.sin(9 * t + i) * (1 - p)
    n.y += 1.3 * Math.cos(8 * t + i * 1.7) * (1 - p)
  })
  // Eyes roll round and round
  const env = 1 - smoothstep(0.75, 1, p)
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
    const front = Math.sin(a) > 0 ? 1 : 0.55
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
  heart,
  star,
  tick,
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
