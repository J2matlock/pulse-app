/**
 * settingsStore.test.ts — Zustand settings store unit tests.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Mock window.api before importing the store
const mockInvoke = vi.fn()
;(globalThis as Record<string, unknown>).window = { api: { invoke: mockInvoke } }

// Mock crypto.randomUUID (needed by undoStore)
vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid' })

import { useSettingsStore, localeClockFormat } from '../../../src/renderer/stores/settingsStore'
import { useUndoStore } from '../../../src/renderer/stores/undoStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import { withUnsavedEdits } from '../../../src/renderer/stores/gridCellEditSlice'
import { useContactsStore } from '../../../src/renderer/stores/contactsStore'
import { useTaskStore } from '../../../src/renderer/stores/taskStore'
import type { GridRow, CaseloadTask, Provider } from '../../../src/shared/types'

const initialState = {
  isLocked: true,
  isPasswordSetup: false,
  theme: 'system' as const,
  autoLockMinutes: 30,
  focusModeOpen: false,
  recoverySession: false,
}

describe('settingsStore', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
    useSettingsStore.setState(initialState)
    useUndoStore.setState({ undoStack: [], redoStack: [], toast: null, isUndoing: false })
  })

  describe('lock / unlock', () => {
    it('lock() sets isLocked to true', async () => {
      useSettingsStore.setState({ isLocked: false })
      mockInvoke.mockResolvedValue(undefined)

      await useSettingsStore.getState().lock()
      expect(useSettingsStore.getState().isLocked).toBe(true)
    })

    it('remembers the idle minutes only when the idle timer locked (UX-A-29) and sends idle vs manual AUTH_LOCK (L1)', async () => {
      mockInvoke.mockResolvedValue({ ok: true, data: true })
      useSettingsStore.setState({ isLocked: false, autoLockMinutes: 20 })
      await useSettingsStore.getState().lockAfterIdle()
      expect(useSettingsStore.getState().lockedAfterIdleMinutes).toBe(20)
      expect(mockInvoke).toHaveBeenCalledWith('auth:lock', 'idle')
      mockInvoke.mockClear()
      useSettingsStore.setState({ isLocked: false })
      await useSettingsStore.getState().lock()
      expect(useSettingsStore.getState().lockedAfterIdleMinutes).toBeNull()
      expect(mockInvoke).toHaveBeenCalledWith('auth:lock')
    })

    it('setLocked(false) unlocks', () => {
      useSettingsStore.getState().setLocked(false)
      expect(useSettingsStore.getState().isLocked).toBe(false)
    })

    it('lock() clears undo store', async () => {
      useUndoStore.setState({
        undoStack: [{
          id: '1', description: 'test', timestamp: Date.now(),
          category: 'silent', icon: 'pencil',
          undo: async () => {}, redo: async () => {},
        }],
        redoStack: [],
      })
      mockInvoke.mockResolvedValue(undefined)

      await useSettingsStore.getState().lock()
      expect(useUndoStore.getState().undoStack).toHaveLength(0)
      expect(useUndoStore.getState().redoStack).toHaveLength(0)
    })

    it('lock() drops records, contacts and tasks from memory, keeping which list was open (A24-11)', async () => {
      useGridStore.setState({
        activeGridId: 3, loadedGridId: 3,
        rows: [{ row_id: 1, col_5: 'Jane Doe' } as GridRow],
        rowTagsMap: new Map([[1, ['vip']]]), selectedRowIds: new Set([1]), sortedRowIds: [1], pinnedRowId: 1,
      })
      useContactsStore.setState({
        providers: [{ id: 9, name: 'Dr Smith' } as Provider], selectedProviderId: 9,
        selectedProvider: { id: 9, name: 'Dr Smith' } as Provider, initialLoadDone: true,
      })
      useTaskStore.setState({ tasks: [{ id: 4, title: 'Call Jane' } as CaseloadTask] })
      mockInvoke.mockResolvedValue(undefined)

      await useSettingsStore.getState().lock()

      const g = useGridStore.getState()
      expect(g.rows).toEqual([])
      expect(g.rowTagsMap.size).toBe(0)
      expect(g.selectedRowIds.size).toBe(0)
      expect(g.sortedRowIds).toEqual([])
      expect(g.pinnedRowId).toBeNull()
      expect(g.loadedGridId).toBeNull()
      expect(g.activeGridId).toBe(3)
      const c = useContactsStore.getState()
      expect(c.providers).toEqual([])
      expect(c.selectedProvider).toBeNull()
      expect(c.initialLoadDone).toBe(false)
      expect(useTaskStore.getState().tasks).toEqual([])
    })

    it('lock() also forgets saved cell values and other lists\' search text (R3-03)', async () => {
      useGridStore.setState({ activeGridId: 3, loadedGridId: 3, rows: [{ row_id: 1, col_5: 'Jane' } as GridRow], columns: [], hiddenColumns: [] })
      mockInvoke.mockImplementation(async (channel: string) => channel === 'cell:update'
        ? { ok: true, data: { sysLogId: null } }
        : channel === 'grid:get-full' ? { ok: false, error: 'not in this test' } : { ok: true, data: null })
      await useGridStore.getState().updateCell(1, 5, 'Jane Doe')
      const fresh = [{ row_id: 1, col_5: 'Jane' } as GridRow]
      expect(withUnsavedEdits(fresh, 0)[0]!.col_5).toBe('Jane Doe')
      // List 3 searched for a name, then another list opened: list 3's search is put away
      useGridStore.setState({ searchQuery: 'Jane Doe' })
      await useGridStore.getState().loadGrid(4)
      mockInvoke.mockResolvedValue(undefined)

      await useSettingsStore.getState().lock()

      expect(withUnsavedEdits(fresh, 0)).toBe(fresh)
      mockInvoke.mockImplementation(async () => ({ ok: false, error: 'not in this test' }))
      await useGridStore.getState().loadGrid(3)
      expect(useGridStore.getState().searchQuery).toBe('')
    })

    it('lock() clears focusModeOpen', async () => {
      useSettingsStore.setState({ isLocked: false, focusModeOpen: true })
      mockInvoke.mockResolvedValue(undefined)

      await useSettingsStore.getState().lock()
      expect(useSettingsStore.getState().focusModeOpen).toBe(false)
    })

    it('lock() clears recoverySession', async () => {
      useSettingsStore.setState({ isLocked: false, recoverySession: true })
      mockInvoke.mockResolvedValue(undefined)

      await useSettingsStore.getState().lock()
      expect(useSettingsStore.getState().recoverySession).toBe(false)
    })

    it('lock() still locks UI if IPC fails', async () => {
      useSettingsStore.setState({ isLocked: false })
      mockInvoke.mockRejectedValue(new Error('IPC failure'))

      await useSettingsStore.getState().lock()
      expect(useSettingsStore.getState().isLocked).toBe(true)
    })
  })

  describe('theme', () => {
    it('setTheme changes theme', () => {
      useSettingsStore.getState().setTheme('light')
      expect(useSettingsStore.getState().theme).toBe('light')
    })

    it('setTheme accepts system', () => {
      useSettingsStore.getState().setTheme('system')
      expect(useSettingsStore.getState().theme).toBe('system')
    })

    it('setTheme accepts bliss', () => {
      useSettingsStore.getState().setTheme('bliss')
      expect(useSettingsStore.getState().theme).toBe('bliss')
    })
  })

  describe('autoLockMinutes', () => {
    it('setAutoLockMinutes updates value', () => {
      useSettingsStore.getState().setAutoLockMinutes(15)
      expect(useSettingsStore.getState().autoLockMinutes).toBe(15)
    })
  })

  describe('hydrateFromSettings', () => {
    it('hydrates theme from settings record (and migrates legacy xp to bliss)', () => {
      useSettingsStore.getState().hydrateFromSettings({ theme: 'light' })
      expect(useSettingsStore.getState().theme).toBe('light')
      useSettingsStore.getState().hydrateFromSettings({ theme: 'bliss' })
      expect(useSettingsStore.getState().theme).toBe('bliss')
      useSettingsStore.getState().hydrateFromSettings({ theme: 'light' })
      useSettingsStore.getState().hydrateFromSettings({ theme: 'xp' })
      expect(useSettingsStore.getState().theme).toBe('bliss')
    })

    it('hydrates autoLockMinutes from settings record', () => {
      useSettingsStore.getState().hydrateFromSettings({ auto_lock_minutes: '10' })
      expect(useSettingsStore.getState().autoLockMinutes).toBe(10)
    })

    it('ignores invalid theme values', () => {
      useSettingsStore.getState().hydrateFromSettings({ theme: 'purple' })
      // Should remain unchanged
      expect(useSettingsStore.getState().theme).toBe('system')
    })

    it("a new install follows the computer's light/dark choice until a theme is saved (UX-A-02)", () => {
      expect(useSettingsStore.getInitialState().theme).toBe('system')
      // Nothing stored (a fresh install): still the computer's choice
      useSettingsStore.getState().hydrateFromSettings({})
      expect(useSettingsStore.getState().theme).toBe('system')
      // An existing install keeps what it saved
      useSettingsStore.getState().hydrateFromSettings({ theme: 'dark' })
      expect(useSettingsStore.getState().theme).toBe('dark')
    })

    describe("clock format follows the computer until one is chosen (UX pass Q1c)", () => {
      function mockHourCycle(cycle: string | undefined) {
        const Real = Intl.DateTimeFormat
        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation((function (locale?: string | string[], opts?: Intl.DateTimeFormatOptions) {
          const real = new Real(locale, opts)
          return { ...real, resolvedOptions: () => ({ ...real.resolvedOptions(), hourCycle: cycle }) }
        }) as unknown as typeof Intl.DateTimeFormat)
      }
      afterEach(() => vi.restoreAllMocks())

      it.each([
        ['h23', '24h'], ['h24', '24h'], ['h12', '12h'], ['h11', '12h'], [undefined, '12h'],
      ] as const)('hour cycle %s with nothing stored gives %s, and nothing is written', (cycle, expected) => {
        mockHourCycle(cycle)
        mockInvoke.mockClear()
        expect(localeClockFormat()).toBe(expected)
        useSettingsStore.getState().hydrateFromSettings({})
        expect(useSettingsStore.getState().clockFormat).toBe(expected)
        expect(mockInvoke).not.toHaveBeenCalled()
      })

      it('a stored clock format always wins over the computer', () => {
        mockHourCycle('h23')
        useSettingsStore.getState().hydrateFromSettings({ clock_format: '12h' })
        expect(useSettingsStore.getState().clockFormat).toBe('12h')
        mockHourCycle('h12')
        useSettingsStore.getState().hydrateFromSettings({ clock_format: '24h' })
        expect(useSettingsStore.getState().clockFormat).toBe('24h')
      })

      it('week start stays Sunday until chosen (main reads the stored value for requirement weeks)', () => {
        useSettingsStore.setState({ weekStart: 'sunday' })
        useSettingsStore.getState().hydrateFromSettings({})
        expect(useSettingsStore.getState().weekStart).toBe('sunday')
        useSettingsStore.getState().hydrateFromSettings({ week_start: 'monday' })
        expect(useSettingsStore.getState().weekStart).toBe('monday')
      })
    })

    it('keeps a saved zoom anywhere from 50% to 200%, and drops one outside it (AUDIT-055)', () => {
      useSettingsStore.getState().hydrateFromSettings({ ui_scale: '200' })
      expect(useSettingsStore.getState().uiScale).toBe(200)
      // The Settings slider goes down to 50%, so a saved 60% comes back too
      useSettingsStore.getState().hydrateFromSettings({ ui_scale: '60' })
      expect(useSettingsStore.getState().uiScale).toBe(60)
      useSettingsStore.getState().hydrateFromSettings({ ui_scale: '205' })
      expect(useSettingsStore.getState().uiScale).toBe(60)
      useSettingsStore.getState().hydrateFromSettings({ ui_scale: '40' })
      expect(useSettingsStore.getState().uiScale).toBe(60)
    })

    it('ignores non-numeric autoLock values', () => {
      useSettingsStore.getState().hydrateFromSettings({ auto_lock_minutes: 'abc' })
      expect(useSettingsStore.getState().autoLockMinutes).toBe(15)
    })
  })

  describe('passwordSetup', () => {
    it('setPasswordSetup toggles flag', () => {
      useSettingsStore.getState().setPasswordSetup(true)
      expect(useSettingsStore.getState().isPasswordSetup).toBe(true)
      useSettingsStore.getState().setPasswordSetup(false)
      expect(useSettingsStore.getState().isPasswordSetup).toBe(false)
    })
  })
})
