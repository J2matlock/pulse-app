# Pulse 4.0 security and architecture brief

For IT and procurement review · December 18, 2026 · [Source](https://github.com/J2matlock/pulse-app) · [Report a security concern](../SECURITY.md)

## 1. Scope and data flow

Pulse is an offline-first Electron desktop application for tracking records and deadlines. One person works in a local workspace at a time. A shared computer does not gain separate Pulse roles, permissions or individual audit identities. Everyday mode hides setup controls to reduce mistakes. Anyone with access to the open workspace can turn those controls back on.

| Component | Data and boundary | Check in source |
| --- | --- | --- |
| Renderer | React views display the open workspace. UI state and some unfinished form drafts can live in memory across a lock. | [App](../src/renderer/App.tsx), [form drafts](../src/renderer/utils/formDrafts.ts) |
| Preload | The isolated bridge exposes a limited set of operations and events. | [Preload](../src/preload/index.ts) |
| Main process | Verifies the calling frame, validates operation arguments, opens the local database, handles files, printing and permitted links. | [IPC helpers](../src/main/ipc/ipc-utils.ts), [handler definitions](../src/main/ipc/ipc-define.ts) |
| Database | SQLite with encryption, including current attachments. Temporary SQLite query data stays in memory. | [Database](../src/main/database.ts), [cipher settings](../src/main/cipher-settings.ts) |
| Settings | Preferences, credential metadata and wrapped keys are separate from the database. Treat password hints as public on the lock screen. | [Private files](../src/main/private-files.ts), [authentication](../src/main/auth.ts) |
| Outside the database | The clipboard, print spooler, exported reports, spreadsheet files and copies opened in other viewers may contain readable information. | [Privacy](../PRIVACY.md), [attachment files](../src/main/attachment-files.ts) |

The Windows portable build normally keeps `PulseData` beside `PULSE.exe`. The folder and executable are separate. Linux builds use the application data directory. Verify the actual data and backup locations on the deployment device. Do not place a live database on a shared drive for simultaneous editing.

## 2. Device and credential protection

- The main process creates a random 256-bit database key. Pulse uses the SQLCipher scheme in `better-sqlite3-multiple-ciphers`. The driver settings are explicit, including page authentication with SHA-512. A 256,000-iteration database setting is separate from the password wrapping described below.
- A password-derived key wraps the database key with AES-256-GCM. New slots use scrypt with N = 65,536, r = 8 and p = 1. Older PBKDF2-SHA256 slots with 600,000 iterations remain readable. Unlocking with an old password upgrades its slot. An optional recovery key protects a separate copy. Where available, OS credential protection adds a local layer. Check the actual platform and account configuration.
- New passwords require 12 characters or more and reject some common choices. Pulse uses bcrypt for password checks and pre-hashes passwords over 72 bytes. Wrong attempts can delay further sign-ins. This local delay cannot prevent someone from guessing offline against a copied backup. Use a long, unique passphrase.
- Anyone with a usable recovery key can regain access. Store it separately. Pulse cannot provide a replacement password for a locked workspace. Old backup files may still open with their original credentials after a password or key change. Restrict access to previous copies.
- The idle timeout defaults to 15 minutes with a maximum of two hours. The app responds to supported sleep and OS lock events. It closes the database, overwrites its active key buffer and tries to clear the clipboard. JavaScript strings, process memory, clipboard history, other applications and the operating system may retain information. Use a locked OS account and full-disk encryption.
- On Unix, Pulse requests owner-only access for private files and directories. Check actual permissions, ACLs, backup destinations and removable media in the target environment. Deleting a file is not secure erasure.

## 3. Files, imports and backups

**Storage and viewing.** Current attachments live in the encrypted database. To open one, Pulse checks the file type and writes a readable temporary copy in a private directory for the operating system’s viewer. It schedules cleanup after ten minutes and tries again on lock, quit and startup. File locks or another program’s cache can leave copies. Type checks cannot establish that a document is safe. Earlier Pulse 1 attachments may still exist as ordinary files. Settings → Security identifies these.

**Exports.** CSV, PDF, vCard and saved copies can contain personal information without encryption. Review a setup exported as a `.pulse` file too. It can contain identifying text in choices, rules, letters, examples or instructions. A setup file does not replace a backup.

**Recovery.** Pulse creates rolling backups and supports scheduled backups and portable `.pulse-backup` archives. These contain encrypted database contents. A portable key envelope permits recovery on another machine with the corresponding password or recovery key. Handle the archive as sensitive, including its metadata. Use a supported version of Pulse to check a backup and rehearse recovery on an isolated device before replacing a live workspace.

**Limits.** The restore path checks archive entries, sizes, integrity and database compatibility. A safety copy and staged replacement reduce the risk of losing the original. File errors, power loss, unavailable drives and simultaneous edits can still interrupt work. Protect an independent copy before a restore or setup update. See [backup logic](../src/main/backup.ts) and [key transitions](../src/main/key-switch.ts).

## 4. Network and delivery

The application does not require a hosted account, analytics or crash reporting. The optional update check reads public version information from GitHub over HTTPS. The request sends no workspace contents. GitHub receives normal connection details including the IP address. Disable checking in Settings → About. Updates require a manual installation decision. Links opened by the user are handled by the browser.

Direct Google Drive backup is not in Pulse 4.0. If an earlier test build saved a Google Drive sign-in, the next unlock forgets that sign-in and attempts to revoke the token with Google. Erasing data also attempts revocation. A user can choose a synced folder for an encrypted backup. The separate sync client and its provider then handle the copy. Review that provider, the account, retention and access independently.

The public website, optional business setup requests, payment processing and email are separate services. Do not submit production records, passwords, recovery keys or backups through those channels. See [Privacy](../PRIVACY.md) for the form and order data flow.

Check the release’s signing status, download source and published SHA-256 checksums before distributing it. A checksum from the same source helps identify a changed download but does not independently prove the publisher's identity. The [release security notes](../SECURITY.md) describe this build. Follow your organization’s software approval process.

## 5. Desktop controls and limitations

- The packaged renderer uses the bundled `app://` protocol, context isolation and a sandbox. Node integration is disabled. The production CSP restricts scripts and connections to the application origin. Inline styles are permitted. See [main window setup](../src/main/index.ts) and [web contents guard](../src/main/web-contents-guard.ts). On Linux, Pulse uses Electron’s [native display selection](https://www.electronjs.org/docs/latest/breaking-changes#removed-electron_ozone_platform_hint-environment-variable) and keeps the GPU sandbox on. The [AppImage launcher](../build/AppRun) reports a possible policy block if Chromium cannot start. It does not weaken machine policy.
- Permission requests are denied by default. Navigation, window creation and external links are restricted. User-provided paths and file content need validation in the main process regardless of the renderer’s checks.
- The activity timeline, note versions and bounded cell history help correct mistakes. They do not provide a complete, independent or immutable audit log. Locking does not protect against a compromised operating system or someone using an unlocked session.
- Accessibility features include keyboard shortcuts, scaling, contrast options, reduced motion and focus management. Automated checks cover selected interactions. Test real users’ workflows with their assistive technology before relying on them. This brief makes no conformance or certification claim.

## 6. Review before regulated use

An organization must evaluate its intended workflow, applicable rules and supporting services. This brief cannot establish compliance, determine contractual obligations, authorize storage of regulated information or rule out incident reporting. Consult your privacy and security staff before use.

| Review area | Questions for the organization |
| --- | --- |
| Health information | Which administrative, physical and technical safeguards apply? Does this use require named users, access logging, a risk assessment or agreements with any service provider? See the [HHS Security Rule overview](https://www.hhs.gov/hipaa/for-professionals/security/laws-regulations/index.html). |
| Student information | Who can access the device, export records, receive reports or retain copies? Check [Department of Education FERPA guidance](https://studentprivacy.ed.gov/ferpa). |
| Substance use disorder records | Determine whether the records and intended disclosures fall within [42 CFR Part 2](https://www.hhs.gov/hipaa/for-professionals/regulatory-initiatives/fact-sheet-42-cfr-part-2-final-rule/index.html). Review consent, disclosure and retention requirements with qualified staff. |
| Loss or suspected exposure | Preserve evidence and follow the organization’s incident response process. Consider the state of the device, keys, readable copies, backups, recipients and applicable law. Encryption alone cannot settle the notification question. See [HHS breach notification guidance](https://www.hhs.gov/hipaa/for-professionals/breach-notification/index.html) where relevant. |

## 7. Materials for verification

Use the exact release revision. [package.json](../package.json) and the [lockfile](../package-lock.json) record dependencies. The repository includes a [CycloneDX inventory](../sbom.json), [license summary](../licenses.txt) and [third-party notices](../THIRD_PARTY_LICENSES.txt). The staging build installs locked production dependencies and compares them against the lockfile. Check the packaged application, native modules and platform-specific permissions on each target OS as well.

Questions or concerns can go to baringasoft@tuta.com. Use invented examples only. Follow [the reporting instructions](../SECURITY.md) for a security issue.
