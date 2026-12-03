// @vitest-environment jsdom
/**
 * Pip constellation mascot tests: mood geometries, guiding pointAngle rotation,
 * interactive boop cycling & 3.4s quip reset, reduced-motion zero-rAF guard,
 * and localStorage hide/show persistence.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)

import { PipMascot, type PipMood } from '../../../src/renderer/components/help/PipMascot'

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

  it('cycles boop moods thumbs-up -> celebrate -> eureka -> welcome -> idle, updates quips, and clears after 3.4s', () => {
    document.documentElement.classList.add('reduce-motion')
    render(<PipMascot mood="puzzled" speech="Custom idle prompt" />)

    const mascot = screen.getByTestId('pip-mascot')
    const boopBtn = screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' })

    expect(mascot.getAttribute('data-pip-mood')).toBe('puzzled')
    expect(screen.getByText('Custom idle prompt')).toBeTruthy()

    const expectedCycle: readonly PipMood[] = [
      'thumbs-up',
      'celebrate',
      'eureka',
      'welcome',
      'idle',
    ]
    const seenQuips = new Set<string>()

    for (const expectedMood of expectedCycle) {
      fireEvent.click(boopBtn)
      expect(mascot.getAttribute('data-pip-mood')).toBe(expectedMood)
      const speechEl = mascot.querySelector('p')
      expect(speechEl?.textContent).toBeTruthy()
      expect(speechEl?.textContent).not.toBe('Custom idle prompt')
      seenQuips.add(speechEl!.textContent!)
    }

    expect(seenQuips.size).toBe(5)

    // Clicking again wraps back to thumbs-up and resets the 3.4s timer
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(mascot.getAttribute('data-pip-mood')).toBe('idle')

    fireEvent.click(boopBtn)
    expect(mascot.getAttribute('data-pip-mood')).toBe('thumbs-up')

    // Still active at 3.3s after latest click
    act(() => {
      vi.advanceTimersByTime(3300)
    })
    expect(mascot.getAttribute('data-pip-mood')).toBe('thumbs-up')

    // Clears after 3.4s total from latest click
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(mascot.getAttribute('data-pip-mood')).toBe('puzzled')
    expect(screen.getByText('Custom idle prompt')).toBeTruthy()
  })

  it('does not schedule requestAnimationFrame when .reduce-motion is set or prefers-reduced-motion matches', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')

    // Case 1: .reduce-motion class on <html>
    document.documentElement.classList.add('reduce-motion')
    const { rerender, unmount } = render(<PipMascot mood="idle" />)
    rerender(<PipMascot mood="eureka" />)
    fireEvent.click(screen.getByRole('button', { name: 'Say hello to Pip, your Pulse guide' }))
    expect(rafSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('thumbs-up')
    unmount()

    // Case 2: prefers-reduced-motion: reduce media query
    rafSpy.mockClear()
    document.documentElement.classList.remove('reduce-motion')
    mockMatchMedia(true)
    const second = render(<PipMascot mood="guiding" pointAngle={45} />)
    second.rerender(<PipMascot mood="calm" />)
    expect(rafSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('pip-mascot').getAttribute('data-pip-mood')).toBe('calm')
    second.unmount()

    // Case 3: tiny variant never schedules rAF even when motion is allowed
    rafSpy.mockClear()
    mockMatchMedia(false)
    const tinyView = render(<PipMascot mood="listening" tiny />)
    expect(screen.getByTestId('pip-mascot-tiny')).toBeTruthy()
    expect(rafSpy).not.toHaveBeenCalled()
    tinyView.unmount()
  })

  it('morphs smoothly via requestAnimationFrame when motion is enabled', () => {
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
    document.documentElement.classList.add('reduce-motion')
    const { container } = render(<PipMascot mood="guiding" compact />)

    const compactBtn = screen.getByTestId('pip-mascot-compact')
    expect(compactBtn.getAttribute('data-pip-mood')).toBe('guiding')
    expect(compactBtn.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('button, a[href], input, [tabindex]:not([tabindex="-1"])')).toBeNull()

    fireEvent.click(compactBtn)
    expect(compactBtn.getAttribute('data-pip-mood')).toBe('thumbs-up')
  })
})
