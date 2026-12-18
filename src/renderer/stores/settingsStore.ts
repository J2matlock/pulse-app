import { create } from 'zustand'
import type { Theme } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'
import { useUndoStore } from './undoStore'
import { rlog } from '../utils/rendererLogger'
import { flushPendingEdits } from '../utils/flushPendingEdits'
import { storeInvoke } from '../utils/safeInvoke'
import { UI_SCALE_MIN, UI_SCALE_MAX } from '../utils/uiScale'
import { pulseEvents } from '../events'
import { normalizeAutoLockMinutes, AUTO_LOCK_DEFAULT_MINUTES } from '../../shared/constants'
import { yearStartMonth, YEAR_START_KEY } from '../../shared/dates'
import { localeClockFormat as computerClock } from '../../shared/calendar'

/**
 * The computer's own clock (12- or 24-hour), used until one is chosen in
 * Settings. Nothing is written, so a stored choice always wins (UX pass Q1c).
 * Week start stays Sunday until chosen: the main process reads `week_start`
 * for requirement periods and report weeks, and a renderer-only default
 * would make the calendar and those disagree.
 */
export function localeClockFormat(): '12h' | '24h' {
  // The same rule main uses for reminders, "Print what's due" and letters
  return computerClock()
}

interface SettingsState {
  isLocked: boolean
  /** Keep sign-in out of reach while main finishes the outgoing session. */
  lockPending: boolean
  isPasswordSetup: boolean
  theme: Theme
  autoLockMinutes: number
  focusModeOpen: boolean
  recoverySession: boolean
  uiScale: number
  gridDensity: 'compact' | 'comfortable' | 'spacious'
  sidebarWidth: 'narrow' | 'normal' | 'wide'
  rowStriping: boolean
  gridLines: 'full' | 'horizontal' | 'none'
  reducedMotion: boolean
  highContrast: boolean
  clockFormat: '12h' | '24h'
  weekStart: 'sunday' | 'monday'
  /** The month the workspace's year starts in, 1 (January) to 12; main reads `year_start` for reports */
  yearStart: number
  /** Settings → Date format: how exports write dates, and how a pasted 06/10/2026 is read */
  dateFormat: 'us' | 'iso' | 'eu'
  /** The idle timer's minutes when that is what locked the app, so the lock screen can say why (UX-A-29) */
  lockedAfterIdleMinutes: number | null

  setLocked: (locked: boolean) => void
  setPasswordSetup: (setup: boolean) => void
  setTheme: (theme: Theme) => void
  setAutoLockMinutes: (minutes: number) => void
  /** A forced lock has already closed the database. Setup can lock after saving the password. */
  lock: (how?: 'idle' | 'forced' | 'setup') => Promise<void>
  /** The inactivity timer's lock: the same, and the lock screen says why */
  lockAfterIdle: () => Promise<void>
  setFocusModeOpen: (open: boolean) => void
  setRecoverySession: (flag: boolean) => void
  setUiScale: (value: number) => void
  setGridDensity: (value: 'compact' | 'comfortable' | 'spacious') => void
  setSidebarWidth: (value: 'narrow' | 'normal' | 'wide') => void
  setRowStriping: (value: boolean) => void
  setGridLines: (value: 'full' | 'horizontal' | 'none') => void
  setReducedMotion: (value: boolean) => void
  setHighContrast: (value: boolean) => void
  setClockFormat: (value: '12h' | '24h') => void
  setWeekStart: (value: 'sunday' | 'monday') => void
  setYearStart: (value: number) => void
  hydrateFromSettings: (settings: Record<string, string>) => void
}

const THEME_CACHE_KEY = 'pulse_theme_cache'
const VALID_THEMES: readonly Theme[] = ['light', 'dark', 'system', 'bliss']

function normalizeTheme(v: unknown): Theme | undefined {
  if (v === 'xp') return 'bliss'
  return typeof v === 'string' && (VALID_THEMES as readonly string[]).includes(v) ? (v as Theme) : undefined
}

function readCachedTheme(): Theme {
  try {
    if (typeof localStorage === 'undefined') return 'system'
    return normalizeTheme(localStorage.getItem(THEME_CACHE_KEY)) ?? 'system'
  } catch {
    return 'system'
  }
}

function writeCachedTheme(theme: Theme): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(THEME_CACHE_KEY, theme)
  } catch {
    // Non-fatal in locked-down or test environments
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  isLocked: true,
  lockPending: false,
  isPasswordSetup: false,
  // Follows the computer's light/dark choice until a theme is saved; a new install used to open
  // dark whatever the computer was set to, which looked broken next to Excel and Outlook (UX-A-02).
  // Installs with a saved theme keep it: hydrateFromSettings only overrides when one is stored.
  theme: readCachedTheme(),
  autoLockMinutes: AUTO_LOCK_DEFAULT_MINUTES,
  focusModeOpen: false,
  recoverySession: false,
  uiScale: 100,
  gridDensity: 'comfortable',
  sidebarWidth: 'normal',
  rowStriping: false,
  gridLines: 'full',
  reducedMotion: false,
  highContrast: false,
  clockFormat: '12h',
  weekStart: 'sunday',
  yearStart: 1,
  dateFormat: 'us',
  lockedAfterIdleMinutes: null,

  setLocked: (locked) => { if (locked || !get().lockPending) set({ isLocked: locked }) },
  setPasswordSetup: (setup) => set({ isPasswordSetup: setup }),
  setTheme: (theme) => { writeCachedTheme(theme); set({ theme }) },
  setAutoLockMinutes: (minutes) => set({ autoLockMinutes: minutes }),
  setFocusModeOpen: (open) => set({ focusModeOpen: open }),
  setRecoverySession: (flag) => set({ recoverySession: flag }),
  setUiScale: (value) => { set({ uiScale: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'ui_scale', String(value)).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setGridDensity: (value) => { set({ gridDensity: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'grid_density', value).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setSidebarWidth: (value) => { set({ sidebarWidth: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'sidebar_width', value).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setRowStriping: (value) => { set({ rowStriping: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'row_striping', String(value)).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setGridLines: (value) => { set({ gridLines: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'grid_lines', value).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setReducedMotion: (value) => { set({ reducedMotion: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'reduced_motion', String(value)).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setHighContrast: (value) => { set({ highContrast: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'high_contrast', String(value)).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setClockFormat: (value) => { set({ clockFormat: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'clock_format', value).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setWeekStart: (value) => { set({ weekStart: value }); storeInvoke(IPC.SETTINGS_UPDATE, 'week_start', value).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },
  setYearStart: (value) => { const m = yearStartMonth(value); set({ yearStart: m }); storeInvoke(IPC.SETTINGS_UPDATE, YEAR_START_KEY, String(m)).catch((err: unknown) => rlog.error('SettingsStore', 'Settings update failed', err)) },

  hydrateFromSettings: (settings) => {
    const rawTheme = settings.theme
    const theme: Theme | undefined = normalizeTheme(rawTheme)
    if (theme) writeCachedTheme(theme)
    const autoLock = settings.auto_lock_minutes !== undefined ? normalizeAutoLockMinutes(settings.auto_lock_minutes) : NaN
    const uiScale = parseInt(settings.ui_scale ?? '', 10)
    const rawGridDensity = settings.grid_density
    const gridDensity = (rawGridDensity === 'compact' || rawGridDensity === 'comfortable' || rawGridDensity === 'spacious') ? rawGridDensity : undefined
    const rawSidebarWidth = settings.sidebar_width
    const sidebarWidth = (rawSidebarWidth === 'narrow' || rawSidebarWidth === 'normal' || rawSidebarWidth === 'wide') ? rawSidebarWidth : undefined
    const rawGridLines = settings.grid_lines
    const gridLines = (rawGridLines === 'full' || rawGridLines === 'horizontal' || rawGridLines === 'none') ? rawGridLines : undefined
    const rawClockFormat = settings.clock_format
    const clockFormat = (rawClockFormat === '12h' || rawClockFormat === '24h') ? rawClockFormat : undefined
    const rawWeekStart = settings.week_start
    const weekStart = (rawWeekStart === 'sunday' || rawWeekStart === 'monday') ? rawWeekStart : undefined
    const rawDateFormat = settings.date_format
    const dateFormat = (rawDateFormat === 'us' || rawDateFormat === 'iso' || rawDateFormat === 'eu') ? rawDateFormat : undefined
    set({
      ...(theme ? { theme } : {}),
      ...(Number.isFinite(autoLock) && autoLock >= 0 ? { autoLockMinutes: autoLock } : {}),
      ...(Number.isFinite(uiScale) && uiScale >= UI_SCALE_MIN && uiScale <= UI_SCALE_MAX ? { uiScale } : {}),
      ...(gridDensity ? { gridDensity } : {}),
      ...(sidebarWidth ? { sidebarWidth } : {}),
      ...(settings.row_striping !== undefined ? { rowStriping: settings.row_striping === 'true' } : {}),
      ...(gridLines ? { gridLines } : {}),
      ...(settings.reduced_motion !== undefined ? { reducedMotion: settings.reduced_motion === 'true' } : {}),
      ...(settings.high_contrast !== undefined ? { highContrast: settings.high_contrast === 'true' } : {}),
      // Not stored yet: follow the computer's clock
      clockFormat: clockFormat ?? localeClockFormat(),
      ...(weekStart ? { weekStart } : {}),
      ...(settings[YEAR_START_KEY] !== undefined ? { yearStart: yearStartMonth(settings[YEAR_START_KEY]) } : {}),
      ...(dateFormat ? { dateFormat } : {}),
    })
  },

  lockAfterIdle: () => get().lock('idle'),

  lock: async (how) => {
    if (get().lockPending) return
    // Main already asked us to flush before a forced close. Sending edits or
    // another lock now could reach a different session.
    const forced = how === 'forced'
    if (!forced) flushPendingEdits()
    set({
      isLocked: true,
      lockPending: !forced,
      isPasswordSetup: forced || how === 'setup' || get().isPasswordSetup,
      focusModeOpen: false,
      recoverySession: false,
      lockedAfterIdleMinutes: how === 'idle' ? get().autoLockMinutes : null,
    })
    useUndoStore.getState().clear()
    pulseEvents.emit('app:locked')
    if (forced) return
    try {
      // 'idle': main locks at once, without waiting on a copy to the second place
      await (how === 'idle' ? storeInvoke(IPC.AUTH_LOCK, 'idle') : storeInvoke(IPC.AUTH_LOCK))
    } catch (err) {
      rlog.error('SettingsStore', 'Lock IPC failed', err)
      // Lock UI even if IPC fails
    } finally {
      set({ lockPending: false })
    }
  }
}))
