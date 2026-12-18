const WIN_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*|$)/i

/** Keep the exact path from the picker, including on case-sensitive drives. */
export function isPulseBackupPath(path: string): boolean {
  return /\.pulse-backup$/i.test(path)
}

export function withPulseBackupExtension(path: string): string {
  return isPulseBackupPath(path) ? path : path + '.pulse-backup'
}

/**
 * A default file name for a save dialog that keeps accented and non-Latin
 * letters ("José Núñez", "Ольга"). Only characters that Windows, macOS or
 * Linux refuse in a file name are removed.
 */
export function safeFileName(name: string, fallback = 'contact'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    // Windows drops trailing dots and spaces, which can collide with another file.
    .replace(/[. ]+$/, '')
  if (!cleaned) return fallback
  return WIN_RESERVED_NAME_RE.test(cleaned) ? `_${cleaned}` : cleaned
}

/**
 * A workspace word as part of a default file name: "contact requirements" →
 * "contact-requirements", so a save dialog says "provider-directory.pdf" where
 * the workspace calls its contacts providers.
 */
export function fileWord(word: string, fallback: string): string {
  return safeFileName(word, fallback).replace(/ /g, '-')
}
