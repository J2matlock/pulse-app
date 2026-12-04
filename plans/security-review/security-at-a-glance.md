# Pulse — Security at a Glance

*For supervisors and IT staff deciding whether a team member may use Pulse with client information.*

**Pulse is a caseload tracker that runs entirely on one computer. BaringaSoft never sees, stores, or receives your clients' information.**

### Where the data lives
- On the worker's computer: one encrypted file, plus encrypted backups in folders the worker chooses.
- There are no accounts and no telemetry. Pulse sends no client information to BaringaSoft or anyone else, and nothing leaves the computer unencrypted. A backup goes to a cloud folder only if the worker picks one as the second place for backups; that copy is encrypted, and the sync service, not Pulse, copies it. Pulse doesn't sign in to any cloud service itself.
- A computer that used attached documents in Pulse version 1 may still hold those old files, unencrypted. Settings → Security says so, shows where they are and can remove them; "Erase everything" removes them too.

### How it's protected
- **Encrypted at rest:** the entire database uses AES-256 (SQLCipher 4). A stolen laptop or a copied file shows nothing without the password.
- **Password-protected:** at least 12 characters, and common passwords are refused. The password unlocks an encryption key; the key itself is never stored in readable form. After repeated wrong passwords, unlocking is paused, and the worker is told about wrong attempts at their next unlock.
- **Locks itself:** after inactivity (15 minutes by default, never longer than 2 hours) and immediately when the computer sleeps or the screen locks: the key is wiped and the window cleared at once, without waiting for any backup copy. The clipboard is emptied on lock; a clipboard history tool (like Windows' Win+V) keeps its own copies, so turn that off if you copy sensitive text.
- **Recovery key:** a printable key lets the worker regain access if they forget the password. Without the password or recovery key, nobody can open the data, including BaringaSoft.
- **Backups are encrypted, too**, and can be restored on a replacement computer with the password or recovery key. Pulse 3 can't open backups made by Pulse 4, so every computer that shares backups needs Pulse 4.
- **Files on records** (scans, photos, PDFs) are stored inside the encrypted database and backed up with it. Only documents and pictures are accepted, checked by content. A file opened for viewing is copied to a private folder that is emptied when Pulse locks or closes; the program that shows it may keep its own copy or a recent-files entry.
- **Background mode** (off by default): closing the window locks Pulse and leaves a tray icon so reminders still arrive. While locked, only counts and appointment times held in memory are used; names are never read, and nothing about it is written to disk.
- **Tamper-evident:** the encrypted data is authenticated; changes made to the data file outside Pulse are detected (putting back an older copy of the whole file is not).

### What it connects to
On its own, only one thing, over HTTPS, and it sends no client data:
- **Update check:** it reads a version number from our public release page. Nothing is sent. It can be turned off in Settings → About.
- **No direct cloud sign-in:** direct Google Drive backup (Pulse signing in to Google Drive itself) is not in Pulse 4.0. A copy reaches Google Drive, OneDrive or Dropbox only through a folder that service's app syncs, already encrypted.
- The update check uses Chromium's standard TLS 1.3; post-quantum key exchange is used only when the server supports it, and Pulse doesn't enforce it.
- **Unsigned Windows builds:** Windows releases are not signed with a paid Microsoft certificate, so Microsoft SmartScreen may warn on first open ("More info" → "Run anyway"). Every release publishes `SHA256SUMS.txt` checksums alongside the public source code.

### Records integrity
- Changes to client information keep their earlier values (the last 50 changes per field).
- Case notes keep every earlier version when edited. After 15 minutes a note can't be deleted, only voided (kept in the record, hidden).
- An activity timeline records completions, archive and restore, and other events per client.

### What stays the agency's responsibility
- Your HIPAA program and risk analysis (this page and our safeguards map can feed into it).
- The computer itself: OS login, full-disk encryption (BitLocker or FileVault), screen lock, physical security.
- Where exported PDFs and CSVs, and saved copies of attached files, are kept. These are ordinary files and are not encrypted.
- Where backups are kept. They are encrypted, but someone with a backup file can keep guessing the password offline, so a long password matters.
- Deleting: "Erase everything" deletes Pulse's files, it doesn't shred them; full-disk encryption protects what's left on the disk.
- Template files (Settings → Words & features → "Save my setup as a template file…") hold the setup: lists, columns, choices, rules, checklists, forms, letters, reports, help notes and words. No records or notes are included, but anything typed into the setup itself (a name in a letter, a help note or a dropdown choice) goes with it.

### Business associate agreement
BaringaSoft never receives, stores or sends the data Pulse holds. A software maker with no access to the data is generally not a business associate, but your privacy or compliance officer decides whether a BAA is needed for your situation.

### More detail
- Safeguard-by-safeguard map: *HIPAA Safeguards Map*
- Technical design: *Security & Architecture Brief*
- Questions: baringasoft@tuta.com
