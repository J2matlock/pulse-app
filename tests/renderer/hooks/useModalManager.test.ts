/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useModalManager } from '../../../src/renderer/hooks/useModalManager'
import { pulseEvents } from '../../../src/renderer/events'

describe('useModalManager', () => {
  it('all modals default to closed/false/null', () => {
    const { result } = renderHook(() => useModalManager())
    expect(result.current.commandPaletteOpen).toBe(false)
    expect(result.current.shortcutsOpen).toBe(false)
    expect(result.current.whatsNewOpen).toBe(false)
    expect(result.current.globalTaskOpen).toBe(false)
  })

  it('a lock closes the palette, the shortcuts list, What\'s new and the task dialog, so they don\'t come back after unlocking', () => {
    const { result } = renderHook(() => useModalManager())
    act(() => {
      result.current.setCommandPaletteOpen(true)
      result.current.setShortcutsOpen(true)
      result.current.setWhatsNewOpen(true)
      result.current.setGlobalTaskOpen(true)
    })
    act(() => { pulseEvents.emit('app:locked') })
    expect(result.current.commandPaletteOpen).toBe(false)
    expect(result.current.shortcutsOpen).toBe(false)
    expect(result.current.whatsNewOpen).toBe(false)
    expect(result.current.globalTaskOpen).toBe(false)
  })

  it('the first look starts closed and toggles (UX pass Q7)', () => {
    const { result } = renderHook(() => useModalManager())
    expect(result.current.firstLook).toBe(false)
    act(() => { result.current.setFirstLook(true) })
    expect(result.current.firstLook).toBe(true)
    act(() => { result.current.setFirstLook(false) })
    expect(result.current.firstLook).toBe(false)
  })

  it('setCommandPaletteOpen toggles command palette', () => {
    const { result } = renderHook(() => useModalManager())
    act(() => { result.current.setCommandPaletteOpen(true) })
    expect(result.current.commandPaletteOpen).toBe(true)
  })

  it('setShortcutsOpen toggles shortcuts modal', () => {
    const { result } = renderHook(() => useModalManager())
    act(() => { result.current.setShortcutsOpen(true) })
    expect(result.current.shortcutsOpen).toBe(true)
  })

  it('setWhatsNewOpen toggles whats new modal', () => {
    const { result } = renderHook(() => useModalManager())
    act(() => { result.current.setWhatsNewOpen(true) })
    expect(result.current.whatsNewOpen).toBe(true)
  })

  it('setGlobalTaskOpen toggles global task modal', () => {
    const { result } = renderHook(() => useModalManager())
    act(() => { result.current.setGlobalTaskOpen(true) })
    expect(result.current.globalTaskOpen).toBe(true)
    act(() => { result.current.setGlobalTaskOpen(false) })
    expect(result.current.globalTaskOpen).toBe(false)
  })

  it('modals are independent of each other', () => {
    const { result } = renderHook(() => useModalManager())
    act(() => {
      result.current.setWhatsNewOpen(true)
      result.current.setCommandPaletteOpen(true)
    })
    expect(result.current.whatsNewOpen).toBe(true)
    expect(result.current.commandPaletteOpen).toBe(true)
    expect(result.current.shortcutsOpen).toBe(false)
    expect(result.current.globalTaskOpen).toBe(false)
  })
})
