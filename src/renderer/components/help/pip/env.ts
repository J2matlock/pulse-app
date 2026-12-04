/**
 * The clock, randomness and frame scheduler Pip runs on. The app uses the real
 * ones; tests pass their own through PipEnvContext so every frame and every
 * fidget is repeatable.
 */
import { createContext, useContext } from 'react'

export interface PipEnv {
  now: () => number
  random: () => number
  requestFrame: (cb: () => void) => number
  cancelFrame: (id: number) => void
}

// Looked up at call time, not captured, so a spy or fake set up later still applies
export const realPipEnv: PipEnv = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  random: () => Math.random(),
  requestFrame: cb => window.requestAnimationFrame(() => cb()),
  cancelFrame: id => window.cancelAnimationFrame(id),
}

export const PipEnvContext = createContext<PipEnv>(realPipEnv)

export function usePipEnv(): PipEnv {
  return useContext(PipEnvContext)
}
