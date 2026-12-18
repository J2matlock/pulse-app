import { useCallback, useEffect, useRef, useState } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { useShallow } from 'zustand/react/shallow'
import { useAlertStore } from '../stores/alertStore'
import { useWorkspaceStore, wordsChanged } from '../stores/workspaceStore'
import { useEverydayModeStore } from '../stores/everydayModeStore'
import { useUndoStore } from '../stores/undoStore'
import { useLinkStore } from '../stores/linkStore'
import { useActivityTypeStore } from '../stores/activityTypeStore'
import { useGridStore } from '../stores/gridStore'
import { startHintsForNewUser, useHintStore } from '../stores/hintStore'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'
import { checkBackupReminder, checkWhatsNew } from './useBackupReminder'
import { pulseEvents } from '../events'

export type SetupStart = 'welcome' | 'start' | 'template-file' | 'sheet-name' | 'blank'

export type AuthState = 'checking' | 'setup-error' | 'needs-setup' | 'locking' | 'locked' | 'recovery' | 'onboarding' | 'ready'

interface UseAuthGatingReturn {
  authState: AuthState
  retryCheck: () => void
  /** Where setup starts: the welcome screen, or (shown again with no lists left) one of its starting points */
  setupStart: SetupStart
  setShowOnboarding: (v: boolean) => void
  completeOnboarding: () => void
}

export function useAuthGating(): UseAuthGatingReturn {
  const { isLocked, lockPending, isPasswordSetup, recoverySession } = useSettingsStore(useShallow(s => ({
    isLocked: s.isLocked,
    lockPending: s.lockPending,
    isPasswordSetup: s.isPasswordSetup,
    recoverySession: s.recoverySession,
  })))
  const setPasswordSetup = useSettingsStore(s => s.setPasswordSetup)
  const loadRules = useAlertStore(s => s.loadRules)

  const [setupCheck, setSetupCheck] = useState<'checking' | 'failed' | 'done'>('checking')
  const [onboardingChecked, setOnboardingChecked] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [setupStart, setSetupStart] = useState<SetupStart>('welcome')
  // With no lists left (the last one deleted, or the sample removed), setup can be shown again
  useEffect(() => pulseEvents.on('setup:open', ({ step }) => { setSetupStart(step); setShowOnboarding(true) }), [])
  const prevLockedRef = useRef(true)

  // Only an explicit "no password" can start a new workspace. A transport
  // failure mustn't look like a first launch to someone with existing data.
  useEffect(() => {
    if (setupCheck !== 'checking') return
    let cancelled = false
    async function checkSetup() {
      const result = await safeInvoke(IPC.AUTH_IS_SETUP)
      if (cancelled) return
      if (!result?.ok || typeof result.data !== 'boolean') { setSetupCheck('failed'); return }
      setPasswordSetup(result.data)
      setSetupCheck('done')
    }
    void checkSetup().catch(() => { if (!cancelled) setSetupCheck('failed') })
    return () => { cancelled = true }
  }, [setPasswordSetup, setupCheck])

  // Load alert rules and optionally show onboarding when unlocked
  useEffect(() => {
    let cancelled = false
    if (prevLockedRef.current && !isLocked && isPasswordSetup) {
      void useWorkspaceStore.getState().load()
      void useEverydayModeStore.getState().load()
      void useActivityTypeStore.getState().load()
      void useHintStore.getState().load()
      void (async () => {
        try {
          const result = await safeInvoke(IPC.ONBOARDING_CHECK)
          if (cancelled) return
          setOnboardingChecked(true)
          if (result.ok && !result.data.complete) {
            setShowOnboarding(true)
            return
          }
        } catch {
          if (cancelled) return
          setOnboardingChecked(true)
          /* ignore — proceed normally on error */
        }
        if (cancelled) return
        loadRules()
        // The lock dropped the open list's records; read them again here, not only when the list
        // page next shows, or Ctrl+K, Help and the tour treat that list as empty meanwhile
        const grid = useGridStore.getState()
        if (grid.activeGridId !== null && grid.loadedGridId !== grid.activeGridId && !grid.isLoading) void grid.loadGrid(grid.activeGridId)
        // A failed data update is explained on the lock screen when it happens:
        // a failed update leaves the data unopenable, so there is no unlock to toast after (AUDIT-003)
        await checkBackupReminder()
        await checkWhatsNew()
      })()
    }
    if (isLocked) {
      setShowOnboarding(false)
      setOnboardingChecked(false)
      useHintStore.getState().reset()
    }
    prevLockedRef.current = isLocked
    return () => { cancelled = true }
  }, [isLocked, isPasswordSetup, loadRules])

  // Setup made lists the main screen hasn't fetched yet: fetch them and open the first,
  // so the new list shows straight away instead of after a trip to another page.
  // A template file added there also brings link types and list words, which load only once.
  // Only a true first run (setup from the welcome screen) turns the one-time hints on;
  // setup shown again after the last list was deleted is for someone who knows Pulse.
  const finishSetup = useCallback(() => {
    const firstRun = setupStart === 'welcome'
    setShowOnboarding(false)
    setSetupStart('welcome')
    loadRules()
    void useLinkStore.getState().load()
    void useWorkspaceStore.getState().load()
    void (async () => {
      if (firstRun) await startHintsForNewUser()
      await useHintStore.getState().load()
    })()
    void (async () => {
      const store = useGridStore.getState()
      await store.loadGridList()
      const { grids, activeGridId, loadGrid } = useGridStore.getState()
      if (grids.length > 0 && !grids.some(g => g.id === activeGridId)) await loadGrid(grids[0]!.id)
    })()
  }, [loadRules, setupStart])

  const completeOnboarding = finishSetup

  // Words or features changed elsewhere (another window, applying a starter)
  useEffect(() => window.api.on(IPC.WORKSPACE_CHANGED, () => { void useWorkspaceStore.getState().load() }), [])
  // Undo steps are labelled in the words of the moment ("Deleted client"); once the words change,
  // the history would read in the old ones, so it starts afresh (Q-089, D-031)
  useEffect(() => useWorkspaceStore.subscribe((next, prev) => {
    if (wordsChanged(next, prev)) useUndoStore.getState().clear()
  }), [])
  useEffect(() => window.api.on(IPC.ACTIVITY_TYPES_CHANGED, () => { void useActivityTypeStore.getState().load() }), [])

  // Derive the auth state
  let authState: AuthState = 'ready'
  if (setupCheck === 'failed') {
    authState = 'setup-error'
  } else if (setupCheck === 'checking') {
    authState = 'checking'
  } else if (lockPending) {
    authState = 'locking'
  } else if (!isPasswordSetup) {
    authState = 'needs-setup'
  } else if (isLocked) {
    authState = 'locked'
  } else if (recoverySession) {
    authState = 'recovery'
  } else if (showOnboarding) {
    authState = 'onboarding'
  } else if (!onboardingChecked) {
    authState = 'checking'
  }

  return {
    authState,
    retryCheck: () => setSetupCheck('checking'),
    setupStart,
    setShowOnboarding,
    completeOnboarding,
  }
}
