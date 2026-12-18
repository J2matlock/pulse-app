/**
 * lockers.ts — the main process's two ways to lock, kept apart from
 * index.ts's Electron wiring so they can be tested.
 *
 * forceLock: the inactivity fallback and closing to the tray. Waits up to a
 * second for the window's pending edits, makes a copy to the second place if
 * anything changed (waited for briefly), backs up, then locks.
 *
 * lockNow: the computer is going to sleep, the screen locked or the user
 * switched (security sweep L1). The key and the window's contents go at
 * once: only a short wait for pending edits, no copy and no backup first, so
 * a laptop going to sleep doesn't keep the key in memory (or in a
 * hibernation file) for seconds. It never waits behind a forceLock already
 * under way; a copy that was running is abandoned when the database closes
 * (backup-second-place.ts), never left looking like a good copy.
 *
 * Both wait for a restore under way (backup.ts whileRestoring): the restore
 * needs the key to open what it put in place, and the window shows only the
 * restoring screen meanwhile. Only for so long, though: a restore stuck on a
 * drive that stopped answering mustn't keep the key through sleep.
 */

// A password check, first-time setup or lock-screen restore can still be
// running when there is no live key to clear. A lock cancels those attempts
// too, including when the OS suspends before the password check finishes.
let lockCount = 0

export function cancelPendingSignIn(): void { lockCount++ }

export function signInGuard(): () => void {
  const startedAt = lockCount
  return () => {
    if (startedAt !== lockCount) throw new Error('Pulse locked while you were signing in. Please try again.')
  }
}

export interface LockerDeps {
  isUnlocked: () => boolean
  /** Ask the window to send pending edits; resolves when it answers or after `waitMs` */
  flushRenderer: (waitMs: number) => Promise<void>
  /** Copy to the second place if anything changed, waited for a few seconds at most */
  copyBeforeClosing: () => Promise<void>
  autoBackupOnLock: () => void
  /** Wipe the key, close the database, stop timers and tell the window */
  lockAndClose: () => void
  /** Resolves once no restore is running, or after `limitMs` (the restore then changes nothing more) */
  restoreDone: (limitMs: number) => Promise<void>
  log: (msg: string) => void
}

export const FLUSH_WAIT_MS = 1000
/** Sleep and screen lock wait only this long for the window's pending edits */
export const SHORT_FLUSH_WAIT_MS = 300
/** How long sleep and screen lock wait for a restore under way */
export const SLEEP_RESTORE_WAIT_MS = 10_000
/** How long the other locks wait for one */
export const LOCK_RESTORE_WAIT_MS = 60_000

export function makeLockers(deps: LockerDeps): { forceLock: (reason: string) => Promise<void>; lockNow: (reason: string) => Promise<void> } {
  let lockInFlight: Promise<void> | null = null
  let lockNowInFlight: Promise<void> | null = null

  function lockNow(reason: string): Promise<void> {
    cancelPendingSignIn()
    if (!deps.isUnlocked()) return Promise.resolve()
    if (lockNowInFlight) return lockNowInFlight
    lockNowInFlight = (async () => {
      try {
        await deps.restoreDone(SLEEP_RESTORE_WAIT_MS)
        await deps.flushRenderer(SHORT_FLUSH_WAIT_MS)
        if (!deps.isUnlocked()) return
        deps.log(`Locking now: ${reason}`)
        deps.lockAndClose()
      } finally {
        lockNowInFlight = null
      }
    })()
    return lockNowInFlight
  }

  function forceLock(reason: string): Promise<void> {
    cancelPendingSignIn()
    if (!deps.isUnlocked()) return Promise.resolve()
    if (lockInFlight) return lockInFlight
    lockInFlight = (async () => {
      try {
        await deps.restoreDone(LOCK_RESTORE_WAIT_MS)
        await deps.flushRenderer(FLUSH_WAIT_MS)
        // The window may have locked itself meanwhile
        if (!deps.isUnlocked()) return
        deps.log(`Locking: ${reason}`)
        // A copy outside this computer if anything changed, waited for briefly (6d)
        await deps.copyBeforeClosing()
        // A sleep or screen lock may have locked meanwhile
        if (!deps.isUnlocked()) return
        // Back up while the database is still open: many people lock and never quit
        deps.autoBackupOnLock()
        deps.lockAndClose()
      } finally {
        lockInFlight = null
      }
    })()
    return lockInFlight
  }

  return { forceLock, lockNow }
}
