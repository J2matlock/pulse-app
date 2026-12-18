import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onTabListKeyDown } from '../utils/tabListKeys'
import {
  Monitor, Shield, Database,
  HardDrive, Info, User,
  Bell, NotebookPen,
  ToggleLeft, ChevronLeft, ChevronRight,
} from 'lucide-react'
import { NotesSection } from '../components/settings/NotesSection'
import { useShallow } from 'zustand/react/shallow'
import { useSettingsStore } from '../stores/settingsStore'
import { IPC } from '../../shared/ipc-channels'
import type { Theme } from '../../shared/types'
import { safeInvoke } from '../utils/safeInvoke'
import toast from 'react-hot-toast'

import { ProfileSection } from '../components/settings/ProfileSection'
import { AppearanceSection } from '../components/settings/AppearanceSection'
import { SecuritySection } from '../components/settings/SecuritySection'
import { BackupSection } from '../components/settings/BackupSection'
import { DataSection } from '../components/settings/DataSection'
import { AlertsSection } from '../components/settings/AlertsSection'
import { AboutSection } from '../components/settings/AboutSection'
import { useVocab } from '../hooks/useVocab'
import { WorkspaceSection } from '../components/settings/WorkspaceSection'
import { useEverydayModeStore } from '../stores/everydayModeStore'
import { IconButton, SecondaryButton } from '../components/ui/Button'

type Section = 'workspace' | 'profile' | 'appearance' | 'security' | 'backup' | 'data' | 'alerts' | 'notes' | 'about'
const SECTIONS: readonly Section[] = ['workspace', 'profile', 'appearance', 'security', 'backup', 'data', 'alerts', 'notes', 'about']
const isSection = (s: string | null): s is Section => s !== null && (SECTIONS as readonly string[]).includes(s)

export default function SettingsView(): React.ReactElement {
  const { t } = useVocab(null)
  const everydayMode = useEverydayModeStore(s => s.everydayMode)
  const setEverydayMode = useEverydayModeStore(s => s.setEverydayMode)
  const {
    theme, setTheme,
    uiScale, setUiScale,
    gridDensity, setGridDensity,
    sidebarWidth, setSidebarWidth,
    rowStriping, setRowStriping,
    gridLines, setGridLines,
    reducedMotion, setReducedMotion,
    highContrast, setHighContrast,
    clockFormat, setClockFormat,
    weekStart, setWeekStart,
  } = useSettingsStore(useShallow(s => ({
    theme: s.theme, setTheme: s.setTheme,
    uiScale: s.uiScale, setUiScale: s.setUiScale,
    gridDensity: s.gridDensity, setGridDensity: s.setGridDensity,
    sidebarWidth: s.sidebarWidth, setSidebarWidth: s.setSidebarWidth,
    rowStriping: s.rowStriping, setRowStriping: s.setRowStriping,
    gridLines: s.gridLines, setGridLines: s.setGridLines,
    reducedMotion: s.reducedMotion, setReducedMotion: s.setReducedMotion,
    highContrast: s.highContrast, setHighContrast: s.setHighContrast,
    clockFormat: s.clockFormat, setClockFormat: s.setClockFormat,
    weekStart: s.weekStart, setWeekStart: s.setWeekStart,
  })))

  // Support ?tab=security (etc.) from tour/deep links (initial mount and runtime hash/popstate changes)
  const parseTab = (hash: string): Section | null => {
    const hashQ = hash.indexOf('?')
    const raw = hashQ >= 0 ? new URLSearchParams(hash.slice(hashQ)).get('tab') : null
    return isSection(raw) ? raw : null
  }
  const tabParam = parseTab(window.location.hash)

  // Opens on the first tab: a list whose first item isn't the open one reads as a mistake (UX-E-19)
  const [activeSection, setActiveSection] = useState<Section>(tabParam || SECTIONS[0]!)
  const container = useRef<HTMLDivElement>(null)
  const selectedTab = useRef<HTMLButtonElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const horizontal = size.width > 0 && size.width < 720
  const short = size.height > 0 && size.height < 360

  // The app sidebar and the help window can change the space available
  // independently of the window size. Keep the open panel mounted on resize.
  useLayoutEffect(() => {
    if (!container.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    selectedTab.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeSection, size])

  function stepSection(direction: -1 | 1) {
    const next = (SECTIONS.indexOf(activeSection) + direction + SECTIONS.length) % SECTIONS.length
    setActiveSection(SECTIONS[next]!)
  }

  useEffect(() => {
    const syncFromHash = () => {
      const next = parseTab(window.location.hash)
      if (next) setActiveSection(next)
    }
    syncFromHash()
    window.addEventListener('hashchange', syncFromHash)
    window.addEventListener('popstate', syncFromHash)
    return () => {
      window.removeEventListener('hashchange', syncFromHash)
      window.removeEventListener('popstate', syncFromHash)
    }
  }, [])

  const [dateFormat, setDateFormatState] = useState('us')
  const [profileName, setProfileName] = useState('')
  const [profileTitle, setProfileTitle] = useState('')
  const [profileEmail, setProfileEmail] = useState('')
  const [profilePhone, setProfilePhone] = useState('')
  const [profileOrg, setProfileOrg] = useState('')

  // Load persisted settings on mount
  useEffect(() => {
    async function loadSettings() {
      const res = await safeInvoke(IPC.SETTINGS_GET_ALL)
      if (res.ok) {
        if (res.data.date_format) setDateFormatState(res.data.date_format)
        if (res.data.profile_name) setProfileName(res.data.profile_name)
        if (res.data.profile_title) setProfileTitle(res.data.profile_title)
        if (res.data.profile_email) setProfileEmail(res.data.profile_email)
        if (res.data.profile_phone) setProfilePhone(res.data.profile_phone)
        if (res.data.profile_org) setProfileOrg(res.data.profile_org)
      }
    }
    loadSettings()
  }, [])

  async function saveSetting(key: string, value: string) {
    try {
      const res = await safeInvoke(IPC.SETTINGS_UPDATE, key, value)
      if (!res.ok) toast.error("We couldn't save that setting — try again")
    } catch { toast.error("We couldn't save that setting — try again") }
  }

  async function handleThemeChange(newTheme: Theme) {
    setTheme(newTheme)
    await saveSetting('theme', newTheme)
  }

  // Shortcuts (the ? sheet) and Snippets (the Snippets page) were read-only copies, so they're not tabs here.
  // The description is the open panel's subtitle, not a second line in the tab list: nine one-line
  // tabs fit a 720 px screen without scrolling (UX-E-03)
  const navItems: Array<{ id: Section; label: string; desc: string; icon: React.ElementType }> = [
    { id: 'workspace', label: 'Words & features', desc: 'Words, features and template files', icon: ToggleLeft },
    { id: 'profile', label: 'Profile', desc: 'Your name, title, and contact info', icon: User },
    { id: 'appearance', label: 'Appearance', desc: 'Light or dark, text size, and how the list looks', icon: Monitor },
    { id: 'security', label: 'Security', desc: 'Your password, recovery key and when Pulse locks', icon: Shield },
    { id: 'backup', label: 'Backup', desc: 'When Pulse saves copies of your data, and where', icon: HardDrive },
    { id: 'data', label: 'Data', desc: 'Bring data in, send it out, and clean up', icon: Database },
    { id: 'alerts', label: 'Deadlines & reminders', desc: 'Deadline rules, requirements, reminders, days off', icon: Bell },
    { id: 'notes', label: t('activity', { many: true, cap: true }), desc: 'Kinds, time, mileage, and formats', icon: NotebookPen },
    { id: 'about', label: 'About', desc: 'Which version you have, and updates', icon: Info },
  ]

  return (
    <div ref={container} className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div
        className={short ? 'sr-only' : 'flex items-center gap-3 px-6 py-2 min-h-[48px] border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-shrink-0'}
      >
        <h1 className="text-xl font-semibold text-slate-800 dark:text-slate-100">Settings</h1>
      </div>

      <div className={`flex-1 flex overflow-hidden ${horizontal ? 'flex-col' : ''}`}>
        <div className={`flex shrink-0 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 ${horizontal ? 'items-center border-b' : 'w-56 border-r'}`}>
          {horizontal && <IconButton label="Previous settings section" icon={<ChevronLeft />} onClick={() => stepSection(-1)} />}
          <nav aria-label="Settings tabs" role="tablist" aria-orientation={horizontal ? 'horizontal' : 'vertical'}
            className={horizontal ? 'flex flex-1 min-w-0 overflow-x-auto' : 'w-full overflow-y-auto py-2'}
            onKeyDown={onTabListKeyDown}>
            {navItems.map(item => (
              <button
                key={item.id}
                ref={activeSection === item.id ? selectedTab : undefined}
                role="tab"
                id={`settings-tab-${item.id}`}
                aria-selected={activeSection === item.id}
                tabIndex={activeSection === item.id ? 0 : -1}
                aria-controls={`settings-panel-${item.id}`}
                onClick={() => setActiveSection(item.id)}
                title={item.desc}
                className={`flex items-center py-2 text-left
                  ${horizontal ? 'shrink-0 max-w-full gap-2 px-3 border-b-4' : 'gap-3 w-full pl-3 pr-4 border-l-4'}
                  focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-blue-500
                  ${activeSection === item.id
                    ? 'border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/60 text-blue-700 dark:text-blue-200 font-medium'
                    : 'border-transparent hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300'}`}
                style={{ minHeight: 44 }}
                {...(item.id === 'security' ? { 'data-tour': 'settings-security-tab' } : item.id === 'backup' ? { 'data-tour': 'settings-backup-tab' } : {})}
                // The help guide's pointer finds each tab by this
                data-settings-tab={item.id}
              >
                <item.icon className="w-4 h-4 flex-shrink-0" />
                <span className={horizontal ? 'text-base truncate' : 'text-base wrap-anywhere'}>{item.label}</span>
              </button>
            ))}
          </nav>
          {horizontal && <IconButton label="Next settings section" icon={<ChevronRight />} onClick={() => stepSection(1)} />}
        </div>

        {/* Content */}
        <div
          key={activeSection}
          role="tabpanel"
          id={`settings-panel-${activeSection}`}
          aria-labelledby={`settings-tab-${activeSection}`}
          tabIndex={0}
          className={`flex-1 min-h-0 min-w-0 overflow-y-auto focus:outline-hidden focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-blue-500 ${horizontal ? 'wrap-anywhere' : ''}`}
        >
          {/* What the open tab covers, in one line (it used to sit under every tab's name) */}
          {everydayMode && (
            <div role="status" className={`max-w-xl mx-auto pt-4 ${horizontal ? 'px-3' : 'px-8'}`}>
              <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-base text-blue-900 dark:text-blue-200">
                <span>Everyday mode is on: setup tools are hidden so they aren&apos;t changed by accident.</span>
                <SecondaryButton size="compact" onClick={() => void setEverydayMode(false)}>
                  Turn off Everyday mode
                </SecondaryButton>
              </div>
            </div>
          )}
          <p className={`max-w-xl mx-auto text-base text-slate-500 dark:text-slate-400 ${horizontal ? 'px-3 pt-2' : 'px-8 pt-5'}`}>
            {navItems.find(i => i.id === activeSection)?.desc}
          </p>
          <div className={`max-w-xl mx-auto pt-2 pb-8 space-y-8 ${horizontal ? 'px-3' : 'px-8'}`}>

            {activeSection === 'profile' && (
              <ProfileSection
                profileName={profileName} setProfileName={setProfileName}
                profileTitle={profileTitle} setProfileTitle={setProfileTitle}
                profileOrg={profileOrg} setProfileOrg={setProfileOrg}
                profileEmail={profileEmail} setProfileEmail={setProfileEmail}
                profilePhone={profilePhone} setProfilePhone={setProfilePhone}
                saveSetting={saveSetting}
              />
            )}

            {activeSection === 'appearance' && (
              <AppearanceSection
                theme={theme} handleThemeChange={handleThemeChange}
                uiScale={uiScale} setUiScale={setUiScale}
                gridDensity={gridDensity} setGridDensity={setGridDensity}
                rowStriping={rowStriping} setRowStriping={setRowStriping}
                gridLines={gridLines} setGridLines={setGridLines}
                sidebarWidth={sidebarWidth} setSidebarWidth={setSidebarWidth}
                dateFormat={dateFormat} setDateFormatState={setDateFormatState}
                clockFormat={clockFormat} setClockFormat={setClockFormat}
                weekStart={weekStart} setWeekStart={setWeekStart}
                reducedMotion={reducedMotion} setReducedMotion={setReducedMotion}
                highContrast={highContrast} setHighContrast={setHighContrast}
                saveSetting={saveSetting}
              />
            )}

            {activeSection === 'security' && (
              <SecuritySection saveSetting={saveSetting} onGoToSection={setActiveSection} />
            )}

            {activeSection === 'backup' && (
              <BackupSection saveSetting={saveSetting} onGoToSection={setActiveSection} />
            )}

            {activeSection === 'data' && (
              <DataSection />
            )}

            {activeSection === 'alerts' && <AlertsSection />}
            {activeSection === 'notes' && <NotesSection />}

            {activeSection === 'workspace' && <WorkspaceSection />}


            {activeSection === 'about' && <AboutSection />}

          </div>
        </div>
      </div>
    </div>
  )
}
