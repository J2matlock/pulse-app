import { randomUUID } from 'crypto'
import { getDb, registerCloseHook } from '../database'

/** Keep the authority to trash/restore a related record in main. A window can
 * replay only this step, in the right direction, in the original workspace. */
export function replayStore<T>() {
  const steps = new Map<string, { db: ReturnType<typeof getDb>; value: T; next: 'undo' | 'redo' }>()
  let listening = false
  return {
    keep(value: T): string {
      if (!listening) { registerCloseHook(() => steps.clear()); listening = true }
      const token = randomUUID()
      steps.set(token, { db: getDb(), value, next: 'undo' })
      if (steps.size > 200) steps.delete(steps.keys().next().value!)
      return token
    },
    has(token: string): boolean {
      return steps.get(token)?.db === getDb()
    },
    run<R>(token: string, direction: 'undo' | 'redo', fn: (value: T) => R): R | undefined {
      const step = steps.get(token)
      if (!step || step.db !== getDb() || step.next !== direction) return undefined
      const result = step.db.transaction(() => fn(step.value))()
      step.next = direction === 'undo' ? 'redo' : 'undo'
      return result
    },
  }
}
