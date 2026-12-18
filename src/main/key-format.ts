/**
 * key-format.ts — recognising key formats written by a later Pulse, so this
 * version can say "made by a newer version of Pulse" instead of "wrong
 * password" or "damaged". Pure functions with no imports, kept out of auth.ts
 * so tests that mock auth.ts still get the real checks.
 *
 * The rule for later versions: a change to the key envelope raises its `v`,
 * and a new wrapping format for a slot gets the next prefix (`s2:`, `s3:`, …).
 * Legacy slots are bare `iv:tag:ciphertext` hex; `s1:` is scrypt (4.0).
 */

/** `s2:`, `s3:`, …: a wrapping format from a later version */
export function isNewerWrapFormat(wrapped: string): boolean {
  const m = /^s(\d+):/.exec(wrapped)
  return !!m && m[1] !== '1'
}

/** A 12-byte IV, 16-byte authentication tag and encrypted 64-character database key. */
export function hasPasswordSlotShape(wrapped: string): boolean {
  return /^(?:s1:)?[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]{128}$/.test(wrapped)
}

/** A key envelope (a backup's key-envelope.json) written by a later Pulse: a version above 1, or a slot in a later format */
export function isNewerKeyEnvelope(x: unknown): boolean {
  if (!x || typeof x !== 'object') return false
  const e = x as Record<string, unknown>
  if (typeof e.v === 'number' && Number.isInteger(e.v) && e.v > 1) return true
  return [e.wrapped_db_key_password, e.wrapped_db_key_recovery].some(w => typeof w === 'string' && isNewerWrapFormat(w))
}
