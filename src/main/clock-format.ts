/**
 * clock-format.ts — the 12- or 24-hour clock for what main writes: reminders,
 * "Print what's due" and letters. The same rule as the window: a clock chosen
 * in Settings, else the computer's (nothing is written until one is chosen).
 */
import { app } from 'electron'
import { getDb } from './database'
import { clockFormatFrom } from '../shared/calendar'

export function clockFormatNow(): '12h' | '24h' {
  const stored = (getDb().prepare("SELECT value FROM settings WHERE key = 'clock_format'").get() as { value: string } | undefined)?.value
  let locale: string | undefined
  // The window's Intl follows Chromium's locale; main's own would follow the environment
  try { locale = app.getLocale() || undefined } catch { locale = undefined }
  return clockFormatFrom(stored, locale)
}
