/** Orbits, tiny visitors and light trails. Positions are sampled from time
 * so a dropped frame or a slow display never changes the path. */
import { bump, clamp, easeOutCubic, lerp, mixColor, rotateAbout, smoothstep } from './engine'
import { addDot, addGlint, addRing, addStreak } from './particles'
import { AMBER, BLUE, CYAN, GREEN, ROSE, WHITE, type ActFn, type PipCtx, type PipFrame } from './types'

const TAU = Math.PI * 2
const VIOLET = '#b3a0ff'
const light = (p: number) => smoothstep(0, 0.16, p) * (1 - smoothstep(0.78, 1, p))

function watch(f: PipFrame, ctx: PipCtx, x: number, y: number, k: number): void {
  for (const i of ctx.rest.eyes) {
    const eye = f.nodes[i]!
    const dist = Math.max(9, Math.hypot(x - eye.x, y - eye.y))
    eye.x += k * (x - eye.x) * 2.5 / dist
    eye.y += k * (y - eye.y) * 2.3 / dist
  }
  f.body.rot += 5 * k * (x - 48) / 36
  f.aura.x += k * (x - 48) * 0.24
  f.aura.y += k * (y - 48) * 0.24
}

const satellite: ActFn = (f, _t, p, ctx) => {
  const k = light(p)
  const at = (a: number) => rotateAbout(48 + 38 * Math.cos(a), 48 + 13 * Math.sin(a), -19, 48, 48)
  const a = TAU * (p * 1.33 + 0.29)
  const [x, y] = at(a)
  // The orbit goes behind the face. Thin, cool line at the back, bright
  // rounded leading edge in front. Foreshortening also changes the moon.
  for (let i = 0; i < 18; i++) {
    const start = a - TAU * i / 18
    const end = start - TAU / 18
    const depth = 0.5 + Math.sin((start + end) / 2) * 0.5
    const [x1, y1] = at(start)
    const [x2, y2] = at(end)
    addStreak(f, x1, y1, x2, y2, {
      color: mixColor(BLUE, WHITE, depth * 0.7), width: 1.1 + depth,
      opacity: k * (0.12 + 0.78 * depth) * (1 - i / 21),
    })
  }
  const front = (1 + Math.sin(a)) / 2
  const opacity = k * (0.28 + 0.72 * front)
  addDot(f, x, y, { color: AMBER, r: 2.1 + 2.4 * front, opacity })
  addDot(f, x - 0.9, y - 1, { color: WHITE, r: 1 + 0.6 * front, opacity })
  watch(f, ctx, x, y, k)
}

const bounce: ActFn = (f, _t, p, ctx) => {
  // Each rebound is shorter, and the flight time shrinks with sqrt(height).
  const u = p < 0.42 ? p / 0.42 : p < 0.7 ? (p - 0.42) / 0.28 : p < 0.88 ? (p - 0.7) / 0.18 : (p - 0.88) / 0.12
  const height = p < 0.42 ? 46 : p < 0.7 ? 20.5 : p < 0.88 ? 8.5 : 3.7
  const x = 14 + 65 * p
  const y = 66 - height * 4 * u * (1 - u)
  const k = light(p)
  const contact = (1 - smoothstep(0, 0.13, Math.min(u, 1 - u))) * k
  addStreak(f, x - 4 - 2 * contact, 71, x + 4 + 2 * contact, 71, { color: BLUE, width: 2, opacity: k * (0.21 + (y - 20) / 68) })
  addStreak(f, x - 2.6 * contact, y, x + 2.6 * contact, y, { color: AMBER, r: 4.5 - contact, width: 8 - 2 * contact, opacity: k })
  addDot(f, x - 1.5, y - 1.5, { color: WHITE, r: 1.5, opacity: k })
  f.body.ty += 2 * contact
  f.body.sy *= 1 - 0.05 * contact
  watch(f, ctx, x, y, k)
}

const juggle: ActFn = (f, _t, p, ctx) => {
  const k = light(p)
  const colors = [AMBER, CYAN, ROSE]
  // Catch on the outside and scoop inward to throw. Reversing the
  // same parabola makes two balls disappear into one on every pass.
  const flight = 0.75
  const hold = 1 - flight
  const beat = 2 / 3
  const clock = p * 2.1
  const scoop = (side: number, age: number): [number, number] => {
    const u = clamp(age / hold)
    const d = 28 - 14 * smoothstep(0, 1, u) + 14 * smoothstep(hold, beat, age)
    return [48 + side * d, 54 + 6 * 4 * u * (1 - u)]
  }
  const arc = (t: number): [number, number] => {
    const age = t - Math.floor(t)
    const side = Math.floor(t) % 2 === 0 ? 1 : -1
    if (age >= flight) return scoop(side, age - flight)
    const u = age / flight
    return [48 + side * lerp(-14, 28, u), 54 - 39 * 4 * u * (1 - u)]
  }
  for (let i = 0; i < 3; i++) {
    const t = clock + i * beat
    const [x, y] = arc(t)
    const [tx, ty] = arc(t - 0.075)
    addStreak(f, tx, ty, x, y, { color: colors[i], width: 1.9, r: 3.6, opacity: k })
    addDot(f, x - 1, y - 0.9, { color: WHITE, r: 1.1, opacity: k })
    if (i === 0) watch(f, ctx, x, y, k)
  }
  for (const side of [-1, 1]) {
    const catchAt = flight + (side < 0 ? 1 : 0)
    const [x, y] = scoop(side, (clock + 2 - catchAt) % beat)
    addStreak(f, x - 5, y + 5, x + 5, y + 5, { width: 3.1, color: WHITE, opacity: k })
  }
  for (const i of ctx.rest.ambient) f.nodes[i]!.opacity *= 1 - 0.6 * k
  f.body.ty += 5 * k
}

const infinity: ActFn = (f, _t, p, ctx) => {
  const k = light(p)
  const count = ctx.compact ? 20 : 36
  const phase = p * 1.35 - 0.1
  const at = (u: number): [number, number] => [48 + 34 * Math.sin(TAU * u), 48 + 15 * Math.sin(TAU * u * 2)]
  const [x, y] = at(phase)
  for (const n of f.nodes) n.opacity *= 1 - 0.52 * k
  for (const e of f.edges) e.weight *= 1 - 0.48 * k
  for (let i = 0; i < count; i++) {
    const start = phase - i / count
    const [x1, y1] = at(start)
    const [x2, y2] = at(start - 1 / count)
    const z = Math.cos(start * TAU)
    const size = 2.7 - 0.95 * i / count + 0.7 * z
    addStreak(f, x2, y2, x1, y1, { color: mixColor(VIOLET, CYAN, (1 + z) / 2), width: size, opacity: k * (1 - 0.71 * i / count) })
  }
  addGlint(f, x, y, 5, { opacity: k, color: WHITE, spin: 180 * p })
  watch(f, ctx, x, y, k)
}

const fireflies: ActFn = (f, _t, p, ctx) => {
  for (const j of [-1, 1]) {
    const a = p * TAU * 0.75
    const x = 48 + j * (22 - 12 * Math.sin(a)) + 2 * Math.sin(5 * a)
    const y = 35 + 9 * Math.cos(a + j * 0.7) + 3 * Math.cos(3 * a + j)
    const k = light(p) * (0.79 + 0.21 * Math.cos(2 * a + 1.5 * j))
    const color = j > 0 ? AMBER : GREEN
    addDot(f, x, y, { color, r: 6.5, opacity: 0.2 * k })
    addDot(f, x, y, { color, r: 2.8, opacity: k })
    addDot(f, x, y, { color: WHITE, r: 1.2, opacity: k })
    const spread = 3 + 2.2 * Math.sin(7 * a)
    for (const side of [-1, 1]) addStreak(f, x, y, x + side * spread, y - 4, { width: 1.7, color, opacity: k })
    watch(f, ctx, x, y, k * 0.64)
  }
}

const ripple: ActFn = (f, _t, p, ctx) => {
  const fall = clamp(p / 0.35)
  const y = 9 + 43 * fall * fall
  const age = p - 0.35
  addStreak(f, 48, y - 7, 48, y, { color: WHITE, r: 2.4, width: 2, opacity: smoothstep(0, 0.14, p) * (1 - smoothstep(0.31, 0.37, p)) })
  if (age < 0) return
  for (let i = 0; i < (ctx.compact ? 2 : 3); i++) {
    const u = clamp((age - 0.1 * i) / (0.65 - 0.1 * i))
    addRing(f, { cx: 48, cy: 52, r: 40 * easeOutCubic(u), color: i === 0 ? CYAN : WHITE, width: 2.6 - 1.6 * u, opacity: (1 - u) ** 2 })
  }
  for (const n of f.nodes) {
    const d = Math.hypot(n.x - 48, n.y - 52)
    const t = age - d / 112
    const up = bump(t, 0, 0.17)
    n.y += -4 * up + 1.7 * bump(t, 0.17, 0.29)
    n.color = mixColor(n.color, WHITE, up * 0.7)
  }
}

const pendulum: ActFn = (f, _t, p, ctx) => {
  const k = light(p)
  const a = 43 * Math.cos(TAU * (1.24 * p - 0.1)) * (1 - 0.46 * p)
  const [x, y] = rotateAbout(48, 74, a, 48, 16)
  addStreak(f, 48, 16, x, y, { color: AMBER, opacity: k, width: 1.8, r: 5.4 })
  addDot(f, 48, 16, { color: WHITE, r: 2.4, opacity: k })
  addDot(f, x - 1.5, y - 1.4, { color: WHITE, r: 2.3, opacity: k })
  for (const n of f.nodes) n.opacity *= 1 - 0.36 * k
  watch(f, ctx, x, y, k)
}

const pinwheel: ActFn = (f, _t, p, ctx) => {
  const k = light(p)
  const a = TAU * (p * p * (3 - 2 * p) - 0.02 * bump(p, 0, 0.3))
  const colors = [CYAN, ROSE, AMBER, GREEN]
  for (let i = 0; i < 4; i++) {
    const angle = a + i * TAU / 4
    const r = (27 + 4 * Math.cos(a)) * k
    const x = 48 + r * Math.cos(angle)
    const y = 48 + r * Math.sin(angle)
    const [tx, ty] = rotateAbout(x, y, 34, 48, 48)
    const style = { color: colors[i], opacity: k, width: 2.5, r: 2 }
    addStreak(f, 48, 48, x, y, style)
    addStreak(f, x, y, tx, ty, style)
    addStreak(f, tx, ty, 48, 48, style)
    addStreak(f, (x + tx) / 2, (y + ty) / 2, 48, 48, { ...style, width: 4.2, opacity: 0.55 * k })
  }
  addDot(f, 48, 48, { color: WHITE, r: 4.8, opacity: k })
  for (const e of f.edges) e.weight *= 1 - 0.87 * k
  for (const n of f.nodes) n.opacity *= 1 - 0.66 * k
  watch(f, ctx, 48 + 12 * Math.cos(a), 48 + 12 * Math.sin(a), k)
}

const aurora: ActFn = (f, _t, p, ctx) => {
  const count = ctx.compact ? 19 : 34
  const k = light(p)
  for (let i = 0; i < count; i++) {
    const u = i / (count - 1)
    const phase = TAU * (1.14 * u + 0.88 * p)
    const x = 12 + 72 * u
    const top = 33 + 7 * Math.sin(phase) + 3 * Math.sin(2 * phase)
    const height = (9 + 6 * Math.cos(phase)) * Math.sin(Math.PI * u)
    const color = mixColor(GREEN, VIOLET, 0.5 + 0.5 * Math.sin(phase + 1))
    addStreak(f, x + 4, top - height, x, top + height * 0.62, { color, r: 1.3, width: 81 / count, opacity: k * Math.sin(Math.PI * u) * 0.92 })
  }
  f.aura.y -= 14 * k
  f.body.ty += 4 * k
}

const breeze: ActFn = (f, _t, p, ctx) => {
  const k = light(p)
  const x = 21 + 52 * p + 9 * Math.sin(TAU * 1.26 * p)
  const y = 14 + 65 * p - 9 * Math.sin(TAU * p * 2 + 1)
  const rot = 52 * Math.cos(TAU * p * 1.62)
  const tip = (dx: number, dy: number) => rotateAbout(x + dx, y + dy, rot, x, y)
  for (const side of [-1, 1]) {
    const [mx, my] = tip(3, 5 * side)
    const [bx, by] = tip(-7, 0)
    const [tx, ty] = tip(8, 0)
    const style = { color: side === -1 ? GREEN : AMBER, width: 2.6, opacity: k }
    addStreak(f, bx, by, mx, my, style)
    addStreak(f, mx, my, tx, ty, style)
    addStreak(f, bx, by, tx, ty, { ...style, width: 1.5 })
  }
  const gust = bump(p, 0.14, 0.78)
  for (const n of f.nodes) n.x += lerp(1, 6, clamp((65 - n.y) / 45)) * gust
  watch(f, ctx, x, y, k)
}

export const LIGHT_PLAY = { satellite, bounce, juggle, infinity, fireflies, ripple, pendulum, pinwheel, aurora, breeze }
