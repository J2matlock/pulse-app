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
- **Private & offline by design:** no accounts, no cloud lock-in, and no telemetry. Your database is encrypted at rest with quantum-resistant SQLCipher (`AES-256`) and memory-hard `scrypt`-wrapped keys (`AES-256-GCM`), auto-locks on inactivity or sleep, and supports automatic local backups plus optional encrypted off-site backups over hybrid post-quantum TLS 1.3 (`X25519MLKEM768`). The only automatic network call is an optional read-only update check (which can be turned off in Settings → About).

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

- `src/main/` — Electron main process, SQLCipher database & migrations (`001–055`), auth/key wrapping, backups, exports, and typed IPC handlers (`src/main/ipc/`). The renderer never touches SQLite directly.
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
