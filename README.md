# Pulse

[![CI](https://github.com/J2matlock/pulse-app/actions/workflows/ci.yml/badge.svg)](https://github.com/J2matlock/pulse-app/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

**Keep track of people, work and deadlines on your own computer.** Pulse is free forever ($0), open source under [GPL-3.0-only](LICENSE), and works offline. You can build every list, rule, form and report yourself. No account, subscription or activation is required.

Pulse started as a caseload tracker built by a care coordinator. It suits work done on one computer, from managing a caseload to following up on customer jobs. It has no live multi-user editing, online payment processing or web portal.

## Download

Check the [releases page](https://github.com/J2matlock/pulse-releases/releases/latest) for available builds. Before opening a download, verify its source and compare its SHA-256 checksum with the line for that filename in the same release’s `SHA256SUMS.txt`. Stop if they differ.

- **Windows 10/11 (x64)** uses the portable `PULSE.exe`. This build is unsigned. If SmartScreen warns you, stop and ask for help. Put the program in a local folder you can write to, outside Downloads and synced folders. Keep the `PulseData` folder beside it. Windows may also keep preferences and cache under `%APPDATA%\baringasoft-pulse`.
- **Linux (x86-64)** uses `BaringaSoftPulse-x86_64.AppImage`. Allow it to run as a program in file properties. This build needs glibc 2.35 or later and [FUSE 2 compatibility](https://docs.appimage.org/user-guide/troubleshooting/fuse.html). If Pulse reports a possible sandbox block, ask your administrator whether the AppImage can use user namespaces. Keep the sandbox enabled.
- **macOS** has a [source packaging script](#building-from-source). There is no published macOS download for this release.

**Updating an existing copy?** Back up your work, verify the download, quit Pulse and replace just the program. Keep your data folder in place. Before moving from Pulse 3, keep a backup made with that version. Pulse 3 cannot open Pulse 4 backups and may report an incorrect password after Pulse 4 upgrades your sign-in.

## First steps

**Moving from another computer?** Choose **Restore from a backup** on the password setup screen. Select your `.pulse-backup` file and use the password or recovery key you had when you made it.

1. For a new workspace, create a password of at least 12 characters. Anyone at the lock screen can read the optional hint. Choose **Show my recovery key** in case you forget your password. Pulse shows the key once. Write it down or print the recovery card and keep it safe away from this computer.
2. Choose **Start blank**, **Bring in a spreadsheet** or **Open a template file…**.
3. Add a deadline rule to a date column. Check the dashboard to see what is due. Press **F1** to ask Pip a question or follow a **Show me** guide. Help runs offline.
4. In **Settings → Backup**, choose **A second place for backups** on another drive or in a synced folder. Once there’s a copy there, use **Test my backup**. It checks that the newest copy opens without replacing your work.

## Bringing in a spreadsheet

Keep the original and work from a copy. Use Excel `.xlsx` or `.csv`. For an older `.xls` or an `.ods` file, first save a copy as `.xlsx`. To import into an existing list, open **More → Import from CSV or Excel…**. If the option is hidden, check whether Everyday mode is on.

- **Before importing**, check the sheet, headings, column types and hidden rows. Choose **Match the columns myself…** to adjust the matches. A *next due* date tells Pulse when to act. A *last done* date is the starting point for calculating a repeat.
- **After importing**, compare the count, a few dates and amounts with the original. Check skipped rows and warnings. Use **Undo this import** on the results screen if needed, before locking or closing Pulse.
- **If setup is interrupted** and you see **Your spreadsheet is already here** after unlocking, finish setting up the saved list. Importing the file again can create duplicates.
- **When editing a number or currency cell**, type `12.50` for twelve and a half. You can paste `$1,200.50`. If a pasted amount such as `12,50` is rejected, check the decimal point and try again. To clear a value, delete the whole entry and press Enter.

## Working in Pulse

- **Lists and boards.** Sort, search, group and save views. Use 21 column types, including formulas, automatic numbers and links between lists. Show totals and dates from linked records. Drag a card to another stage to trigger actions such as adding a checklist.
- **Deadlines and reminders.** Track recurring dates, business days, milestones, meter readings, activity quotas and missing information. Use the dashboard, calendar or Focus mode (`Ctrl+Shift+F`) to see what needs attention. Read the due date and label alongside the color. Warning colors depend on your rules.
- **Record pages.** Keep notes, checklists, attachments and linked records together. Log time, mileage and other quantities. Schedule appointments, track recurring tasks and keep a directory of contacts.
- **Forms and letters.** A form can update a linked record when you save it. Letters can pull in details and itemized tables from related lists. In a draft, use **Select next part** to find flagged text. Replace it or confirm you want to keep it before printing, copying or saving.
- **Reports and exports.** Pin a report to the dashboard, print what’s due or prepare a handoff packet. For a list, open **More → Save as CSV…** or **Save as PDF…** and check which columns and records to include. Choosing all records can include archived ones when **Show archived** is on. Review skipped rows and amounts before sharing a [bookkeeper export](docs/bookkeeper-export-formats.md).
- **Words and controls.** Rename lists and records, turn features on or off, and choose a theme, zoom or reduced motion. **Everyday mode** hides setup tools to prevent accidental changes. Anyone with access to the unlocked workspace can turn it off.

See the [feature overview](https://baringasoft.com/features.html) for more examples.

## Your files and backups

Pulse keeps records and attachments in an encrypted database on this computer. Keep the live data folder out of shared and synced folders. Use one primary computer at a time.

| File | How to use it |
|-|-|
| `.pulse-backup` | An encrypted copy for recovery or moving to another computer. Create one with **Settings → Backup → Back up now…**. Restoring replaces the current workspace. |
| `.pulse` | A setup file for lists, rules, forms and other settings. Preview changes before applying an update. Check any change to **Made for** or the terms, which apply across the workspace. |
| CSV, PDF and other exports | Readable files for sharing. Check the contents and destination before saving. Protect these files, printed pages, copied text and saved setups separately. |

Pulse also makes local backups and offers scheduled backups. Direct Google Drive backup is not in Pulse 4.0. Your own sync app can upload encrypted copies saved in its folder. Check that the upload finishes.

The optional update check asks GitHub for the current version. It sends no workspace contents. Turn it off in **Settings → About**. See [Privacy](PRIVACY.md) for details on temporary files, the clipboard and optional setup requests.

## Locking and getting back in

Press **Ctrl+L** when you step away. Pulse locks after 15 minutes of inactivity by default. You can change the interval in **Settings → Security**.

- **Forgot your password?** Choose **Forgot password?** on the lock screen, enter your recovery key and set a new password. Without either the password or a working recovery key, BaringaSoft cannot open your workspace.
- **Lost the recovery card or locked before saving it?** Sign in with your password, finish setup and make a new key in **Settings → Security**. After changing your password or recovery key, make a fresh backup. Older portable backups still use the password or key from when you made them.
- **Can’t reach the data file?** Keep the entire data folder. Check that the drive is connected, has free space and allows changes. Choose **Try again** when the problem is fixed. If Pulse reports an unavailable password vault, try the original computer and user account. On Linux, check that your keyring is unlocked.

See [Security](SECURITY.md) for encryption details and private reporting instructions.

## Building from Source

Use Node.js 22.14 or later in the 22.x line, Node.js 24.x, or Node.js 26 or later, with npm. The encrypted SQLite module (`better-sqlite3-multiple-ciphers`) requires [Node-API 10](https://nodejs.org/api/n-api.html#node-api-version-matrix) and ships prebuilt binaries for Windows, macOS, and Linux (`x64` and `arm64`; Linux requires glibc 2.35+), so a C++ compiler is only needed on other platforms.

```bash
git clone https://github.com/J2matlock/pulse-app.git
cd pulse-app
npm ci
npm run dev          # run Pulse in development mode
```

## Packaging

```bash
npm run package:linux   # AppImage in dist/
npm run package:win     # Windows PULSE.exe (needs Inno Setup; on Linux under Wine: bash scripts/setup-innosetup.sh)
npm run package:mac     # macOS .dmg / .zip (on a Mac)
npm run package:all     # Linux and Windows builds, update feed and verification
npm run verify:release  # recheck the feed and download checksums in dist/
```

Use the single-platform commands to test that platform. Each writes a checksum file for its own build. For a release, start from a clean checkout and use `npm run package:all`. Run `npm run verify:release -- --require-source` before publication. It compares the local `dist/RELEASE-SOURCE.json` with the current commit and checksum file. A source archive or modified checkout can still produce a local build. Keep that record private and link the matching public source revision in the release notes.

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

## Optional setup help

[Download any of the 14 free business setups](https://baringasoft.com/download#free-business) with both guides, or try [a free personal example](https://baringasoft.com/download#demos). No account, payment or email address is required. Open the downloaded `.pulse` file in Pulse. If you already use a setup, keep your existing copy. Adding it again makes separate lists.

You can build or change a setup yourself for free. [Optional help with customization and training](https://baringasoft.com/setup?tier=tailored) is available by agreement. Review the headings first and remove personal or confidential details. Keep your records on your computer.

You can [sponsor development](https://github.com/sponsors/J2matlock) to support maintenance and release costs.

## License

Copyright © 2026 BaringaSoft LLC

Pulse is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License, version 3 (`GPL-3.0-only`)**, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Third-party dependency licenses are listed in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) and [licenses.txt](licenses.txt).

Pulse is a tracking aid, not an official record system. Keep official records where your agency, court, or regulator requires them.
