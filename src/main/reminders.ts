/**
 * Desktop reminders (generalization W11 §2): a daily summary of what's due
 * and a heads-up before each appointment, shown as system notifications
 * while Pulse is open and unlocked.
 *
 * While locked the database is closed and nothing can be counted: in
 * background mode reminders use what was kept at lock time (memory only), and
 * after a start at sign-in, before any unlock, only the daily time is known,
 * so all it says then is to unlock. The daily summary never contains names; appointment reminders show
 * initials (or a thing's name) only when the person turns names on. The
 * schedule checks are pure so they can be tested without timers.
 */
import { Notification, BrowserWindow } from 'electron'
import { z } from 'zod'
import { getDb } from './database'
import { prefs } from './prefs'
import { logger } from './logger'
import { logNonFatal } from './ipc/ipc-utils'
import { word, workspaceFeatures } from './vocab'
import { dueNowCounts } from './export-planner'
import { appointmentsToday } from './appointments'
import { initials } from './export-ics'
import { isOn } from '../shared/features'
import { localDateString } from '../shared/dates'
import { addDays, OPEN_RECORD_SQL } from '../shared/appointments'
import { formatTime } from '../shared/calendar'
import { isPersonKind } from '../shared/types'
import { IPC } from '../shared/ipc-channels'
import type { ReminderSettings } from '../shared/ipc-contract'
import { NOT_TRASHED_ROW } from '../shared/liveRecords'

export const DEFAULT_REMINDERS: ReminderSettings = { dailyEnabled: false, dailyTime: '08:30', apptLeadMinutes: 0, showNames: false }

/** Minutes before an appointment to remind; 0 is off */
export const APPT_LEADS = [0, 5, 10, 15, 30, 60] as const

export const reminderPatchSchema = z.object({
  dailyEnabled: z.boolean().optional(),
  dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  apptLeadMinutes: z.number().refine(n => (APPT_LEADS as readonly number[]).includes(n)).optional(),
  showNames: z.boolean().optional(),
}).strict()

const KEYS = {
  dailyEnabled: 'reminders_daily_enabled', dailyTime: 'reminders_daily_time', lastDaily: 'reminders_last_daily',
  apptLead: 'reminders_appt_lead', showNames: 'reminders_show_names',
} as const
const TICK_MS = 60_000

function readSetting(key: string): string | undefined {
  return (getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value
}

export function getReminderSettings(): ReminderSettings {
  const time = readSetting(KEYS.dailyTime)
  const lead = Number(readSetting(KEYS.apptLead))
  return {
    dailyEnabled: readSetting(KEYS.dailyEnabled) === 'true',
    dailyTime: time && reminderPatchSchema.shape.dailyTime.safeParse(time).success ? time : DEFAULT_REMINDERS.dailyTime,
    apptLeadMinutes: (APPT_LEADS as readonly number[]).includes(lead) ? lead : 0,
    showNames: readSetting(KEYS.showNames) === 'true',
  }
}

export function setReminderSettings(patch: z.infer<typeof reminderPatchSchema>): ReminderSettings {
  const save = getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  if (patch.dailyEnabled !== undefined) {
    save.run(KEYS.dailyEnabled, String(patch.dailyEnabled))
    // Turning it on after today's time has passed shouldn't fire straight away
    if (patch.dailyEnabled) save.run(KEYS.lastDaily, isPastTime(new Date(), patch.dailyTime ?? getReminderSettings().dailyTime) ? localDateString() : '')
  }
  if (patch.dailyTime !== undefined) save.run(KEYS.dailyTime, patch.dailyTime)
  if (patch.apptLeadMinutes !== undefined) save.run(KEYS.apptLead, String(patch.apptLeadMinutes))
  if (patch.showNames !== undefined) save.run(KEYS.showNames, String(patch.showNames))
  const result = getReminderSettings()
  syncReminderWake(isOn(workspaceFeatures(), 'notifications'), result, readSetting(KEYS.lastDaily))
  return result
}

function isPastTime(now: Date, hhmm: string): boolean {
  const [h, m] = hhmm.split(':').map(Number) as [number, number]
  return now.getHours() * 60 + now.getMinutes() >= h * 60 + m
}

/** Due for today's summary: on, the time has come, and not already sent today. */
export function dailyDue(now: Date, settings: ReminderSettings, lastSent: string | null | undefined): boolean {
  return settings.dailyEnabled && isPastTime(now, settings.dailyTime) && lastSent !== localDateString(now)
}

/** The workspace's word for appointments, held so reminders can be worded while locked */
export interface ApptWords { one: string; many: string; oneCap: string; manyCap: string }

function apptWords(): ApptWords {
  return {
    one: word('appointment'), many: word('appointment', { many: true }),
    oneCap: word('appointment', { cap: true }), manyCap: word('appointment', { many: true, cap: true }),
  }
}

/**
 * "3 due today, 1 overdue, 2 appointments"; null when there's nothing to say. Counts only, never names.
 * Due today and overdue cover what the dashboard's tiles count (dueNowCounts).
 */
export function dailySummaryText(c: { dueToday: number; overdue: number; appointments?: number; events?: number }, words?: ApptWords): string | null {
  const parts: string[] = []
  if (c.dueToday > 0) parts.push(`${c.dueToday} due today`)
  if (c.overdue > 0) parts.push(`${c.overdue} overdue`)
  if (c.appointments) { const w = words ?? apptWords(); parts.push(`${c.appointments} ${c.appointments === 1 ? w.one : w.many}`) }
  if (c.events) parts.push(`${c.events} event${c.events === 1 ? '' : 's'}`)
  return parts.length ? parts.join(', ') : null
}

/** Today's appointments and events, for the daily summary */
function todaysAppointments(today: string): { appointments: number; events: number } {
  const a = appointmentsToday(today)
  return { appointments: a.appointmentsToday, events: a.eventsToday }
}

/** A local wall-clock time "YYYY-MM-DDTHH:MM" as a Date */
function wallToDate(wall: string): Date {
  const [y, mo, d] = wall.slice(0, 10).split('-').map(Number) as [number, number, number]
  const [h, mi] = wall.slice(11, 16).split(':').map(Number) as [number, number]
  return new Date(y, mo - 1, d, h, mi)
}

export interface ApptForReminder {
  id: number; start_at: string; all_day: number; record_name: string | null; record_kind: string | null
  /** An event: an appointment with no record, on the calendar even with the Appointments feature off */
  event?: boolean
  title?: string
}

/**
 * Appointments whose reminder time has come: from `lead` minutes before the
 * start up to the start itself, not already sent. The key includes the time,
 * so moving an appointment reminds again at its new time.
 */
export function apptRemindersDue(now: Date, appts: ApptForReminder[], lead: number, sent: ReadonlySet<string>): ApptForReminder[] {
  if (lead <= 0) return []
  const t = now.getTime()
  return appts.filter(a => {
    if (a.all_day || a.start_at.length < 16 || sent.has(apptKey(a))) return false
    const start = wallToDate(a.start_at).getTime()
    return !sent.has(timeKey(a.start_at)) && t >= start - lead * 60_000 && t < start
  })
}

export const apptKey = (a: { id: number; start_at: string }) => `${a.id}@${a.start_at}`
/** Reminders sent while locked only know the time, so they're remembered by time */
const timeKey = (startAt: string) => `t@${startAt}`

/** "Appointment at 3:00 pm", plus "with J.S." (people) or the thing's name only when names are on */
export function apptReminderText(a: ApptForReminder, showNames: boolean, clock: '12h' | '24h' = '12h'): string {
  // An event's title is free text that may name people, so it's only shown with names on
  if (a.event) return `Event at ${formatTime(a.start_at, clock)}${showNames && a.title ? `: ${a.title}` : ''}`
  const base = `${word('appointment', { cap: true })} at ${formatTime(a.start_at, clock)}`
  if (!showNames || !a.record_name) return base
  return `${base} with ${isPersonKind(a.record_kind) ? initials(a.record_name) : a.record_name}`
}

/**
 * Scheduled, timed appointments from now through the longest lead (crosses midnight).
 * With the Appointments feature off, only events (no record): they stay on the calendar.
 */
function upcomingAppointments(now: Date, apptsOn: boolean): ApptForReminder[] {
  const today = localDateString(now)
  return (getDb().prepare(`
    SELECT a.id, a.start_at, a.all_day, a.title, a.row_id IS NULL AS event,
           CASE WHEN ${NOT_TRASHED_ROW} THEN NULLIF(r.display_name, '') END AS record_name, g.record_kind
    FROM appointments a LEFT JOIN rows r ON r.id = a.row_id LEFT JOIN grids g ON g.id = r.grid_id
    WHERE a.status = 'scheduled' AND a.all_day = 0 AND a.start_at >= ? AND a.start_at <= ?
      AND ${OPEN_RECORD_SQL} AND (? = 1 OR a.row_id IS NULL)
    ORDER BY a.start_at, a.id
  `).all(today, `${addDays(today, 1)}T99:99`, apptsOn ? 1 : 0) as Array<Omit<ApptForReminder, 'event'> & { event: number }>).map(a => ({ ...a, event: a.event === 1 }))
}

/** Appointment reminders already shown; in memory only, so nothing about them is written to disk */
const sentAppts = new Set<string>()

function clockFormat(): '12h' | '24h' {
  return readSetting('clock_format') === '24h' ? '24h' : '12h'
}

// ── While locked in the tray (W11 §3) ─────────────────────────────────────────
// The database is closed, so what reminders need is captured at lock time and
// held in memory only: counts, settings and appointment *times* — no names.

export interface LockedSnapshot {
  /** The day the counts are for */
  date: string
  counts: { dueToday: number; overdue: number; appointments: number; events?: number }
  settings: ReminderSettings
  lastDaily: string | null
  notificationsOn: boolean
  apptsOn: boolean
  /** Scheduled, timed appointments with a record today and tomorrow, "YYYY-MM-DDTHH:MM" (empty with the feature off) */
  apptTimes: string[]
  /** The same for events (no record), which remind with the Appointments feature off too */
  eventTimes?: string[]
  clock: '12h' | '24h'
  words: ApptWords
}

let locked: LockedSnapshot | null = null

/** Capture what reminders need before the database closes; null if it's already closed */
export function snapshotForLock(now = new Date()): LockedSnapshot | null {
  // Locking again: a route clicked before the last unlock is out of date
  pendingRoute = null
  if (!dbOpen()) return null
  try {
    const today = localDateString(now)
    const features = workspaceFeatures()
    const apptsOn = isOn(features, 'appointments')
    // Events remind even with the Appointments feature off
    const upcoming = upcomingAppointments(now, apptsOn)
    const times = (event: boolean) => [...new Set(upcoming.filter(a => !!a.event === event).map(a => a.start_at))]
    const settings = getReminderSettings()
    const lastDaily = readSetting(KEYS.lastDaily) ?? null
    syncReminderWake(isOn(features, 'notifications'), settings, lastDaily)
    return {
      date: today,
      counts: { ...dueNowCounts(today), ...todaysAppointments(today) },
      settings,
      lastDaily,
      notificationsOn: isOn(features, 'notifications'),
      apptsOn,
      apptTimes: times(false),
      eventTimes: times(true),
      clock: clockFormat(),
      words: apptWords(),
    }
  } catch (err) {
    logNonFatal('reminders', 'snapshot for lock', err)
    return null
  }
}

export function setLockedSnapshot(snap: LockedSnapshot | null): void { locked = snap }
export function lockedSnapshot(): LockedSnapshot | null { return locked }

/** What to show while locked: the summary from the cached counts, and appointment times. Pure apart from `sent` and `snap.lastDaily`. */
export function lockedReminders(now: Date, snap: LockedSnapshot, sent: Set<string>): Array<{ text: string; route: string }> {
  if (!snap.notificationsOn) return []
  const out: Array<{ text: string; route: string }> = []
  const today = localDateString(now)
  if (dailyDue(now, snap.settings, snap.lastDaily)) {
    snap.lastDaily = today
    // Counts from an earlier day would be wrong, and the database can't be read
    const text = snap.date === today ? dailySummaryText(snap.counts, snap.words) : 'Unlock to see what\'s due today.'
    if (text) out.push({ text, route: '/dashboard' })
  }
  if (snap.settings.apptLeadMinutes > 0) {
    // Appointments with a record only while the feature is on; events either way
    const times = [...(snap.apptsOn ? snap.apptTimes.map(start_at => ({ start_at, event: false })) : []), ...(snap.eventTimes ?? []).map(start_at => ({ start_at, event: true }))]
    const due = apptRemindersDue(now, times.map((x, i) => ({ id: -1 - i, start_at: x.start_at, all_day: 0, record_name: null, record_kind: null, event: x.event })), snap.settings.apptLeadMinutes, sent)
    for (const a of due) {
      if (sent.has(timeKey(a.start_at))) continue
      sent.add(timeKey(a.start_at))
      out.push({ text: `${a.event ? 'Event' : snap.words.oneCap} at ${formatTime(a.start_at, snap.clock)}`, route: `/calendar?date=${a.start_at.slice(0, 10)}` })
    }
  }
  return out
}

// ── Started locked, with nothing captured (a start at sign-in) ───────────────
// Without the key nothing can be counted, so all there is to say at the daily
// time is to unlock. What that needs (the time, and the day it last went off)
// is kept outside the database: no counts, names or appointment times.

const YMD = /^\d{4}-\d{2}-\d{2}$/

/** Keep the copy in step with the settings (written only when it changes) */
function syncReminderWake(notificationsOn: boolean, settings: ReminderSettings, lastDaily: string | null | undefined): void {
  try {
    const want = notificationsOn && settings.dailyEnabled ? { time: settings.dailyTime, lastDaily: lastDaily && YMD.test(lastDaily) ? lastDaily : '' } : null
    const have = prefs().get('reminderWake')
    if (!want) { if (have !== undefined) prefs().delete('reminderWake'); return }
    if (have?.time !== want.time || have.lastDaily !== want.lastDaily) prefs().set('reminderWake', want)
  } catch (err) { logNonFatal('reminders', 'keep the reminder time for a locked start', err) }
}

/**
 * What a locked start in background mode can remind of: the daily time only,
 * worded "Unlock to see what's due today." (no date, so no counts). Null when
 * that reminder or notifications are off, or outside background mode.
 */
export function wakeSnapshot(): LockedSnapshot | null {
  try {
    if (prefs().get('trayMode', false) !== true) return null
    const w = prefs().get('reminderWake')
    if (!w || typeof w.time !== 'string' || !reminderPatchSchema.shape.dailyTime.safeParse(w.time).success) return null
    return {
      date: '', counts: { dueToday: 0, overdue: 0, appointments: 0 },
      settings: { ...DEFAULT_REMINDERS, dailyEnabled: true, dailyTime: w.time },
      lastDaily: typeof w.lastDaily === 'string' && YMD.test(w.lastDaily) ? w.lastDaily : null,
      notificationsOn: true, apptsOn: false, apptTimes: [], eventTimes: [], clock: '12h',
      words: { one: '', many: '', oneCap: '', manyCap: '' },
    }
  } catch (err) {
    logNonFatal('reminders', 'read the reminder time for a locked start', err)
    return null
  }
}

/** The summary went off while locked: remember the day, so a restart today doesn't repeat it */
function wakeSent(day: string): void {
  try {
    const w = prefs().get('reminderWake')
    if (w && w.lastDaily !== day) prefs().set('reminderWake', { ...w, lastDaily: day })
  } catch (err) { logNonFatal('reminders', 'remember the locked reminder', err) }
}

/** After unlocking: keep a summary sent while locked from being sent again */
function absorbLockedSnapshot(now: Date): void {
  if (!locked) return
  const today = localDateString(now)
  if (locked.lastDaily === today && readSetting(KEYS.lastDaily) !== today) {
    getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(KEYS.lastDaily, today)
  }
  locked = null
}

function dbOpen(): boolean {
  try { getDb(); return true } catch { return false }
}

/** Settles once a close to the tray has finished locking (set by the tray, which imports this file) */
let beforeShow: () => Promise<void> = () => Promise.resolve()
export function setReminderShowGate(gate: () => Promise<void>): void { beforeShow = gate }

/** A reminder was clicked: bring the window back, but never while a close to the tray is still locking */
export async function focusWindow(route: string): Promise<void> {
  try { await beforeShow() } catch (err) { logNonFatal('reminders', 'wait for the tray lock', err) }
  const win = BrowserWindow.getAllWindows()[0]
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  // Locked: the page that would open it isn't there until unlock, so keep it to be asked for then
  if (!dbOpen()) { pendingRoute = route; return }
  win.webContents.send(IPC.REMINDER_OPEN, route)
}

/** Where a reminder clicked while locked was going; memory only */
let pendingRoute: string | null = null

/** The route a reminder clicked while locked asked for, once (the window asks right after unlock) */
export function takePendingReminderRoute(): string | null {
  const r = pendingRoute
  pendingRoute = null
  return r
}

function show(body: string, route: string): boolean {
  if (!Notification.isSupported()) return false
  const n = new Notification({ title: 'Pulse', body, silent: false })
  n.on('click', () => { void focusWindow(route) })
  n.show()
  return true
}

/** One check; returns what it sent, for tests and logs. */
export function reminderTick(now = new Date()): string[] {
  if (!dbOpen()) {
    // Never unlocked since starting (at sign-in, in background mode): only the time is known
    if (!locked) locked = wakeSnapshot()
    if (!locked) return []
    const before = locked.lastDaily
    const due = lockedReminders(now, locked, sentAppts)
    if (locked.lastDaily && locked.lastDaily !== before) wakeSent(locked.lastDaily)
    for (const r of due) show(r.text, r.route)
    return due.map(r => r.text)
  }
  const out: string[] = []
  try {
    absorbLockedSnapshot(now)
    const features = workspaceFeatures()
    const settings = getReminderSettings()
    const lastDaily = readSetting(KEYS.lastDaily)
    const daily = isOn(features, 'notifications') && dailyDue(now, settings, lastDaily)
    syncReminderWake(isOn(features, 'notifications'), settings, daily ? localDateString(now) : lastDaily)
    if (!isOn(features, 'notifications')) return []
    if (daily) {
      // Mark first, so a failure can't repeat the notification every minute
      getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(KEYS.lastDaily, localDateString(now))
      const text = dailySummaryText({ ...dueNowCounts(localDateString(now)), ...todaysAppointments(localDateString(now)) })
      if (text) { show(text, '/dashboard'); out.push(text) }
    }
    if (settings.apptLeadMinutes > 0) {
      const clock = clockFormat()
      for (const a of apptRemindersDue(now, upcomingAppointments(now, isOn(features, 'appointments')), settings.apptLeadMinutes, sentAppts)) {
        sentAppts.add(apptKey(a))
        const text = apptReminderText(a, settings.showNames, clock)
        show(text, `/calendar?date=${a.start_at.slice(0, 10)}`)
        out.push(text)
      }
    }
  } catch (err) {
    logNonFatal('reminders', 'reminder tick', err)
  }
  return out
}

/** Forget which appointment reminders were shown and the counts kept at lock (tests, "Erase everything") */
export function resetSentAppointments(): void { sentAppts.clear(); locked = null; pendingRoute = null }

/** A sample notification so people can check their system shows them. */
export function sendTestReminder(): boolean {
  return show('Reminders are working. Your desktop notification will look like this.', '/settings')
}

let timer: ReturnType<typeof setInterval> | null = null

export function startReminders(): void {
  if (timer) return
  timer = setInterval(() => { reminderTick() }, TICK_MS)
  logger.info('reminders', 'Reminder checks started')
}

export function stopReminders(): void {
  if (timer) clearInterval(timer)
  timer = null
}
