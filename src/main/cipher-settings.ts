/**
 * cipher-settings.ts — the SQLCipher 4 settings every Pulse database is
 * opened with, set BEFORE the key.
 *
 * SQLite3 Multiple Ciphers applies cipher settings when the key is set; a
 * setting made after the key doesn't change how the file is read (checked:
 * kdf_iter=64000 after the key still opens a 256,000 database, before it
 * doesn't). Until 4.0 Pulse set them after the key, and three of them under
 * SQLCipher's own names (cipher_page_size, cipher_hmac_algorithm,
 * cipher_kdf_algorithm), which this driver doesn't know and ignores. So the
 * values in force were the driver's defaults for the sqlcipher scheme
 * (security sweep N1). Those defaults are exactly what is pinned here, under
 * the driver's own names, so every database made before opens unchanged and
 * a change of defaults in a later driver can't silently change new ones.
 * tests/cipher-settings.test.ts holds both: a database made the old way
 * opens with these, and these are the defaults.
 *
 * `legacy=0` is the driver's current SQLCipher format; `legacy=4` is NOT the
 * same file format here and doesn't open Pulse's databases.
 */

export const CIPHER_SETTINGS = [
  "cipher='sqlcipher'",
  'legacy=0',
  'kdf_iter=256000',
  'fast_kdf_iter=2',
  'hmac_use=1',
  'hmac_pgno=1',
  'hmac_salt_mask=58',
  /** 2 = SHA-512 */
  'kdf_algorithm=2',
  'hmac_algorithm=2',
  'plaintext_header_size=0',
] as const

/** Set them on a connection that has no key yet */
export function applyCipherSettings(db: { pragma: (sql: string) => unknown }): void {
  for (const p of CIPHER_SETTINGS) db.pragma(p)
  // Not a cipher setting, but it belongs on every connection for the same
  // reason: the cipher doesn't cover SQLite's temporary files, so they stay in
  // memory. Here it also reaches the read-only connections that check or
  // preview a backup, not just the open database.
  db.pragma('temp_store = MEMORY')
}
