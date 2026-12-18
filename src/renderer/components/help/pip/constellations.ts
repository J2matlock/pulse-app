/**
 * Pip folds the original stars into little pictures. Coordinates are in the
 * same 96-unit space as the ten expressions. Each path lists stars in drawing
 * order. A second ink is reserved for the moving/recognizable detail.
 */
import { bump, clamp, easeInOutCubic, easeOutCubic, lerp, mixColor, rotateAbout, smoothstep } from './engine'
import { addDot, addGlint, addPulse, addStreak } from './particles'
import { AMBER, CYAN, GREEN, ROSE, WHITE, type ActFn, type PipPose } from './types'

type Point = readonly [number, number]
type Path = readonly number[]
type Motion = (x: number, y: number, index: number, phase: number) => Point

interface Drawing {
  points: readonly Point[]
  paths: readonly Path[]
  ink: string
  accent?: string
  highlights?: Path
  move?: Motion
}

const TAU = Math.PI * 2
const ICE = '#93e9ff'
const IRIS = '#b5a0ff'
const GOLD = '#ffd56a'

function series(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i)
}
function polar(angle: number, r: number, cx = 48, cy = 48): Point {
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)]
}

const drawings = {
  heart: {
    points: series(16).map(i => {
      const a = TAU * i / 16
      return [48 + 27.2 * Math.sin(a) ** 3, 47 - 1.55 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))]
    }),
    paths: [[...series(16), 0]], ink: ROSE, accent: '#ffc5d2', highlights: [12, 13, 14],
    move: (x, y, _, h) => {
      const beat = 1 + 0.11 * bump(h, 0, 0.32) ** 2 + 0.07 * bump(h, 0.33, 0.64) ** 2
      return [48 + (x - 48) * beat, 47 + (y - 47) * beat]
    },
  },
  star: {
    points: [...series(10).map(i => polar(TAU * i / 10 - TAU / 4, i % 2 ? 13 : 32, 48, 50)),
      ...series(5).map(i => polar(TAU * i / 5 - TAU / 4, 6, 48, 50)), [48, 50]],
    paths: [[...series(10), 0]], ink: AMBER, accent: GOLD, highlights: [0, 2, 4, 6, 8, 15],
    move: (x, y, _, h) => rotateAbout(x, y, 72 * easeInOutCubic(h), 48, 50),
  },
  tick: {
    points: series(16).map(i => {
      const p = i / 15
      return p < 1 / 3 ? [24 + 51 * p, 50 + 51 * p] : [41 + 48 * (p - 1 / 3), 67 - 57 * (p - 1 / 3)]
    }),
    paths: [series(16)], ink: GREEN, accent: '#a7f3d0', highlights: [13, 14, 15],
  },
  butterfly: {
    points: [[48, 37], [48, 49], [48, 65], [40, 25], [56, 25], [32, 30], [18, 27], [20, 44],
      [32, 51], [26, 67], [64, 30], [78, 27], [76, 44], [64, 51], [70, 67], [48, 56]],
    paths: [[3, 0, 4], [0, 1, 2], [1, 5, 6, 7, 8, 1], [1, 10, 11, 12, 13, 1], [8, 9, 15, 14, 13], [1, 9], [1, 14]],
    ink: IRIS, accent: GOLD, highlights: [0, 1, 2, 3, 4],
    move: (x, y, i, h) => {
      const a = (0.11 + 0.95 * Math.sin(TAU * h - 0.009 * (y - 38)) ** 2) * (i < 5 ? 0 : 1)
      return [48 + (x - 48) * Math.cos(a), y - Math.abs(x - 48) * Math.sin(a) * 0.31 + Math.sin(TAU * h) * 3]
    },
  },
  boat: {
    points: [[18, 57], [78, 57], [67, 70], [29, 70], [46, 57], [46, 19], [46, 51], [21, 51],
      [52, 26], [72, 51], [52, 51], [46, 24], [60, 20], [38, 64], [48, 64], [58, 64]],
    paths: [[0, 1, 2, 3, 0], [4, 5, 7, 6], [8, 9, 10, 8], [5, 12, 11]], ink: ICE, accent: AMBER,
    highlights: [0, 1, 2, 3, 11, 12, 13, 14, 15],
    move: (x, y, i, h) => rotateAbout(x + (h - 0.5) * 8, y + 3 * Math.sin(TAU * h) + (i === 12 ? 2 * Math.sin(2 * TAU * h) : 0), 6 * Math.cos(TAU * h), 48, 66),
  },
  rocket: {
    points: [[48, 18], [39, 31], [38, 47], [41, 61], [55, 61], [58, 47], [57, 31], [28, 57],
      [28, 68], [68, 57], [68, 68], [48, 34], [53, 39], [48, 44], [43, 39], [48, 71]],
    paths: [[0, 1, 2, 3, 4, 5, 6, 0], [2, 7, 8, 3, 15, 4, 10, 9, 5], [11, 12, 13, 14, 11]],
    ink: ICE, accent: AMBER, highlights: [7, 8, 9, 10, 15],
    move: (x, y, i, h) => rotateAbout(x, y + 5 * bump(h, 0, 0.5) - 11 * smoothstep(0.25, 1, h) + (i === 15 ? 7 * Math.sin(h * 13) ** 2 : 0), 9 + 11 * h, 48, 48),
  },
  moon: {
    points: [[55, 19], [39, 20], [27, 29], [20, 42], [21, 56], [29, 68], [42, 75], [56, 75],
      [69, 68], [76, 56], [63, 60], [50, 57], [42, 48], [40, 37], [45, 26], [64, 35]],
    paths: [[...series(15), 0]], ink: GOLD, accent: WHITE, highlights: [15],
    move: (x, y, i, h) => i === 15 ? [x - 9 * h, y - 6 * Math.sin(Math.PI * h)] : rotateAbout(x, y, 13 * Math.sin(Math.PI * h), 48, 48),
  },
  umbrella: {
    points: [[16, 47], [22, 33], [34, 25], [48, 22], [62, 25], [74, 33], [80, 47], [69, 42],
      [59, 47], [48, 42], [37, 47], [27, 42], [48, 68], [44, 74], [36, 74], [33, 68]],
    paths: [[...series(12), 0], [10, 3, 8], [3, 9, 12, 13, 14, 15]], ink: ROSE, accent: GOLD,
    highlights: [3, 9, 12, 13, 14, 15],
    move: (x, y, _, h) => rotateAbout(x, y + 1.6 * Math.sin(h * TAU), -8 + 9 * Math.sin(h * TAU), 48, 51),
  },
  book: {
    points: [[48, 33], [35, 27], [17, 28], [17, 63], [34, 63], [48, 70], [62, 63], [79, 63],
      [79, 28], [61, 27], [24, 40], [37, 41], [59, 41], [72, 40], [74, 25], [74, 59]],
    paths: [[...series(10), 0, 5], [10, 11], [12, 13], [0, 14, 15, 5]], ink: ICE, accent: GOLD, highlights: [14, 15],
    move: (x, y, i, h) => {
      const a = Math.PI * smoothstep(0.05, 0.95, h)
      return i < 14 ? [x, y] : [48 + 26 * Math.cos(a), y - 10 * Math.sin(a)]
    },
  },
  plane: {
    points: [[16, 45], [80, 19], [59, 72], [43, 58], [33, 69], [33, 51], [54, 37], [37, 55],
      [33, 35], [52, 29], [69, 46], [51, 65], [24, 48], [64, 33], [49, 45], [35, 61]],
    paths: [[0, 8, 9, 1, 10, 2, 11, 3, 7, 14, 13, 1, 6, 5, 12, 0], [5, 4, 3], [7, 15, 4]],
    ink: CYAN, accent: WHITE, highlights: [0, 8, 9, 1, 10, 2],
    move: (x, y, _, h) => rotateAbout(x - 6 + 12 * h, y + 5 - 9 * Math.sin(h * Math.PI * 0.69), -10 + 24 * h, 48, 48),
  },
  bloom: {
    points: [...series(10).map(i => polar(TAU * i / 10 - TAU / 4, i % 2 ? 9 : 21, 48, 35)),
      [48, 35], [48, 77], [28, 56], [34, 68], [68, 51], [62, 63]],
    paths: [[...series(10), 0], [10, 11], [11, 13, 12, 11, 15, 14, 11]], ink: ROSE, accent: GREEN, highlights: [11, 12, 13, 14, 15],
    move: (x, y, i, h) => {
      const open = i < 10 ? 0.48 + 0.57 * easeOutCubic(h * 1.6) : 1
      return rotateAbout(48 + open * (x - 48), 35 + open * (y - 35), 6 * Math.sin(h * TAU), 48, 77)
    },
  },
  kite: {
    points: [[42, 14], [67, 31], [48, 56], [22, 41], [46, 36], [53, 64], [64, 62], [70, 69], [59, 78],
      [48, 62], [50, 69], [61, 57], [61, 67], [76, 66], [74, 74], [47, 48]],
    paths: [[0, 1, 2, 3, 0, 4, 15, 2], [3, 4, 1], [2, 5, 6, 7, 8], [9, 5, 10, 9], [11, 6, 12, 11], [13, 7, 14, 13]],
    ink: AMBER, accent: ROSE, highlights: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
    move: (x, y, i, h) => rotateAbout(x, y + (i >= 5 && i < 15 ? 5 * Math.sin(h * TAU * 1.25 - x / 7) : 0), 11 * Math.sin(h * TAU - 1), 48, 48),
  },
  diamond: {
    points: [[17, 37], [30, 22], [66, 22], [79, 37], [48, 76], [36, 37], [60, 37], [48, 22],
      [48, 37], [24, 30], [72, 30], [32, 56], [64, 56], [42, 57], [54, 57], [48, 51]],
    paths: [[0, 9, 1, 7, 2, 10, 3, 12, 4, 11, 0, 5, 8, 6, 3], [1, 5, 7, 6, 2], [5, 13, 4, 14, 6], [8, 15, 4]],
    ink: CYAN, accent: WHITE, highlights: [0, 1, 2, 3, 4, 7],
    move: (x, y, _, h) => rotateAbout(x, y, 12 * Math.sin(TAU * h - 1.2), 48, 48),
  },
  hourglass: {
    points: [[25, 19], [71, 19], [65, 20], [64, 33], [52, 48], [64, 63], [65, 76], [71, 77],
      [25, 77], [31, 76], [32, 63], [44, 48], [32, 33], [31, 20], [40, 33], [56, 33]],
    paths: [[0, 1], [2, 3, 4, 5, 6], [7, 8], [9, 10, 11, 12, 13], [14, 15]], ink: ICE, accent: AMBER,
    highlights: [0, 1, 7, 8, 14, 15],
    move: (x, y, i, h) => i < 14 ? [x, y] : [48 + (x - 48) * (1 - 0.86 * h), y + 12 * h],
  },
  gift: {
    points: [[21, 42], [75, 42], [75, 72], [21, 72], [17, 32], [79, 32], [79, 42], [17, 42],
      [48, 32], [48, 72], [31, 24], [36, 17], [45, 21], [51, 21], [60, 17], [65, 24]],
    paths: [[0, 3, 9, 2, 1], [4, 8, 5, 6, 7, 4], [8, 9], [8, 10, 11, 12, 8, 13, 14, 15, 8]],
    ink: ROSE, accent: GOLD, highlights: [8, 9, 10, 11, 12, 13, 14, 15],
    move: (x, y, i, h) => i < 4 || i === 9 ? [x, y] : rotateAbout(x, y, -13 * bump(h, 0.04, 0.96) ** 2, 17, 42),
  },
  music: {
    points: [[34, 62], [34, 30], [69, 21], [69, 54], [26, 57], [17, 60], [16, 68], [24, 72],
      [32, 69], [61, 49], [52, 52], [51, 60], [59, 64], [67, 61], [34, 39], [69, 30]],
    paths: [[0, 14, 1, 2, 15, 3], [14, 15], [0, 4, 5, 6, 7, 8, 0], [3, 9, 10, 11, 12, 13, 3]],
    ink: IRIS, accent: CYAN, highlights: [0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    move: (x, y, _, h) => [x, y - 7 * bump(h, x < 45 ? 0 : 0.42, x < 45 ? 0.48 : 0.93)],
  },
  snowflake: {
    points: [...series(6).map(i => polar(TAU * i / 6 - TAU / 4, 31)),
      ...series(6).map(i => polar(TAU * i / 6 - TAU / 4, 15)), [48, 48], [27, 23], [78, 59], [23, 69]],
    paths: [[0, 6, 12, 9, 3], [1, 7, 12, 10, 4], [2, 8, 12, 11, 5], [6, 7, 8, 9, 10, 11, 6]],
    ink: ICE, accent: WHITE, highlights: [0, 1, 2, 3, 4, 5, 12],
    move: (x, y, i, h) => rotateAbout(x, y + (h - 0.5) * (i < 13 ? 10 : 18), 48 * h, 48, 48),
  },
  lantern: {
    points: [[39, 26], [57, 26], [67, 37], [64, 60], [56, 66], [40, 66], [32, 60], [29, 37],
      [43, 18], [53, 18], [44, 37], [52, 37], [43, 60], [53, 60], [48, 66], [48, 79]],
    paths: [[...series(8), 0, 8, 9, 1], [7, 10, 11, 2], [6, 12, 13, 3], [10, 12], [11, 13], [14, 15]],
    ink: AMBER, accent: ROSE, highlights: [0, 1, 4, 5, 8, 9, 14, 15],
    move: (x, y, i, h) => rotateAbout(x, y, 10 * Math.sin(TAU * h + (i === 15 ? -0.65 : 0)), 48, 18),
  },
  fish: {
    points: [[18, 46], [26, 36], [41, 32], [55, 37], [65, 47], [77, 34], [77, 60], [58, 58],
      [42, 65], [29, 61], [19, 53], [25, 49], [33, 43], [48, 22], [43, 52], [53, 47]],
    paths: [[0, 1, 2, 3, 4, 5, 6, 4, 7, 8, 9, 10, 11, 0], [2, 13, 3], [14, 15, 8, 14]],
    ink: CYAN, accent: GOLD, highlights: [5, 6, 12, 13, 14, 15],
    move: (x, y, i, h) => [x + 6 - 12 * h - (i === 5 || i === 6 ? 7 * Math.sin(TAU * h) ** 2 : 0), y + 4 * Math.sin(TAU * h - 0.07 * x)],
  },
} satisfies Record<string, Drawing>

export type ShapeName = keyof typeof drawings
export const SHAPE_NAMES = Object.keys(drawings) as ShapeName[]

/**
 * Assign stars to the picture with minimum total squared travel (Hungarian
 * algorithm). Greedily picking the closest star for each corner left the
 * last few stars racing right across the face. Compute once per pose and
 * shape, independently of the current drift or position of a moving wing.
 */
const assignments = new WeakMap<PipPose, Map<ShapeName, readonly number[]>>()

export function cameoAssignment(rest: PipPose, name: ShapeName): readonly number[] {
  let cache = assignments.get(rest)
  if (!cache) {
    cache = new Map()
    assignments.set(rest, cache)
  }
  const hit = cache.get(name)
  if (hit) return hit
  const points = drawings[name].points
  const size = points.length
  const cost = points.map(([x, y]) => rest.nodes.map(star => (star.x - x) ** 2 + (star.y - y) ** 2))

  // Index 0 is the root of the alternating path. All real rows/columns
  // are one-based until the result is returned to the drawing code.
  const u = new Float64Array(size + 1)
  const v = new Float64Array(size + 1)
  const row = new Uint8Array(size + 1)
  const from = new Uint8Array(size + 1)
  for (let i = 1; i <= size; i++) {
    row[0] = i
    const seen = new Set<number>()
    const slack = new Float64Array(size + 1).fill(Infinity)
    let col = 0
    do {
      seen.add(col)
      const current = row[col]!
      let min = Infinity
      let next = 0
      for (let j = 1; j <= size; j++) {
        if (seen.has(j)) continue
        const price = cost[current - 1]![j - 1]! - u[current]! - v[j]!
        if (price < slack[j]!) {
          slack[j] = price
          from[j] = col
        }
        if (slack[j]! < min) {
          min = slack[j]!
          next = j
        }
      }
      for (let j = 0; j <= size; j++) {
        if (seen.has(j)) {
          const k = row[j]!
          u[k] = u[k]! + min
          v[j] = v[j]! - min
        } else slack[j] = slack[j]! - min
      }
      col = next
    } while (row[col])
    do {
      const prev = from[col]!
      row[col] = row[prev]!
      col = prev
    } while (col)
  }
  const result: number[] = []
  for (let col = 1; col <= size; col++) result[row[col]! - 1] = col - 1
  cache.set(name, result)
  return result
}

function drawShape(name: ShapeName): ActFn {
  const shape: Drawing = drawings[name]
  const ink = shape.ink
  const accent = shape.accent ?? ink
  const edges = shape.paths.flatMap(path => path.slice(1).map((to, i) => [path[i]!, to] as const))

  return (f, _t, p, ctx) => {
    const asg = cameoAssignment(ctx.rest, name)
    const h = clamp((p - 0.22) / 0.54)
    const reveal = smoothstep(0, 0.24, p)
    const fade = smoothstep(0.76, 1, p)
    const visible = reveal * (1 - fade)
    const glow = bump(h, 0, 1)
    const light = (i: number) => f.nodes[asg[i]!]!
    // Pause the expression's incidental motion as the picture takes over.
    for (const k of ['tx', 'ty', 'rot'] as const) f.body[k] *= 1 - visible
    f.body.sx = lerp(f.body.sx, 1, visible)
    f.body.sy = lerp(f.body.sy, 1, visible)
    for (const e of f.edges) {
      e.weight *= 1 - visible
      e.glow *= 1 - visible
    }
    shape.points.forEach(([x, y], i) => {
      const n = light(i)
      const [px, py] = shape.move?.(x, y, i, h) ?? [x, y]
      const high = shape.highlights?.includes(i) === true
      const dx = px - n.x
      const dy = py - n.y
      const arc = 0.11 * Math.sin(Math.PI * visible) * (p < 0.5 ? 1 : -1)
      n.x += dx * visible - dy * arc
      n.y += dy * visible + dx * arc
      const sweep = bump(h - i * 0.025, 0.13, 0.54)
      const targetR = (high ? 2.38 : 1.85) + (ctx.compact ? 0.25 : 0) + sweep * 0.44
      n.r = lerp(n.r, targetR, visible)
      n.color = mixColor(n.color, mixColor(high ? accent : ink, WHITE, sweep * 0.55), visible)
      n.opacity = lerp(n.opacity, 1, visible)
    })
    edges.forEach(([a, b], i) => {
      const draw = easeOutCubic((p - 0.09 - (0.16 * i) / edges.length) / 0.12) * (1 - smoothstep(0.76, 0.98, p))
      if (draw <= 0 || visible <= 0.01) return
      f.edges.push({
        key: `cameo-${name}-${i}`, from: asg[a]!, to: asg[b]!,
        weight: 0.98 * visible, draw, anchorFrom: true,
        glow: 0.36 * bump(h - 0.52 * i / edges.length, 0, 0.47),
      })
    })
    f.aura.warm = lerp(f.aura.warm, ink === GOLD || ink === AMBER || ink === ROSE ? 0.65 : 0.1, visible)
    f.aura.scale *= 1 + 0.15 * glow
    f.aura.intensity += 0.14 * glow
    if (name === 'tick') {
      const q = (p - 0.12) / 0.44
      addPulse(f, asg, q, { color: WHITE, trail: 4, spread: 0.2, size: 1.9 })
      f.body.ty -= 2.5 * bump(p, 0.3, 0.55)
    }
    if (h <= 0 || h >= 1) return

    const glint = (i: number, size: number, at = 0.5) => {
      const n = light(i)
      const g = bump(h, Math.max(0, at - 0.3), Math.min(1, at + 0.3))
      addGlint(f, n.x, n.y, size * g, { color: WHITE, opacity: g, local: true, spin: 80 * h })
    }
    switch (name) {
      case 'tick':
        glint(15, 7)
        break
      case 'heart':
      case 'lantern':
      case 'butterfly':
      case 'gift':
      case 'bloom': {
        const count = ctx.compact ? 3 : 6
        for (let j = 0; j < count; j++) {
          const life = clamp((h - j * 0.06) / 0.68)
          const energy = Math.sin(Math.PI * life)
          const side = j % 2 ? 1 : -1
          const d = name === 'gift' ? 11 * life : name === 'heart' ? 14 : 27
          const x = 48 + side * (d + Math.cos(life * 4 + j) * 4)
          const y = (name === 'heart' ? 31 : name === 'gift' ? 36 : 59 - j * 3) - 22 * life
          addGlint(f, x, y, (j % 3 ? 3.5 : 5) * energy, { color: j % 2 ? GOLD : WHITE, spin: 140 * life, opacity: energy })
        }
        if (name === 'lantern' || name === 'gift') {
          const flame = light(name === 'gift' ? 8 : 10)
          addDot(f, flame.x + (name === 'gift' ? 0 : 4), flame.y + 10, { r: 3 + 2 * glow, color: GOLD, opacity: glow })
          f.aura.warm += 0.31 * glow
        }
        if (name === 'bloom') {
          const n = light(10)
          n.r += 2.8 * glow
          n.color = mixColor(n.color, GOLD, glow)
        }
        break
      }
      case 'star':
        for (let j = 0; j < 5; j++) glint(j * 2, 5, 0.33 + j * 0.1)
        break
      case 'kite':
      case 'plane':
      case 'rocket': {
        const a = light(name === 'plane' ? 4 : name === 'rocket' ? 15 : 2)
        const launch = name === 'rocket'
        const drift = name === 'kite'
        for (let i = -1; i <= 1; i++) {
          const len = (i ? 11 : 19) * glow
          const x = a.x + i * (launch ? 4 : -1)
          const y = a.y + i * (launch ? 0 : 5)
          if (drift) {
            const u = smoothstep(0, 1, h)
            addStreak(f, 10 + 45 * u, 48 + i * 7, 10 + 45 * u + len, 44 + i * 7, { color: ICE, width: 1.5, opacity: 0.72 * glow })
          } else {
            addStreak(f, x, y, x - len * (launch ? 0.32 : 1), y + len * (launch ? 1 : 0.4),
              { color: i ? AMBER : WHITE, width: launch ? 2.7 : 1.6, r: 0.9, opacity: glow })
          }
        }
        glint(launch ? 11 : drift ? 0 : 1, 4, 0.63)
        break
      }
      case 'boat':
        for (let i = 0; i < 12; i++) {
          const y = (n: number) => 72 + Math.sin(1.4 * n + TAU * h) * 2
          addStreak(f, 14 + 5.5 * i, y(i), 19.5 + 5.5 * i, y(i + 1), { color: CYAN, width: 2, opacity: glow })
        }
        glint(12, 5)
        break
      case 'moon':
        glint(15, 9)
        glint(5, 4, 0.28)
        break
      case 'umbrella':
        for (let i = 0; i < 9; i++) {
          const life = (h * 1.75 + i * 0.41) % 1
          const x = 18 + i * 8 - life * 6
          const y = 9 + life * (Math.abs(i - 4) * 4 + 16)
          addStreak(f, x + 2, y - 5, x, y, { color: ICE, width: 1.6, r: 1, opacity: glow * Math.sin(Math.PI * life) })
        }
        for (const i of [0, 6]) {
          const n = light(i)
          addDot(f, n.x, n.y + 27 * h * h, { color: ICE, r: 1.7, opacity: glow })
        }
        break
      case 'book':
        glint(14, 4)
        for (let i = 0; i < 3; i++) {
          const y = 46 + i * 5
          const width = (i === 2 ? 8 : 14) * easeOutCubic(h - i * 0.1)
          addStreak(f, 57, y, 57 + width, y - width / 9, { color: WHITE, width: 1.6, opacity: glow })
        }
        break
      case 'diamond':
        for (const [i, at] of [[0, 0.2], [7, 0.43], [3, 0.72]] as const) glint(i, 7, at)
        break
      case 'hourglass':
        for (let i = 0; i < 4; i++) {
          const life = (h * 1.8 + i * 0.25) % 1
          addDot(f, 48, 42 + 27 * life ** 1.55, { r: 1.4, color: GOLD, opacity: glow })
          const w = Math.max(0, 12 * h - i * 2.8)
          if (w) addStreak(f, 48 - w, 71 - 1.8 * i, 48 + w, 71 - 1.8 * i, { color: GOLD, width: 2.1, opacity: glow })
        }
        break
      case 'music':
        glint(6, 6, 0.26)
        glint(11, 6, 0.69)
        break
      case 'snowflake':
        for (let i = 0; i < 6; i++) {
          const n = light(i)
          const inner = light(i + 6)
          const x = inner.x + 0.34 * (n.x - inner.x)
          const y = inner.y + 0.34 * (n.y - inner.y)
          for (const side of [-1, 1]) {
            const [tx, ty] = rotateAbout(n.x, n.y, side * 46, x, y)
            addStreak(f, x, y, tx, ty, { color: WHITE, width: 1.7, r: 1.6, opacity: glow })
          }
        }
        break
      case 'fish':
        for (let i = 0; i < 2; i++) {
          const life = clamp((h - 0.26 * i) / 0.73)
          f.rings.push({ cx: 18 - life * 2, cy: 47 - 21 * life, r: 2 + life * 2, color: ICE, opacity: Math.sin(life * Math.PI), width: 1.35 })
        }
        break
    }
  }
}

export const CONSTELLATIONS = Object.fromEntries(SHAPE_NAMES.map(name => [name, drawShape(name)])) as Record<ShapeName, ActFn>
