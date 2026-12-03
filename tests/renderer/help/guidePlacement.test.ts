/** The guide's bubble never covers what it points at, and stays where it was put (6e). */
import { describe, it, expect } from 'vitest'
import { overlaps, placeBubble, farCorner } from '../../../src/renderer/components/help/guidePlacement'

const VW = 1280
const VH = 800
const SIZE = { w: 380, h: 300 }
const target = { x: 600, y: 100, w: 120, h: 40 }

describe('where the bubble goes', () => {
  it('beside the target, clear of it, with the tail facing it', () => {
    const { box, tail } = placeBubble(target, SIZE, VW, VH, null)
    expect(overlaps(box, target)).toBe(false)
    expect(tail).toBe('left')
  })

  it('near the right edge it goes to the target\'s left instead of covering it', () => {
    const edge = { x: 1150, y: 100, w: 100, h: 40 }
    const { box, tail } = placeBubble(edge, SIZE, VW, VH, null)
    expect(overlaps(box, edge)).toBe(false)
    expect(tail).toBe('right')
  })

  it('where it was dragged, for the rest of the guide', () => {
    const dragged = { x: 40, y: 400 }
    expect(placeBubble(target, SIZE, VW, VH, dragged).box).toMatchObject(dragged)
  })

  it('dragged over the target on this step, it stays; on a later step it moves aside', () => {
    const over = { x: 500, y: 60 }
    expect(placeBubble(target, SIZE, VW, VH, over, true).box).toMatchObject(over)
    expect(overlaps(placeBubble(target, SIZE, VW, VH, over, false).box, target)).toBe(false)
  })

  it('with nothing to point at, the middle of the window; never off screen', () => {
    expect(placeBubble(null, SIZE, VW, VH, null).box).toMatchObject({ x: (VW - SIZE.w) / 2, y: (VH - SIZE.h) / 2 })
    const b = placeBubble(null, SIZE, VW, VH, { x: 5000, y: -300 }).box
    expect(b.x + b.w).toBeLessThanOrEqual(VW)
    expect(b.y).toBeGreaterThanOrEqual(0)
  })

  it('the far corner is away from the target', () => {
    const c = farCorner({ x: 10, y: 10, w: 50, h: 50 }, SIZE, VW, VH)
    expect(c.x).toBeGreaterThan(VW / 2)
    expect(c.y).toBeGreaterThan(VH / 2)
  })
})
