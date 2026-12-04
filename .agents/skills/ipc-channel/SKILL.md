---
name: ipc-channel
description: Add or change a Pulse IPC channel end to end — channel constant, typed contract, defineHandler handler with per-argument schemas and the read-only gate, renderer call via safeInvoke/storeInvoke, and tests.
---

# IPC channel — Pulse

1. **Channel constant**: `src/shared/ipc-channels.ts`, following the `DOMAIN_ACTION` naming. The preload allowlist is built from `Object.values(IPC)`, so nothing else is needed there.
2. **Contract**: add `args` and `return` types to `src/shared/ipc-contract.ts`. This gives `safeInvoke` compile-time checking, and `tests/ipc-consistency.test.ts` fails on a channel without a contract entry or without exactly one handler.
3. **Handler** in the domain file `src/main/ipc/ipc-<domain>.ts`, inside that file's `register…Handlers()`, with `defineHandler` (`src/main/ipc/ipc-define.ts`; it wraps `secureWrap`, runs the read-only gate for writes, then one Zod schema per argument):
   ```ts
   const define = handlersFor('ipc-domain')
   define(IPC.DOMAIN_ACTION, [
     idArg(),                                          // 'Invalid ID'
     textArg('…human message…', { max: 10_000 }),      // lengths in UTF-16 units (textLength)
   ], (id, value) => {
     const db = getDb()
     db.transaction(() => { /* cachedStmt('domain_action', '… ? …').run(…) */ })()
     return ok(result)
   }, { write: true })                                 // any INSERT/UPDATE/DELETE
   ```
   - Only ipc-auth, ipc-app, the three handlers in `index.ts` and `BACKUP_RESTORE_OTHER` stay on plain `secureWrap`.
   - Args come from the renderer, so treat them as untrusted: check types, lengths, and ownership. For example, confirm that a column belongs to the row's grid.
   - File paths must go through `assertSafePath()`. Prefer `dialog.show*Dialog` in main over paths chosen in the renderer.
   - `fail()` messages are shown to users. Keep them plain English with no SQL error text. Thrown errors pass through `humanizeError`.
   - Timestamps: SQLite `datetime('now')` is UTC with no zone suffix. Convert before the renderer parses it with `new Date()`.
4. **Renderer**: use `safeInvoke` in components (check `res.ok` and `toast.error` on failure) or `storeInvoke` in Zustand stores (it throws); `mustInvoke` in undo/redo callbacks. Leave the type argument off (`safeInvoke(IPC.X, …)`) so the contract checks the arguments; the unchecked fallback only takes a call that names its result type (`safeInvoke<Foo>(…)`), and a call without one whose arguments don't fit the contract fails typecheck. For optimistic updates, roll back and toast in the catch.
   - A value main changes as a side effect (not in the reply) reaches the renderer as a push event in `EVENT_CHANNELS` (e.g. `carry:written`, handled in `hooks/useBackgroundWrites.ts`).
5. **Tests**: `tests/ipc-<domain>.test.ts` follows the existing pattern (in-memory DB via `tests/helpers.ts`). Cover the happy path, invalid args, and the read-only gate (`enforceWritable`) for writes.
6. Run `/verify`.
