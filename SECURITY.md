# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `4.0.x` | Yes |
| `< 4.0` | No (please upgrade to `4.0.0+`) |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities in public GitHub issues.

Instead, email **baringasoft@tuta.com** with:

1. A clear description of the issue and its impact
2. Steps to reproduce (using synthetic/sample data only — never attach real customer, client, tenant, or staff records)
3. The Pulse version and operating system (`Windows` / `Linux` / `macOS`)

We acknowledge security reports within 72 hours and coordinate fixes before public disclosure.

---

## Cryptographic & Process Isolation Summary

Pulse is an offline-first desktop application licensed under `GPL-3.0-only`. User records stay on the local machine unless the user explicitly exports them or configures offsite encrypted backups.

- **Encryption at rest (database & attached files):** SQLCipher 4 (`AES-256`, `HMAC-SHA512`) keyed with a cryptographically random 256-bit key (`crypto.randomBytes(32)`). Attached documents and images live inside the encrypted database rather than loose files on disk; temporary copies opened in external viewers are wiped on lock, quit, and startup.
- **Key wrapping & portable `.pulse-backup` envelopes:** The 256-bit database key is never stored in plaintext. New credentials and `.pulse-backup` envelopes wrap the database key with `AES-256-GCM` under a 256-bit key derived via **memory-hard `scrypt`** (`N = 65536, r = 8, p = 1` — `64 MiB` working memory) plus a `28-character` high-entropy recovery key (`~134 bits`). Local credential files are additionally wrapped with the operating system keychain (`Electron safeStorage`) when available. Legacy `v1–v3` `PBKDF2-HMAC-SHA256` (`600,000` rounds) slots continue unlocking seamlessly and upgrade on unlock.
- **Auto-lock & memory hygiene:** Pulse locks automatically on inactivity, sleep, or OS screen lock, clears the clipboard on lock, and zeroes unwrapped key buffers in memory (`crypto.randomFillSync`) when locking or rotating keys.
- **Network surface & TLS:** No accounts, analytics, or telemetry. On its own Pulse makes one kind of outbound connection: the GitHub `latest.json` update check (read-only, nothing sent; can be disabled in **Settings → About**). Direct Google Drive backup is off until the user connects it with their own Google OAuth client (none ships in the app); after that Pulse uploads the client-side encrypted `.pulse-backup` file to the user's Drive (daily while unlocked) and downloads it for test or restore, and during sign-in (OAuth PKCE in the system browser) it runs a short-lived listener bound to `127.0.0.1`. Record data never leaves the device unencrypted. Both use Chromium/BoringSSL `net.fetch` (`bypassCustomProtocolHandlers: true`): TLS 1.3, with hybrid post-quantum `X25519MLKEM768` key exchange when the server supports it (the server decides; Pulse doesn't enforce it).
- **Electron renderer sandboxing:** Renderer windows run with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, a strict preload channel allowlist, and main-process sender-origin + top-frame verification on every IPC handler.
- **Release verification:** Every release publishes SHA-256 checksums (`SHA256SUMS.txt`) alongside the public `GPL-3.0-only` source code. Windows builds are distributed without a paid Microsoft Authenticode certificate, so Windows Defender SmartScreen may prompt on first launch (**More info → Run anyway**). This sentence follows `WINDOWS_BUILD_SIGNED` in `src/shared/buildSigning.ts`, which `scripts/build-win.js` checks against the build and `tests/release-hygiene.test.ts` checks against this file.
