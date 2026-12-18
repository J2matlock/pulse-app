// @vitest-environment jsdom
import React from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { helpTopic } from '../../src/shared/help/topics'
import { resolveGuideTarget } from '../../src/renderer/components/help/findTarget'
import CalendarView from '../../src/renderer/views/CalendarView'
import { renderSettled } from '../renderer/renderSettled'
import { setFeatures, setWords } from '../renderer/vocabFixture'

vi.mock('lucide-react', async () => (await import('../renderer/lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

it('keeps calendar focus and Show me targets on the visible controls across zoom changes', async () => {
  setWords()
  setFeatures()
  onTestFinished(() => { vi.unstubAllGlobals() })
  vi.stubGlobal('api', {
    on: () => () => {},
    invoke: async (channel: string) => ({ ok: true, data: channel === 'settings:get' ? null : [] }),
  })
  let resize!: (width: number, height: number) => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      if (!target.querySelector('#calendar-filters')) return
      resize = (width, height) => act(() => this.callback(
        [{ target, contentRect: { width, height } } as ResizeObserverEntry], this,
      ))
    }
    unobserve() {}
    disconnect() {}
  })
  await renderSettled(<MemoryRouter><CalendarView /></MemoryRouter>)
  const guide = (id: string, index = 0) => resolveGuideTarget(helpTopic(id)!.guide[index]!.target)
  const button = (name: string | RegExp) => screen.getByRole('button', { name })
  expect(guide('cal-open').el).toBe(button('Agenda'))
  expect(guide('appt-move').el).toBe(button('Week'))
  expect(guide('cal-columns').el).toBe(button(/^Which deadlines/))
  button('Month').focus()
  resize(402, 189)
  const view = screen.getByRole('combobox', { name: 'View' })
  expect(document.activeElement).toBe(view)
  for (const id of ['cal-open', 'appt-move', 'appt-done']) expect(guide(id).el).toBe(view)
  const filters = button('Filters & export')
  expect(guide('appt-add').el).toBe(button('Add…'))
  for (const step of [guide('cal-columns'), guide('dash-add-calendar', 1)]) {
    expect(step.el).toBe(filters)
    expect(step.hint).toContain('Filters & export')
  }
  fireEvent.click(filters)
  expect(guide('dash-add-calendar', 1).el).toBe(button('Add to my calendar…'))
  const deadlines = button(/^Which deadlines/)
  expect(guide('cal-columns').el).toBe(deadlines)
  deadlines.focus()
  await act(async () => { fireEvent.click(deadlines) })
  expect(guide('cal-columns', 1).el?.closest('[role="dialog"]')).toBe(screen.getByRole('dialog'))
  fireEvent.click(button('Done'))
  expect(document.activeElement).toBe(deadlines)
  view.focus()
  resize(1100, 700)
  expect(document.activeElement).toBe(button('Month'))
  expect(guide('appt-move').el).toBe(button('Week'))
})
