// @vitest-environment jsdom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PipSvg } from '../../../src/renderer/components/help/pip/PipSvg'
import { composeFrame, newTimeline } from '../../../src/renderer/components/help/pip/compose'
import { POSES, type PoseKey } from '../../../src/renderer/components/help/pip/poses'
import { FIDGET_ACTS, QUIET_ACTS } from '../../../src/renderer/components/help/pip/repertoire'
import { num } from '../../../src/renderer/components/help/pip/writer'

// Supply the same SVG the preview script embeds without building a bundle.
const svg = renderToStaticMarkup(<PipSvg uid="PIPID" size={66} pose={POSES.idle} animated compact={false} tiny={false} />)
let now = 0
const frames = new Map<number, FrameRequestCallback>()
function step(ms: number) {
  now += ms
  const pending = [...frames.values()]
  frames.clear()
  for (const paint of pending) paint(now)
}

beforeEach(() => {
  vi.resetModules()
  now = 0
  let id = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(Math, 'random').mockReturnValue(0.01)
  vi.stubGlobal('__PIP_SVG__', svg)
  vi.stubGlobal('PulsePip', undefined)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++id, fn); return id })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => { frames.delete(key) })
})

afterEach(() => {
  frames.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(size: number) {
  document.body.innerHTML = `<div id="host" data-pip-web data-size="${size}" data-interactive="true" data-quip-target="#tip"></div><p id="tip"></p>`
  await import('../../../scripts/pip-browser')
  const host = document.getElementById('host')!
  const api = (window as Window & { PulsePip: { setMood(selector: string, key: PoseKey, text?: string): void } }).PulsePip
  return { host, setMood: (key: PoseKey, text?: string) => api.setMood('#host', key, text) }
}

describe('the standalone Pip player', () => {
  it('preserves the entrance and the visible greeting when a demo control changes the pose', async () => {
    const { host, setMood } = await mount(70)
    step(170)
    setMood('idle')
    expect(host.dataset.pipAct).toBe('assemble')
    step(1300)
    host.querySelector('button')!.click()
    step(800)
    expect(host.dataset.pipAct).toBe('heart')
    const heart = host.innerHTML
    setMood('eureka', 'A tip')
    expect(host.dataset.pipAct).toBeUndefined()
    expect(host.innerHTML).toBe(heart)
    expect(document.getElementById('tip')?.textContent).toBe('A tip')
    step(1200)
    expect(host.innerHTML).not.toBe(heart)
    const lamp = host.innerHTML
    setMood('eureka', 'Another tip')
    expect(host.innerHTML).toBe(lamp)
  })

  it('uses compact idle gestures, keeps symbols recognizable and leaves search and guides alone', async () => {
    const { host, setMood } = await mount(40)
    step(1200)
    for (const key of ['welcome', 'eureka'] as const) {
      setMood(key)
      for (let i = 0; i < 8; i++) {
        step(16100)
        expect(key === 'welcome' ? FIDGET_ACTS : QUIET_ACTS).toContain(host.dataset.pipAct)
        step(1600)
      }
    }
    for (const key of ['listening', 'puzzled', 'thinking', 'guiding'] as const) {
      setMood(key)
      step(16100)
      expect(host.dataset.pipAct).toBeUndefined()
    }
    host.querySelector('button')!.click()
    expect(host.dataset.pipAct).toBe('ringPulse')
  })

  it('shows the gallery entrance at the same point on the mood clock as opening Help', async () => {
    document.body.innerHTML = '<main data-pip-sheet><button data-preview-act="assemble"><span></span></button></main>'
    await import('../../../scripts/pip-browser')
    const tl = newTimeline('idle', POSES.idle, 0, false, 0)
    tl.act = { kind: 'assemble', startMs: 0 }
    const expected = composeFrame(tl, 450).frame
    const nodes = [...document.querySelectorAll('[data-pip-node]')]
    expect(nodes.map(el => el.getAttribute('cx'))).toEqual(expected.nodes.map(n => num(n.x)))
  })
})
