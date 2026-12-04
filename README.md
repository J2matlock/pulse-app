# Pulse

[![CI](https://github.com/J2matlock/pulse-app/actions/workflows/ci.yml/badge.svg)](https://github.com/J2matlock/pulse-app/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

**A free, open-source, private desktop tracker for everything with a deadline.** People, paperwork, vehicles, inspections, renewals, rentals, and jobs. Pulse runs entirely on your computer, works without the internet, and encrypts your data with your password.

Pulse started as a caseload tracker built by a care coordinator with 12+ years in human services. Version 4.0 starts clean so you can import an existing spreadsheet (Excel/CSV), build your own lists and rules from scratch, or open (or drag-and-drop) any `.pulse` setup file—and customize every word, column, board lane, form, letter, and report.

## Highlights

- **Deadlines that know your rules:** "90 days after intake", "every quarter", "every 5,000 miles or 6 months", "sessions left on this authorization", step-by-step milestones, business days, extensions, and "missing while blank" checks.
- **Colors that tell you what to do next:** green is on track, yellow is coming up, orange is due soon, red is overdue.
- **Table & Board views:** switch cleanly between a high-speed virtualized spreadsheet grid and a stage-based Kanban board with automatic stage moves.
- **Linked lists, one-step forms, letters & reports:** connect related lists (e.g., Customers → Jobs or Units → Payments), roll up totals and next-due dates automatically, fill forms that update linked records in one step, generate pre-filled letters with itemized tables, and print or export CSV/PDF/bookkeeper reports.
- **Built-in offline guide (Pip):** ask "How do I…?" in plain English, run interactive on-screen "Show me" walk-throughs, and build your setup step by step with zero cloud AI or external requests.
- **Four built-in themes:** Light, Dark, System, and a sleek, luminous **Bliss** theme—all with 15px+ readable text, 44px click targets, keyboard navigation, and high-contrast support.
- **Private & offline by design:** no accounts, no cloud lock-in, and no telemetry. Your database is encrypted at rest with SQLCipher (`AES-256`) and memory-hard `scrypt`-wrapped keys (`AES-256-GCM`), auto-locks on inactivity or sleep, and supports automatic local backups plus optional encrypted off-site copies. The usual off-site route is a folder your own sync app (Google Drive for Desktop, OneDrive, Dropbox) already syncs: Pulse only writes the encrypted file there. On its own, Pulse makes no network connection except an optional read-only update check (which can be turned off in Settings → About). The one other is opt-in: IT teams with their own Google OAuth app can connect Pulse straight to Google Drive, and Pulse then uploads the encrypted backup file there about once a day while it's unlocked; turning that off signs Pulse out of Google Drive, and the copies already there stay until you delete them. Connections use Chromium's TLS 1.3, with hybrid post-quantum key exchange (`X25519MLKEM768`) when the server supports it. Record data never leaves your computer unencrypted.

## Why Offline Desktop?

- **Zero remote SaaS attack surface:** Automated AI vulnerability scanners, credential-stuffing botnets, and multi-tenant cloud database breaches target internet-exposed web apps holding thousands of organizations' records in one honey-pot. Pulse opens no ports reachable from the network (direct Google Drive sign-in briefly listens on `127.0.0.1`, this computer only), exposes zero web logins or APIs, and holds zero central servers—remote attackers cannot probe or breach a cloud account that doesn't exist.
- **No off-season or per-seat subscription bleed:** Seasonal operations (campgrounds, marinas, winter storage, chimney/dock crews, community programs) and small offices never pay monthly rent while closed for the season or adding a front-desk helper.
- **Instant in metal barns, rural dead zones & outages:** Steel pole barns, waterfront sheds, field offices, and storm outages stall cloud apps; Pulse opens in under a second with zero internet signal.
- **Works forever—zero vendor lock-in:** With no license server, no account phone-home, `GPL-3.0-only` source code, and 1-click CSV/PDF exports, your workspace keeps running on your hardware indefinitely—even decades from now.
- **Everyday mode (hide setup tools):** One switch hides column definitions, formulas, rules, and other setup tools so front-desk staff, volunteers, or seasonal helpers can enter daily work and print notices without changing your setup by accident. It's a guard against slips, not a lock—anyone can switch it off again (and 100-step undo plus the soft-delete Trash still have your back).
- **Domain vocabulary instead of corporate CRM jargon:** Rename every screen to match your domain (*Clients, Tenants, Units, Horses, Drivers, Grants, Vessels*) and switch off any unused modules so the interface stays calm.
- **1-click bridge to physical paper & audit binders:** Go straight from a color-coded due item to a 100% pre-filled printable notice, itemized table letter, or complete PDF handoff packet with zero Word mail-merge setup.

## Full Capability Overview

Every capability below is unlocked in the free app and can be mixed, matched, or switched off per workspace (see the interactive overview at [baringasoft.com/features.html](https://baringasoft.com/features.html)):

### 1. Flexible Lists & 21 Smart Column Types
- **Structured everyday columns:** Text, Date, Number, Currency, Checkbox, Dropdown, Multi-Tag, Stage/Status, Phone, Email, Web URL, Street Address, and Rich Notes.
- **Connected sub-lists (`Linked Lists`):** Link parent and child lists (Customers ↔ Vehicles, Properties ↔ Leases ↔ Payments, Grants ↔ Deliverables) without fragile multi-tab formulas.
- **Live rollup / summary columns:** Automatically count, sum, average, or surface the earliest, latest, or next-due date across linked records—and attach deadline rules directly to date rollups.
- **Live formula columns & counters:** Automatic per-record math (`[Rate] * [Months] - [Paid]`), sequential **Auto-Number IDs** (continuing cleanly after imports), live **Age from Date of Birth**, **Days Until / Since** counters, and **Attached File Counts**.

### 2. Seven-Mode Deadline & Compliance Engine
- **Repeating intervals & relative dates:** Trigger every `N` days, weeks, months, or years from last completion, or `X` days before/after another date column.
- **Fixed calendar & fiscal schedules:** Monthly (e.g., 1st of the month), quarterly, or annual schedules with custom fiscal-year start months.
- **Meter & usage thresholds:** Alert every `N` miles, machine hours, cycles, or logged readings.
- **Activity quotas:** Require `N` visits, check-ins, or notes per week, month, or quarter and highlight records falling behind.
- **Multi-step escalation sequences:** Chain sequential milestones on one clock (e.g., *Day 5 Reminder → Day 15 Follow-Up → Day 30 Notice*).
- **Missing-info checks, conditions & extensions:** Flag blank required dates/paperwork, automatically **pause or hide rules** based on another column's value (e.g., *"Only while Status is Active"*), roll weekend/holiday due dates to working **business days**, and record **deadline extensions** with a written reason.

### 3. Six Ways to View & Work Through Your Day
- **Virtualized Table Grid:** Smoothly scrolls `5,000+` records with inline editing, multi-sort, grouping, row color labels, conditional formatting, bulk actions, right-click menus, and reusable **Saved Views**.
- **Visual Kanban Stage Board:** Drag cards across workflow lanes with 1-click stage filter pills and automatic stage actions (add checklists, stamp dates, or move lanes).
- **Full Record Profile Workspace:** Rich-text **Scratch Pad**, timestamped **Activity / Case Log** (with full edit history and voiding instead of silent deletion), **Checklists**, **Linked Items**, and **Encrypted Files**.
- **Morning Briefing Dashboard & Focus Mode:** Priority queue sorted by urgency, completion history, optional morning desktop reminder, and distraction-free **Focus Mode** (`Ctrl+Shift+F`) to step through due items one by one.
- **Calendar & Repeating Appointments:** Schedule one-off or recurring appointments alongside upcoming deadlines.
- **Outside Contacts Directory & Repeating Tasks:** Two-panel vendor/provider directory (categories, custom fields, interaction logs, record linking, and `.vcf` vCard import/export) plus repeating workspace tasks and weighted **Priority Scoring**.

### 4. One-Step Forms, Pre-Filled Letters & Printable Packets
- **One-step intake & update forms:** On-screen forms (also printable as blank clipboard forms for the field) that create linked records, pre-fill parent fields, stamp dates, and advance board stages on Save.
- **100% pre-filled letters & notices:** Rich-text document layouts pulling record fields, linked records, and **embedded line-item tables** straight to your printer or batch PDFs.
- **Reusable checklists & text snippets:** Apply multi-step checklists in one click and expand shorthand codes into standard paragraphs while typing notes.
- **Pinned reports, period summaries & handoff packets:** Save filtered/sorted reports, generate supervisor/period activity summaries, or export a single **Handoff Packet PDF** with everything about one record.

### 5. Built-In Time, Mileage & Custom Activity Numbers
- **Time, mileage & custom measures on notes:** Log billable minutes/units, miles driven, or custom quantities (labor hours, parts cost, gallons pumped) on activity entries and export clean period totals for your bookkeeper or CPA.

### 6. Encrypted File Vault, Custom Vocabulary & Everyday Mode
- **Encrypted in-app attachments:** Store PDFs, photos, scans, and Office/OpenDocument files inside the encrypted database (byte-sniffed for safety, auto-cleaned temp viewer).
- **Chameleon vocabulary & 20 module switches:** Rename *Records, Lists, Notes, Contacts,* and *Priority* to match your domain (*Tenants, Horses, Drivers, Grants, Clients*) and toggle off any unused modules without losing data.
- **Everyday mode (hide setup tools):** Hide column, rule, template, and other setup controls during front-desk use so helpers can enter daily work without changing your setup by accident. It isn't a lock: anyone using Pulse can switch it off.
- **Excel / CSV Import Wizard & `.pulse` updates:** Map spreadsheets cleanly, drag-and-drop `.pulse` setup files onto any window, and apply `.pulse` setup updates in place without losing live records.

### 7. Offline Pip Guide, Accessibility & Forgiving Undo
- **Pip built-in companion (`F1`):** `280+` plain-English guides, live Q&A introspecting *your* workspace's formulas/rules/forms, **"Show me"** screen pointers, and optional **"Do this step for me"** starter actions—100% offline.
- **Accessible by default:** `15px` minimum font size, `44px` click targets, `3px` high-contrast focus rings, zoom (`Ctrl+=/-`), Command Palette (`Ctrl+K`), `100-step` Undo/Redo, and soft-delete **Trash** for records and lists.

### 8. Vault-Grade Security & Three-Layer Verified Backups
- **SQLCipher `AES-256` + `64 MiB` `scrypt` key wrapping:** Paired with a 28-character paper recovery key, automatic idle lock (wiping keys from memory), and brute-force lockout.
- **Three-layer verified backups:** Rolling local auto-backups, scheduled backups, and 1-click portable `.pulse-backup` copies to any USB drive or synced cloud folder (Google Drive, OneDrive, Dropbox, Mega)—plus a **"Test my backup"** verifier and printable 1-page **Backup Plan**.

## Download

Get the latest release from the [releases page](https://github.com/J2matlock/pulse-releases/releases/latest) or [baringasoft.com](https://baringasoft.com).

- **Windows 10/11:** download `PULSE.exe` and run it. It is portable: your encrypted data stays in a `PulseData` folder beside it. Releases are not code-signed with a paid Microsoft certificate, so Windows Defender SmartScreen may show **"Windows protected your PC"** the first time you open it—click **More info → Run anyway** (you can verify your download against `SHA256SUMS.txt` or inspect and build the open-source code yourself).
- **Linux:** download the AppImage, mark it executable (`chmod +x`), and run it—or build from source below.
- **macOS:** macOS 13 (Ventura) or newer (build from source with `npm run package:mac`).

Every release publishes SHA-256 checksums in `SHA256SUMS.txt`. See [SECURITY.md](SECURITY.md) for cryptographic details and vulnerability reporting.

## Building from Source

You need Node.js 22 or newer and npm. The encrypted SQLite module (`better-sqlite3-multiple-ciphers`) ships prebuilt Node-API binaries for Windows, macOS, and Linux (`x64` and `arm64`; Linux requires glibc 2.35+), so a C++ compiler is only needed on other platforms.

```bash
git clone https://github.com/J2matlock/pulse-app.git
cd pulse-app
npm install
npm run dev          # run Pulse in development mode
```

Packaging installers:

```bash
npm run package:linux   # AppImage in dist/
npm run package:win     # Windows PULSE.exe (needs Inno Setup; on Linux under Wine: bash scripts/setup-innosetup.sh)
npm run package:mac     # macOS .dmg / .zip (on a Mac)
```

## Tests & Quality Gate

```bash
npm test             # full unit & renderer test suite (always use npm test, not bare vitest)
npm run typecheck    # TypeScript strict checks across main, renderer, and config
npm run lint         # ESLint + security & vocabulary checks
npm run gate         # typecheck + eslint --quiet + full test suite
npm run perf         # 5,000-record main-process & DataGrid performance benchmarks
npm run test:e2e     # Playwright end-to-end tests against the built Electron app
```

## Architecture

Built with Electron 44, React 19, TypeScript 5.9 (strict mode), Tailwind CSS 4, Zustand 5, TanStack Table/Virtual, and SQLite (`better-sqlite3-multiple-ciphers`).

- `src/main/` — Electron main process, SQLCipher database & migrations (`001–056`), auth/key wrapping, backups, exports, and typed IPC handlers (`src/main/ipc/`). The renderer never touches SQLite directly.
- `src/preload/` — Context-isolated preload bridge exposing only allowlisted IPC channels.
- `src/shared/` — Shared types, Zod schemas, deadline engine, `.pulse` v2.0 format validator, and offline help topics.
- `src/renderer/` — React views, reusable accessible UI primitives (`src/renderer/components/ui/`), Zustand stores, and CSS themes (`src/renderer/styles/`).

See [AGENTS.md](AGENTS.md) for the contributor and architecture guide.

## Contributing

Bug reports, ideas, accessibility improvements, and pull requests are welcome. Please open an issue first for large changes. Pulse is built for people who aren't tech-savvy, so plain English, 15px minimum readable text, 44px click targets, and full keyboard navigation are core requirements.

Found a security issue? Please email `baringasoft@tuta.com` with **"SECURITY"** in the subject instead of opening a public issue.

## Support Development

Pulse is 100% free and open source with no accounts, ads, or feature locks.

- **Sponsor independent development:** [GitHub Sponsors](https://github.com/sponsors/J2matlock) — voluntary sponsorships help fund annual Windows/macOS code-signing certificates and ongoing maintenance.
- **Ready-made business setups:** Everything Pulse does can be built from scratch inside the free app. If you run a small business and want a turnkey industry `.pulse` setup or custom spreadsheet migration, optional ready-made systems are available at [baringasoft.com](https://baringasoft.com).

## License

Copyright © 2026 BaringaSoft LLC

Pulse is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License, version 3 (`GPL-3.0-only`)**, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Third-party dependency licenses are listed in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) and [licenses.txt](licenses.txt).

Pulse is a tracking aid, not an official record system. Keep official records where your agency, court, or regulator requires them.
