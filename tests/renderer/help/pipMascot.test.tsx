// @vitest-environment jsdom
/**
 * Pip constellation mascot tests: mood geometries, guiding pointAngle rotation,
 * click acts and quips (and getting dizzy), the assemble on first showing,
 * fidgets on an injected clock, the loop stopping while the window is hidden,
 * nothing at all under reduced motion / tiny / hidden, and hide/show.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, renderHook, screen, fireEvent, act, cleanup } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)

import { PipMascot, DIZZY_CLICKS, type PipMood } from '../../../src/renderer/components/help/PipMascot'
import { ACT_DURATIONS, BOOP_ACTS, BOOP_QUIPS, FIDGET_ACTS } from '../../../src/renderer/components/help/pip/acts'
import { PipEnvContext, type PipEnv } from '../../../src/renderer/components/help/pip/env'
import { FIDGET_MAX_MS, FIDGET_MIN_MS } from '../../../src/renderer/components/help/pip/usePipEngine'
import { useRepeatClickGuard } from '../../../src/renderer/hooks/useRepeatClickGuard'

const ALL_DISTINCT_MOODS: readonly PipMood[] = [
  'idle',
  'welcome',
  'listening',
  'thinking',
  'puzzled',
  'guiding',
  'thumbs-up',
  'celebrate',
  'eureka',
  'calm',
]

function mockMatchMedia(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function getNodeSignature(container: HTMLElement): string {
  const nodes = Array.from(container.querySelectorAll('svg circle[data-pip-node]'))
  return nodes
    .map(el => `${el.getAttribute('cx')},${el.getAttribute('cy')}`)
    .join('|')
}

function getAllCircleSignature(container: HTMLElement): string {
  const circles = Array.from(container.querySelectorAll('svg circle'))
  return circles
    .map(el => `${el.getAttribute('cx')},${el.getAttribute('cy')}`)
    .join('|')
}

/** The one line Pip is saying (the others are kept invisible to hold the card's height) */
function shownSpeech(): string | null {
  const shown = document.querySelectorAll('[data-testid="pip-mascot"] [data-pip-speech="shown"]')
  expect(shown.length).toBe(1)
  return shown[0]!.textContent
}

/** Timers Pip has waiting (React's own zero-delay work is let run first) */
function pendingTimers(): number {
  act(() => {
    vi.advanceTimersByTime(0)
  })
  return vi.getTimerCount()
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

interface ManualEnv extends PipEnv {
  advance: (ms: number) => void
  frames: Map<number, () => void>
  requested: () => number
}

/** A clock, randomness and frame queue the test drives by hand */
function manualEnv(random = 0): ManualEnv {
  let now = 0
  let nextId = 1
  let requested = 0
  const frames = new Map<number, () => void>()
  return {
    now: () => now,
    random: () => random,
    requestFrame: cb => {
      requested += 1
      const id = nextId
      nextId += 1
      frames.set(id, cb)
      return id
    },
    cancelFrame: id => {
      frames.delete(id)
    },
    advance: (ms: number) => {
      now += ms
      act(() => {
        vi.advanceTimersByTime(ms)
        const pending = [...frames.values()]
        frames.clear()
        for (const cb of pending) cb()
      })
    },
    frames,
    requested: () => requested,
  }
}

function renderWithEnv(env: PipEnv, ui: React.ReactElement): ReturnType<typeof render> {
  return render(<PipEnvContext.Provider value={env}>{ui}</PipEnvContext.Provider>)
}

beforeEach(() => {
  vi.useFakeTimers()
  try {
    localStorage.clear()
  } catch {
    // ignore storage errors
  }
  document.documentElement.classList.remove('reduce-motion')
  mockMatchMedia(false)
})

afterEach(() => {
  // Disconnect Pip's motion observer before restoring the document and clock.
  cleanup()
  setVisibility('visible')
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.documentElement.classList.remove('reduce-motion')
})

describe('PipMascot constellation', () => {
  it('renders every mood with data-pip-mood and distinct SVG <circle> coordinate signatures', () => {
    document.documentElement.classList.add('reduce-motion')
    const nodeSignatures = new Map<string, PipMood>()
    const allCircleSignatures = new Map<string, PipMood>()

    const { container, rerender } = render(<PipMascot mood="idle" />)

    for (const mood of ALL_DISTINCT_MOODS) {
      rerender(<PipMascot mood={mood} />)
      const mascot = screen.getByTestId('pip-mascot')
      expect(mascot.getAttribute('data-pip-mood')).toBe(mood)

      const svg = container.querySelector('svg')
      expect(svg).not.toBeNull()
      expect(svg?.getAttribute('viewBox')).toBe('0 0 96 96')

      const nodes = container.querySelectorAll('svg circle[data-pip-node]')
      expect(nodes.length).toBe(16)
      expect(container.querySelectorAll('svg line').length).toBeGreaterThan(0)

      const nodeSig = getNodeSignature(container)
      expect(nodeSignatures.has(nodeSig)).toBe(false)
      nodeSignatures.set(nodeSig, mood)

      const circleSig = getAllCircleSignature(container)
      expect(allCircleSignatures.has(circleSig)).toBe(false)
      allCircleSignatures.set(circleSig, mood)
    }

    // thumbsUp normalizes to thumbs-up and shares thumbs-up geometry
    rerender(<PipMascot mood="thumbsUp" />)
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('thumbs-up')
    expect(getNodeSignature(container)).toBe(
      Array.from(nodeSignatures.entries()).find(([, m]) => m === 'thumbs-up')?.[0],
    )

    // helpful preserves data-pip-mood="helpful" while mapping to the welcoming pose
    rerender(<PipMascot mood="helpful" />)
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('helpful')
    expect(getNodeSignature(container)).toBe(
      Array.from(nodeSignatures.entries()).find(([, m]) => m === 'welcome')?.[0],
    )
  })

  it('rotates guiding arrow nodes cleanly around (48, 48) when pointAngle changes', () => {
    document.documentElement.classList.add('reduce-motion')
    const { container, rerender } = render(<PipMascot mood="guiding" pointAngle={0} />)

    const tipRight = container.querySelector('circle[data-pip-node="0"]')
    expect(tipRight?.getAttribute('cx')).toBe('76')
    expect(tipRight?.getAttribute('cy')).toBe('48')
    const sig0 = getNodeSignature(container)

    rerender(<PipMascot mood="guiding" pointAngle={90} />)
    const tipDown = container.querySelector('circle[data-pip-node="0"]')
    expect(tipDown?.getAttribute('cx')).toBe('48')
    expect(tipDown?.getAttribute('cy')).toBe('76')
    const sig90 = getNodeSignature(container)
    expect(sig90).not.toBe(sig0)

    rerender(<PipMascot mood="guiding" pointAngle={-90} />)
    const tipUp = container.querySelector('circle[data-pip-node="0"]')
    expect(tipUp?.getAttribute('cx')).toBe('48')
    expect(tipUp?.getAttribute('cy')).toBe('20')

    rerender(<PipMascot mood="guiding" pointAngle={180} />)
    const tipLeft = container.querySelector('circle[data-pip-node="0"]')
    expect(tipLeft?.getAttribute('cx')).toBe('20')
    expect(tipLeft?.getAttribute('cy')).toBe('48')
  })

  it('turns the entire arrow as a moving target changes its bearing every frame', () => {
    const env = manualEnv()
    const arrow = (angle: number) => (
      <PipEnvContext.Provider value={env}>
        <PipMascot compact mood="guiding" pointAngle={angle} />
      </PipEnvContext.Provider>
    )
    const { container, rerender } = render(arrow(0))
    env.advance(1500)
    for (let i = 1; i <= 30; i++) {
      rerender(arrow(i * 3))
      env.advance(16)
    }
    const tip = container.querySelector('[data-pip-node="0"]')!
    const base = container.querySelector('[data-pip-node="5"]')!
    expect(Number(tip.getAttribute('cy'))).toBeGreaterThan(74)
    expect(Number(base.getAttribute('cy'))).toBeLessThan(22)
    expect(Math.abs(Number(tip.getAttribute('cx')) - 48)).toBeLessThan(2)
    expect(Math.abs(Number(base.getAttribute('cx')) - 48)).toBeLessThan(2)
  })

  it('does not schedule requestAnimationFrame or any timer when .reduce-motion is set or prefers-reduced-motion matches', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')

    // Case 1: .reduce-motion class on <html>
    document.documentElement.classList.add('reduce-motion')
    const { rerender, unmount } = render(<PipMascot mood="idle" />)
    rerender(<PipMascot mood="eureka" />)
    expect(pendingTimers()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' }))
    expect(rafSpy).not.toHaveBeenCalled()
    // The click still answers in words, but nothing plays
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('eureka')
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-act')).toBeNull()
    expect(Object.values(BOOP_QUIPS)).toContain(shownSpeech())
    unmount()

    // Case 2: prefers-reduced-motion: reduce media query
    rafSpy.mockClear()
    document.documentElement.classList.remove('reduce-motion')
    mockMatchMedia(true)
    const second = render(<PipMascot mood="guiding" pointAngle={45} />)
    second.rerender(<PipMascot mood="calm" />)
    expect(rafSpy).not.toHaveBeenCalled()
    expect(pendingTimers()).toBe(0)
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('calm')
    second.unmount()

    // Case 3: tiny variant never schedules rAF even when motion is allowed
    rafSpy.mockClear()
    mockMatchMedia(false)
    const tinyView = render(<PipMascot mood="listening" tiny />)
    expect(screen.getByTestId('pip-mascot-tiny')).toBeTruthy()
    expect(rafSpy).not.toHaveBeenCalled()
    expect(pendingTimers()).toBe(0)
    tinyView.unmount()
  })

  it('animates via requestAnimationFrame when motion is enabled', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')
    mockMatchMedia(false)

    const { container, rerender, unmount } = render(<PipMascot mood="idle" />)
    expect(rafSpy).toHaveBeenCalled()

    rerender(<PipMascot mood="eureka" />)
    act(() => {
      vi.advanceTimersByTime(450)
    })

    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('eureka')
    expect(container.querySelectorAll('circle[data-pip-node]').length).toBe(16)
    unmount()
  })

  it('toggles Hide/Show companion and persists state to localStorage', () => {
    document.documentElement.classList.add('reduce-motion')
    render(<PipMascot mood="welcome" />)

    expect(screen.getByTestId('pip-mascot')).toBeTruthy()

    const hideBtn = screen.getByRole('button', { name: /Hide companion/i })
    fireEvent.click(hideBtn)

    expect(localStorage.getItem('pulse_hide_pip')).toBe('1')
    expect(screen.queryByTestId('pip-mascot')).toBeNull()

    const showBtn = screen.getByRole('button', { name: /Show companion/i })
    fireEvent.click(showBtn)

    expect(localStorage.getItem('pulse_hide_pip')).toBe('0')
    expect(screen.getByTestId('pip-mascot')).toBeTruthy()
  })

  it('compact Pip is decoration: no Tab stop, hidden from screen readers, a click still says hello', () => {
    const env = manualEnv()
    const { container } = renderWithEnv(env, <PipMascot mood="guiding" compact />)
    env.advance(1000)

    const compactBtn = screen.getByTestId('pip-mascot-compact')
    expect(compactBtn.getAttribute('data-pip-mood')).toBe('guiding')
    expect(compactBtn.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('button, a[href], input, [tabindex]:not([tabindex="-1"])')).toBeNull()

    fireEvent.click(compactBtn)
    expect(compactBtn.getAttribute('data-pip-mood')).toBe('guiding')
    expect(compactBtn.getAttribute('data-pip-act')).toBe('ringPulse')
    env.advance(1700)
    env.advance(FIDGET_MAX_MS + 1)
    expect(compactBtn.getAttribute('data-pip-act')).toBeNull()
  })
})

describe('PipMascot in motion', () => {
  it('assembles once when it first shows, moving the stars through the frame loop', () => {
    const env = manualEnv()
    const { container, rerender } = renderWithEnv(env, <PipMascot mood="idle" />)
    const mascot = screen.getByTestId('pip-mascot')
    expect(mascot.getAttribute('data-pip-act')).toBe('assemble')
    expect(env.frames.size).toBe(1)

    env.advance(200)
    const eye = container.querySelector('circle[data-pip-node="0"]')!
    // Mid-assemble the stars are not on their resting spots yet
    expect(`${eye.getAttribute('cx')},${eye.getAttribute('cy')},${eye.getAttribute('r')}`).not.toBe('37,42,3.4')

    env.advance(ACT_DURATIONS.assemble * 1000)
    expect(mascot.getAttribute('data-pip-act')).toBeNull()

    // A mood change morphs, it does not assemble again
    rerender(
      <PipEnvContext.Provider value={env}>
        <PipMascot mood="eureka" />
      </PipEnvContext.Provider>,
    )
    expect(mascot.getAttribute('data-pip-act')).toBeNull()
  })

  it('a click plays the next act with its quip, the mood stays, and the quip clears 3.4 s after the latest click', () => {
    const env = manualEnv()
    renderWithEnv(env, <PipMascot mood="puzzled" speech="Custom idle prompt" />)
    env.advance(1000)
    const mascot = screen.getByTestId('pip-mascot')
    const boop = screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' })

    const seen = new Set<string>()
    for (const expected of BOOP_ACTS) {
      fireEvent.click(boop)
      expect(mascot.getAttribute('data-pip-act')).toBe(expected)
      expect(mascot.getAttribute('data-pip-mood')).toBe('puzzled')
      expect(shownSpeech()).toBe(BOOP_QUIPS[expected])
      seen.add(BOOP_QUIPS[expected])
      // Slow enough clicks never make Pip dizzy
      env.advance(700)
    }
    expect(seen.size).toBe(BOOP_ACTS.length)

    fireEvent.click(boop)
    // All the first tickets were drawn. Heart has more tickets. Supernova
    // is rare, so it won't be offered until the whole bag has been through.
    expect(mascot.getAttribute('data-pip-act')).toBe('heart')
    env.advance(3300)
    expect(shownSpeech()).toBe(BOOP_QUIPS.heart)
    env.advance(150)
    expect(screen.getByText('Custom idle prompt')).toBeTruthy()
    expect(mascot.getAttribute('data-pip-act')).toBeNull()
  })

  it('a click never changes the layout: every text stays in one cell, only the showing one is read out', () => {
    const env = manualEnv()
    const speech = 'A long speech about asking in your own words, which wraps in a narrow window.'
    const narrow = (mood: PipMood): React.ReactElement => (
      <PipEnvContext.Provider value={env}>
        <div style={{ width: 340 }}>
          <PipMascot mood={mood} speech={speech} />
        </div>
      </PipEnvContext.Provider>
    )
    const { rerender } = render(narrow('idle'))
    env.advance(1000)
    const mascot = screen.getByTestId('pip-mascot')
    const boop = screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' })
    const svg = boop.querySelector('svg')!
    const layout = (): string => {
      const cells = Array.from(mascot.querySelectorAll('[data-pip-speech]'))
      const parents = new Set(cells.map(c => c.parentElement))
      expect(parents.size).toBe(1)
      for (const c of cells) {
        const shown = c.getAttribute('data-pip-speech') === 'shown'
        expect(c.classList.contains('invisible')).toBe(!shown)
        expect(c.getAttribute('aria-hidden')).toBe(shown ? null : 'true')
        expect(c.classList.contains('col-start-1') && c.classList.contains('row-start-1')).toBe(true)
      }
      return JSON.stringify({
        texts: cells.map(c => c.textContent),
        card: mascot.className,
        button: boop.className,
        svg: [svg.getAttribute('width'), svg.getAttribute('height')],
      })
    }
    const before = layout()
    expect(JSON.parse(before).texts).toHaveLength(1 + Object.keys(BOOP_QUIPS).length)
    for (let i = 0; i < BOOP_ACTS.length; i += 1) {
      fireEvent.click(boop)
      env.advance(300)
      expect(layout()).toBe(before)
      env.advance(500)
      expect(layout()).toBe(before)
    }
    env.advance(3000)
    for (let i = 0; i < DIZZY_CLICKS; i += 1) {
      fireEvent.click(boop)
      env.advance(100)
      expect(layout()).toBe(before)
    }
    expect(shownSpeech()).toBe(BOOP_QUIPS.dizzy)
    env.advance(4000)
    expect(layout()).toBe(before)
    expect(shownSpeech()).toBe(speech)
    // A mood change is not a layout change either
    rerender(narrow('celebrate'))
    env.advance(500)
    expect(layout()).toBe(before)
  })

  it(`${DIZZY_CLICKS} quick pointer clicks make Pip dizzy even with the app's repeat guard`, () => {
    const env = manualEnv()
    renderHook(useRepeatClickGuard)
    renderWithEnv(env, <PipMascot mood="idle" />)
    env.advance(1000)
    const mascot = screen.getByTestId('pip-mascot')
    const boop = screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' })
    for (let i = 0; i < DIZZY_CLICKS - 1; i += 1) {
      fireEvent.click(boop, { detail: i + 1 })
      expect(mascot.getAttribute('data-pip-act')).not.toBe('dizzy')
      env.advance(400)
    }
    fireEvent.click(boop, { detail: DIZZY_CLICKS })
    expect(mascot.getAttribute('data-pip-act')).toBe('dizzy')
    expect(shownSpeech()).toBe(BOOP_QUIPS.dizzy)
    // The count starts again after getting dizzy
    env.advance(300)
    fireEvent.click(boop)
    expect(mascot.getAttribute('data-pip-act')).not.toBe('dizzy')
  })

  it('shows the new answer immediately without jumping back to idle from a heart', () => {
    const env = manualEnv(0.01)
    const show = (mood: PipMood) => (
      <PipEnvContext.Provider value={env}>
        <PipMascot mood={mood} speech="Your answer" />
      </PipEnvContext.Provider>
    )
    const view = render(show('idle'))
    env.advance(1000)
    fireEvent.click(screen.getByRole('button', { name: /Say hello/ }))
    env.advance(800)
    expect(shownSpeech()).toBe(BOOP_QUIPS.heart)
    const svg = screen.getByTestId('pip-mascot').querySelector('svg')!
    const heart = svg.outerHTML
    view.rerender(show('listening'))
    expect(shownSpeech()).toBe('Your answer')
    expect(svg.outerHTML).toBe(heart)
    env.advance(150)
    expect(svg.outerHTML).not.toBe(heart)
  })

  it('keeps searches free of automatic fidgets and saves the larger surprises for idle time', () => {
    const env = manualEnv(0)
    const show = (mood: PipMood) => (
      <PipEnvContext.Provider value={env}>
        <PipMascot mood={mood} />
      </PipEnvContext.Provider>
    )
    const view = render(show('listening'))
    const mascot = screen.getByTestId('pip-mascot')
    env.advance(1000)
    for (const mood of ['listening', 'puzzled'] as const) {
      view.rerender(show(mood))
      env.advance(FIDGET_MAX_MS)
      expect(mascot.getAttribute('data-pip-act')).toBeNull()
    }
    view.rerender(show('eureka'))
    for (let i = 0; i < 8; i++) {
      env.advance(FIDGET_MAX_MS)
      expect(['glance', 'wink', 'nod', 'ringPulse']).toContain(mascot.getAttribute('data-pip-act'))
      env.advance(1600)
    }
    fireEvent.click(screen.getByRole('button', { name: /Say hello/ }))
    expect(mascot.getAttribute('data-pip-act')).toBe('supernova')
  })

  it('fidgets on its own 9 to 16 s after it last did anything, chosen by the injected randomness', () => {
    const low = manualEnv(0)
    const first = renderWithEnv(low, <PipMascot mood="idle" compact />)
    low.advance(ACT_DURATIONS.assemble * 1000)
    const compact = screen.getByTestId('pip-mascot-compact')
    expect(compact.getAttribute('data-pip-act')).toBeNull()
    low.advance(FIDGET_MIN_MS - 1)
    expect(compact.getAttribute('data-pip-act')).toBeNull()
    low.advance(1)
    expect(compact.getAttribute('data-pip-act')).toBe(FIDGET_ACTS[0])
    first.unmount()

    const high = manualEnv(0.999)
    renderWithEnv(high, <PipMascot mood="calm" compact />)
    high.advance(ACT_DURATIONS.assemble * 1000)
    const wait = Math.ceil(FIDGET_MIN_MS + 0.999 * (FIDGET_MAX_MS - FIDGET_MIN_MS))
    high.advance(wait - 2)
    expect(screen.getByTestId('pip-mascot-compact').getAttribute('data-pip-act')).toBeNull()
    high.advance(2)
    expect(screen.getByTestId('pip-mascot-compact').getAttribute('data-pip-act')).toBe(FIDGET_ACTS[FIDGET_ACTS.length - 1])
  })

  it('stops its frame loop and fidgets while the window is hidden, and picks up again when shown', () => {
    const env = manualEnv()
    renderWithEnv(env, <PipMascot mood="celebrate" />)
    env.advance(1000)
    expect(env.frames.size).toBe(1)

    setVisibility('hidden')
    expect(env.frames.size).toBe(0)
    expect(pendingTimers()).toBe(0)
    const before = env.requested()
    env.advance(20000)
    expect(env.requested()).toBe(before)
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-act')).toBeNull()

    setVisibility('visible')
    expect(env.frames.size).toBe(1)
    expect(pendingTimers()).toBeGreaterThan(0)
  })

  it('a hidden companion runs nothing, and shows with the assemble', () => {
    localStorage.setItem('pulse_hide_pip', '1')
    const env = manualEnv()
    renderWithEnv(env, <PipMascot mood="idle" />)
    expect(env.requested()).toBe(0)
    expect(pendingTimers()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: /Show companion/i }))
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-act')).toBe('assemble')
    expect(env.frames.size).toBe(1)
  })

  it('the next greeting survives reopening help, and a new answer takes priority', () => {
    const env = manualEnv(0)
    const first = renderWithEnv(env, <PipMascot mood="welcome" />)
    const sayHello = () => fireEvent.click(screen.getByRole('button', { name: /Say hello/ }))
    sayHello()
    expect(shownSpeech()).toBe(BOOP_QUIPS.supernova)
    first.unmount()
    const second = renderWithEnv(env, <PipMascot mood="idle" />)
    sayHello()
    expect(shownSpeech()).toBe(BOOP_QUIPS.heart)
    second.rerender(
      <PipEnvContext.Provider value={env}>
        <PipMascot mood="listening" speech="Your new answer" />
      </PipEnvContext.Provider>,
    )
    expect(shownSpeech()).toBe('Your new answer')
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-act')).toBeNull()
  })

  it('all open instances hide at once, and hiding while playing leaves no pending activity', () => {
    const env = manualEnv()
    renderWithEnv(env, <><PipMascot /><PipMascot compact /><PipMascot tiny /></>)
    env.advance(1000)
    expect(env.frames.size).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: /Say hello/ }))
    fireEvent.click(screen.getByRole('button', { name: /Hide companion/ }))
    expect(screen.queryAllByTestId(/^pip-mascot/)).toHaveLength(0)
    expect(env.frames.size).toBe(0)
    expect(pendingTimers()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: /Show companion/ }))
    expect(screen.queryAllByTestId(/^pip-mascot/)).toHaveLength(3)
    expect(env.frames.size).toBe(2)
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-act')).toBeNull()
  })

  it('a live app motion change stops an in-flight animation and never resumes it', async () => {
    const env = manualEnv()
    renderWithEnv(env, <PipMascot compact />)
    env.advance(1200)
    const el = screen.getByTestId('pip-mascot-compact')
    fireEvent.click(el)
    expect(el.getAttribute('data-pip-act')).toBe('supernova')
    await act(async () => { document.documentElement.classList.add('reduce-motion') })
    expect(env.frames.size).toBe(0)
    expect(pendingTimers()).toBe(0)
    expect(el.getAttribute('data-pip-act')).toBeNull()
    expect(el.querySelector('[data-pip-body]')).toBeNull()
    await act(async () => { document.documentElement.classList.remove('reduce-motion') })
    expect(env.frames.size).toBe(1)
    expect(el.getAttribute('data-pip-act')).toBeNull()
    expect(el.querySelector('[data-pip-body]')).toBeTruthy()
  })

  it('follows the system motion preference immediately even if help stays open', () => {
    const env = manualEnv()
    const query = Object.assign(new EventTarget(), { matches: false })
    vi.spyOn(window, 'matchMedia').mockReturnValue(query as MediaQueryList)
    const view = renderWithEnv(env, <PipMascot />)
    expect(env.frames.size).toBe(1)
    const change = (matches: boolean) => act(() => {
      query.matches = matches
      query.dispatchEvent(new Event('change'))
    })
    change(true)
    expect(env.frames.size).toBe(0)
    expect(pendingTimers()).toBe(0)
    change(false)
    expect(env.frames.size).toBe(1)
    view.unmount()
    expect(env.frames.size).toBe(0)
  })

  it('cleans up every frame and timer when it goes away', () => {
    const env = manualEnv()
    const view = renderWithEnv(env, <PipMascot mood="thinking" />)
    env.advance(500)
    fireEvent.click(screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' }))
    view.unmount()
    expect(env.frames.size).toBe(0)
    expect(pendingTimers()).toBe(0)
  })
})
