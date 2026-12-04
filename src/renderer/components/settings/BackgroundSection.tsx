/**
 * Settings → Deadlines & reminders → "Running in the background": keep Pulse in the tray so
 * reminders still come after the window is closed, and open it at sign-in (W11 §3–4).
 */
import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { BackgroundSettings } from '../../../shared/ipc-contract'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { MoreSettings } from './MoreSettings'

/**
 * remindersOff: the Reminders feature is switched off. The section still shows while
 * either switch is on (and stays for the visit once shown), since this is the only
 * place to turn them off; with both off it has nothing to offer then.
 */
export function BackgroundSection({ remindersOff = false }: { remindersOff?: boolean } = {}): React.ReactElement | null {
  const [settings, setSettings] = useState<BackgroundSettings | null>(null)
  const [wasOn, setWasOn] = useState(false)

  useEffect(() => {
    void safeInvoke(IPC.BACKGROUND_GET).then(r => {
      if (!r.ok) return
      setSettings(r.data)
      if (r.data.trayMode || r.data.openAtLogin) setWasOn(true)
    })
  }, [])

  if (remindersOff && !wasOn) return null

  async function save(patch: Partial<Pick<BackgroundSettings, 'trayMode' | 'openAtLogin'>>) {
    const res = await safeInvoke(IPC.BACKGROUND_SET, patch)
    if (res.ok) setSettings(res.data)
    else toast.error(friendlyError(res.error))
  }

  return (
    <section className="pb-4 border-b border-slate-200 dark:border-slate-700" aria-label="Running in the background">
      {/* Few need it, so the whole section folds away; open when either is on (Q1c) */}
      <MoreSettings label="Running in the background" changed={!!settings && (settings.trayMode || settings.openAtLogin)} data-testid="background-more">
        {remindersOff && (
          <p className="text-base text-slate-600 dark:text-slate-300">Reminders are off, so no reminders arrive. Pulse still stays in the tray while this is on.</p>
        )}
        <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
          <input type="checkbox" className="mt-1 w-5 h-5 flex-shrink-0" disabled={!settings} checked={!!settings?.trayMode}
            onChange={e => void save({ trayMode: e.target.checked })} />
          <span>
            <span className="block text-base font-medium text-slate-800 dark:text-slate-100">Keep Pulse running in the background</span>
            <span className="block text-sm text-slate-600 dark:text-slate-300">
              Closing the window locks Pulse and leaves it in the system tray so your reminders still arrive. While it's locked, reminders only use counts and appointment times, never names. Use "Quit" from the tray icon to close it completely.
            </span>
          </span>
        </label>
        {settings?.loginSupported && (
          <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
            <input type="checkbox" className="mt-1 w-5 h-5 flex-shrink-0" checked={settings.openAtLogin}
              onChange={e => void save({ openAtLogin: e.target.checked })} />
            <span>
              <span className="block text-base font-medium text-slate-800 dark:text-slate-100">Open Pulse when I sign in to this computer</span>
              <span className="block text-sm text-slate-600 dark:text-slate-300">
                {settings.trayMode ? 'It starts quietly in the tray, locked, until you open it. Until you unlock it once, it can\'t count what\'s due: at your reminder time it only says to unlock.' : 'It opens to the lock screen.'}
              </span>
              {settings.portable && (
                <span className="block text-sm text-amber-700 dark:text-amber-300 mt-1">
                  This is a portable copy of Pulse. It will open from where it is now, so if that's a USB drive or another removable disk it won't start when the drive isn't plugged in.
                </span>
              )}
            </span>
          </label>
        )}
      </MoreSettings>
    </section>
  )
}
