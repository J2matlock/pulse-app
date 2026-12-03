// @vitest-environment jsdom
/** "Our year starts in" (Settings → Appearance → More settings): a month, saved as `year_start` for main, said in a sentence under it. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'

const mockInvoke = vi.fn(async () => ({ ok: true, data: null }))
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('../../../../src/renderer/utils/rendererLogger', () => ({
  rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { AppearanceSection, appearanceChanged } from '../../../../src/renderer/components/settings/AppearanceSection'
import { useSettingsStore } from '../../../../src/renderer/stores/settingsStore'
import { setWords } from '../../vocabFixture'

beforeEach(() => { setWords(); mockInvoke.mockClear(); useSettingsStore.setState({ yearStart: 1 }) })

function renderSection() {
  const noop = () => {}
  return render(
    <AppearanceSection
      theme="light" handleThemeChange={noop} uiScale={100} setUiScale={noop}
      gridDensity="comfortable" setGridDensity={noop} rowStriping={false} setRowStriping={noop}
      gridLines="full" setGridLines={noop} sidebarWidth="normal" setSidebarWidth={noop}
      dateFormat="MM/DD/YYYY" setDateFormatState={noop} clockFormat="12h" setClockFormat={noop}
      weekStart="sunday" setWeekStart={noop} reducedMotion={false} setReducedMotion={noop}
      highContrast={false} setHighContrast={noop} saveSetting={async () => {}}
    />,
  )
}

describe('Our year starts in', () => {
  it('starts on January, and choosing July saves it for reports and says what it does', () => {
    renderSection()
    const select = screen.getByLabelText('Our year starts in') as HTMLSelectElement
    expect(select.value).toBe('1')
    expect(screen.getByText(/Reports count years and quarters from January/)).toBeTruthy()
    fireEvent.change(select, { target: { value: '7' } })
    expect(useSettingsStore.getState().yearStart).toBe(7)
    expect(mockInvoke).toHaveBeenCalledWith('settings:update', 'year_start', '7')
    expect(screen.getByText(/from July 1/)).toBeTruthy()
  })

  it('opens "More settings" by itself when it is not January', () => {
    const base = { uiScale: 100, gridDensity: 'comfortable', rowStriping: false, gridLines: 'full', sidebarWidth: 'normal', clockFormat: useSettingsStore.getState().clockFormat, weekStart: 'sunday' }
    expect(appearanceChanged({ ...base, yearStart: 1 })).toBe(appearanceChanged(base))
    expect(appearanceChanged({ ...base, yearStart: 10 })).toBe(true)
  })

  it('reads a stored month, and anything unreadable as January', () => {
    useSettingsStore.getState().hydrateFromSettings({ year_start: '10' })
    expect(useSettingsStore.getState().yearStart).toBe(10)
    useSettingsStore.getState().hydrateFromSettings({ year_start: 'soon' })
    expect(useSettingsStore.getState().yearStart).toBe(1)
  })
})
