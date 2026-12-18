/**
 * Words that depend on the computer Pulse runs on (audit X-40, N-25, F-36).
 * Pulse ships as a portable .exe on Windows, a .dmg on Mac and an AppImage on
 * Linux, so "replace PULSE.exe" is only true on Windows.
 */
import { useEffect, useState } from 'react'
import { WINDOWS_BUILD_SIGNED } from '../../shared/buildSigning'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from './safeInvoke'

export type Platform = 'win32' | 'darwin' | 'linux' | 'other'

export function toPlatform(p: string | undefined | null): Platform {
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

let cached: Platform | null = null

/** The platform, from the main process; null until known */
export function usePlatform(): Platform | null {
  const [platform, setPlatform] = useState<Platform | null>(cached)
  useEffect(() => {
    if (cached) return
    let alive = true
    void safeInvoke(IPC.APP_GET_INFO).then(res => {
      if (!res.ok) return
      cached = toPlatform(res.data.platform)
      if (alive) setPlatform(cached)
    })
    return () => { alive = false }
  }, [])
  return platform
}

export interface UpdateText {
  /** One line for the update banner */
  banner: string
  /** Numbered steps for Settings > About */
  steps: string[]
  /** Where the data lives, and that updating doesn't touch it */
  dataNote: string
}

export function updateText(platform: Platform | null): UpdateText {
  switch (platform) {
    case 'win32':
      return {
        banner: 'Back up first. Download and verify the new Pulse file before replacing the old one.',
        steps: [
          'Back up your work. Click "Download update" above and save the new file.',
          WINDOWS_BUILD_SIGNED
            ? 'Verify the source and checksum against SHA256SUMS.txt. Check that the file is Authenticode-signed by BARINGASOFT LLC.'
            : 'This build is unsigned. Verify the source and checksum against SHA256SUMS.txt. If SmartScreen says “Windows protected your PC”, stop and ask for help.',
          'Once verified, close Pulse. Replace just the old PULSE.exe and open the new one.',
        ],
        dataNote: 'Keep the PulseData folder next to PULSE.exe. It holds your work. Leave it in place when you replace the program.',
      }
    case 'darwin':
      return {
        banner: 'Download it, close Pulse, and drag the new Pulse into Applications. Your data stays where it is.',
        steps: [
          'Click "Download update" above and open the file that downloads.',
          'Close Pulse.',
          'Drag Pulse into your Applications folder, and choose Replace.',
          'Open Pulse from Applications.',
        ],
        dataNote: 'Your data is kept in its own folder on this Mac, apart from the app. Make a backup before updating.',
      }
    case 'linux':
      return {
        banner: 'Back up first. Download and verify the new AppImage before opening it.',
        steps: [
          'Back up your work. Click "Download update" above and save the new .AppImage file.',
          'Verify the source and checksum against SHA256SUMS.txt before opening it.',
          'Close Pulse.',
          'Put the new file where you keep Pulse, and allow it to run as a program (right-click, Properties, Permissions).',
          'Open the new file. You can delete the old one.',
        ],
        dataNote: 'Your data is kept in its own folder on this computer, apart from the app. Keep a backup while you check the new version.',
      }
    default:
      return {
        banner: 'Download the new version, close Pulse, and open the new one. Your data stays where it is.',
        steps: [
          'Click "Download update" above.',
          'Close Pulse.',
          'Open the new version in place of the old one.',
        ],
        dataNote: 'Your data is kept apart from the app. Make a backup before updating.',
      }
  }
}

export function dataFolderWarningTitle(warning: string, restored = false): string {
  if (warning === 'Downloads') {
    return restored
      ? 'Your backup is restored, inside your Downloads folder'
      : 'Pulse is running inside your Downloads folder'
  }
  if (warning === 'Temp') {
    return restored
      ? 'Your backup is restored, inside a temporary folder'
      : 'Pulse is running inside a temporary folder'
  }
  return restored ? 'Your backup is restored, into a synced folder' : 'Your data is in a synced folder'
}

/** What to do when Pulse's data folder sits in a folder that a cloud service syncs, Downloads, or Temp */
export function cloudFolderAdvice(service: string, platform: Platform | null): string {
  if (service === 'Downloads' || service === 'Temp') {
    const where = service === 'Downloads' ? 'your Downloads' : 'a temporary'
    return `Pulse is running inside ${where} folder, where files are easy to delete by mistake. Close Pulse, move PULSE.exe and its PulseData folder together into C:\\Pulse, and right-click PULSE.exe and choose "Send to" → "Desktop (create shortcut)".`
  }
  const move = platform === 'win32'
    ? 'Close Pulse, move Pulse and its PulseData folder to a folder that isn\'t synced (for example C:\\Pulse), and open Pulse from there.'
    : 'Ask whoever looks after this computer to keep Pulse\'s data folder out of the synced folder.'
  return `Pulse's data folder is inside ${service}. Syncing can damage the encrypted data while Pulse is open. ${move}`
}
