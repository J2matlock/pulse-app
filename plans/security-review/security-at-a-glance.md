# Pulse — Security at a Glance

*For supervisors and IT staff deciding whether a team member may use Pulse with client information.*

**Pulse stores work on one computer. It does not send client records to BaringaSoft.**

### Where the data lives
- Pulse stores records in an encrypted database. Some settings are separate. The password hint is visible on the lock screen.
- There are no accounts or telemetry. A sync service such as Google Drive or OneDrive can upload files in any folder it watches. Keep the live Pulse data folder outside synced folders. A synced folder can be used for encrypted backups. Protect printed and exported copies separately.
- A computer that used attached documents in Pulse version 1 may still hold those old files, unencrypted. Settings → Security says so, shows where they are and can remove them; "Erase everything" removes them too.

### How it's protected
- **Encrypted at rest:** the entire database uses AES-256 (SQLCipher 4). Keep the password and optional recovery key separate from the device and backups.
- **Password-protected:** at least 12 characters, and common passwords are refused. The password unlocks an encryption key; the key itself is never stored in readable form. After repeated wrong passwords, unlocking is paused, and the worker is told about wrong attempts at their next unlock.
- **Locks itself:** after inactivity (15 minutes by default, never longer than 2 hours) and immediately when the computer sleeps or the screen locks: the key is wiped and the window cleared at once, without waiting for any backup copy. Pulse tries to clear the clipboard on lock. Clipboard history can keep copies.
- **Recovery key:** a printable key lets the worker regain access if they forget the password. BaringaSoft cannot reset a password or supply a lost recovery key.
- **Backups are encrypted, too**, and can be restored on a replacement computer with the password or recovery key from when the backup was made. Pulse 3 can't open backups made by Pulse 4, so every computer that shares backups needs Pulse 4.
- **Files on records** (scans, photos, PDFs) are stored inside the encrypted database and backed up with it. For viewing, Pulse makes an unencrypted copy in a private folder in the computer's temporary files folder. If that location is unavailable, it uses the private `tmp-open` folder in the Pulse data folder. A sync service watching either folder could upload that copy. Pulse tries to remove it after 10 minutes and when it locks, quits or starts. An open viewer may block removal or keep its own copy or recent-files entry.
- **Background mode** (off by default): closing the window locks Pulse and leaves a tray icon so reminders still arrive. While locked, Pulse uses reminder counts and appointment times held in memory. Notifications can stay in the computer's notification history.
- **Tamper-evident:** the encrypted data is authenticated; changes made to the data file outside Pulse are detected (putting back an older copy of the whole file is not).

### What it connects to

- **Update check:** it reads a version number from our public release page. GitHub sees connection details, including the IP address. The request contains no workspace contents. It can be turned off in Settings → About.
- **No direct cloud sign-in:** direct Google Drive backup (Pulse signing in to Google Drive itself) is not in Pulse 4.0. A copy reaches Google Drive, OneDrive or Dropbox only through a folder that service's app syncs, already encrypted.
- A test build’s earlier direct Google Drive sign-in is forgotten at the next unlock and Pulse asks Google to revoke access.
- **Unsigned Windows builds** are not signed with a paid Microsoft certificate. If SmartScreen warns you, stop and verify the source and checksum against `SHA256SUMS.txt`. Ask your IT team if unsure.

### Records integrity
- Cell history shows up to 50 recent changes per field. Older values can be removed under Settings → Data.
- Case notes keep every earlier version when edited. After 15 minutes a note can't be deleted, only voided (kept in the record, hidden).
- An activity timeline records completions, archive and restore, and other events per client.

### What stays the agency's responsibility
- Your HIPAA program and risk analysis.
- The computer itself: OS login, full-disk encryption (BitLocker or FileVault), screen lock, physical security.
- Where exported PDFs and CSVs, and saved copies of attached files, are kept. These are ordinary files and are not encrypted.
- Where backups are kept. They are encrypted, but someone with a backup file can keep guessing the password offline, so a long password matters.
- Deleting: "Erase everything" deletes Pulse's files, it doesn't shred them; full-disk encryption protects what's left on the disk.
- Template files (Settings → Words & features → "Save my setup as a template file…") hold the setup: lists, columns, choices, rules, checklists, forms, letters, reports, help notes and words. No records or notes are included, but anything typed into the setup itself (a name in a letter, a help note or a dropdown choice) goes with it.

### Business associate agreement
Your privacy office should review the actual data flow, including support and backup providers, and determine which agreements are needed. Do not send personal records to BaringaSoft.

### More detail
- [Security and architecture brief](../SECURITY_ARCHITECTURE_BRIEF.md)
- Questions: baringasoft@tuta.com
