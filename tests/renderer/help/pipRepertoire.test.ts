import { describe, expect, it } from 'vitest'
import { ACT_TICKETS, BOOP_ACTS, BOOP_QUIPS, FIDGET_ACTS, PIP_ACTS, QUIET_ACTS, drawsFor, type BoopAct } from '../../../src/renderer/components/help/pip/repertoire'
import { cameoAssignment, SHAPE_NAMES } from '../../../src/renderer/components/help/pip/constellations'
import { POSES, POSE_KEYS } from '../../../src/renderer/components/help/pip/poses'
import { composeFrame, newTimeline } from '../../../src/renderer/components/help/pip/compose'
import { ACT_DURATIONS } from '../../../src/renderer/components/help/pip/repertoire'

function seed(init: number) {
  let n = init
  return () => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0
    return n / 4294967296
  }
}

describe('Pip’s repertoire', () => {
  it('every act is reachable, with rare surprises and no repeats on consecutive draws', () => {
    expect(PIP_ACTS.length).toBeGreaterThanOrEqual(56)
    expect([...PIP_ACTS].sort()).toEqual(['assemble', ...BOOP_ACTS].sort())
    expect(new Set(Object.values(ACT_TICKETS))).toEqual(new Set([1, 2, 4]))
    expect(new Set(Object.values(BOOP_QUIPS)).size).toBe(BOOP_ACTS.length)
    for (const random of [() => 0, () => 0.999999, seed(11), seed(14), seed(72)]) {
      for (const mode of ['hello', 'idle', 'quiet'] as const) {
        const acts = { hello: BOOP_ACTS, idle: FIDGET_ACTS, quiet: QUIET_ACTS }[mode]
        const cycle = acts.flatMap(a => Array<BoopAct>(ACT_TICKETS[a]).fill(a)).sort()
        const env = { random }
        let prev: BoopAct | undefined
        for (let i = 0; i < 10; i++) {
          const seen = cycle.map(() => {
            const next = drawsFor(env)[mode]()
            if (next === prev) throw new Error('Immediate repeat of ' + next + ' on ' + mode)
            prev = next
            return next
          })
          expect(seen.sort()).toEqual(cycle)
        }
      }
    }
  })

  it('keeps the same constellation while reading and varies the order of small gestures', () => {
    const draws = drawsFor({ random: seed(42) })
    const cycle = Array.from({ length: 16 }, draws.quiet)
    expect(cycle.slice(0, 4)).not.toEqual(cycle.slice(4, 8))
    for (const key of ['calm', 'thumbs-up', 'eureka'] as const) {
      const tl = newTimeline(key, POSES[key], 0, false, 0)
      const edges = composeFrame(tl, 4000).frame.edges.map(e => e.key)
      for (const kind of QUIET_ACTS) {
        tl.act = { kind, startMs: 4000 }
        const { frame } = composeFrame(tl, 4000 + ACT_DURATIONS[kind] * 500)
        expect(frame.edges.map(e => e.key)).toEqual(edges)
      }
    }
  })

  it('all greetings can also arise naturally while idle without stealing click tickets', () => {
    const draws = drawsFor({ random: seed(51) })
    const total = Object.values(ACT_TICKETS).reduce<number>((n, k) => n + k, 0)
    const timed = Array.from({ length: total * 5 }, draws.freeTime)
    expect(new Set(timed)).toEqual(new Set(BOOP_ACTS))
    expect(timed.slice(0, 2).every(name => FIDGET_ACTS.some(act => act === name))).toBe(true)
    const clicks = Array.from({ length: total }, draws.hello)
    for (const name of BOOP_ACTS) expect(clicks.filter(act => act === name)).toHaveLength(ACT_TICKETS[name])
  })

  it('any one of the greetings can open the sequence', () => {
    const total = Object.values(ACT_TICKETS).reduce<number>((n, k) => n + k, 0)
    for (const [i, act] of BOOP_ACTS.entries()) expect(drawsFor({ random: () => (i + 0.5) / total }).hello()).toBe(act)
  })

  it('all pictures use exactly the original sixteen stars once and remain readable at compact size', () => {
    for (const pose of POSE_KEYS) {
      for (const name of SHAPE_NAMES) {
        const ids = cameoAssignment(POSES[pose], name)
        expect([...ids].sort((a, b) => a - b), name).toEqual(Array.from({ length: 16 }, (_, i) => i))
        const tl = newTimeline(pose, POSES[pose], -5000, true, 0)
        tl.act = { kind: name, startMs: 0 }
        for (const p of [0.33, 0.5, 0.66]) {
          const { frame } = composeFrame(tl, ACT_DURATIONS[name] * 1000 * p)
          expect(frame.nodes.every(n => n.opacity > 0.9 && n.r >= 1.8 && n.x > 1 && n.x < 95 && n.y > 1 && n.y < 95), name).toBe(true)
          expect(frame.edges.filter(e => e.weight > 0.5 && e.draw > 0.4).length, name).toBeGreaterThan(4)
          expect(frame.edges.every(e => !!frame.nodes[e.from] && !!frame.nodes[e.to]), name).toBe(true)
        }
      }
    }
  })
})
