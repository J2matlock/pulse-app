// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, render, screen, fireEvent } from '@testing-library/react'

const mockNavigate = vi.fn()
const mockInvoke = vi.fn()

// Set up window.api
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke },
  writable: true,
})

// Mock react-router-dom
vi.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }))

// Mock zustand/react/shallow
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: Function) => fn }))

// Mock react-hot-toast
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))

// Mock lucide-react with all icons used by SettingsView
vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)

// Mock settingsStore
vi.mock('../../../src/renderer/stores/settingsStore', () => ({
  useSettingsStore: (selector: Function) => selector({
    theme: 'light',
    setTheme: vi.fn(),
    uiScale: 100,
    setUiScale: vi.fn(),
    gridDensity: 'normal',
    setGridDensity: vi.fn(),
    sidebarWidth: 240,
    setSidebarWidth: vi.fn(),
    rowStriping: true,
    setRowStriping: vi.fn(),
    gridLines: true,
    setGridLines: vi.fn(),
    reducedMotion: false,
    setReducedMotion: vi.fn(),
    highContrast: false,
    setHighContrast: vi.fn(),
    clockFormat: '12h',
    setClockFormat: vi.fn(),
    weekStart: 'sunday',
    setWeekStart: vi.fn(),
  }),
}))

// Mock safeInvoke
vi.mock('../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: vi.fn().mockResolvedValue({ ok: true, data: {} }),
}))

// Mock all settings section components to avoid pulling in their dependencies
vi.mock('../../../src/renderer/components/settings/ProfileSection', () => ({
  ProfileSection: () => <div data-testid="section-profile">Profile Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/AppearanceSection', () => ({
  AppearanceSection: () => <div data-testid="section-appearance">Appearance Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/SecuritySection', () => ({
  SecuritySection: () => <div data-testid="section-security">Security Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/BackupSection', () => ({
  BackupSection: () => <div data-testid="section-backup">Backup Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/DataSection', () => ({
  DataSection: () => <div data-testid="section-data">Data Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/AlertsSection', () => ({
  AlertsSection: () => <div data-testid="section-alerts">Alerts Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/AboutSection', () => ({
  AboutSection: () => <div data-testid="section-about">About Section</div>,
}))
vi.mock('../../../src/renderer/components/settings/WorkspaceSection', () => ({
  WorkspaceSection: () => <div data-testid="section-workspace">Workspace Section</div>,
}))

import SettingsView from '../../../src/renderer/views/SettingsView'

describe('SettingsView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue({ ok: true, data: {} })
  })

  it('opens on the first tab, "Words & features" (UX-E-19)', () => {
    render(<SettingsView />)
    expect(screen.getByTestId('section-workspace')).toBeDefined()
    const first = screen.getAllByRole('tab')[0]!
    expect(first.textContent).toBe('Words & features')
    expect(first.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: /Appearance/i }).getAttribute('aria-selected')).toBe('false')
  })

  it('tabs are one line each; the description is the open panel\'s subtitle (UX-E-03)', () => {
    render(<SettingsView />)
    for (const tab of screen.getAllByRole('tab')) expect(tab.querySelector('p')).toBeNull()
    expect(screen.getByText('Words, features and template files').closest('[role="tabpanel"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: /Appearance/i }))
    expect(screen.getByText('Light or dark, text size, and how the list looks').closest('[role="tabpanel"]')).not.toBeNull()
    expect(screen.queryByText('Words, features and template files')).toBeNull()
  })

  it('moves between tabs with the arrow keys', () => {
    render(<SettingsView />)
    const tabs = screen.getAllByRole('tab')
    const start = tabs.findIndex(t => t.getAttribute('aria-selected') === 'true')
    expect(tabs[start]!.tabIndex).toBe(0)
    tabs[start]!.focus()
    fireEvent.keyDown(tabs[start]!, { key: 'ArrowDown' })
    const next = screen.getAllByRole('tab')[start + 1]!
    expect(next.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(next)
    expect(screen.getAllByRole('tab')[start]!.tabIndex).toBe(-1)
    fireEvent.keyDown(next, { key: 'Home' })
    expect(screen.getAllByRole('tab')[0]!.getAttribute('aria-selected')).toBe('true')
  })

  it('switches arrow direction with the available space and keeps the open panel on resize', () => {
    let resize: (width: number, height: number) => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(notify: (entries: { contentRect: { width: number; height: number } }[]) => void) {
        resize = (width, height) => notify([{ contentRect: { width, height } }])
      }
      observe() {}
      disconnect() {}
    })
    try {
      render(<SettingsView />)
      const tabs = screen.getByRole('tablist', { name: 'Settings tabs' })
      const first = screen.getByRole('tab', { name: 'Words & features' })
      const last = screen.getByRole('tab', { name: 'About' })
      const panel = screen.getByRole('tabpanel')
      first.focus()
      panel.scrollTop = 220
      act(() => resize(402, 189))
      expect(tabs.getAttribute('aria-orientation')).toBe('horizontal')
      expect(document.activeElement).toBe(first)
      expect(screen.getByRole('tabpanel')).toBe(panel)
      expect(panel.scrollTop).toBe(220)
      expect(screen.getByRole('heading', { name: 'Settings' })).toBeDefined()
      const reveal = vi.fn()
      last.scrollIntoView = reveal
      fireEvent.keyDown(first, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(first)
      fireEvent.keyDown(first, { key: 'ArrowLeft' })
      expect(document.activeElement).toBe(last)
      expect(reveal).toHaveBeenCalled()
      expect(screen.getByRole('tabpanel', { name: 'About' }).scrollTop).toBe(0)
      fireEvent.click(screen.getByRole('button', { name: 'Next settings section' }))
      expect(first.getAttribute('aria-selected')).toBe('true')
      fireEvent.click(screen.getByRole('button', { name: 'Previous settings section' }))
      expect(last.getAttribute('aria-selected')).toBe('true')
      act(() => resize(1000, 700))
      expect(tabs.getAttribute('aria-orientation')).toBe('vertical')
      expect(screen.queryByRole('button', { name: 'Next settings section' })).toBeNull()
      expect(screen.getByRole('tabpanel', { name: 'About' })).toBeDefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders all tab labels in the sidebar nav', () => {
    render(<SettingsView />)
    const tabs = ['Words & features', 'Profile', 'Appearance', 'Security', 'Backup', 'Data', 'Deadlines & reminders', 'About']
    for (const label of tabs) {
      expect(screen.getByRole('tab', { name: new RegExp(`^${label}\\b`, 'i') })).toBeDefined()
    }
  })

  it('switches to Security section when Security tab is clicked', () => {
    render(<SettingsView />)
    fireEvent.click(screen.getByRole('tab', { name: /Security/i }))
    expect(screen.getByTestId('section-security')).toBeDefined()
    expect(screen.queryByTestId('section-workspace')).toBeNull()
  })

  it('switches to About section when About tab is clicked', () => {
    render(<SettingsView />)
    fireEvent.click(screen.getByRole('tab', { name: /About/i }))
    expect(screen.getByTestId('section-about')).toBeDefined()
    expect(screen.queryByTestId('section-workspace')).toBeNull()
  })

  it('shows a clean Settings heading without a redundant Dashboard breadcrumb', () => {
    render(<SettingsView />)
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeDefined()
    expect(screen.queryByText('Dashboard')).toBeNull()
  })
})
