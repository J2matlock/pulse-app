import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { configureSpellchecker, spellcheckAllowed, NO_DICTIONARY_DOWNLOADS } from '../src/main/spellcheck'

// AUDIT-018: on Windows and Linux Chromium downloads Hunspell dictionaries from
// Google's CDN. Pulse makes no request of its own beyond the update check (and Google Drive backup once connected).
describe('spellchecker setup', () => {
  function mockSession() {
    return { setSpellCheckerEnabled: vi.fn(), setSpellCheckerLanguages: vi.fn(), setSpellCheckerDictionaryDownloadURL: vi.fn() }
  }

  it.each(['linux', 'win32'] as const)('turns the spellchecker off on %s', (platform) => {
    const ses = mockSession()
    configureSpellchecker(ses, platform)
    expect(ses.setSpellCheckerEnabled).toHaveBeenCalledWith(false)
    expect(spellcheckAllowed(platform)).toBe(false)
    // Off is not enough: Chromium fetches the dictionaries on its list either way
    expect(ses.setSpellCheckerLanguages).toHaveBeenCalledWith([])
    expect(ses.setSpellCheckerDictionaryDownloadURL).toHaveBeenCalledWith(NO_DICTIONARY_DOWNLOADS)
    expect(new URL(NO_DICTIONARY_DOWNLOADS).hostname).toBe('127.0.0.1')
    expect(NO_DICTIONARY_DOWNLOADS.endsWith('/')).toBe(true)
  })

  it('keeps the native spellchecker on macOS, which never downloads dictionaries', () => {
    const ses = mockSession()
    configureSpellchecker(ses, 'darwin')
    expect(ses.setSpellCheckerEnabled).toHaveBeenCalledWith(true)
    expect(spellcheckAllowed('darwin')).toBe(true)
    expect(ses.setSpellCheckerLanguages).not.toHaveBeenCalled()
    expect(ses.setSpellCheckerDictionaryDownloadURL).not.toHaveBeenCalled()
  })

  it('is wired into the main process before the window opens', () => {
    const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    const configure = src.indexOf('configureSpellchecker(session.defaultSession, process.platform)')
    const firstWindow = src.indexOf('  createWindow()\n')
    expect(configure).toBeGreaterThan(-1)
    expect(firstWindow).toBeGreaterThan(configure)
    expect(src).toContain('spellcheck: spellcheckAllowed(process.platform)')
    // It is the first thing done with the session (the download starts right after the session is made)
    const whenReady = src.indexOf('app.whenReady().then(')
    const firstSession = src.indexOf('session.defaultSession', whenReady)
    expect(src.slice(firstSession - 'configureSpellchecker('.length, firstSession)).toBe('configureSpellchecker(')
    expect(src.indexOf("protocol.handle('app'", whenReady)).toBeGreaterThan(configure)
  })
})
