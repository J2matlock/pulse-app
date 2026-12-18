/** Update and cloud-folder wording fits the computer Pulse runs on (audit X-40, N-25, F-36). */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../src/renderer/utils/safeInvoke', () => ({ safeInvoke: vi.fn() }))

import { updateText, cloudFolderAdvice, dataFolderWarningTitle, toPlatform } from '../../../src/renderer/utils/platformText'
import { detectUnsafeWindowsFolder } from '../../../src/shared/cloudSync'
import { WINDOWS_BUILD_SIGNED } from '../../../src/shared/buildSigning'

describe('updateText', () => {
  it('talks about the .exe and PulseData only on Windows', () => {
    const win = updateText('win32')
    if (WINDOWS_BUILD_SIGNED) {
      expect(win.steps.join(' ')).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
    } else {
      expect(win.steps.join(' ')).toMatch(/Windows protected your PC/)
      expect(win.steps.join(' ')).toMatch(/stop and ask for help/i)
    }
    const verify = win.steps.findIndex(step => /verify the source and checksum/i.test(step))
    expect(verify).toBeGreaterThanOrEqual(0)
    expect(verify).toBeLessThan(win.steps.findIndex(step => /replace just the old/i.test(step)))
    expect(win.dataNote).toMatch(/PulseData/)
    for (const p of ['darwin', 'linux', 'other', null] as const) {
      const t = updateText(p)
      const all = [t.banner, ...t.steps, t.dataNote].join(' ')
      expect(all).not.toMatch(/\.exe|PULSE\.exe|PulseData|Windows/)
    }
  })

  it('gives Mac and Linux their own steps', () => {
    expect(updateText('darwin').steps.join(' ')).toMatch(/Applications/)
    expect(updateText('linux').steps.join(' ')).toMatch(/AppImage/)
  })

  it('maps unknown platforms to the plain wording', () => {
    expect(toPlatform('freebsd')).toBe('other')
    expect(toPlatform('win32')).toBe('win32')
  })
})

describe('cloudFolderAdvice', () => {
  it('says what to do, naming the service', () => {
    expect(cloudFolderAdvice('OneDrive', 'win32')).toMatch(/inside OneDrive.*move Pulse and its PulseData folder/)
    expect(cloudFolderAdvice('Dropbox', 'darwin')).not.toMatch(/PulseData|C:\\/)
  })

  it('gives clear Windows move and Desktop shortcut instructions for Downloads and Temp', () => {
    expect(cloudFolderAdvice('Downloads', 'win32')).toMatch(/inside your Downloads folder.*C:\\Pulse.*Desktop \(create shortcut\)/)
    expect(cloudFolderAdvice('Temp', 'win32')).toMatch(/inside a temporary folder.*C:\\Pulse/)
    expect(dataFolderWarningTitle('Downloads')).toBe('Pulse is running inside your Downloads folder')
    expect(dataFolderWarningTitle('Downloads', true)).toBe('Your backup is restored, inside your Downloads folder')
    expect(dataFolderWarningTitle('Temp')).toBe('Pulse is running inside a temporary folder')
    expect(dataFolderWarningTitle('Temp', true)).toBe('Your backup is restored, inside a temporary folder')
    expect(dataFolderWarningTitle('OneDrive')).toBe('Your data is in a synced folder')
  })
})

describe('detectUnsafeWindowsFolder', () => {
  it('flags portable PulseData inside Downloads or Windows Temp, never C:\\Pulse or Linux /tmp', () => {
    expect(detectUnsafeWindowsFolder('C:\\Users\\Bob\\Downloads\\PulseData\\pulse.db')).toBe('Downloads')
    expect(detectUnsafeWindowsFolder('C:\\Users\\Bob\\Downloads\\Pulse\\PulseData\\pulse.db')).toBe('Downloads')
    expect(detectUnsafeWindowsFolder('C:\\Users\\Bob\\AppData\\Local\\Temp\\7zO123\\PulseData\\pulse.db')).toBe('Temp')
    expect(detectUnsafeWindowsFolder('C:\\Pulse\\PulseData\\pulse.db')).toBeNull()
    expect(detectUnsafeWindowsFolder('/tmp/pulse-test/PulseData/pulse.db')).toBeNull()
  })
})
