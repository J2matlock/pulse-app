/**
 * Puts a frame on screen by writing SVG attributes straight onto the elements
 * React rendered once. The loop runs at display rate and several Pips can be
 * open, so it skips React entirely and only touches attributes whose value
 * actually changed.
 */
import { clamp, mixColor } from './engine'
import { AMBER, WHITE, type PipFrame } from './types'

export interface PipSlots {
  backdrop: SVGCircleElement | null
  auraCool: SVGEllipseElement | null
  auraWarm: SVGEllipseElement | null
  flare: SVGCircleElement | null
  body: SVGGElement | null
  edges: SVGLineElement[]
  nodes: SVGCircleElement[]
  sparkLines: SVGLineElement[]
  sparkDots: SVGCircleElement[]
  rings: SVGCircleElement[]
  written: WeakMap<Element, Map<string, string>>
}

function all<T extends Element>(root: Element, sel: string): T[] {
  return Array.from(root.querySelectorAll<T>(sel))
}

export function collectSlots(svg: SVGSVGElement): PipSlots {
  return {
    backdrop: svg.querySelector<SVGCircleElement>('[data-pip-backdrop]'),
    auraCool: svg.querySelector<SVGEllipseElement>('[data-pip-aura="cool"]'),
    auraWarm: svg.querySelector<SVGEllipseElement>('[data-pip-aura="warm"]'),
    flare: svg.querySelector<SVGCircleElement>('[data-pip-aura="flare"]'),
    body: svg.querySelector<SVGGElement>('[data-pip-body]'),
    edges: all<SVGLineElement>(svg, 'line[data-pip-edge]'),
    nodes: all<SVGCircleElement>(svg, 'circle[data-pip-node]'),
    sparkLines: all<SVGLineElement>(svg, 'line[data-pip-spark]'),
    sparkDots: all<SVGCircleElement>(svg, 'circle[data-pip-spark]'),
    rings: all<SVGCircleElement>(svg, 'circle[data-pip-ring]'),
    written: new WeakMap(),
  }
}

export function num(v: number): string {
  if (!Number.isFinite(v)) return '0'
  return String(Math.round(v * 100) / 100)
}

function set(slots: PipSlots, el: Element | null | undefined, name: string, value: string): void {
  if (!el) return
  let seen = slots.written.get(el)
  if (!seen) {
    seen = new Map()
    slots.written.set(el, seen)
  }
  if (seen.get(name) === value) return
  seen.set(name, value)
  el.setAttribute(name, value)
}

const RIM = '#38bdf8'

export function writeFrame(slots: PipSlots, f: PipFrame): void {
  const b = f.body
  set(
    slots,
    slots.body,
    'transform',
    `translate(${num(b.tx + b.px)} ${num(b.ty + b.py)}) rotate(${num(b.rot)}) scale(${num(b.sx)} ${num(b.sy)}) translate(${num(-b.px)} ${num(-b.py)})`,
  )

  const a = f.aura
  const lit = clamp(a.intensity)
  for (const el of [slots.auraCool, slots.auraWarm]) {
    set(slots, el, 'cx', num(a.x))
    set(slots, el, 'cy', num(a.y))
    set(slots, el, 'rx', num(28 * a.scale))
    set(slots, el, 'ry', num(28 * a.scale))
  }
  set(slots, slots.auraCool, 'opacity', num(lit * (1 - a.warm)))
  set(slots, slots.auraWarm, 'opacity', num(lit * a.warm))
  set(slots, slots.flare, 'r', num(30 * a.scale))
  set(slots, slots.flare, 'opacity', num(clamp(a.intensity - 1)))
  set(slots, slots.backdrop, 'stroke-opacity', num(clamp(0.42 + 0.5 * f.rim)))
  set(slots, slots.backdrop, 'stroke', mixColor(RIM, AMBER, clamp(a.warm * 0.6)))

  slots.nodes.forEach((el, i) => {
    const n = f.nodes[i]
    if (!n) return
    set(slots, el, 'cx', num(n.x))
    set(slots, el, 'cy', num(n.y))
    set(slots, el, 'r', num(Math.max(0, n.r)))
    set(slots, el, 'fill', n.color)
    set(slots, el, 'fill-opacity', num(clamp(n.opacity)))
  })

  slots.edges.forEach((el, i) => {
    const e = f.edges[i]
    const A = e ? f.nodes[e.from] : undefined
    const B = e ? f.nodes[e.to] : undefined
    if (!e || !A || !B || e.weight * e.draw <= 0.02) {
      set(slots, el, 'stroke-opacity', '0')
      return
    }
    const d = clamp(e.draw)
    let x1 = A.x
    let y1 = A.y
    let x2 = B.x
    let y2 = B.y
    if (d < 1) {
      if (e.anchorFrom) {
        x2 = A.x + (B.x - A.x) * d
        y2 = A.y + (B.y - A.y) * d
      } else {
        x1 = B.x + (A.x - B.x) * d
        y1 = B.y + (A.y - B.y) * d
      }
    }
    const glow = clamp(e.glow)
    set(slots, el, 'x1', num(x1))
    set(slots, el, 'y1', num(y1))
    set(slots, el, 'x2', num(x2))
    set(slots, el, 'y2', num(y2))
    set(slots, el, 'stroke', mixColor(mixColor(A.color, B.color, 0.5), WHITE, glow * 0.75))
    set(slots, el, 'stroke-width', num(1.05 + e.weight * 1.15 + glow * 0.7))
    set(slots, el, 'stroke-opacity', num(clamp(Math.min(0.92, e.weight * 0.88) + glow * 0.4)))
  })

  slots.sparkLines.forEach((el, i) => {
    const p = f.particles[i]
    if (!p || p.tx === null || p.ty === null || p.width <= 0) {
      set(slots, el, 'stroke-opacity', '0')
      return
    }
    set(slots, el, 'x1', num(p.tx))
    set(slots, el, 'y1', num(p.ty))
    set(slots, el, 'x2', num(p.x))
    set(slots, el, 'y2', num(p.y))
    set(slots, el, 'stroke', p.color)
    set(slots, el, 'stroke-width', num(p.width))
    set(slots, el, 'stroke-opacity', num(clamp(p.opacity * 0.8)))
  })
  slots.sparkDots.forEach((el, i) => {
    const p = f.particles[i]
    if (!p || p.r <= 0) {
      set(slots, el, 'fill-opacity', '0')
      return
    }
    set(slots, el, 'cx', num(p.x))
    set(slots, el, 'cy', num(p.y))
    set(slots, el, 'r', num(p.r))
    set(slots, el, 'fill', p.color)
    set(slots, el, 'fill-opacity', num(clamp(p.opacity)))
  })

  slots.rings.forEach((el, i) => {
    const r = f.rings[i]
    if (!r) {
      set(slots, el, 'stroke-opacity', '0')
      return
    }
    set(slots, el, 'cx', num(r.cx))
    set(slots, el, 'cy', num(r.cy))
    set(slots, el, 'r', num(r.r))
    set(slots, el, 'stroke', r.color)
    set(slots, el, 'stroke-width', num(r.width))
    set(slots, el, 'stroke-opacity', num(clamp(r.opacity)))
  })
}
