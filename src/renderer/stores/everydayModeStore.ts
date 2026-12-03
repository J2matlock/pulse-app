import { create } from 'zustand'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'

const CACHE_KEY = 'pulse-everyday-mode'

function readCache(): boolean {
  try {
    return localStorage.getItem(CACHE_KEY) === 'true'
  } catch {
    return false
  }
}

function writeCache(on: boolean): void {
  try {
    localStorage.setItem(CACHE_KEY, on ? 'true' : 'false')
  } catch {
    // storage unavailable
  }
}

interface EverydayModeStore {
  everydayMode: boolean
  isLoaded: boolean
  load: () => Promise<void>
  setEverydayMode: (on: boolean) => Promise<boolean>
}

export const useEverydayModeStore = create<EverydayModeStore>((set) => ({
  everydayMode: readCache(),
  isLoaded: false,

  load: async () => {
    const res = await safeInvoke<string | null>(IPC.SETTINGS_GET, 'everyday_mode')
    if (res.ok) {
      const on = res.data === 'true'
      writeCache(on)
      set({ everydayMode: on, isLoaded: true })
    } else {
      set({ isLoaded: true })
    }
  },

  setEverydayMode: async (on: boolean) => {
    const prev = useEverydayModeStore.getState().everydayMode
    writeCache(on)
    set({ everydayMode: on, isLoaded: true })
    const res = await safeInvoke(IPC.SETTINGS_UPDATE, 'everyday_mode', on ? 'true' : 'false')
    if (!res.ok) {
      writeCache(prev)
      set({ everydayMode: prev })
      return false
    }
    return true
  },
}))

export function useEverydayMode(): boolean {
  return useEverydayModeStore(s => s.everydayMode)
}

/**
 * Whether setup tools are hidden right now (Everyday mode). It guards against changing
 * setup by accident during day-to-day work; it is not a lock, anyone can switch it off.
 */
export function setupHidden(): boolean {
  return useEverydayModeStore.getState().everydayMode
}
