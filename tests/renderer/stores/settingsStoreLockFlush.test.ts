/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest'

// An open cell editor saves on blur. lock() must blur it before AUTH_LOCK
// closes the database, or the typed value is lost.
const order: string[] = []
const mockInvoke = vi.fn(async (channel: string) => { order.push(channel); return { ok: true, data: true } })
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true })

import { useSettingsStore } from '../../../src/renderer/stores/settingsStore'

describe('settingsStore.lock saves pending edits first', () => {
  it('hides work immediately and waits for the closing database before accepting another unlock', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    mockInvoke.mockImplementationOnce(async () => { await pending; return { ok: true, data: true } })
    useSettingsStore.setState({ isLocked: false, isPasswordSetup: true })
    const closing = useSettingsStore.getState().lock()
    expect(useSettingsStore.getState()).toMatchObject({ isLocked: true, lockPending: true })
    useSettingsStore.getState().setLocked(false)
    await useSettingsStore.getState().lock()
    expect(mockInvoke).toHaveBeenCalledTimes(1)
    expect(useSettingsStore.getState().isLocked).toBe(true)
    finish()
    await closing
    expect(useSettingsStore.getState()).toMatchObject({ isLocked: true, lockPending: false })
  })

  it('ends recovery setup when main has already locked without sending a second lock', async () => {
    mockInvoke.mockClear()
    useSettingsStore.setState({ isLocked: true, isPasswordSetup: false, recoverySession: true })
    await useSettingsStore.getState().lock('forced')
    expect(useSettingsStore.getState()).toMatchObject({ isLocked: true, lockPending: false, isPasswordSetup: true, recoverySession: false })
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it('blurs the focused editor before locking', async () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    input.addEventListener('blur', () => order.push('blur'))

    useSettingsStore.setState({ isLocked: false })
    await useSettingsStore.getState().lock()

    expect(order.indexOf('blur')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('blur')).toBeLessThan(order.indexOf('auth:lock'))
    expect(useSettingsStore.getState().isLocked).toBe(true)
    input.remove()
  })
})
