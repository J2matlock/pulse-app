/**
 * Pip's engine without a DOM: springs settle, every act ends exactly on the
 * resting pose, nothing goes NaN, effects stay inside their pools, nothing
 * flashes more than three times a second, and guiding still turns about the
 * middle.
 */
import { describe, it, expect } from 'vitest'
import {
  ACT_DURATIONS,
  BOOP_ACTS,
  BOOP_QUIPS,
  FIDGET_ACTS,
  PIP_ACTS,
  applyAct,
  cameoAssignment,
  type PipAct,
} from '../../../src/renderer/components/help/pip/acts'
import { blinkAmount, composeFrame, enterMood, newTimeline, type PipTimeline } from '../../../src/renderer/components/help/pip/compose'
import { bodyToWorld, morphDurationMs, restEdges, restFrame, sampleMorph, springEase } from '../../../src/renderer/components/help/pip/engine'
import { POSES, POSE_KEYS, resolveTargetPose, type PoseKey } from '../../../src/renderer/components/help/pip/poses'
import { POOL, type PipCtx, type PipFrame } from '../../../src/renderer/components/help/pip/types'

const FPS = 60

function ctxFor(key: PoseKey, compact = false, pointAngle = 0): PipCtx {
  return { compact, pointer: { x: 0, y: 0, active: false }, pointAngle, rest: POSES[key] }
}

function finiteFrame(f: PipFrame): boolean {
  const nums: number[] = []
  for (const n of f.nodes) nums.push(n.x, n.y, n.r, n.opacity)
  for (const e of f.edges) nums.push(e.weight, e.draw, e.glow)
  for (const p of f.particles) nums.push(p.x, p.y, p.r, p.opacity, p.width, p.tx ?? 0, p.ty ?? 0)
  for (const r of f.rings) nums.push(r.cx, r.cy, r.r, r.opacity, r.width)
  const b = f.body
  nums.push(b.tx, b.ty, b.rot, b.sx, b.sy, b.px, b.py, f.aura.x, f.aura.y, f.aura.scale, f.aura.intensity, f.aura.warm, f.rim)
  return nums.every(Number.isFinite)
}

/** Rises of the glow above `threshold` in the worst one-second window */
function worstFlashesPerSecond(samples: readonly number[], threshold: number): number {
  const rises: number[] = []
  for (let i = 1; i < samples.length; i += 1) {
    if ((samples[i - 1] ?? 0) <= threshold && (samples[i] ?? 0) > threshold) rises.push(i / FPS)
  }
  let worst = 0
  for (const start of rises) worst = Math.max(worst, rises.filter(t => t >= start && t < start + 1).length)
  return worst
}

function brightness(f: PipFrame): number {
  return f.aura.intensity + f.rim
}

describe('springs and moves between poses', () => {
  it('overshoots, then lands exactly on 1 at the end of its time', () => {
    expect(springEase(0)).toBe(0)
    expect(springEase(1)).toBe(1)
    expect(springEase(1.5)).toBe(1)
    let peak = 0
    for (let p = 0; p <= 1; p += 0.01) peak = Math.max(peak, springEase(p, 0.5))
    expect(peak).toBeGreaterThan(1.08)
    for (let p = 0.92; p < 1; p += 0.01) expect(Math.abs(springEase(p) - 1)).toBeLessThan(0.02)
  })

  it('every move between two poses ends exactly on the new pose, with no NaN on the way', () => {
    for (const a of POSE_KEYS) {
      for (const b of POSE_KEYS) {
        if (a === b) continue
        const from = { nodes: POSES[a].nodes, edges: restEdges(POSES[a]) }
        const dur = morphDurationMs(from, POSES[b])
        expect(dur).toBeLessThan(1000)
        for (let ms = 0; ms < dur; ms += 37) {
          const s = sampleMorph(from, POSES[b], ms)
          expect(s.done).toBe(false)
          expect(s.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y) && n.r >= 0)).toBe(true)
        }
        const end = sampleMorph(from, POSES[b], dur)
        expect(end.done).toBe(true)
        expect(end.nodes).toEqual(POSES[b].nodes)
        expect(end.edges).toEqual(restEdges(POSES[b]))
      }
    }
  })

  it('lines that arrive draw from one star, lines that go shrink away', () => {
    const from = { nodes: POSES.idle.nodes, edges: restEdges(POSES.idle) }
    const mid = sampleMorph(from, POSES.thinking, 200)
    const arriving = mid.edges.filter(e => e.anchorFrom && e.draw < 1 && e.draw > 0)
    const leaving = mid.edges.filter(e => !e.anchorFrom && e.draw < 1)
    expect(arriving.length).toBeGreaterThan(0)
    expect(leaving.length).toBeGreaterThan(0)
  })
})

describe('acts', () => {
  it('every act changes nothing from its duration on, for every pose and size', () => {
    for (const key of POSE_KEYS) {
      for (const compact of [false, true]) {
        const rest = restFrame(POSES[key])
        for (const act of PIP_ACTS) {
          const out = applyAct(act, rest, ACT_DURATIONS[act], ctxFor(key, compact))
          expect(out).toEqual(rest)
        }
      }
    }
  })

  it('every act has all but faded out in its last frame (no snap back to rest)', () => {
    for (const key of POSE_KEYS) {
      const rest = restFrame(POSES[key])
      for (const act of PIP_ACTS) {
        const out = applyAct(act, rest, ACT_DURATIONS[act] - 1 / FPS, ctxFor(key))
        out.nodes.forEach((n, i) => {
          const r = rest.nodes[i]!
          expect(Math.hypot(n.x - r.x, n.y - r.y), `${act} on ${key}, star ${i}`).toBeLessThan(1.6)
        })
        const rot = ((out.body.rot % 360) + 540) % 360 - 180
        expect(Math.abs(rot), `${act} rotation`).toBeLessThan(5)
        expect(Math.abs(out.body.tx) + Math.abs(out.body.ty), `${act} offset`).toBeLessThan(1.6)
      }
    }
  })

  it('no act produces NaN at any frame, and its effects fit the pool on their own', () => {
    for (const key of POSE_KEYS) {
      for (const compact of [false, true]) {
        const rest = restFrame(POSES[key])
        for (const act of PIP_ACTS) {
          const frames = Math.ceil(ACT_DURATIONS[act] * FPS)
          for (let i = 0; i <= frames; i += 1) {
            const out = applyAct(act, rest, i / FPS, ctxFor(key, compact))
            expect(finiteFrame(out), `${act} on ${key} at frame ${i}`).toBe(true)
            expect(out.particles.length).toBeLessThanOrEqual(compact ? POOL.particles.compact : POOL.particles.full)
            expect(out.rings.length).toBeLessThanOrEqual(compact ? POOL.rings.compact : POOL.rings.full)
            expect(out.edges.length).toBeLessThanOrEqual(POOL.edges)
          }
        }
      }
    }
  })

  it('big acts stay at or under 1.6 s; every click act has a quip and the fidgets are small acts', () => {
    for (const act of PIP_ACTS) expect(ACT_DURATIONS[act]).toBeLessThanOrEqual(1.6)
    for (const act of [...BOOP_ACTS, 'dizzy' as const]) expect(BOOP_QUIPS[act].length).toBeGreaterThan(5)
    expect(new Set(BOOP_ACTS.map(a => BOOP_QUIPS[a])).size).toBe(BOOP_ACTS.length)
    for (const act of FIDGET_ACTS) expect(ACT_DURATIONS[act]).toBeLessThanOrEqual(1.3)
  })

  it('a shape cameo gives every star its own point of the shape', () => {
    for (const key of POSE_KEYS) {
      for (const shape of ['heart', 'star', 'tick'] as const) {
        const asg = cameoAssignment(POSES[key], shape)
        expect(new Set(asg).size).toBe(16)
      }
    }
  })
})

describe('composed frames', () => {
  function timeline(key: PoseKey, compact = false, angle = 0): PipTimeline {
    return newTimeline(key, resolveTargetPose(key, angle), 0, compact, angle)
  }

  it('preserves the whole painted frame when a question interrupts any greeting, including a second quick edit', () => {
    function displacement(a: PipFrame, b: PipFrame): number {
      return Math.max(...a.nodes.map((n, i) => {
        const [x, y] = bodyToWorld(a.body, n.x, n.y)
        const m = b.nodes[i]!
        const [u, v] = bodyToWorld(b.body, m.x, m.y)
        return Math.hypot(u - x, v - y)
      }))
    }
    for (const compact of [false, true]) {
      for (const kind of BOOP_ACTS) {
        const tl = timeline('idle', compact)
        tl.pointer = { active: true, x: 0.8, y: -0.5 }
        tl.act = { kind, startMs: 4000 - 500 * ACT_DURATIONS[kind] }
        let at = 4000
        for (const key of ['listening', 'puzzled'] as const) {
          const before = composeFrame(tl, at)
          enterMood(tl, key, POSES[key], at, before)
          expect(tl.act).toBeNull()
          expect(composeFrame(tl, at).frame).toEqual(before.frame)
          const next = composeFrame(tl, at + 1000 / FPS).frame
          expect(displacement(before.frame, next), kind).toBeLessThan(4)
          at += 75
        }
        const settled = timeline('puzzled', compact)
        settled.pointer = tl.pointer
        settled.moodStartMs = at - 75
        expect(composeFrame(tl, at + 1200).frame).toEqual(composeFrame(settled, at + 1200).frame)
      }
    }
  })

  it('keeps each arriving star on its original flight when typing starts during assembly', () => {
    const tl = timeline('welcome')
    tl.act = { kind: 'assemble', startMs: 0 }
    const arriving = composeFrame(tl, 175)
    enterMood(tl, 'listening', POSES.listening, 175, arriving)
    expect(composeFrame(tl, 175).frame.nodes).toEqual(arriving.frame.nodes)
    expect(tl.act).toEqual({ kind: 'assemble', startMs: 0 })
  })

  it('juggles three separate balls and carries each catch on a hand before tossing again', () => {
    for (const compact of [false, true]) {
      const tl = timeline('idle', compact)
      tl.act = { kind: 'juggle', startMs: 4000 }
      let catches = 0
      for (let tick = 2; tick < FPS * ACT_DURATIONS.juggle - 2; tick++) {
        const { frame } = composeFrame(tl, 4000 + tick * 1000 / FPS)
        const balls = frame.particles.filter(p => p.r === 3.6)
        const hands = frame.particles.filter(p => p.width === 3.1)
        expect(balls).toHaveLength(3)
        expect(hands).toHaveLength(2)
        for (const [i, ball] of balls.entries()) {
          const other = balls[(i + 1) % 3]!
          expect(Math.hypot(ball.x - other.x, ball.y - other.y)).toBeGreaterThan(ball.r + other.r + 2)
          if (ball.y < 54) continue
          const hand = hands.find(h => Math.abs((h.x + h.tx!) / 2 - ball.x) < 0.01)
          expect(hand?.y).toBeCloseTo(ball.y + 5)
          catches++
        }
      }
      expect(catches).toBeGreaterThan(FPS / 2)
    }
  })

  it('keeps the pendulum and both fireflies inside the round SVG clip through their outward swings', () => {
    for (const kind of ['pendulum', 'fireflies'] as const) {
      const tl = timeline('idle', true)
      tl.act = { kind, startMs: 4000 }
      for (let tick = 4; tick < FPS * ACT_DURATIONS[kind] - 4; tick++) {
        const { frame } = composeFrame(tl, 4000 + tick * 1000 / FPS)
        const bodies = frame.particles.filter(p => p.r === (kind === 'pendulum' ? 5.4 : 2.8))
        expect(bodies).toHaveLength(kind === 'pendulum' ? 1 : 2)
        for (const p of bodies) expect(Math.hypot(p.x - 48, p.y - 48) + p.r).toBeLessThan(46.5)
      }
    }
  })

  it('no mood loop produces NaN or leaves its pools, over several seconds', () => {
    for (const key of POSE_KEYS) {
      for (const compact of [false, true]) {
        const tl = timeline(key, compact)
        for (let ms = 0; ms < 8000; ms += 1000 / 30) {
          const { frame } = composeFrame(tl, ms)
          expect(finiteFrame(frame), `${key} at ${ms}`).toBe(true)
          expect(frame.particles.length).toBeLessThanOrEqual(compact ? POOL.particles.compact : POOL.particles.full)
          expect(frame.particles.every(p => !p.local)).toBe(true)
        }
      }
    }
  })

  it('nothing flashes more than three times in any second: every mood, and every act over every mood', () => {
    const threshold = 1.3
    for (const key of POSE_KEYS) {
      const tl = timeline(key)
      const moodSamples: number[] = []
      for (let i = 0; i < 8 * FPS; i += 1) moodSamples.push(brightness(composeFrame(tl, (i * 1000) / FPS).frame))
      expect(worstFlashesPerSecond(moodSamples, threshold), key).toBeLessThanOrEqual(3)
      for (const act of PIP_ACTS) {
        const withAct = timeline(key)
        withAct.moodStartMs = -5000
        withAct.act = { kind: act, startMs: 0 }
        const samples: number[] = []
        for (let i = 0; i < 2 * FPS; i += 1) samples.push(brightness(composeFrame(withAct, (i * 1000) / FPS).frame))
        expect(worstFlashesPerSecond(samples, threshold), `${act} over ${key}`).toBeLessThanOrEqual(3)
      }
    }
    // Blinks are tiny, but keep them sparse too
    const blinks: number[] = []
    for (let i = 0; i < 20 * FPS; i += 1) blinks.push(blinkAmount(i / FPS))
    expect(worstFlashesPerSecond(blinks, 0.5)).toBeLessThanOrEqual(2)
  })

  it('clicking quickly through acts hands over without NaN and ends on the latest act', () => {
    const tl = timeline('idle')
    const acts: PipAct[] = ['supernova', 'whirl', 'heart', 'dizzy']
    acts.forEach((kind, i) => {
      const now = i * 90
      const cur = tl.act
      tl.prevAct = cur ? { ...cur, switchMs: now } : null
      tl.act = { kind, startMs: now }
      for (let ms = now; ms < now + 90; ms += 15) expect(finiteFrame(composeFrame(tl, ms).frame)).toBe(true)
    })
    const end = composeFrame(tl, 270 + ACT_DURATIONS.dizzy * 1000)
    expect(end.actDone).toBe(true)
  })

  it('guiding still turns about (48, 48), and its thrust follows the pointing direction', () => {
    const right = resolveTargetPose('guiding', 0).nodes[0]!
    const down = resolveTargetPose('guiding', 90).nodes[0]!
    const left = resolveTargetPose('guiding', 180).nodes[0]!
    expect([right.x, right.y]).toEqual([76, 48])
    expect([down.x, down.y]).toEqual([48, 76])
    expect([left.x, left.y]).toEqual([20, 48])
    for (const angle of [0, 45, 135, -90, 200]) {
      const tl = timeline('guiding', false, angle)
      tl.moodStartMs = -3000
      const rad = (angle * Math.PI) / 180
      const dir = [Math.cos(rad), Math.sin(rad)] as const
      let moved = 0
      for (let ms = 0; ms < 1100; ms += 50) {
        const { body } = composeFrame(tl, ms).frame
        const cross = body.tx * dir[1] - body.ty * dir[0]
        expect(Math.abs(cross), `angle ${angle} at ${ms}`).toBeLessThan(0.01)
        moved = Math.max(moved, body.tx * dir[0] + body.ty * dir[1])
      }
      expect(moved).toBeGreaterThan(2.5)
    }
  })

  it('eyes follow the pointer when it is over Pip', () => {
    const tl = timeline('idle')
    tl.moodStartMs = -1000
    const still = composeFrame(tl, 1200).frame
    tl.pointer = { x: 1, y: 0, active: true }
    const looking = composeFrame(tl, 1200).frame
    for (const i of POSES.idle.eyes) {
      const a = still.nodes[i]!
      const b = looking.nodes[i]!
      expect(b.x - a.x).toBeGreaterThan(1.5)
    }
  })

  it('every mood still has its own resting shape', () => {
    const sigs = new Set(POSE_KEYS.map(k => POSES[k].nodes.map(n => `${n.x},${n.y}`).join('|')))
    expect(sigs.size).toBe(POSE_KEYS.length)
  })
})
