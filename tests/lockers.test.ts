/**
 * Locking on sleep, screen lock or user switch (security sweep L1): the key
 * and the window's contents go at once, never after a copy to the second place.
 */
import { describe, it, expect } from 'vitest'
import { makeLockers, signInGuard, SHORT_FLUSH_WAIT_MS, SLEEP_RESTORE_WAIT_MS, LOCK_RESTORE_WAIT_MS, type LockerDeps } from '../src/main/lockers'

function setUp(over: Partial<LockerDeps> = {}) {
  const calls: string[] = []
  let unlocked = true
  const deps: LockerDeps = {
    isUnlocked: () => unlocked,
    flushRenderer: async (ms) => { calls.push(`flush ${ms}`) },
    // A copy to a slow folder that never finishes
    copyBeforeClosing: () => { calls.push('copy'); return new Promise<void>(() => {}) },
    autoBackupOnLock: () => { calls.push('backup') },
    lockAndClose: () => { calls.push('lock'); unlocked = false },
    restoreDone: async () => {},
    log: () => {},
    ...over,
  }
  return { calls, lockers: makeLockers(deps), isUnlocked: () => unlocked }
}

describe('lockNow (sleep, screen lock, user switch)', () => {
  it('locks after only a short flush, with no copy and no backup first', async () => {
    const { calls, lockers, isUnlocked } = setUp()
    await lockers.lockNow('system is going to sleep')
    expect(calls).toEqual([`flush ${SHORT_FLUSH_WAIT_MS}`, 'lock'])
    expect(isUnlocked()).toBe(false)
  })

  it('does not wait behind a slower lock that is waiting on a copy', async () => {
    const { calls, lockers, isUnlocked } = setUp()
    void lockers.forceLock('inactivity')
    await new Promise(r => setTimeout(r, 0))
    expect(calls).toContain('copy')
    expect(isUnlocked()).toBe(true)
    const started = Date.now()
    await lockers.lockNow('screen locked')
    expect(Date.now() - started).toBeLessThan(200)
    expect(isUnlocked()).toBe(false)
    // The slower lock, when its copy is given up on, doesn't back up or lock twice
    expect(calls.filter(c => c === 'lock')).toHaveLength(1)
    expect(calls).not.toContain('backup')
  })

  it('cancels a pending sign-in even before a key exists, without disturbing a later sign-in', async () => {
    const { calls, lockers } = setUp({ isUnlocked: () => false })
    const pending = signInGuard()
    await lockers.lockNow('screen locked')
    expect(pending).toThrow(/locked/)
    expect(signInGuard()).not.toThrow()
    expect(calls).toEqual([])
  })
})

describe('forceLock (inactivity, closing to the tray)', () => {
  it('still copies and backs up before locking', async () => {
    const { calls, lockers } = setUp({ copyBeforeClosing: async () => { calls.push('copy') } })
    await lockers.forceLock('inactivity')
    expect(calls).toEqual(['flush 1000', 'copy', 'backup', 'lock'])
  })
})

describe('a restore under way (it needs the key to open what it put in place)', () => {
  it.each(['lockNow', 'forceLock'] as const)('%s waits for it, then locks', async (which) => {
    let finish!: () => void
    const restoring = new Promise<void>(r => { finish = r })
    const { calls, lockers, isUnlocked } = setUp({ restoreDone: () => restoring, copyBeforeClosing: async () => {} })
    const locking = lockers[which]('system is going to sleep')
    await new Promise(r => setTimeout(r, 20))
    expect(isUnlocked()).toBe(true)
    expect(calls).toEqual([])
    finish()
    await locking
    expect(isUnlocked()).toBe(false)
    expect(calls).toContain('lock')
  })
})

describe('a restore that never finishes does not hold the lock forever', () => {
  it('sleep and screen lock wait for it only briefly, the other locks a little longer', async () => {
    const limits: Array<[string, number]> = []
    const { lockers, isUnlocked } = setUp({ copyBeforeClosing: async () => {} })
    const withLimit = setUp({ restoreDone: async (ms) => { limits.push(['lockNow', ms]) } })
    await withLimit.lockers.lockNow('system is going to sleep')
    const withLimit2 = setUp({ restoreDone: async (ms) => { limits.push(['forceLock', ms]) }, copyBeforeClosing: async () => {} })
    await withLimit2.lockers.forceLock('inactivity')
    expect(limits).toEqual([['lockNow', SLEEP_RESTORE_WAIT_MS], ['forceLock', LOCK_RESTORE_WAIT_MS]])
    expect(SLEEP_RESTORE_WAIT_MS).toBeLessThanOrEqual(10_000)
    expect(LOCK_RESTORE_WAIT_MS).toBeLessThanOrEqual(60_000)
    await lockers.lockNow('screen locked')
    expect(isUnlocked()).toBe(false)
  })
})
