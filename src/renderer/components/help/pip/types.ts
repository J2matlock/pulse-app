/**
 * Shapes shared by Pip's engine, its acts and the SVG writer. Coordinates are
 * in the 96 × 96 viewBox; Pip's backdrop circle sits at (48, 48), radius 42.
 */

export const CYAN = '#22d3ee'
export const BLUE = '#3b82f6'
export const AMBER = '#f59e0b'
export const ROSE = '#fb7185'
export const GREEN = '#34d399'
export const WHITE = '#f0f9ff'

export const VIEW_CENTER = 48

/** One star as it is drawn */
export interface PipNode {
  x: number
  y: number
  r: number
  color: string
  opacity: number
}

/** [from, to, weight] */
export type PipEdgeDef = readonly [number, number, number]

/** A mood's resting shape */
export interface PipPose {
  nodes: readonly PipNode[]
  edges: readonly PipEdgeDef[]
  /** Stars that act as eyes: they blink, glance and follow the pointer */
  eyes: readonly number[]
  /** Stars that make a mouth (first and last are its corners) */
  mouth: readonly number[]
  /** Outer stars that drift and twinkle more than the rest */
  ambient: readonly number[]
}

/**
 * A line between two stars. `draw` below 1 means the line is still growing
 * from one end (an edge that arrives) or shrinking into the other (one that
 * leaves): `anchorFrom` says which end stays put.
 */
export interface FrameEdge {
  key: string
  from: number
  to: number
  weight: number
  draw: number
  anchorFrom: boolean
  glow: number
}

/**
 * A spark, comet head, glint arm or light pulse. With a tail it is drawn as a
 * line from (tx, ty) to (x, y) plus a dot at (x, y). `local` ones are placed
 * in Pip's own body space and moved with it before drawing.
 */
export interface Particle {
  x: number
  y: number
  r: number
  color: string
  opacity: number
  tx: number | null
  ty: number | null
  width: number
  local: boolean
}

export interface Ring {
  cx: number
  cy: number
  r: number
  color: string
  opacity: number
  width: number
}

/** The whole constellation's transform: about (px, py), then moved by (tx, ty) */
export interface Body {
  tx: number
  ty: number
  rot: number
  sx: number
  sy: number
  px: number
  py: number
}

/** The glow behind Pip: intensity above 1 is a flare; warm shifts it toward amber */
export interface Aura {
  x: number
  y: number
  scale: number
  intensity: number
  warm: number
}

export interface PipFrame {
  nodes: PipNode[]
  edges: FrameEdge[]
  particles: Particle[]
  rings: Ring[]
  body: Body
  aura: Aura
  /** Extra brightness on the backdrop's rim, 0 at rest */
  rim: number
}

/** Where the pointer is over Pip, -1..1 on each axis */
export interface PipPointer {
  x: number
  y: number
  active: boolean
}

/** What a mood loop or an act may read besides the frame and the time */
export interface PipCtx {
  compact: boolean
  pointer: PipPointer
  /** Degrees; 0 points right. Only the guiding pose uses it */
  pointAngle: number
  rest: PipPose
}

/** Pool sizes: the SVG keeps this many slots and the engine never asks for more */
export const POOL = {
  edges: 64,
  particles: { full: 44, compact: 22 },
  rings: { full: 4, compact: 2 },
} as const

/** One motion layered over the current expression. p is normalized time. */
export type ActFn = (f: PipFrame, t: number, p: number, ctx: PipCtx) => void
