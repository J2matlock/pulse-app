/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// Mock window.api
const mockInvoke = vi.fn().mockResolvedValue(undefined)
const mockOn = vi.fn().mockReturnValue(() => {})
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: mockOn },
  writable: true,
  configurable: true,
})

// Mock stores
const mockSetPasswordSetup = vi.fn()
const mockLoadRules = vi.fn()
let mockSettingsState = { isLocked: true, isPasswordSetup: false, recoverySession: false }

vi.mock('../../../src/renderer/stores/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector: (s: typeof mockSettingsState & { setPasswordSetup: typeof mockSetPasswordSetup }) => unknown) =>
      selector({ ...mockSettingsState, setPasswordSetup: mockSetPasswordSetup }),
    { getState: () => ({ ...mockSettingsState, setPasswordSetup: mockSetPasswordSetup }) },
  ),
}))

vi.mock('zustand/react/shallow', () => ({
  useShallow: (fn: unknown) => fn,
}))

vi.mock('../../../src/renderer/stores/alertStore', () => ({
  useAlertStore: (selector: (s: { loadRules: typeof mockLoadRules }) => unknown) =>
    selector({ loadRules: mockLoadRules }),
}))

const mockLoadWorkspace = vi.fn().mockResolvedValue(undefined)
type WordsState = { vocab: object; gridVocab: Record<number, object>; isLoaded: boolean }
let workspaceListener: ((next: WordsState, prev: WordsState) => void) | null = null
vi.mock('../../../src/renderer/stores/workspaceStore', async () => ({
  useWorkspaceStore: {
    getState: () => ({ load: mockLoadWorkspace }),
    subscribe: (l: (next: WordsState, prev: WordsState) => void) => { workspaceListener = l; return () => { workspaceListener = null } },
  },
  wordsChanged: (await vi.importActual<typeof import('../../../src/renderer/stores/workspaceStore')>('../../../src/renderer/stores/workspaceStore')).wordsChanged,
}))

const mockLoadLinks = vi.fn().mockResolvedValue(undefined)
vi.mock('../../../src/renderer/stores/linkStore', () => ({
  useLinkStore: { getState: () => ({ load: mockLoadLinks }) },
}))

const gridState = {
  grids: [] as Array<{ id: number }>,
  activeGridId: null as number | null,
  loadedGridId: null as number | null,
  isLoading: false,
  loadGridList: vi.fn(async () => { gridState.grids = [{ id: 7 }, { id: 9 }] }),
  loadGrid: vi.fn(async (id: number) => { gridState.activeGridId = id }),
}
vi.mock('../../../src/renderer/stores/gridStore', () => ({
  useGridStore: { getState: () => gridState },
}))

vi.mock('../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('../../../src/renderer/hooks/useBackupReminder', () => ({
  checkBackupReminder: vi.fn().mockResolvedValue(undefined),
  checkWhatsNew: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn() },
}))

import { useAuthGating } from '../../../src/renderer/hooks/useAuthGating'
import { IPC } from '../../../src/shared/ipc-channels'
import { HINTS_SEEN_KEY, useHintStore } from '../../../src/renderer/stores/hintStore'
import { pulseEvents } from '../../../src/renderer/events'

describe('useAuthGating', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSettingsState = { isLocked: true, isPasswordSetup: false, recoverySession: false }
    mockInvoke.mockResolvedValue({ ok: false, error: 'not set' })
  })

  it('returns checking state initially', () => {
    const { result } = renderHook(() => useAuthGating())
    expect(result.current.authState).toBe('checking')
  })

  it.each([{ ok: false, error: 'Closed' }, { ok: true, data: null }, undefined])('never starts password setup on an inconclusive check (%j)', async response => {
    mockInvoke.mockResolvedValueOnce(response)
    const { result } = renderHook(() => useAuthGating())
    await act(async () => {})
    expect(result.current.authState).toBe('setup-error')
    expect(mockSetPasswordSetup).not.toHaveBeenCalled()
    mockSettingsState.isPasswordSetup = true
    mockInvoke.mockResolvedValueOnce({ ok: true, data: true })
    await act(async () => { result.current.retryCheck() })
    expect(result.current.authState).toBe('locked')
    expect(mockSetPasswordSetup).toHaveBeenCalledWith(true)
  })

  it('returns needs-setup when password is not set up', async () => {
    mockInvoke.mockResolvedValue({ ok: true, data: false })
    const { result } = renderHook(() => useAuthGating())
    await act(async () => { await vi.dynamicImportSettled?.() })
    // After checking, isPasswordSetup stays false -> needs-setup
    expect(result.current.authState).toBe('needs-setup')
  })

  it('returns locked when password is set up but locked', async () => {
    mockSettingsState = { isLocked: true, isPasswordSetup: true, recoverySession: false }
    mockInvoke.mockResolvedValue({ ok: true, data: true })
    const { result } = renderHook(() => useAuthGating())
    await act(async () => {})
    expect(result.current.authState).toBe('locked')
  })

  it('returns recovery when recoverySession is true', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: true }
    mockInvoke.mockResolvedValue({ ok: true, data: true })
    const { result } = renderHook(() => useAuthGating())
    await act(async () => {})
    expect(result.current.authState).toBe('recovery')
  })

  it('loads workspace words on unlock and listens for changes', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
    mockInvoke.mockResolvedValue({ ok: true, data: true })
    renderHook(() => useAuthGating())
    await act(async () => {})
    expect(mockLoadWorkspace).toHaveBeenCalled()
    expect(mockOn).toHaveBeenCalledWith(IPC.WORKSPACE_CHANGED, expect.any(Function))
  })

  it('starts the undo history afresh when the words change, not for other workspace changes (Q-089)', async () => {
    const { useUndoStore } = await import('../../../src/renderer/stores/undoStore')
    renderHook(() => useAuthGating())
    await act(async () => {})
    const step = { id: 's1', description: 'Deleted client', timestamp: 0, category: 'silent' as const, icon: 'trash' as const, undo: async () => {}, redo: async () => {} }
    useUndoStore.setState({ undoStack: [step], redoStack: [] })
    const before: WordsState = { vocab: { record: { one: 'client', many: 'clients' } }, gridVocab: {}, isLoaded: true }
    workspaceListener!({ ...before, gridVocab: {} }, before)
    expect(useUndoStore.getState().undoStack).toHaveLength(1)
    workspaceListener!({ ...before, vocab: {} }, { ...before, isLoaded: false })
    expect(useUndoStore.getState().undoStack).toHaveLength(1)
    workspaceListener!({ ...before, vocab: { record: { one: 'vehicle', many: 'vehicles' } } }, before)
    expect(useUndoStore.getState().undoStack).toHaveLength(0)
  })

  it('a new list with its own words keeps the undo history; changing a list\'s words starts it afresh (R3-02)', async () => {
    const { useUndoStore } = await import('../../../src/renderer/stores/undoStore')
    renderHook(() => useAuthGating())
    await act(async () => {})
    const step = { id: 's1', description: 'Deleted client', timestamp: 0, category: 'silent' as const, icon: 'trash' as const, undo: async () => {}, redo: async () => {} }
    useUndoStore.setState({ undoStack: [step], redoStack: [] })
    const before: WordsState = { vocab: { record: { one: 'client', many: 'clients' } }, gridVocab: { 1: { record: { one: 'family', many: 'families' } } }, isLoaded: true }
    const added = { ...before, gridVocab: { ...before.gridVocab, 2: { record: { one: 'vehicle', many: 'vehicles' } } } }
    workspaceListener!(added, before)
    expect(useUndoStore.getState().undoStack).toHaveLength(1)
    workspaceListener!({ ...added, gridVocab: { ...added.gridVocab, 1: { record: { one: 'household', many: 'households' } } } }, added)
    expect(useUndoStore.getState().undoStack).toHaveLength(0)
    useUndoStore.setState({ undoStack: [step], redoStack: [] })
    workspaceListener!({ ...added, gridVocab: { 2: added.gridVocab[2] } }, added)
    expect(useUndoStore.getState().undoStack).toHaveLength(0)
  })

  it('setShowOnboarding updates state', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.AUTH_IS_SETUP) return Promise.resolve({ ok: true, data: true })
      if (channel === IPC.ONBOARDING_CHECK) return Promise.resolve({ ok: true, data: { complete: true } })
      return Promise.resolve({ ok: false })
    })
    const { result } = renderHook(() => useAuthGating())
    await act(async () => {})
    act(() => { result.current.setShowOnboarding(true) })
    expect(result.current.authState).toBe('onboarding')
  })

  it('completeOnboarding sets onboarding off and loads rules', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.AUTH_IS_SETUP) return Promise.resolve({ ok: true, data: true })
      if (channel === IPC.ONBOARDING_CHECK) return Promise.resolve({ ok: true, data: { complete: true } })
      return Promise.resolve({ ok: false })
    })
    const { result } = renderHook(() => useAuthGating())
    await act(async () => {})
    act(() => { result.current.setShowOnboarding(true) })
    expect(result.current.authState).toBe('onboarding')
    mockLoadWorkspace.mockClear()
    act(() => { result.current.completeOnboarding() })
    expect(mockLoadRules).toHaveBeenCalled()
    // An example added during setup brings link types and list words (polish R2)
    expect(mockLoadLinks).toHaveBeenCalled()
    expect(mockLoadWorkspace).toHaveBeenCalled()
  })

  it('finishing setup fetches the new lists and opens the first one', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
    gridState.grids = []
    gridState.activeGridId = null
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.AUTH_IS_SETUP) return Promise.resolve({ ok: true, data: true })
      if (channel === IPC.ONBOARDING_CHECK) return Promise.resolve({ ok: true, data: { complete: true } })
      return Promise.resolve({ ok: false })
    })
    const { result } = renderHook(() => useAuthGating())
    await act(async () => {})
    act(() => { result.current.setShowOnboarding(true) })
    await act(async () => { result.current.completeOnboarding() })
    expect(gridState.loadGridList).toHaveBeenCalled()
    expect(gridState.loadGrid).toHaveBeenCalledWith(7)
    expect(result.current.authState).toBe('ready')
  })

  it('reads the open list again on unlock, so search, help and the tour see its records from any page', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
    gridState.activeGridId = 9
    gridState.loadedGridId = null
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.AUTH_IS_SETUP) return Promise.resolve({ ok: true, data: true })
      if (channel === IPC.ONBOARDING_CHECK) return Promise.resolve({ ok: true, data: { complete: true } })
      return Promise.resolve({ ok: false })
    })
    renderHook(() => useAuthGating())
    await act(async () => {})
    expect(gridState.loadGrid).toHaveBeenCalledWith(9)
  })

  it('leaves a list that is already loaded alone on unlock', async () => {
    mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
    gridState.activeGridId = 9
    gridState.loadedGridId = 9
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.AUTH_IS_SETUP) return Promise.resolve({ ok: true, data: true })
      if (channel === IPC.ONBOARDING_CHECK) return Promise.resolve({ ok: true, data: { complete: true } })
      return Promise.resolve({ ok: false })
    })
    renderHook(() => useAuthGating())
    await act(async () => {})
    expect(gridState.loadGrid).not.toHaveBeenCalled()
    gridState.loadedGridId = null
  })

  describe('one-time hints (UX pass Q7)', () => {
    function answers(hintsSeen: string | null) {
      mockSettingsState = { isLocked: false, isPasswordSetup: true, recoverySession: false }
      mockInvoke.mockImplementation((channel: string) => {
        if (channel === IPC.AUTH_IS_SETUP) return Promise.resolve({ ok: true, data: true })
        if (channel === IPC.ONBOARDING_CHECK) return Promise.resolve({ ok: true, data: { complete: true } })
        if (channel === IPC.SETTINGS_GET) return Promise.resolve({ ok: true, data: hintsSeen })
        return Promise.resolve({ ok: true, data: true })
      })
    }
    const wroteHints = () => mockInvoke.mock.calls.some(c => c[0] === IPC.SETTINGS_UPDATE && c[1] === HINTS_SEEN_KEY)

    it('loads the seen list on unlock', async () => {
      answers('["grid"]')
      renderHook(() => useAuthGating())
      await act(async () => {})
      expect(useHintStore.getState().seen).toEqual(new Set(['grid']))
    })

    it('a true first run (from the welcome screen) turns hints on, only when the setting is absent', async () => {
      answers(null)
      const { result } = renderHook(() => useAuthGating())
      await act(async () => {})
      act(() => { result.current.setShowOnboarding(true) })
      await act(async () => { result.current.completeOnboarding() })
      expect(mockInvoke).toHaveBeenCalledWith(IPC.SETTINGS_UPDATE, HINTS_SEEN_KEY, '[]')
    })

    it('a setting already there is left alone at the end of the first run', async () => {
      answers('all')
      const { result } = renderHook(() => useAuthGating())
      await act(async () => {})
      act(() => { result.current.setShowOnboarding(true) })
      await act(async () => { result.current.completeOnboarding() })
      expect(wroteHints()).toBe(false)
    })

    it('setup shown again after the last list was deleted doesn\'t turn hints on', async () => {
      answers(null)
      const { result } = renderHook(() => useAuthGating())
      await act(async () => {})
      act(() => { pulseEvents.emit('setup:open', { step: 'start' }) })
      expect(result.current.setupStart).toBe('start')
      await act(async () => { result.current.completeOnboarding() })
      expect(wroteHints()).toBe(false)
    })

    it('lock resets the seen list', async () => {
      answers('[]')
      const { rerender } = renderHook(() => useAuthGating())
      await act(async () => {})
      expect(useHintStore.getState().seen).toEqual(new Set())
      mockSettingsState = { ...mockSettingsState, isLocked: true }
      rerender()
      expect(useHintStore.getState().seen).toBeNull()
    })
  })
})
