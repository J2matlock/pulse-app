/**
 * Each mood's own loop while it shows, plus its entrance flourish (the first
 * second after the mood starts). A loop takes the frame built so far and the
 * seconds since the mood began, and adds its movement and effects to it.
 */
import { bodyToWorld, bump, clamp, easeInOutCubic, easeOutCubic, hash01, mixColor, rotateAbout, smoothstep, springEase } from './engine'
import { addBurst, addDot, addGlint, addPulse, addRing, addStreak } from './particles'
import type { PoseKey } from './poses'
import { AMBER, CYAN, ROSE, WHITE, type PipCtx, type PipFrame } from './types'

export type MoodLoop = (f: PipFrame, t: number, ctx: PipCtx) => void

const TAU = Math.PI * 2

/** Every star drifts a little on its own; outer stars drift and twinkle more */
function drift(f: PipFrame, t: number, ctx: PipCtx, scale = 1): void {
  const ambient = ctx.rest.ambient
  f.nodes.forEach((n, i) => {
    const isAmbient = ambient.includes(i)
    const s = (isAmbient ? 0.95 : 0.3) * scale
    // Two slow, unequal periods prevent the whole sky wobbling in unison.
    const phase = i * 1.91
    const depth = Math.cos(t * 1.43 + phase)
    n.x += (0.74 * Math.sin(t * 1.7 + i * 1.3) + 0.26 * Math.cos(t * 0.91 + phase)) * s
    n.y += (0.82 * Math.cos(t * 1.4 + i * 0.9) + 0.18 * depth) * s
    if (isAmbient) {
      n.opacity *= 0.85 + 0.15 * depth
      n.r *= 1 + depth * 0.1 * scale
    }
  })
}

function breathe(f: PipFrame, t: number, amount = 0.024, period = 4.2): void {
  const s = 1 + amount * Math.sin((TAU * t) / period)
  f.body.sx *= s
  f.body.sy *= s
}

function rotateNodes(f: PipFrame, idx: readonly number[], deg: number, cx: number, cy: number): void {
  for (const i of idx) {
    const n = f.nodes[i]
    if (!n) continue
    const [x, y] = rotateAbout(n.x, n.y, deg, cx, cy)
    n.x = x
    n.y = y
  }
}

function moveNodes(f: PipFrame, idx: readonly number[], dx: number, dy: number): void {
  for (const i of idx) {
    const n = f.nodes[i]
    if (!n) continue
    n.x += dx
    n.y += dy
  }
}

/** A steady glance: every few seconds the eyes pick a new spot to look at */
export function glanceOffset(t: number): number {
  const span = 3.2
  const k = Math.floor(t / span)
  const u = t / span - k
  const target = (hash01(k) * 2 - 1) * (hash01(k + 0.5) > 0.35 ? 1 : 0)
  const prev = (hash01(k - 1) * 2 - 1) * (hash01(k - 0.5) > 0.35 ? 1 : 0)
  return prev + (target - prev) * smoothstep(0, 0.1, u)
}

const idle: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx)
  breathe(f, t)
  f.body.py = 52
  // The outer ring sways like a slow wheel
  rotateNodes(f, [7, 8, 9, 10, 11, 12], 9 * Math.sin((TAU * t) / 11), 48, 48)
  moveNodes(f, ctx.rest.eyes, glanceOffset(t) * 1.5, 0)
  moveNodes(f, ctx.rest.mouth, glanceOffset(t) * 0.5, 0)
  // Now and then the pulse runs once round the ring (at once on arrival)
  const u = (t % 6.5) / 1.5
  if (u < 1) addPulse(f, [7, 8, 9, 10, 11, 12, 7], easeInOutCubic(u), { trail: 5, spread: 0.1 })
  // A single tiny glint drifts between the corners of the resting face.
  const age = t % 7.3
  const sparkle = bump(age, 3.7, 4.6) ** 2
  const corner = f.nodes[Math.floor(t / 7.3) % 2 ? 8 : 12]
  if (corner && sparkle) addGlint(f, corner.x, corner.y, 4.8 * sparkle, { opacity: sparkle, color: WHITE, local: true, spin: age * 60 })
  // Arrival: the eyes open wide and the smile lifts
  const ent = bump(t, 0, 0.8)
  for (const i of ctx.rest.eyes) {
    const n = f.nodes[i]
    if (n) n.r *= 1 + 0.45 * ent
  }
  moveNodes(f, [2, 6], 0, -1.6 * ent)
}

const WELCOME_HAND = [8, 9]
const WELCOME_FINGERS = [10, 11, 12, 13]

const welcome: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.7)
  breathe(f, t, 0.02)
  f.body.py = 52
  // Waves in bursts; the first burst (the entrance) is bigger
  const cycle = 3.8
  const u = t % cycle
  const first = t < cycle ? 1.45 : 1
  const env = smoothstep(0, 0.2, u) * (1 - smoothstep(1.5, 1.9, u))
  if (env > 0) {
    const phase = (TAU * u) / 0.64
    const hand = 17 * first * Math.sin(phase) * env
    // The fingers lag the hand, so the wave whips through
    const fingers = hand + 8 * first * Math.sin(phase - 0.9) * env
    // Shoulder and face counterbalance the hand, then lag it on the way back.
    f.body.rot -= 3 * Math.sin(phase - 0.35) * env
    f.body.tx -= 1.2 * Math.sin(phase - 0.35) * env
    const pivot = f.nodes[7]
    const px = pivot?.x ?? 66
    const py = pivot?.y ?? 57
    rotateNodes(f, WELCOME_HAND, hand, px, py)
    WELCOME_FINGERS.forEach((i, j) => {
      const tip = f.nodes[i]
      if (tip) [tip.x, tip.y] = rotateAbout(tip.x, tip.y, fingers + 3 * env * Math.sin(phase - 0.34 * j), px, py)
    })
    const tip = f.nodes[11]
    const flick = Math.max(0, Math.sin(phase - 0.9)) ** 8 * env
    if (tip && flick > 0.05) addGlint(f, tip.x + 2.5, tip.y - 3, 3.6 * flick, { color: AMBER, opacity: flick, local: true, spin: 20 })
  }
  // A happy bounce in the face while waving
  moveNodes(f, [0, 1, 2, 3, 4, 5, 6], 0, -1.1 * Math.abs(Math.sin((TAU * u) / 1.28)) * env)
  if (t < 0.9) {
    const pop = 1 - easeOutCubic(t / 0.9)
    f.body.sx *= 1 + 0.08 * pop
    f.body.sy *= 1 + 0.08 * pop
  }
}

const listening: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.8)
  // Leans toward the pointer, or cocks its head toward the "ear" at rest
  if (ctx.pointer.active) {
    f.body.tx += ctx.pointer.x * 2.4
    f.body.ty += ctx.pointer.y * 1.6
    f.body.rot += ctx.pointer.x * 5
  } else {
    f.body.rot += 3.5 * Math.sin((TAU * t) / 3.4)
    f.body.tx += 1.2 * Math.sin((TAU * t) / 3.4)
  }
  // Sound arcs brighten outward in turn
  for (let i = 9; i <= 15; i += 1) {
    const n = f.nodes[i]
    if (!n) continue
    const w = 0.5 + 0.5 * Math.sin((TAU * t) / 1.5 - (i - 9) * 0.7)
    n.opacity *= 0.55 + 0.45 * w
    n.r *= 0.9 + 0.25 * w
    n.x += 1.9 * w
    n.color = mixColor(n.color, WHITE, 0.26 * w * w)
  }
  // Soft ripples spread from the ear
  const ear = f.nodes[10]
  const [ex, ey] = ear ? bodyToWorld(f.body, ear.x, ear.y) : [64, 46]
  for (let k = 0; k < 2; k += 1) {
    const age = (((t + k * 0.8) % 1.6) + 1.6) % 1.6 / 1.6
    const fade = (1 - age) * smoothstep(0, 0.09, age)
    addRing(f, { cx: ex, cy: ey, r: 4 + 22 * easeOutCubic(age), color: CYAN, opacity: 0.5 * fade * fade, width: 0.5 + 1.6 * fade })
  }
  const ent = bump(t, 0, 0.7)
  if (ent > 0) {
    const n = f.nodes[10]
    if (n) n.r *= 1 + 0.6 * ent
  }
}

const THINK_OUTER = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
const THINK_INNER = [1, 2, 3]

const thinking: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.35)
  // Two gears: the outer ring orbits one way, the inner triangle the other.
  // The entrance gives the ring a fast spin that slows into the steady turn
  const outer = 38 * t + 82 * smoothstep(0, 1.1, t)
  const inner = -58 * t
  rotateNodes(f, THINK_OUTER, outer, 48, 48)
  rotateNodes(f, THINK_INNER, inner, 48, 48)
  // Spokes only join while the gears line up, like teeth meshing
  const mismatch = (((outer - inner) % 120) + 120) % 120
  const align = clamp((Math.cos((mismatch * Math.PI) / 60) - 0.55) / 0.45)
  for (const e of f.edges) {
    if ((e.from === 1 && e.to === 7) || (e.from === 2 && e.to === 8) || (e.from === 3 && e.to === 9)) e.weight *= align
  }
  // A projected tilt separates the nearer points from the farther ones.
  const tilt = 0.14 * Math.sin(t * 1.54)
  for (const i of THINK_OUTER) {
    const star = f.nodes[i]
    if (!star) continue
    const z = (star.y - 48) / 30
    star.x += z * 7 * tilt
    star.y -= z * 16 * Math.abs(tilt)
    star.r *= 1 + z * 0.2
  }
  // Three stars light in turn
  const step = (t / 0.42) % 3
  THINK_INNER.forEach((i, k) => {
    const n = f.nodes[i]
    if (!n) return
    const d = Math.abs(step - k)
    const lit = clamp(1 - Math.min(d, 3 - d) / 0.8)
    n.r *= 1 + 0.55 * lit
    n.color = mixColor(n.color, WHITE, 0.7 * lit)
  })
  const core = f.nodes[0]
  if (core) core.r *= 1 + 0.12 * Math.sin((TAU * t) / 1.26)
}

const QUESTION = [0, 1, 2, 3, 4, 5, 6, 7]

const puzzled: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.6)
  // Head tilts over with a spring and keeps wobbling
  const tilt = -10 * springEase(t / 0.9, 0.3)
  f.body.rot += tilt + 3.2 * Math.sin((TAU * t) / 1.7) * clamp(t / 0.9)
  // The question mark bobs; its dot hops a beat later and squashes on landing
  moveNodes(f, QUESTION, 0, 1.6 * Math.sin((TAU * t) / 1.6))
  const dot = f.nodes[8]
  if (dot) {
    const u = ((t + 0.4) % 1.6) / 1.6
    const flight = clamp(u / 0.5)
    const hop = flight * (1 - flight) * 4
    dot.y -= 6 * hop
    dot.x += 1.4 * Math.sin(TAU * flight)
    dot.r *= u < 0.5 ? 1 : 1 + 0.25 * bump(u, 0.5, 0.65)
  }
  const spark = f.nodes[15]
  if (spark) spark.opacity *= 0.5 + 0.5 * Math.abs(Math.sin(t * 2.1))
  const q = f.nodes[2]
  if (q && t > 0.3) {
    const g = bump((t - 0.3) % 2.6, 0, 0.5)
    if (g > 0) addGlint(f, q.x + 6, q.y - 5, 3 * g, { color: AMBER, opacity: g, local: true })
  }
}

const SHAFT = [5, 6, 7, 8, 0, 15]

const guiding: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.35)
  const a = (ctx.pointAngle * Math.PI) / 180
  const dx = Math.cos(a)
  const dy = Math.sin(a)
  const cycle = 1.1
  const u = (t % cycle) / cycle
  // Wind up, thrust, ease back: the light reaches the tip as the thrust peaks
  const thrust = u < 0.22 ? easeOutCubic(u / 0.22) * 1.08 : u < 0.86 ? 1.08 * (1 - easeInOutCubic((u - 0.22) / 0.64)) : -0.25 * bump(u, 0.86, 1)
  const amp = 3.4 + 1.6 * (1 - smoothstep(0.2, cycle, t))
  f.body.tx += dx * amp * thrust
  f.body.ty += dy * amp * thrust
  const v = (u + 0.33) % 1
  if (v < 0.55) addPulse(f, SHAFT, v / 0.55, { trail: 4, spread: 0.18, color: WHITE, size: 1.7 })
  const peak = bump(u, 0.08, 0.36) ** 2
  // The glow stays behind the leading point. Both tail stars lag the push.
  f.aura.x += dx * 9 * peak
  f.aura.y += dy * 9 * peak
  moveNodes(f, [11, 12], -dx * thrust * 1.9, -dy * thrust * 1.9)
  const tip = f.nodes[0]
  if (tip) {
    tip.r *= 1 + 0.6 * peak
    tip.color = mixColor(tip.color, WHITE, 0.5 * peak)
    // Sparks fly off the tip in the pointing direction
    const age = u - 0.22
    if (age > 0 && age < 0.45) {
      const k = age / 0.45
      for (let j = -1; j <= 1; j += 1) {
        if (ctx.compact && j === 0) continue
        const d = 4 + 16 * easeOutCubic(k)
        const side = j * 5 * k
        addDot(f, tip.x + dx * d - dy * side, tip.y + dy * d + dx * side, { r: 1.1, color: AMBER, opacity: 1 - k, local: true })
      }
    }
  }
}

const THUMB = [4, 5, 6, 14, 15]

const thumbsUp: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.5)
  f.aura.warm = Math.max(f.aura.warm, 0.3)
  // Pops up from below with overshoot
  if (t < 0.8) {
    const s = 0.7 + 0.3 * springEase(t / 0.8, 0.3)
    f.body.sx *= s
    f.body.sy *= s
    f.body.ty += 9 * (1 - springEase(t / 0.8, 0.42))
  }
  f.body.ty += 0.9 * Math.sin((TAU * t) / 2.4)
  // The thumb pumps and a glint catches its tip
  const u = (t + 2.0) % 2.4
  const g = bump(u, 0.15, 0.6)
  moveNodes(f, THUMB, 0, -1.8 * g)
  f.body.rot -= 6 * g
  f.body.ty -= 1.5 * g
  const approval = (u - 0.47) / 0.63
  if (approval > 0 && approval < 1) addPulse(f, [5, 6, 7, 8, 9, 10, 11, 12, 2], approval, { size: 1.65, color: WHITE })
  const tip = f.nodes[5]
  if (tip && g > 0) {
    addGlint(f, tip.x + 2, tip.y - 2, 6.5 * g, { color: WHITE, opacity: g, local: true, spin: 45 * u })
    addGlint(f, tip.x - 6, tip.y + 2, 2.6 * g, { color: AMBER, opacity: g * 0.8, local: true })
  }
}

const celebrate: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.8)
  f.aura.warm = Math.max(f.aura.warm, 0.75)
  f.aura.intensity *= 1.1
  // A springy little bounce, squashing on each landing
  f.body.px = 48
  f.body.py = 82
  const bu = (t % 0.9) / 0.9
  f.body.ty -= 3.4 * 4 * bu * (1 - bu)
  f.body.rot += 4 * Math.sin(TAU * t / 1.8)
  const squash = 0.06 * (1 - smoothstep(0, 0.14, bu)) + 0.06 * smoothstep(0.88, 1, bu)
  f.body.sy *= 1 - squash
  f.body.sx *= 1 + squash * 0.8
  // Outer stars flicker between amber and cyan
  for (let i = 7; i <= 14; i += 1) {
    const n = f.nodes[i]
    if (n) n.color = mixColor(n.color, i % 2 ? CYAN : AMBER, 0.5 + 0.5 * Math.sin(t * 3 + i))
  }
  // Light runs out along the spokes from the crown
  const sp = (t % 1.8) / 0.6
  if (sp < 1) {
    addPulse(f, [15, 7], sp, { trail: 2, size: 1.3, color: AMBER })
    if (!ctx.compact) {
      addPulse(f, [15, 8], sp, { trail: 2, size: 1.3, color: AMBER })
      addPulse(f, [15, 14], sp, { trail: 2, size: 1.3, color: AMBER })
    }
  }
  // Fireworks: a rocket climbs, then bursts into falling sparks
  const every = 0.95
  const now = Math.floor(t / every)
  for (let k = now; k >= Math.max(0, now - 1); k -= 1) {
    const local = t - k * every
    const cx = 22 + hash01(k * 3.1 + 1) * 52
    const cy = 16 + hash01(k * 7.7 + 2) * 20
    const colors = k % 3 === 0 ? [AMBER, WHITE] : k % 3 === 1 ? [CYAN, WHITE] : [ROSE, AMBER]
    const rise = 0.24
    if (local < rise) {
      const p = easeOutCubic(local / rise)
      const y = 86 - (86 - cy) * p
      addStreak(f, cx, Math.min(86, y + 6), cx, y, { r: 1, width: 1, color: AMBER, opacity: 0.9 })
    } else {
      addBurst(f, {
        cx,
        cy,
        age: local - rise,
        count: ctx.compact ? 7 : 12,
        speed: 44,
        life: 1.05,
        gravity: 30,
        drag: 2.4,
        colors,
        seed: k + 1,
        r: ctx.compact ? 1.8 : 1.4,
        width: ctx.compact ? 1.7 : 1.3,
      })
    }
  }
}

const RAY_COUNT = 9

const eureka: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.5)
  f.aura.warm = Math.max(f.aura.warm, 0.8)
  // One slow flare as the idea lands (well under three a second)
  const flash = smoothstep(0, 0.14, t) * (1 - smoothstep(0.14, 0.69, t))
  f.aura.intensity += 0.9 * flash
  f.aura.scale *= 1 + 0.25 * flash
  f.rim += 0.6 * flash
  const bulb = f.nodes[8]
  const [cx, cy] = bulb ? [bulb.x, bulb.y - 9] : [48, 34]
  const count = ctx.compact ? 6 : RAY_COUNT
  for (let j = 0; j < count; j += 1) {
    const ang = Math.PI * (-1.1 + (1.2 * j) / (count - 1))
    const shoot = easeOutCubic(t / 0.45) * (1 - smoothstep(0.32, 0.86, t))
    const beat = 0.5 + 0.5 * Math.sin((TAU * t) / 1.8 - j * 0.45)
    const inner = 21 + 2 * beat
    const outer = inner + 4 + 6 * beat + 14 * shoot
    addStreak(f, cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner, cx + Math.cos(ang) * outer, cy + Math.sin(ang) * outer, {
      color: AMBER,
      width: ctx.compact ? 1.6 : 1.3,
      opacity: 0.45 + 0.4 * beat,
      local: true,
    })
  }
  // The filament glows on a slow beat
  for (const i of [7, 8, 9, 15]) {
    const n = f.nodes[i]
    if (!n) continue
    const b = 0.5 + 0.5 * Math.sin((TAU * t) / 0.9)
    n.r *= 1 + 0.25 * b
    n.color = mixColor(n.color, WHITE, 0.35 * b)
  }
  f.body.ty += -1.2 * Math.sin((TAU * t) / 3)
}

const CALM_RING = [0, 2, 4, 6, 8, 9, 7, 5, 3, 1, 0]

const calm: MoodLoop = (f, t, ctx) => {
  drift(f, t, ctx, 0.5)
  f.body.ty += 2.2 * Math.sin((TAU * t) / 5.5)
  f.body.rot += 1.8 * Math.sin((TAU * t) / 7.3)
  // A long exhale on arrival
  if (t < 1.3) {
    const s = 1 + 0.07 * (1 - easeOutCubic(t / 1.3))
    f.body.sx *= s
    f.body.sy *= s
  }
  // Each star twinkles on its own long cycle
  f.nodes.forEach((n, i) => {
    n.opacity *= 0.62 + 0.38 * (0.5 + 0.5 * Math.sin((TAU * t) / (4 + hash01(i) * 3) + i))
  })
  const u = (t % 8) / 4
  const exhale = u - 1
  if (exhale > 0) {
    const settle = bump(exhale, 0.03, 0.93) ** 2
    const hand = f.nodes[13]
    if (hand) addGlint(f, hand.x, hand.y, 4 * settle, { color: AMBER, opacity: settle * 0.75, local: true, spin: exhale * 70 })
    f.aura.warm += 0.25 * settle
  }
  if (u < 1) addPulse(f, CALM_RING, easeInOutCubic(u), { trail: 5, spread: 0.08, size: 1.3, glow: 0.6 })
  f.aura.intensity *= 0.92 + 0.08 * Math.sin((TAU * t) / 5.5)
}

export const MOOD_LOOPS: Record<PoseKey, MoodLoop> = {
  idle,
  welcome,
  listening,
  thinking,
  puzzled,
  guiding,
  'thumbs-up': thumbsUp,
  celebrate,
  eureka,
  calm,
}
