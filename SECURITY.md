# Security Policy

## Supported Versions

| Version | Supported |
|-|-|
| `4.0.x` | Yes |
| `< 4.0` | No (please upgrade to `4.0.0+`) |

Pulse 3 can't open backups made by Pulse 4, or a computer's sign-in once Pulse 4 has unlocked it, and reports "Incorrect password" if you try. Use Pulse 4 on every computer that shares backups, and keep a backup made by Pulse 3 before upgrading if you might need to go back.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities in public GitHub issues.

Please email **baringasoft@tuta.com** with **SECURITY** in the subject. Include the following details.

1. A clear description of the issue and its impact
2. Steps to reproduce (using synthetic/sample data only — never attach real customer, client, tenant, or staff records)
3. The Pulse version and operating system (`Windows` / `Linux` / `macOS`)

We acknowledge security reports within 72 hours and coordinate fixes before public disclosure.

---

## What Pulse protects

Pulse is an offline-first desktop application licensed under `GPL-3.0-only`. Anyone using an unlocked window can access the whole workspace. Press **Ctrl+L** before stepping away.

- **Records and attachments** live in a local database encrypted with SQLCipher 4 (`AES-256`, `HMAC-SHA512`). Pulse generates a random 256-bit database key and keeps SQLite temporary tables in memory.
- **Opened attachments** need a readable copy for the external viewer. Pulse tries to remove that copy after ten minutes and on lock, quit and startup. A viewer may keep the file open or save its own copy. Protect exports, printouts and copied text separately. See [Privacy](PRIVACY.md).
- **Automatic locking** defaults to 15 minutes of inactivity and cannot be switched off. Pulse also locks when the system reports sleep or a screen lock. A restore in progress can delay locking briefly. Locking closes the database, clears the active key and attempts to clear the clipboard. Clipboard history may remain.

## Passwords and recovery

Your password and optional 28-character recovery key can each unlock the database key. A password hint is visible before sign-in. Keep secrets and identifying details out of it. BaringaSoft cannot reset your password or retrieve your records.

Pulse uses `AES-256-GCM` to wrap the database key. New credentials use `scrypt` (`N = 65536`, `r = 8`, `p = 1`, 64 MiB of working memory). Older credentials using `PBKDF2-HMAC-SHA256` (600,000 rounds) still work. Pulse upgrades the password wrapping on successful password unlock and the recovery wrapping when you make a new recovery key.

When available, the operating system password vault adds protection to local sign-in details through Electron’s `safeStorage`. Without it, the hint may be stored in plain text. The database remains encrypted. If the vault protected an existing sign-in, try the original computer and user account and check that the vault is unlocked.

A portable `.pulse-backup` includes a copy of the wrapped key. Keep older backups secure because the password or recovery key in use when you made them still works on those files. After changing either, save and test a fresh backup.

## Network and app isolation

- **Update checks** request `latest.json` from GitHub. GitHub receives connection details including your IP address. Pulse sends no workspace contents. Turn off automatic checks in **Settings → About**. Pulse uses Chromium’s TLS settings. There are no Pulse accounts, analytics or telemetry.
- **Cloud copies** use an encrypted `.pulse-backup` file in a folder your own sync app uploads. Direct Google Drive backup is not in Pulse 4.0. If an earlier test build stored a Google Drive sign-in, Pulse forgets it on the next unlock or **Erase everything** and tries to revoke the token with Google.
- **Renderer windows** run with `contextIsolation: true`, `sandbox: true` and `nodeIntegration: false`. The preload bridge restricts which channels the window can use. The main process checks the sender’s origin and frame.

## Release verification

Releases include SHA-256 checksums in `SHA256SUMS.txt`. Windows builds are distributed without a paid Microsoft Authenticode certificate. If SmartScreen warns you, stop and verify the source and checksum before opening the file. Ask your IT team if unsure.
