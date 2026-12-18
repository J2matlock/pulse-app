/**
 * Where the guide's bubble and the help window go so they never cover what
 * the guide points at. Pure functions of rectangles, so they can be tested.
 */
export interface Box { x: number; y: number; w: number; h: number }
export type Side = 'right' | 'left' | 'below' | 'above'

/** Room between the bubble and its target, for the tail */
export const GAP = 28
/** Kept clear around the window's edge */
export const EDGE = 16

export function overlaps(a: Box, b: Box, margin = 0): boolean {
  return a.x < b.x + b.w + margin && a.x + a.w > b.x - margin && a.y < b.y + b.h + margin && a.y + a.h > b.y - margin
}

export function clampBox(b: Box, vw: number, vh: number): Box {
  const x = Math.max(EDGE, Math.min(b.x, vw - b.w - EDGE))
  const y = Math.max(EDGE, Math.min(b.y, vh - b.h - EDGE))
  return { ...b, x, y }
}

/**
 * The bubble's place: where the person dragged it, unless that would cover
 * a later step's target; else beside the target on the first side with room, the tail
 * on the side facing it. With no target, the middle of the window.
 */
export function placeBubble(
  target: Box | null, size: { w: number; h: number }, vw: number, vh: number, dragged: { x: number; y: number } | null,
  /** Dragged on this very step: it stays where it was put, even over the target */
  draggedHere = false,
): { box: Box; tail: Side | null } {
  size = { w: Math.min(size.w, vw - 2 * EDGE), h: Math.min(size.h, vh - 2 * EDGE) }
  if (target && !draggedHere) {
    // When neither side fits, use the taller space above/below with a
    // scrollable interior. A full-height card would obscure the control.
    const side = Math.max(target.x, vw - target.x - target.w) - EDGE - GAP
    const vertical = Math.max(target.y, vh - target.y - target.h) - EDGE - GAP
    if (side < size.w && vertical >= 96) size.h = Math.min(size.h, vertical)
  }
  if (dragged) {
    const box = clampBox({ ...dragged, ...size }, vw, vh)
    if (draggedHere || !target || !overlaps(box, target, 8)) return { box, tail: null }
  }
  if (!target) return { box: clampBox({ x: (vw - size.w) / 2, y: (vh - size.h) / 2, ...size }, vw, vh), tail: null }
  const midY = target.y + target.h / 2 - size.h / 2
  const midX = target.x + target.w / 2 - size.w / 2
  const tries: Array<[Side, Box]> = [
    ['right', { x: target.x + target.w + GAP, y: midY, ...size }],
    ['left', { x: target.x - GAP - size.w, y: midY, ...size }],
    ['below', { x: midX, y: target.y + target.h + GAP, ...size }],
    ['above', { x: midX, y: target.y - GAP - size.h, ...size }],
  ]
  for (const [side, b] of tries) {
    const fits = b.x >= EDGE && b.y >= EDGE && b.x + b.w <= vw - EDGE && b.y + b.h <= vh - EDGE
    const clamped = clampBox(b, vw, vh)
    if (fits || !overlaps(clamped, target, 4)) return { box: clamped, tail: opposite(side) }
  }
  // A target as big as the window: the corner farthest from its middle
  return { box: farCorner(target, size, vw, vh), tail: null }
}

/** The bubble sits to the right of the target, so its tail is on its left, and so on */
function opposite(side: Side): Side {
  return side === 'right' ? 'left' : side === 'left' ? 'right' : side === 'below' ? 'above' : 'below'
}

/** A box of this size in the window corner farthest from the target */
export function farCorner(target: Box | null, size: { w: number; h: number }, vw: number, vh: number): Box {
  const cx = target ? target.x + target.w / 2 : vw / 2
  const cy = target ? target.y + target.h / 2 : vh / 2
  const x = cx < vw / 2 ? vw - size.w - EDGE : EDGE
  const y = cy < vh / 2 ? vh - size.h - EDGE : EDGE
  return { x, y, ...size }
}

/** Where the pointer's tip rests on a target: cleanly inside it near its left/center */
export function pointerSpot(target: Box): { x: number; y: number } {
  return { x: target.x + Math.min(target.w * 0.5, 28), y: target.y + Math.min(target.h * 0.55, 24) }
}
