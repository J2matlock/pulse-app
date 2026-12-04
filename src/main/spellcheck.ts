// Chromium's spellchecker on Windows and Linux uses Hunspell dictionaries that
// it downloads from Google's CDN. Pulse promises no network request of its own
// beyond the update check, so the spellchecker is turned off there. macOS uses
// the OS spellchecker and never downloads anything, so it stays on.
//
// Turning the spellchecker off is not enough by itself: a new profile starts
// with the computer's language in its dictionary list, and Chromium fetches
// that dictionary as soon as the session exists, enabled or not (a fresh 4.0
// build was seen downloading en-US-10-1.bdic at start-up). So the list is
// emptied as well, and the download address is pointed at this computer, where
// nothing answers, in case a later Chromium finds another reason to ask.

type SpellcheckSession = {
  setSpellCheckerEnabled(enable: boolean): void
  setSpellCheckerLanguages(languages: string[]): void
  setSpellCheckerDictionaryDownloadURL(url: string): void
}

/** Where a dictionary download would go if Chromium still tried one: this computer's discard port, so nothing leaves it. */
export const NO_DICTIONARY_DOWNLOADS = 'https://127.0.0.1:9/'

export function spellcheckAllowed(platform: NodeJS.Platform): boolean {
  return platform === 'darwin'
}

/**
 * Apply the platform's spellchecker setting to a session. Call it in the same
 * turn as the first use of the session, before anything is awaited: the
 * dictionary download starts a moment after the session is made.
 */
export function configureSpellchecker(ses: SpellcheckSession, platform: NodeJS.Platform): void {
  const allowed = spellcheckAllowed(platform)
  if (!allowed) {
    // First the address, so a download already on its way has nowhere to go
    ses.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARY_DOWNLOADS)
    ses.setSpellCheckerLanguages([])
  }
  ses.setSpellCheckerEnabled(allowed)
}
