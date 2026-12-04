NOTE: plans/BUILD_PLAN.md has the explicit development plan, and plans/Pulse_Complete_Spec.md has further info if you have any questions. 

# Pulse — Contributor & Architecture Guide

## What This Is
Pulse (Pulse by BaringaSoft) is a $0 free, open-source (GPL-3.0-only), offline-first Electron desktop app for tracking people and things with deadlines. It started as caseload management. It replaces Excel spreadsheets for care coordinators, social workers, case managers, and similar professionals who manage caseloads of humans with recurring deadlines.

**Read the full spec before implementing anything**: `plans/Pulse_Complete_Spec.md`

The spec is the source of truth. It contains exact SQL schemas, exact file paths, exact IPC channel names, exact UI layouts, and exact interaction behaviors. When in doubt, check the spec — the answer is almost certainly there. Where the spec is older than the code, this guide and its Decision Log win: Section 17 (licensing) is obsolete since 2026-10-08, key wrapping is scrypt (Security below), and the network section is under Internet Connectivity below.

## Tech Stack (check package.json for actual installed versions)

**IMPORTANT:** Some of these versions may be newer than what you know. If you don't know an API or behavior for a specific version, look it up on the web rather than guessing from older knowledge. Always check `package.json` for the actual installed versions before making assumptions.

**Current versions (as of 2026-10-12):**
- **Electron 44** (Node 24, Chromium 152) + **React 19** + **TypeScript 5.9** (strict mode)
- **Vite 7** via **electron-vite 5** for build tooling (plus @vitejs/plugin-react 5; tests on **vitest 5**)
- **SQLite** via `better-sqlite3-multiple-ciphers` 13 (Node-API, prebuilt binaries bundled for every platform; encrypted local database — NOT `@journeyapps/sqlcipher`)
- **Tailwind CSS 4** with CSS-first `@theme` config (no tailwind.config.js, no autoprefixer)
- **electron-builder 26** for packaging
- **electron-store 8** for app preferences (outside the encrypted DB)
- **jspdf** + **jspdf-autotable** for PDF generation
- **tiptap 3** for rich text (scrap notes)
- **cmdk** for command palette
- **exceljs** for Excel import (replaced xlsx/SheetJS due to unpatched CVEs)
- **papaparse** for CSV import
- **zustand 5** for state management
- **react-router-dom 7** for routing
- **@dnd-kit** (core 6 + sortable 10, the classic packages) for drag-and-drop
- **motion 12** (framer-motion successor) for animations
- **@tanstack/react-table 9** for the grid's table model (features registered in `src/renderer/components/grid/gridTable.ts`) + **@tanstack/react-virtual 3** for row virtualization
- **lucide-react 1.x** for icons; **zod 4** for IPC and shared schemas (string lengths via `textLength`, see Decision Log)
- Tests: **jsdom 29** for renderer tests

All planned upgrades complete. See `UPGRADE_PLAN.md` for history.

## Project Structure (~820 source files under src/)
```
src/
  main/                    # Electron main process
    index.ts               # App entry, window management, auto-lock
    database.ts            # SQLCipher connection, migration runner, statement cache
    migration-list.ts      # Ordered MIGRATIONS list + applyMigration (register new migrations here, not in database.ts)
    auth.ts                # Password verification, key wrapping (scrypt; PBKDF2 for older slots), recovery keys
    private-files.ts       # Owner-only modes for the stores (0600) and data folder (0700)
    backup.ts              # Three-layer backup system + key envelope / restore on a new computer
    cloud-backup.ts        # Synced-folder detection + direct Google Drive backup, switched off in 4.0 by DIRECT_DRIVE_BACKUP (src/shared/directDriveBackup.ts); IPC in ipc/ipc-cloud-backup.ts
    column-cache.ts        # In-memory column metadata cache shared by cell writes, import and template updates
    logger.ts              # Structured logging
    contacts.ts            # Provider CRUD + vCard parse/emit
    contacts-vcard.ts      # vCard import/export
    contacts-categories.ts # Category management
    contacts-interactions.ts # Interaction logging
    attachments.ts         # Attachment store (sniffType, cleanFileName, keepExtension)
    attachment-files.ts    # Opening (temp copy) and saving attachments
    templates.ts           # Checklist + letter templates
    import.ts              # Excel/CSV import
    import-undo.ts         # "Undo this import": what each list's last import made (memory only, forgotten on close); undo trashes only that
    kept-copies.ts         # Exact Undo for deletes outside the Trash (contact, category, contact detail, priority level): rows kept in memory under a token
    key-format.ts          # Recognises key envelopes/slots written by a later Pulse ("made by a newer version"); no imports, so auth mocks keep it
    questions.ts           # askQuestion(): native question boxes that answer Cancel and close when the database closes (lock, quit, restore)
    export.ts              # Export orchestrator
    export-csv.ts          # CSV export
    export-pdf.ts          # PDF + batch print
    export-supervisor.ts   # Supervisor report export
    ipc-handlers.ts        # IPC registration (delegates to ipc/ modules)
    ipc/                   # 47 files: one ipc-<domain>.ts per domain (grid, row, cell, auth, caselog,
                           #   tasks, checklists, contacts, dashboard, deadlines, alerts, export, app,
                           #   settings, onboarding, appointments, attachments, forms, reports, links, …)
      ipc-define.ts        # defineHandler / handlersFor / idArg / textArg — the pattern for new handlers
      ipc-utils.ts         # secureWrap, ok/fail, enforceWritable, assertSafePath, validation helpers
      ipc-auth.ts, ipc-app.ts  # stay on plain secureWrap (state checks before arguments)
    migrations/            # 56 sequential migrations (001–056, schema version 56)
  renderer/                # React frontend
    App.tsx                # Root component, routing, auth gating
    main.tsx               # React entry point
    views/                 # Top-level views (17 files + subdirectories)
      GridView.tsx         # Main grid with virtual scrolling
      ProfileView.tsx      # Client profile (scratch pad, case log, checklist, files, links)
      DashboardView.tsx    # Priority list, deadlines, completions
      ContactsView.tsx     # Two-panel provider directory
      TasksView.tsx        # Caseload tasks with recurrence
      CalendarView.tsx     # Appointments and deadlines calendar
      ReportsView.tsx      # Saved reports
      SettingsView.tsx     # Tabbed settings (appearance, security, backup, data)
      FocusModeView.tsx    # Distraction-free client review
      SnippetsView.tsx     # Snippet library CRUD
      TemplateManagerView.tsx   # Checklist template editor
      LetterTemplateView.tsx    # Letter template editor (tiptap)
      TrashView.tsx        # Soft-deleted rows (restore/purge)
      LockScreenView.tsx   # Password entry on launch
      SetupView.tsx        # First-run setup (spreadsheet / blank / open a template file)
      HelpView.tsx         # Help/keyboard shortcuts
    components/            # Reusable components (~290 files, 23 subdirectories)
      grid/       (64)     # DataGrid, SortableRow, CellEditor, FilterBar, BulkActionBar, ImportWizard
      shared/     (65)     # ConfirmDialog, CommandPalette, ErrorBoundary, UndoHistoryPanel, TourOverlay
      profile/    (30)     # ScratchPad, CaseLog, Checklist, GridDataSummary
      settings/   (23)     # AppearanceSection, SecuritySection, BackupSection
      help/       (18)     # Help window, Pip, guides, quick actions, Everyday mode refusals
      contacts/   (10)     # ContactForm, ContactCard, ContactDetail, CategoryManager
      calendar/ (12), forms/ (10), ui/ (10), alerts/ (9), reports/ (7), layout/ (6), and 11 smaller folders
    stores/                # Zustand stores and their slices (27 files)
      gridStore.ts         # Grid state; slices gridRow/gridCellEdit/gridColumn/gridFilter/gridFormat/gridAcuity/gridCustomGroup (D-048: each slice owns its state)
      contactsStore.ts     # Provider directory (+ contactsActivitySlice, contactsUndo)
      profileStore.ts, taskStore.ts, settingsStore.ts, alertStore.ts, workspaceStore.ts, …
      undoStore.ts         # Undo/redo stack (100 items, side effects)
      everydayModeStore.ts # Everyday mode (hide setup tools): a guard against accidental setup changes, not a lock; setupHidden() for non-React code
    hooks/     (38)        # useGridSelection, useAutoLock, useGlobalKeyboard, useVocab, useFocusTrap, etc.
      useBackgroundWrites.ts # Refreshes the open list when main writes as a side effect (carry:written, attachments changed)
    utils/     (47)        # deadlineCalc, snippetExpander, filterMatch, safeInvoke, dueTiers
  shared/                  # Types and constants shared between main and renderer
    ipc-channels.ts        # IPC channel name constants (single source of truth)
    ipc-contract.ts        # IPC request/response type definitions
    types.ts               # Shared TypeScript types (Row, Column, AlertRule, etc.)
    constants.ts           # App-wide constants
    query-limits.ts        # Pagination/limit constants
    dates.ts               # localDateString / parseDbTimestamp / shortDate — ALWAYS use for calendar dates and SQLite timestamps
    liveRecords.ts         # liveRow / notTrashedRow / archivedRow / liveGrid — the soft-delete SQL filters
    columnTraits.ts        # COLUMN_TYPES + COLUMN_TRAITS: what each column type can do
    columnCarry.ts         # carryKind(): whether a value can go into a same-named column of another list on Move/Copy (main and the dialog share it)
    assertNever.ts         # assertNever / unhandledCase exhaustiveness helpers
    help/                  # Offline help (Pip): topics/, rank.ts + search.ts (local search), catalog.ts; see docs/help-topics.md
    deadlineEngine.ts      # Deadline states (the only place they're computed)
    starters/schema.ts     # The .pulse template-file format (parseStarter); Pulse ships no built-in templates, they come only from files
  preload/
    index.ts               # Preload API bridge (context isolation)
```

## Developer Workflows & Guardrails (`.agents/` & `scripts/hooks/`)
Skills (`.agents/skills/`): `/verify` (typecheck touched files + lint + tests — run before calling work done), `/new-migration`, `/ipc-channel`, and audits `/security-audit`, `/backup-integrity`, `/accessibility-audit`, `/onboarding-ux`, `/pre-release`, `/deps-upgrade`.

Hooks (`scripts/hooks/`): block direct vitest runs; after each Edit/Write, reject migrations that don't write `schema_version` or add columns without a `table_info` guard, and report eslint errors in the edited file.

## Architecture Rules

### Database
- **All DB access happens in the main process.** The renderer NEVER touches SQLite directly.
- Communication is via IPC channels defined in `src/shared/ipc-channels.ts`.
- Use the **pivot query pattern** for grid loads (see spec Section 4 "Performance-Critical Query Patterns"). NEVER do N+1 queries — one query loads the entire grid.
- All write operations use transactions.
- Use prepared statements for repeated queries.
- **Soft-delete filters come from `src/shared/liveRecords.ts`** (`liveRow('r')`, `notTrashedRow`, `archivedRow`, `liveGrid` for records of a list in the Trash). Don't hand-write `is_active = 1` / `deleted_at IS NULL` in read queries; only the UPDATE/DELETE guards in the trash/restore writers stay hand-written (D-040). `tests/soft-delete-invariant.test.ts` checks ~40 read paths and the exports for trashed data; `tests/soft-delete-writers.test.ts` checks every trash writer sets both columns. A new read path or export goes into the invariant test.
- **Column-type behaviour lives in `src/shared/columnTraits.ts`**: `COLUMN_TYPES` (the `ColumnType` union comes from it) and `COLUMN_TRAITS: Record<ColumnType, …>`. A new column type gets a traits row (the compiler insists); don't add another hand-written list of types elsewhere.

### IPC Pattern
```typescript
// Main process: defineHandler (src/main/ipc/ipc-define.ts) wraps secureWrap
// (sender check, humanized errors), then the read-only gate for writes, then
// one Zod schema per argument (first failing argument's message is the answer).
const define = handlersFor('ipc-tags')
define(IPC.TAG_CREATE, [
  idArg(),                                              // 'Invalid ID' by default
  textArg('Invalid tag name', { min: 1, max: 100 }),
  textArg('Invalid tag color', { max: 30 }),
], (gridId, name, color) => {
  // ... business logic (args are typed from the schemas) ...
  return ok(result)
}, { write: true })                                     // write: true = enforceWritable() first

// Renderer: invoke via safeInvoke (typed, error-handled)
const res = await safeInvoke(IPC.TAG_CREATE, gridId, name, color)
if (res.ok) { /* use res.data */ }
```

`safeInvoke`, `storeInvoke` and `mustInvoke` check a call's arguments and result against the channel's contract entry. The unchecked fallback only takes a call that names its own result type (`safeInvoke<Foo>(IPC.X, …)`), so a call without one whose arguments don't fit the contract fails typecheck; leave the type argument off on new calls so the contract checks them (the ~300 older calls that name one are still unchecked).

IPC handlers are split across `src/main/ipc/ipc-*.ts` files by domain and registered via `ipc-handlers.ts`. New handlers use `defineHandler` (helpers: `idArg`, `textArg(msg, { min, max, notBlank })`, `idListArg`, `schemaArg(schema, msg)`); checks that need the database or several arguments together stay in the body. Only ipc-auth, ipc-app, the three in `index.ts` and `BACKUP_RESTORE_OTHER` stay on plain `secureWrap` (D-044–D-047). Messages in schemas are scanned by `tests/renderer/friendlyError.test.ts` like `fail('…')` literals, and `tests/ipc-consistency.test.ts` checks every channel has a contract entry and exactly one handler.

### State Management
- **Zustand** for client-side state. One store per major feature domain.
- Grid data loads fresh from DB via IPC on every view switch — don't cache stale grid data.
- Optimistic updates for cell edits (update UI immediately, write to DB async, rollback on failure).

### Security
- Database encrypted with SQLCipher using a random 256-bit key
- Key is wrapped with memory-hard scrypt (N=65536, r=8, p=1, 64 MiB) + AES-256-GCM; slots written before 4.0 (PBKDF2-SHA256, 600k) still unwrap and the password slot is re-wrapped with scrypt at the next password unlock (`src/main/auth.ts`; key wrapping pattern in spec Section 4)
- `electron-store` holds wrapped keys, NEVER the raw DB key or password
- Context isolation ON, node integration OFF, sandbox ON
- All file paths from user input validated via `assertSafePath()` in `ipc-utils.ts`
- IPC handlers use `secureWrap()` which validates sender frame origin and catches errors
- Write operations guarded by `enforceWritable()` to prevent writes to locked/closed DB
- `connect-src 'self'` CSP — renderer cannot make external network requests; the main process makes the update check (see Internet Connectivity)
- Direct Google Drive backup is not in Pulse 4.0: `DIRECT_DRIVE_BACKUP` (`src/shared/directDriveBackup.ts`) is false, so no sign-in UI renders, the daily upload never runs and every direct-Drive IPC handler refuses; a sign-in stored by an earlier build is forgotten (token revoked best effort) at the next unlock. The code stays and keeps its tests (run with the constant mocked on): packaged builds ignore the `PULSE_GOOGLE_*` endpoint overrides and refuse non-https URLs. `tests/release-hygiene.test.ts` fails if the constant is true while `BUILT_IN_GOOGLE_CLIENT_ID` is empty
- A key envelope or credential slot from a later Pulse (`v` > 1, or an `s2:`… prefix) says "made by a newer version of Pulse", never "Incorrect password" (`src/main/key-format.ts`). Pulse 4 keeps writing `v: 1` because Pulse 3 would call a `v: 2` envelope damaged; a later format change raises `v` or takes the next `sN:` prefix
- All permissions denied (camera, mic, geolocation, etc.)
- Passwords >72 bytes pre-hashed with SHA-256 before bcrypt (standard prehash pattern)
- Account lockout after failed password attempts
- Recovery key system for password reset
- Auto-lock: default 15 minutes, max 120, no "disabled" (0 means 120), no "pause auto-lock" (see Decision Log; the spec matches since 2026-10-12)
- Every electron-store opens through `src/main/private-files.ts` (`configFileMode: 0o600`, chmodded 0600 on open); the data folder is 0700. A new store or data file must go through it (`tests/private-file-modes.test.ts`).
- `APP_OPEN_EXTERNAL` opens only Pulse's own https pages (`isAppLink` in `src/main/external-links.ts`: `https://github.com/J2matlock/…`, `https://github.com/sponsors/J2matlock`, `https://baringasoft.com/` and `https://www.baringasoft.com/`, no userinfo or port; the terms and privacy pages are `TERMS.md` / `PRIVACY.md` in the repo, `TERMS_URL` / `PRIVACY_URL` in `src/shared/constants.ts`). Don't widen it to arbitrary URLs. `assertSafePath()` also refuses a credential/browser-profile deny list even when the path came from a dialog.
- Attachments: stored type comes from the bytes (`sniffType`), not the name. Opening writes a copy with a random name and the sniffed ending to `<data>/tmp-open/` (0600, removed after 10 minutes and on lock, quit and startup). Names go through `cleanFileName` (no device names, trailing dots, direction/zero-width marks). A rename keeps a new ending only if it's a kept type (pdf, images, Office, OpenDocument, txt, csv, rtf); anything else gets the old ending added ("run.bat.txt", D-021). "Save a copy" suggests the sniffed ending.

## UI/UX Rules — READ THESE CAREFULLY

This app is for social workers and care coordinators, many of whom are not tech-savvy. Every UI decision should prioritize clarity over cleverness.

- **Font size: 15px minimum.** Grid cells, body text, buttons — all 15px. NOT 13px.
- **Click targets: 44px minimum height.** Buttons, rows, interactive elements.
- **Focus rings: 3px solid**, clearly visible. This is an accessibility requirement.
- **Grid borders: chunky and visible.** Use gray-300+ for gridlines, not hairline borders.
- **Error messages: descriptive and human.** "We couldn't save your changes — try again" not "SQLITE_CONSTRAINT error"
- **No jargon in the UI.** "Clients" not "rows." "Columns" not "fields." "Deadlines" not "alerts."
- **Never hard-code record/list/note/contact words** ("client", "caseload", "case note", "provider", "acuity"). Use the vocabulary layer: `useVocab()` in components (`useVocab(null)` for screens spanning lists, `useVocabByList()` for mixed rows), `wordNow()` in stores, `{record:many}` tokens + `useVocab().f` for static text, `word()` / `vocabFor()` in main. The eslint vocab rule (`eslint/vocab-rule.mjs`) checks JSX text and props (incl. `content`, `message`, `description`, `confirmLabel`, `emptyText`), renderer `.ts` (toast, setError) and `src/main` (`fail()`, error classes, PDF text; migrations excluded); `tests/renderer/vocabStaticText.test.tsx` guards static text, and `tests/vocab-leak-main.test.ts` / `tests/vocab-leak-exports.test.ts` main-process messages and exports. Tests that check text call `setWords()` (renderer) or `setDbWords()` (main).
- **Color system for deadlines**: green → yellow → orange → red → pulsing red (see spec Section 7.2 for exact thresholds)
- **Dark mode**: full support, slate-900 backgrounds, same alert colors
- **Themes**: Light, Dark, System and Bliss (`Theme` in `src/shared/types.ts`; Bliss replaced the older XP theme, and a stored `xp` reads as `bliss`)
- **System font stack** — no custom fonts to load

## Build Phases

Built sequentially. Each phase produced a working, testable build. See `plans/BUILD_PLAN.md` for the full checkbox tracker.

| Phase | Status | Summary |
|-|-|-|
| 1 — Foundation & Core Grid | COMPLETE | Electron shell, SQLCipher DB, auth/lock screen, grid with virtual scrolling, inline editing, column/row CRUD, sorting, search, sidebar, backup, keyboard nav, themes |
| 2 — Intelligence | COMPLETE | Dashboard (priority list, week/month views, completions), alert rules, conditional formatting, morning briefing |
| 3 — Profiles & Workflow | COMPLETE | Profile view (scratch pad, case log, activity timeline, contact info, documents), snippets, caseload tasks with recurrence |
| 4 — Templates & Data | COMPLETE | Export (CSV, PDF, batch print, supervisor report), import (Excel/CSV), snippet library, checklist templates, letter templates |
| 5 — Polish & Launch | ~COMPLETE | Command palette, undo/redo, filters, saved views, grouping, color labels, onboarding wizard, focus mode, trash/soft-delete, acuity levels, help view. Deferred: auto-update is a check + banner only (no in-app download/install); automated accessibility tests exist (22 files in `tests/renderer/a11y/`, 9 run axe-core) but the manual WCAG AA audit isn't done |
| 6 — Garden | REMOVED | Gamification layer — removed from scope |
| 7 — Contacts | ~COMPLETE | Provider directory, categories, custom fields, interaction log, client linking, vCard import/export. Deferred: drag-to-reorder of contact categories and custom fields (`position` exists, no reorder channel or UI); right-click menus in Contacts (the grid has them) |

**Current state:** Feature-complete. 56 migrations, schema version 56 (031 removed Reference Board and Documents; 032 case-note edit history; 033 calendar-month deadline rules; 034 monthly contact requirements; 035 time and mileage on notes; 036 workspace words and feature switches; 037 note types, custom measures column, requirement periods; 038 deadline engine v2; 039 linked records; 040 appointments; 041 forms; 042 attachments; 043 saved reports; 044 note occurred-at; 045 list Trash; 046 deadline done dates; 047 sample rows; 048 appointment note index; 049 foreign-key child indexes; 050 orphan appointment-series sweep; 051 the old built-in note formats become a human-services workspace's own; 052 template provenance for in-place updates; 053 template help tips stored per setup; 054 required column flag unified in column settings; 055 help tips upgraded to full help topics and app-written help notes; 056 the `cell_history(column_id, changed_at)` index moved into the ladder, where it used to be created on every open). 7976 tests in 696 files passing (0 skipped) as of 2026-12-03, after a 168-finding audit of 12 areas and its fix round. Remaining work is 4.0.0 release prep and Windows launch verification. Public 4.0.0 repo ($0 free open source under GPL-3.0-only; trial, license activation and the 15-record free limit are gone): https://github.com/J2matlock/pulse-app.

**Content:** Pulse ships no content of its own: no examples, sample list, letters, snippets, checklist or list templates, contact categories or note formats; a setup comes from a template file (`.pulse`). Installs from before 4.0 keep what they have (`is_system` rows still list first). A new install uses the neutral words until someone picks others.

**Quality gates (2026-12-03):** `npm run typecheck` = 0 errors and `npx eslint src --quiet` = 0 errors. `npx eslint src` shows 218 warnings (on 2026-10-12 it was 146, all from eslint-plugin-security: 122 non-literal fs paths, 17 unsafe regex, 4 non-literal regexp, 3 timing; today's split by rule wasn't recounted). react-hooks/exhaustive-deps shows 0 warnings, but src has 34 inline `eslint-disable` comments: 28 exhaustive-deps, 4 non-literal fs paths in templates.ts/starters.ts, 2 no-explicit-any in ipc-utils.ts's handler types. There is no `@ts-ignore`, `@ts-expect-error` or `as any` in src. Don't add any of these: fix the dependency list or the type instead, and keep new exhaustive-deps warnings at 0. Keep errors at zero — the build (esbuild) does NOT typecheck, so run `/verify`, and `npm run gate` (typecheck + eslint --quiet + full tests, `scripts/gate.sh`) before a commit.

### Database Note
Uses `better-sqlite3-multiple-ciphers` (NOT `@journeyapps/sqlcipher`). See Decision Log below for rationale. Since 13.x (2026-10-11) it is Node-API: the same bundled binary loads in system Node and in Electron, so `electron-rebuild` and the ABI steps in `scripts/run-tests.sh` are now no-ops (kept, harmless).

## Code Style
- TypeScript strict mode, no `any` types except where genuinely unavoidable
- Functional React components with hooks, no class components
- Named exports, not default exports (except for views)
- Error handling: try/catch around all IPC calls, all DB operations, all file system operations
- Comments: explain WHY, not WHAT. The code should be readable without comments explaining obvious logic.

## Testing Approach
- **ALWAYS run tests via `npm test`, NEVER vitest directly** (a hook in `scripts/hooks/` blocks it). `scripts/run-tests.sh` does the ABI dance: (1) `node-gyp rebuild` for system Node ABI, (2) vitest, (3) `electron-rebuild` back to Electron ABI (steps 1 and 3 are no-ops since the Node-API module, 2026-10-11). Args pass through: `npm test -- tests/auth.test.ts -t "lockout"`.
- Test suite: 696 files, 7976 tests, ~120 s (2026-12-03). The runner skips `**/worktrees/**` (`vitest.config.ts`), so copies of the repo kept in local worktree folders aren't run twice. Typecheck: `npm run typecheck`. Lint: `npm run lint`.
- `npm run gate` (`scripts/gate.sh`): typecheck + `eslint src --quiet` + full tests. Run it before every commit; it must be green.
- `npm run test:tz`: the whole suite in UTC, America/Los_Angeles, Pacific/Auckland and Asia/Kolkata (`scripts/test-tz.sh`). Run it after any date/time change; tests that build "today" or timestamps must use local dates (local noon, not N × 24 hours), or they fail across a DST change.
- `npm run perf`: main-process and DataGrid benchmarks on a seeded 5,000-record workspace (`vitest.perf.config.ts`, `tests/perf/`); not part of `npm test`. Use `seedWorkspace()` from `tests/seedWorkspace.ts` for large test data.
- `npm run test:e2e` (Playwright; on a Wayland desktop run with `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11`): includes `e2e/smoke-persist.spec.ts` (edit survives quit, relaunch and unlock), `e2e/letters-own-lists.spec.ts` (letters across two linked lists made from "Start blank"), `e2e/template-files.spec.ts` (first run through a template file, sample data, "Made for", a refused file) and `e2e/linked-forms-letters.spec.ts` (forms and letters that follow links, on the library fixture). `e2e/helpers.ts`: `skipOnboarding` starts blank (a "Members" list); `applyTemplateInSetup` opens a fixture through a stubbed file chooser.
- **Source-scanning tests read files by path**: e.g. `tests/shortcuts.test.ts` exemptions, the TourOverlay target scan (`tourSteps.tsx`), `tests/renderer/a11y/clickTargets.test.ts` (reads `SortableRow.tsx`), `tests/soft-delete-writers.test.ts`, `tests/migration-guards.test.ts`, `tests/vocab-leak-main.test.ts`, `tests/renderer/friendlyError.test.ts`. When you move or split code, update the paths those tests name in the same commit, or they pass vacuously or fail.
- Invariant tests to keep extending, not working around: `tests/migration-ladder.test.ts` (every start version upgrades to latest), `tests/ipc-consistency.test.ts`, the soft-delete tests above, `tests/exhaustiveness.test.ts`, the vocab leak tests.
- Tests that need a ready-made setup use the made-up template files in `tests/fixtures/templates/` (`tests/templateFixtures.ts`: a library with linked lists, forms, every rule kind and sample data; a file with layouts; a single-list 1.0 file). Invent new fixtures; never copy or cut down a real template.
- Test with real-world data volumes: 200+ clients, 20+ columns
- Test keyboard navigation thoroughly — many users prefer keyboard to mouse
- Test with 15px font size — if something looks cramped, the spacing is wrong
- Test the lock screen flow: lock → unlock → verify state is preserved
- Test backup restoration: backup → modify data → restore → verify original data

## Common Pitfalls to Avoid
- **Don't use `toISOString().slice(0, 10)` for a calendar date** — it's UTC and shifts days. Use `localDateString()`; parse SQLite `datetime('now')` values with `parseDbTimestamp()` (both in `src/shared/dates.ts`).
- **Don't use 13px fonts.** The spec says 15px. It means 15px.
- **Don't import `src/main/vocab.ts` from anything `database.ts` imports** (contacts.ts, auth.ts, backup.ts, ipc-utils.ts). The cycle makes database-mocking tests hit the real database. `tests/vocab-import-graph.test.ts` walks every runtime import from `database.ts` and fails if `vocab.ts` is reachable.
- **Don't render the grid with N+1 queries.** Use the pivot query from the spec.
- **Don't store the raw DB key anywhere.** Only wrapped versions in electron-store.
- **Don't skip error handling on IPC calls.** Every invoke needs a try/catch.
- **Don't use thin/hairline borders on the grid.** Chunky, visible borders.
- **Don't auto-restart for updates.** Ever.
- **Don't add network requests beyond the update check.** This is an offline app. (Direct Google Drive backup is switched off in 4.0; turning it back on is a release decision, see Internet Connectivity.)
- **An appointment with no record is an event.** Events have their own Calendar layer and stay on (calendar, reminders, .ics) with the Appointments feature off; gate record appointments with `a.row_id IS NULL OR <feature on>`, not the whole table. Deadline due dates set from the Calendar go through `storedDateForDue()` (`src/shared/deadlineInverse.ts`), which checks itself against the engine.
- **After `npm install` or dependency changes, rebuild native modules for Electron:** `npx electron-rebuild -f -w better-sqlite3-multiple-ciphers`. With the Node-API module (13.x) this is a no-op, but if the app launches and password setup/unlock silently fails, a native module built for the wrong ABI is still the first thing to check. `electron-rebuild` needs a `node-abi` that knows the Electron version; it's pinned under `overrides` in package.json, so bump it when bumping Electron.
- **Every migration MUST update `schema_version`.** End every migration with `db.prepare("UPDATE app_meta SET value = '<N>' WHERE key = 'schema_version'").run()`. Without this, the migration re-runs on every launch, non-idempotent statements (like `ALTER TABLE ADD COLUMN`) fail, `openDatabase()` dies, and the app looks like it rejects the password. Guard `ALTER TABLE ADD COLUMN` with a `pragma_table_info` check since it has no `IF NOT EXISTS`. Tables, indexes, triggers and views are made only in migrations: `tests/migration-guards.test.ts` fails on DDL anywhere else in `src/main` (TEMP tables and the runner's `app_meta` bootstrap aside). Register the migration in `src/main/migration-list.ts` (not `database.ts`); `tests/helpers.ts` derives `LATEST_SCHEMA_VERSION` from that list. Never edit a shipped migration — add a new one.

## Context Efficiency

### Subagent Discipline

**Context-aware delegation:**
 - Under ~50k context: prefer inline work for tasks under ~5 tool calls.
 - Over ~50k context: prefer subagents for self-contained tasks, even simple ones — the per-call token tax on large contexts adds up fast.

When using subagents, include output rules: "Final response under 2000 characters. List outcomes, not process."

### File Reading
Read files with purpose. Before reading a file, know what you're looking for.
Use Grep to locate relevant sections before reading entire large files.
Never re-read a file you've already read in this session.
For files over 500 lines, use offset/limit to read only the relevant section.

### Responses
Don't echo back file contents you just read — the user can see them.
Don't narrate tool calls ("Let me read the file..." / "Now I'll edit..."). Just do it.
Keep explanations proportional to complexity. Simple changes need one sentence, not three paragraphs.

**Tables — STRICT RULES (apply everywhere, always):**
- Markdown tables: use minimum separator (`|-|-|`). Never pad with repeated hyphens (`|---|---|`).
- NEVER use box-drawing / ASCII-art tables with characters like `┌`, `┬`, `─`, `│`, `└`, `┘`, `├`, `┤`, `┼`. These are completely banned.
- No exceptions. Not for "clarity", not for alignment, not for terminal output.

## Decision Log
Ids such as D-###, F-###, Q-### and A##-## (and "sweep plan" / "sweep Phase" section numbers) in comments and below point at the 2026-10 sweep and earlier audit logs, which stay local and aren't in the public repo. The reason is always written next to the id, so nothing here depends on those files.

When implementation deviates from the spec, document it here:

| Date | Decision | Reason |
|-|-|-|
| 2026-02-17 | Use `better-sqlite3-multiple-ciphers` instead of `@journeyapps/sqlcipher` | `@journeyapps/sqlcipher` prebuilt binary links against `libcrypto.so.1.1` (OpenSSL 1.1.x); newer Linux distributions ship OpenSSL 3.x only, with no compat package available. `better-sqlite3-multiple-ciphers` bundles SQLCipher statically (no system OpenSSL dependency), passes full validation, and has the same synchronous API. |
| 2026-02-27 | Replace `xlsx` (SheetJS) with `exceljs` | xlsx 0.18.5 has unpatched prototype pollution (CVE) and ReDoS. SheetJS CE is unmaintained. exceljs is actively maintained, async API. |
| 2026-02-27 | Upgrade to Electron 39, NOT 40 (SUPERSEDED 2026-10-11, see below) | Electron 40 uses Node 24 (bleeding edge). Electron 39 uses Node 22 LTS (stable, better native module compat). Supported until May 2026. |
| 2026-10-11 | Upgrade to Electron 44 (44.4.5), replacing the "39, not 40" decision | Node 24 is an LTS line now, and Electron 39 went out of support on 2026-05-05 (unpatched Chromium). 44 is supported until 2027-03-02; re-bump every 1–2 majors. macOS minimum is now 13. Dialogs without a `defaultPath` open in Downloads (Electron 43). |
| 2026-10-11 | better-sqlite3-multiple-ciphers 12.6.2 → 13.0.3 (Node-API) | 12.6.2 doesn't compile against Electron 44's V8, and 12.x has no prebuilds past Electron 42, which the Windows build (cross-compiled from Linux) needs. 13.x bundles a Node-API binary per platform; each build ships only its own (`build.<platform>.files`). Checked that databases written by 12.6.2 open in 13.0.3 and the other way round. Linux prebuilt needs glibc 2.35+. |
| 2026-10-11 | Linux ships as an AppImage only (no .deb) | A .deb (for Ubuntu 24.04's AppArmor sandbox rules) was built and then removed because it added a build dependency (libxcrypt-compat for fpm) for a format nobody on the project uses. AUDIT-019 closed as won't-fix; revisit if Ubuntu users report the AppImage won't start. |
| 2026-02-27 | Keep `@dnd-kit` on the classic packages (core 6; sortable 10 since 2026-10-12) | The `@dnd-kit/react` rewrite (complete API change) is still avoided; wait for its 1.0 stable. `@dnd-kit/sortable` 9 and 10 are the classic package (peer `@dnd-kit/core ^6.3`), so moving within it is fine (sweep P-008). |
| 2026-02-27 | Keep `electron-store` at v8 | v9+ is ESM-only, requires main process ESM migration throughout. Not worth the effort. |
| 2026-10-12 | Vite 7 toolchain: vite 7.3, electron-vite 5.0, @vitejs/plugin-react 5.2, vitest + coverage-v8 5.0 (replaces "electron-vite 3 + Vite 6", 2026-02-27) | electron-vite 3.1 had gone 18 months without a release. The old blocker is gone: Tailwind runs through `@tailwindcss/postcss`, which has no Vite peer. The ceiling is now electron-vite 5, which accepts Vite 5–7, not 8; plugin-react 6 needs Vite 8, so it stays on 5.x. Main and preload externalize dependencies by default now (`externalizeDepsPlugin` dropped from the config); output is unchanged CommonJS (byte-identical main/preload bundles). plugin-react 5 ships types only via `exports`, so the config files typecheck under `tsconfig.config.json` (bundler resolution), a third pass in `npm run typecheck`. |
| 2026-02-28 | Tailwind 4 upgrade: `.btn` as `@utility` | Tailwind 4 `@apply` only resolves Tailwind utilities, not custom CSS classes. Converted `.btn` to `@utility btn {}` so `.btn-primary/secondary/danger` can `@apply btn`. |
| 2026-10-09 | Signing tooling restored for 4.0.0; releases are unsigned until a signed build is made | Azure Trusted/Artifact Signing under `BARINGASOFT LLC` works through `scripts/sign-exe.js` and `build-win.js --sign` (or `PULSE_SIGN=1`). `WINDOWS_BUILD_SIGNED` in `src/shared/buildSigning.ts` (false today) decides what the app, README, TERMS and SECURITY.md say; `build-win.js` refuses a build that disagrees with it and `tests/release-hygiene.test.ts` checks the documents. Releases always ship `SHA256SUMS.txt`, listing only that version's files. |
| 2026-10-08 | $0 free open source under GPL-3.0-only; paid licensing removed | No trial, no license key, no record limit. `enforceWritable()` stays as a generic read-only gate (error code `READ_ONLY`), with nothing registering a checker. Audit and security-finding reports in `plans/` stay local (git-ignored) and aren't in the public repo. |
| 2026-10-01 | (SUPERSEDED in 4.0.0: Pulse ships no built-in content; see Content above) Built-in snippets, letter templates and list templates are seeded only under the human-services words | They're written for social work; a workspace with other words (e.g. a car shop) would see "Met with client at residence". Found by the W01 leak test. |
| 2026-10-11 | Accept `buffers@0.1.1` (no license) as a transitive production dependency | Pulled in by exceljs → unzipper 0.10 → binary. It declares no license and its upstream repo (substack/node-buffers) is gone, so there's nothing to check against. It's tiny, unmaintained-but-stable code on the import path only; overriding it with a fork costs more upkeep than the risk is worth. Revisit if exceljs drops unzipper 0.10 or a licensed fork appears (AUDIT-090). |
| 2026-10-11 | Auto-lock: default 15 minutes, max 120, no "disabled" option (0 is treated as 120); no "pause auto-lock" toggle | Spec says default 30, 0 = disabled, and a per-session pause (Ctrl+Shift+L). Kept stricter on purpose: an app holding client records shouldn't be able to stay unlocked indefinitely. Changing it loosens a security control (sweep D-015). Spec updated to match on 2026-10-12 (sweep S-1, S-2). |
| 2026-10-11 | Updates are check + banner only (no `electron-updater`, no in-app download or install) | Pulse ships a Windows portable .exe and a Linux AppImage (the .dmg needs a Mac host, and Windows builds are unsigned unless built with `--sign`), which is spec 7.13's portable path: the banner links to the download page instead of updating in place. No beta channel. Spec 7.13 rewritten to this flow on 2026-10-12 (sweep S-3). |
| 2026-10-12 | Update banner has "Skip this version" (sweep S-4) | Built as the spec asked: the skipped version is kept in `pulse-prefs.json` (outside the database) via `app:update-skip` / `app:update-skipped-get`; the launch check doesn't show it, a newer version does. "Remind me later" hides it for the session only (the spec's 3 days was dropped). Settings → About's manual check still reports a skipped version and can stop skipping it. |
| 2026-10-12 | Migration 049 adds indexes on `record_links` from/to, `cell_history(column_id, row_id, id)` and `column_id` on six per-cell tables | Deadline loads (dashboard, briefing) about 215 → 115 ms at 5,000 × 40; the cost is index upkeep, so Empty Trash of 500 records goes about 365 → 425 ms. Dashboard runs on every visit, Empty Trash rarely. No covering cells index for the pivot (it would double the cells index) (sweep D-050). |
| 2026-10-12 | zod 4.6.5 with string lengths in UTF-16 units (replaces "hold zod at 4.4.3") | zod 4.5+ counts string `.min()/.max()/.length()` in code points, not UTF-16 units, which would loosen every length limit for text with emoji. Never put those on a `z.string()`; use `.check(textLength({ min, max }, message))` from `src/shared/textLength.ts`, which counts `String.length` like the renderer's `maxLength` (textArg uses it). `tests/textLength.test.ts` fails on any `z.string()…max(` chain in src; `tests/ipc-define.test.ts` pins the units (sweep D-053, P-011). |
| 2026-10-12 | Dependency bumps take the newest release that has been on npm for at least 14 days | Guards against a compromised release in its first days; majors go through a written proposal, not a sweep (sweep D-052). |
| 2026-10-12 | @tanstack/react-table 9: the grid's table gets a new data array when deadline counts arrive, and `sortUndefined: false` on its columns | v9 compares controlled state by value (a new-but-equal sorting array no longer re-sorts) and skips the comparator when both values are undefined. `@tanstack/react-store` and `@tanstack/store` are pinned to 0.11.1 under `overrides` (0.11.2 was under 14 days old); drop the pins when react-table next moves (sweep P-008). |
| 2026-10-12 | TypeScript stays 5.9; motion stays 12 | typescript-eslint 8.71 (latest) declares `typescript <6.1.0`, so TS 7 waits for it. motion 14.0.0 was 10 days old on 2026-10-12 (14-day rule); take it after 2026-10-16 with a reduced-motion / AnimatePresence check (sweep P-008, P-009). |
| 2026-10-14 | UX review for non-technical users (`plans/ux-review-2026-10.md`): one name per thing — "Color rules", the grid's "Show" menu and "Saved views", dashboard "What's due", "Save as PDF…", "Make a letter…", "Keep a history of changes" (column changes show as "Change" entries in the notes log; the word "timeline" is gone), "Report for my supervisor…", "Monthly summary…", "Change history", Settings tab "Words & features"; sentence case everywhere; theme default `system`; "Show only the date" on by default | A 231-finding review against a non-technical persona found the same thing under several names and help text quoting renamed controls. `tests/renderer/help/faqLabelsExist.test.ts` now fails when the FAQ or tour quotes a label that doesn't exist; `sentenceCase`, `punctuation`, `iconButtonsLabelled` and `confirmDialogLabels` tests hold the rest. The theme is only stored once someone picks one, so installs that never chose also switch from dark to follow-the-computer. |
| 2026-10-15 | Rarely changed choices sit under one disclosure named "More settings" (`components/settings/MoreSettings.tsx`, not "Advanced"; "More words" in Words), which starts open when anything inside differs from its default. The clock follows the computer's 12/24-hour setting until one is chosen (nothing written); week start stays Sunday until chosen. Removed from screen only: the Appearance % box (the slider shows the size) and "None" cell borders (offered only while it's the stored value) | UX pass Q1c: each Settings tab opens on the few things people change; nobody loses a setting they changed. Week start isn't a computer default because main reads `week_start` for requirement periods and report weeks, and a renderer-only default would make the calendar and those disagree (same reason as `date_format`). Every stored value is still read and honoured. |
| 2026-10-12 | "Change password" and "Revoke recovery key" can also re-encrypt the database with a new key (the spec says the key never changes) | A plain change still only re-wraps. With the option, an old password or revoked recovery key plus an old backup stops opening today's data. Crash-safe: pending credential slot → rekey → promote, and unlock tries current then pending (`src/main/key-switch.ts`). Old backups still open with the old credentials; pre-switch local auto-backups no longer restore on this install (sweep P-001, D-059..D-062). |
| 2026-10-15 | One deadline card (Done · Done on… · Extend… or Remove extension · Open · Change date…) on the grid, the profile, the Calendar and the dashboard, all from main's DEADLINES_GET (`src/renderer/components/deadlines/`) | The same deadline offered different actions in each place: the profile had no Done on…, the grid had none at all, the dashboard put Extend… first. A grid cell's card opens by a click on its deadline shape, a click in a Deadline column's cell, Space, or "Mark done or extend…" in the cell menu, all through one `deadline:open-card` event so SortableRow takes no new props. Open is left out on the profile and the dashboard row (the name is the link); Change date… only for date columns on the grid and the profile. `tests/renderer/components/deadlines/deadlineCardParity.test.tsx` holds the order and words (UX pass Q3). |
| 2026-10-15 | A click on a column's name still sorts; a double-click (or Rename in its menu) renames it in place with the column's menu open under the header | UX pass Q3 proposed click = rename with sorting on the arrows; the orchestrator kept click = sort because the tip bar and spreadsheets teach it, so the 250 ms wait before a sort stays to tell a double-click apart. While renaming, the menu stays under the box (it scrolls rather than moving over it); Enter saves, Escape restores, Tab or Down saves and moves into the menu. |
| 2026-10-15 | Motion: three durations, 120/180/200 ms (`MOTION` in `utils/animations.ts`, `--motion-*` in `styles/motion.css`); grid rows arrive and leave with CSS classes (`flashRowId`/`leavingRowIds` in the row slice, one `motionState` prop on SortableRow), dashboard items with `useLeavingItems` + `.motion-item-leave`, motion/react elsewhere; busy buttons show a spinner only after 300 ms (`SPINNER_AFTER_MS`) | UX pass Q6. CSS rather than AnimatePresence in the grid and dashboard lists: the virtualizer keeps nothing mounted after a row leaves, and 2,000 dashboard rows would each be a motion component. Removal is timer-driven (save done and 180 ms passed), never `animationend`, so an unpainted window or reduced motion can't leave a row behind. Every animated class has both a `@media (prefers-reduced-motion)` and a `.reduce-motion` rule (`tests/renderer/motionTokens.test.ts`); stores ask `motionReduced()` (`utils/reducedMotion.ts`). Colour fades (new-record tint 1.2 s, new-column header 700 ms, overdue pulse) may run longer than a movement. |
| 2026-10-15 | Reversible actions act at once with an Undo toast (8 s) instead of asking first: Trash and Archive of records, columns and rules nothing depends on, checklist items, tasks, notes, contacts, Replace all, and the library (checklist/letter/list templates, forms, reports, snippets). Typed confirmations stay only for truly irreversible actions (Empty the Trash, erase everything, restore over current data, delete forever) | Asking "Are you sure?" before every reversible action trains people to click Yes without reading. The toast's Undo now undoes the action it names, not the top of the stack. Library deletes keep the row in main-process memory (newest 200, cleared whenever the database closes: lock, quit, backup restore) and hand the renderer a token; `LIBRARY_RESTORE` puts it back under the same id so columns and dashboard pins still point at it. `tests/renderer/confirmationPolicy.test.ts` lists every remaining confirmation and why. |
| 2026-10-15 | Import shows one summary of Pulse's guesses (name, columns, which dates repeat) and imports only after "Import" (`SUMMARY_FIRST` in the import wizard); the step-by-step mapping stays under "Match the columns myself". Rules made by import use setup's standard thresholds, not the old 60/30/14 | Nothing lands in a list before the person has seen what was guessed; a one-line switch flips it to import-then-summary. |
| 2026-10-15 | First run: a single "first look" card on the new list and one-time hints per screen (`onboarding_hints_seen`) replace the 7-step tour; "Take the tour" stays in Help. Existing installs (no saved value) never see the card or hints | A long tour before people have seen their own list teaches little. `e2e/helpers.ts` `finishSetup` / `silenceHints` keep specs quiet. |
| 2026-10-15 | Shared UI components in `src/renderer/components/ui/` (Primary/Secondary/Danger/IconButton, Dialog, Toggle, MenuButton/RowMenu, PageHeader, Section, layers) and one toast stack (`ToastHost`); `tests/renderer/designSystem.test.ts` is a ratchet: off-system buttons, dialogs, colours, spacing and sizes may only go down (`UPDATE_DESIGN_BASELINE=1` to retighten) | One look and behaviour everywhere; 11 dialogs keep their own shells on purpose (own key handling, must sit above others, wider). Use the components for any new UI. |
| 2026-10-15 | The dashboard lists the soonest 100 items with "Show all N"; the grid's "Overdue (N)" count re-checks only the changed record; short dates are built from the date's own parts (no cached `Intl` formatter) | Dashboard open 772 → 311 ms and Add record 102 → 13 ms at 5,000 records. A cached formatter keeps the time zone it was made in, which shifted labels by a day west of UTC. |
| 2026-10-15 | App icon: a pulse line on a navy rounded tile (`build/icon*.png`, `build/icon.ico`, source `build/icon-src/glyph-navy.svg`), chosen by the owner; the in-app mark on setup, lock and About stays the knot-and-pulse (`PulseMark`) | The old icon files had the transparency checkerboard baked into their pixels, so the taskbar showed a grey square. |
| 2026-10-15 | Dates (persona study R1): every date box is the shared `DateField` (`components/ui/DateField.tsx`); a partial or impossible date never replaces or erases a stored value and says why; a two-digit year reads as 20xx for 00–49 and 19xx for 50–99 and shows "Read as …"; Esc in a cell still cancels but the discarded text is an Undo step; the first look's Done only acts on sample records | An impossible date silently erased an IEP date with "Saved" (Karen) and 7/15/26 saved blank (Joe). `tests/renderer/rawDateInputs.test.ts` is a ratchet on raw `type="date"` inputs. |
| 2026-10-15 | Note drafts (R2) live in the encrypted database (`settings` rows `note_draft:<rowId>`, hidden from `SETTINGS_GET_ALL`, written as you type, flushed on lock and close, deleted when the note is sent; archived records keep theirs); the appointment and contact-info forms survive a lock (memory only); closing with a draft doesn't ask | A visit note lost to closing the window was the persona's worst fear (Candy). |
| 2026-10-15 | Safe hands (R3): a global repeat-click guard ignores the second click of a double-click on buttons, menu items, checkboxes, links and backdrops (`data-allow-repeat` opts out); one Add at a time; an untouched new record is deleted (`ROW_DISCARD_IF_EMPTY` checks every table pointing at it); a column that holds values asks before going to the Trash (partly reverses Q4) and the Trash page lists deleted columns; an empty search says when matches are in the Trash or archived | Double-clicks made duplicate records and open-then-close menus (Joe); one arrow press trashed a column (Mark). |
| 2026-10-15 | Deadlines tell the truth (R4): a blank "only when" column fails safe and says "Counted because … is blank"; import reads date values and asks "next due or last done?" from 5 % future dates; a future "last done" warns with a one-click fix (confirm + Undo); import turns on "update from notes" for contact-like columns, and such a date counts once toward requirements on a day with no note | An expired background check showed white under "All clear" (Mark); imported future reviews became "last done" and requirements showed 0 of 80 (Linda). |
| 2026-10-15 | Dashboard counts once (R6): tiles and tabs share one counting function; tabs are rolling "Next 7 days" / "Next 30 days" (today included); the separate tasks tile is gone; labels say people vs deadlines; What's due shows 10 then "Show all" (per session) with a requirements line; deadlines are named by their rule; filters gained "not this month", "before this month" and "include blank" | Three counts on one dashboard disagreed (Bobby, Linda). |
| 2026-10-15 | Printouts (R7): "Print what's due" (overdue + next 7/30/90 days, the What's due rows, worst first, 12 pt black) replaces "Print this week" and the weekly planner; list PDFs ≥ 11 pt black in the screen's order with no mid-word breaks; report states use each rule's own labels (old "On track" filters mapped on read); next-N-day ranges; a Miles and minutes preset; the summary roster is headed "All {records}" | "Print this week" said nothing was due with a veteran 7 days out (Bobby). |
| 2026-10-15 | Keyboard (R5): focus stays on the saved cell after Enter and is re-found after a re-sort; arrows stop at row edges (only Tab wraps); each column header is one Tab stop (↓ / Shift+F10 opens its menu, Space its colour key); "Skip to the list"; full sidebar focus rings; the row menu names the record and Esc returns focus to the cell; hint bubbles close with Esc; "Show passwords" is a switch after both boxes; a checkbox double-click counts once; Undo steps for a removed empty record are dropped | 66 Tabs to the first cell and focus lost after Enter (Mark). |
| 2026-10-15 | (The built-in starters named here were removed in 4.0.0; setups now come only from template files) Starters (R8) may pin a report to the dashboard (`reports[].pinned`) and give sample notes `minutes`/`miles`; new "Home health nursing" and "Foster home licensing" starters; example search shows which layout matched | Candy's example left mileage off; "foster" found nothing usable (Joe). |
| 2026-10-15 | Trust wording (R9): the security summary is organization-neutral with one backup rule and Print, and states plainly that Pulse has no HIPAA or FERPA certification (the HIPAA line describes the facts and leaves the BAA call to the organization's compliance officer; `plans/security-review/security-at-a-glance.md` matches); backups say where they were saved (Show reveals only files Pulse saved this session); a used recovery key is flagged (`recovery_used_at`) with a nudge; restores are logged right after the restored data opens and appear in the Change history PDF | Karen judged the app by its worst wording; the owner delegated approval of the regulation text to the orchestrator, who softened a legal conclusion. |
| 2026-11-26 | Starters: a `link` entry in a list's `columns` places the link column that the list's `links` make (position, width); starter forms are applied after links (step 6c in `applyStarter`) | Link columns always landed at the far right (Renter off screen on the Self-storage Units list), and link questions in a starter's forms were dropped with a warning because the links didn't exist yet. Lists without such entries apply as before. |
| 2026-11-27 | A form answer can also update a linked record (`also` on a form's column field: copy, keep the later date, or take an amount off), and a record page's Linked block starts the other list's forms with links filled in ("Or use a form") | Built for the Self-storage "Take a payment" form, but general. Carried writes are ordinary edits (`writeCellEdit` in `src/main/cell-write.ts`, shared with CELL_UPDATE: history, change note, display names; date targets re-materialize appointments). On an update only answers that changed are carried; "take off" applies only the first time an amount is entered; stage columns can't be targets; the link back to the starting record is made inside the submit (`back` on FORM_SUBMIT). Undo and redo restore carried cells, their notes and any link the form replaced (`FormChange.carried` / `replacedLinks`). Portable files name the link and column (`also: { link, column, how }`). `e2e/linked-forms-letters.spec.ts` drives it in the built app. |
| 2026-11-27 | Letters follow links: "Make a letter…" groups templates by whether they fit this record, something linked to it, or another list, and a letter written for a linked list is filled in from the linked record ("Which unit is it about?", linked records only; "Make it without a unit" is a separate tick box that says its details stay as placeholders) | Templates aren't tied to a list, so a unit's late notice made from a renter's page left its placeholders unfilled (owner's report). Fit is decided by the resolver's own `classify()` in `src/main/placeholders.ts` (`src/main/letter-fit.ts`, channels `letter-template:for-record` / `for-list`), so the picker and the filled letter can't disagree. The note goes on the record the letter is about and the one it was made from. The choice first read "Make this letter for" and offered this record too; a late notice is for the renter, so the owner picked the renter and got every unit placeholder left as typed (2026-11-27, same day). The window title always names the page's record, "Filled in from …" names the linked one, and a letter written for a list the record has no link into says so before it is filled in. |
| 2026-11-27 | Terms and privacy are `TERMS.md` / `PRIVACY.md` in the public repo (bundled offline as `TERMS.txt` / `PRIVACY.txt`), and `isAppLink` allows `https://github.com/J2matlock/…` (baringasoft.com is active again for 4.0.0) | Moved off baringasoft.com on 2026-11-27 when the site was temporarily down so first-run links wouldn't 404; baringasoft.com is active again for 4.0.0 alongside the GitHub repo docs and offline bundled copies. A workspace made with "Start blank" has Letters off (`blankDefault: false`) until it is turned on in Settings → Words & features; `e2e/letters-own-lists.spec.ts` starts there. |
| 2026-12-03 | Everyday mode is a guard against accidental setup changes, not a lock: labelled "Everyday mode (hide setup tools)", it says anyone can switch it off, and main never reads it. One shared refusal, `refuseInEverydayMode()` (`components/help/everydayModeHelp.tsx`, a toast with "Turn off Everyday mode"), sits on every event-driven way into setup (add column, import, link setup, rule editor, forms, a column's rule or "How it's worked out"); `setupHidden()` reads the flag outside React; Help's quick actions respect it through `changesSetup(kind)`, a `Record<QuickActionKind, boolean>`. Words, features, template files, template edit/delete and a report's Delete and dashboard pin are hidden; running and saving reports, Empty the Trash and restore stay | The old "lock setup" / "counter staff" wording promised a control the app doesn't enforce, and Help's "Do this step for me", Settings → Words & features, the cell menu and the template pages still reached setup. `tests/renderer/EverydayMode.test.tsx` fails if help pairs Everyday mode with lock wording. |
| 2026-12-03 | "Undo this import" acts only on what main recorded the import made (`src/main/import-undo.ts`: new records, the columns it made, records "Add the missing ones" made, choices and the name format it changed), in memory and forgotten when the database closes; requested ids it didn't make are ignored. Everything goes to the Trash (records, made columns, made linked records), and changed column settings go back only if nothing changed them since | IMPORT_UNDO trusted ids from the renderer, deleted linked records for good and left the import's columns and choices behind. |
| 2026-12-03 | Move/Copy between lists carries a value only into a column that can hold it (`carryKind()` in `src/shared/columnCarry.ts`, shared by main and the dialog): the same type goes across as is, another typed column takes only values that fit (converted, with a history line), and nothing goes into or out of an auto number, worked-out, link, Files or deadline column (deadline to deadline only). Values left behind come back on a move back. ROW_MOVE_TO_GRID returns `{ rowId, links, acuityLevelId }`, and Undo puts back the links it dropped (`putBackLinks`, never over a newer one-to-one link) and the priority | An auto number carried into a same-named text column overwrote that column's text on the way back, and Undo of a move lost links and priority. |
| 2026-12-03 | Deleting a contact, a contact category, a contact detail or a priority level acts at once with an Undo toast; Undo is exact because main keeps its own copy (`src/main/kept-copies.ts`: every removed row in memory under a token, newest 200, cleared on lock, quit and restore). Rows go back under their own ids with no new notes; rows whose parents were purged meanwhile are skipped; values the delete cleared are set again only where still empty. A vCard import is one Undo step | The renderer's snapshots gave contacts new ids, lost interactions and links to archived or trashed records and wrote new "Linked contact" notes; the category delete also still asked first, against the 2026-10-15 Undo-toast policy. |
| 2026-12-03 | Empty the Trash also removes trashed columns (ROW_PURGE_ALL deletes `deleted_columns` in the same transaction; the button shows when only columns are there) | The Trash page lists records, lists, columns and files, and Help says emptying removes everything in it. |
| 2026-12-03 | A lock waits for a restore under way to finish: `lockNow`, `forceLock` and AUTH_LOCK await `restoreDone()`, and the Settings restores run inside `whileRestoring()` (`src/main/backup.ts`). If the key is gone anyway, the restore neither rolls back nor commits credentials and asks the person to sign in | A lock during extraction left the restore half done. Trade-off: a sleep during a restore holds the key until it ends; the window shows only the restoring overlay. |
| 2026-12-03 | A saved backup time more than a day in the future (`FUTURE_SLACK_MS`, `trustedPastMs()` in `backup-own-copies.ts`) counts as never, for schedules, health, the second place and Google Drive; future-stamped backup files rank oldest, and retention never prunes the backup just written | A clock that was ahead and then put right stopped backups until that date, and retention could remove the new file. |
| 2026-12-03 | "Erase everything" also leaves background mode, stops the scheduled backup, clears the reminder snapshot and other in-memory leftovers and the window's local storage (`pulse-*` keys), and cancels Pulse's Google access (`forgetCloudBackupForErase()`, 5 s cap) | An erased install kept a tray icon with the old counts, cached words and Everyday mode, and a live Google token. |
| 2026-12-03 | Google Drive backup: uploads are resumable 4 MiB chunks, each with a 3-minute limit and up to 6 retries that resume where Drive got to; downloads stream to disk with a 60 s no-progress limit; a restore-only sign-in stores nothing and revokes its token; uploads never run while locked, and a lock found mid-backup records no error; copies are named per install so two computers don't prune each other's; a failed upload shows on the dashboard with "Try Google Drive again" | A 60 s whole-request limit made large backups fail every day; a restore quietly switched on daily uploads; a lock showed as an internet problem. |
| 2026-12-03 | Amounts and dates a form carried, kept in step outside a form (an edit, a relink, the Trash, a list's Trash, restore or purge), are pushed to the renderer with one `carry:written` event (record ids, batched after the transaction); `hooks/useBackgroundWrites.ts` refreshes the open list or its worked-out values, and does the same for Files counts on `attachments:changed`. A list in the Trash carries nothing, like each of its records in the Trash | A response field only helps callers that read it; undo, redo, bulk Trash, list Trash and the 30-day purge move balances too, and the grid showed old balances until reopened. |
| 2026-12-03 | Conditions ("Only when…") on link and Files columns read the grid's own value everywhere: main's `columnValueSql` uses the pivot's SQL (`linkValueSql`, the file count), a link value is tested by its linked names, the grid reads a number as text, and compliance works out columns without cells as of now | "Renter is Bob" could never hold, and "Files is 0" read as blank, so the grid, dashboard, reminders and requirements disagreed. |
| 2026-12-03 | Template files: report column references (every `field` at any depth, `anyOf` included, and `columns`) travel by column name, and on apply a reference that looks like a number is still looked up as a name (a report naming a missing column is refused with a warning). A rule, checklist or letter that only shares a name with one already here is added as "Name 2" with a note; an identical one is reused. "Save my setup" writes the dashboard cards (applied only where no layout is stored) and lists what the format can't hold | `anyOf` filters kept raw ids that pointed at other columns on another computer, and a layout file quietly borrowed a same-named rule with other settings. |
| 2026-12-03 | `safeInvoke` / `storeInvoke` / `mustInvoke`: the unchecked fallback only takes a call that names its result type, so any other call is checked against the contract | Link setup sent COLUMN_CREATE one object instead of four arguments and the compiler never saw it. |
| 2026-12-03 | Pulse 4 keeps writing key envelopes as `v: 1` and recognises later formats (`v` > 1, `s2:`… slots) as "made by a newer version of Pulse" (`src/main/key-format.ts`) | Pulse 3 checks `v === 1` first and would call a `v: 2` envelope damaged, which could make someone throw a good backup away. Pulse 3 can't open Pulse 4 backups or a sign-in Pulse 4 has re-wrapped (it says "Incorrect password"); What's new says so. |
| 2026-12-03 | `plans/` in the public repo holds only six design documents (`BUILD_PLAN.md`, `Pulse_Complete_Spec.md`, `UPGRADE_PLAN.md`, `PERF_NOTES.md`, `SECURITY_ARCHITECTURE_BRIEF.md`, `security-review/security-at-a-glance.md`); everything else there is git-ignored, and `plans/progress.md` is a local untracked log. `tests/release-hygiene.test.ts` fails on any other tracked `plans/` file and scans every tracked file for personal addresses, home-folder paths, co-author trailers and tool names | Audit reports, studies and the progress log held private details that don't belong in a public repo. |
| 2026-12-03 | Commits to this repo use the account's GitHub no-reply address (repo-local `user.email`) and carry no co-author trailers; `main`'s history was rewritten to that address | The repo is public, and commit metadata published a personal address. |
| 2026-12-03 | The test runner skips `**/worktrees/**` (`vitest.config.ts`) | Copies of the repo kept in local worktree folders were collected and run as part of the suite. |
| 2026-12-03 | Direct Google Drive backup is not in Pulse 4.0: one build constant, `DIRECT_DRIVE_BACKUP = false` (`src/shared/directDriveBackup.ts`), hides every sign-in, download and "Try Google Drive again" control, stops the daily upload, makes the direct-Drive IPC handlers answer one refusal (channels and contract entries kept) and forgets a stored sign-in at the next unlock as "Turn off" does. The synced-folder route (Settings → Backup) is the supported way to a cloud copy. The code and its tests stay | No Google OAuth client ID ships, so using it meant registering your own Google Cloud project: almost nobody could, so it couldn't be exercised or supported. A 4.0 build now goes online on its own only for the update check. |

Communication Style

When I ask a question or for an explanation, give me a plain English answer first. Do not launch into codebase exploration or tool calls unless I ask for investigation. If I want a hypothetical answer, don't run tools.

Workflow Rules

"What's next" = summary only. When I ask "what's next" on the roadmap, produce a brief summary of remaining items and wait for me to choose one. Do NOT start exploring the codebase or creating plans until I explicitly ask you to.
Plan when it's worth it. Small or clear tasks: just do them. Large or open-ended work (new features, audits, reviews, brainstorms): write a short plan to a file in plans/ first and check it with me before implementing — in the same session is fine.
Stay in scope. If I say "do Phase 14 only" or "just this one thing", do NOT proceed to the next phase or expand scope. Stop and ask before moving on.
Always close out. After implementation, ALWAYS commit, push, and add an entry to `plans/progress.md` before ending the session. `plans/progress.md` is a local log: it is git-ignored and never goes into the public repo. The commit/push/progress-update is part of every implementation task.
Commits use the repo-local identity (the account's GitHub no-reply address, no co-author trailers), and pushes go to both remotes (`origin` and `private`).

Tech Stack / Conventions

This project uses plain state + Zod safeParse for forms. Do NOT use react-hook-form or other form libraries that aren't already installed.

TypeScript Conventions

When adding new enum values (e.g., AuditAction, NotificationType), ALWAYS search for ALL exhaustive Record/switch/map usages of that enum across the codebase and update every one. Run `npm run typecheck` after to verify.

Unions are defined from `as const` lists (`RULE_KINDS`, `PERIODS`, `COLUMN_TYPES`, `REPORT_SOURCES`, …), and lookup maps are `Record<Union, …>` (not `Record<string, …>` or `Partial<…>`) so a missing member fails to compile. Switches end with a helper from `src/shared/assertNever.ts` (D-036):
- `assertNever(x)` (throws) only where the value can come from code alone;
- `unhandledCase(x)` (compile-time only, returns) followed by the existing safe fallback wherever the value may be stored (DB rows, saved views/reports, settings, a backup from a newer version). Never throw on stored data.

### Internet Connectivity
This is an offline-first app. Pulse 4.0 makes one network call on its own, and no other:
1. **Update check** — GET to GitHub releases JSON (read-only, no data sent; can be turned off in Settings → About). It uses Chromium's `net.fetch` (TLS 1.3; post-quantum key exchange only when the server offers it, which Pulse doesn't enforce).

Direct Google Drive backup is not in Pulse 4.0. `src/main/cloud-backup.ts` and `ipc/ipc-cloud-backup.ts` stay, but `DIRECT_DRIVE_BACKUP` in `src/shared/directDriveBackup.ts` is false because no Google OAuth client ID ships (using it meant registering your own Google Cloud project). While it is false nothing reaches Google, with one exception: an install that an earlier build signed in to Google Drive has that sign-in forgotten at the next unlock, and its token revoked best effort (`forgetStoredDriveConnection`). The supported way to keep a copy in the cloud is a synced folder: Pulse writes the encrypted `.pulse-backup` file into a folder Google Drive, OneDrive or Dropbox syncs (Settings → Backup, "A second place for backups" / "Keep a copy in the cloud"), and that app uploads it. Bringing direct Drive back needs a shipped client ID in `BUILT_IN_GOOGLE_CLIENT_ID`, the constant set true, and the help, security summary and public documents rewritten.

The update check uses an 8-second timeout. The renderer's CSP enforces `connect-src 'self'` — it cannot make external requests. All permissions (camera, mic, geolocation) are denied. No database contents ever leave the app unencrypted.
