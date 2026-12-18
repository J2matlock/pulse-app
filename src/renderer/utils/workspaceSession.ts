import { pulseEvents } from '../events'

let generation = 0
pulseEvents.on('app:locking', () => { generation++ })
pulseEvents.on('app:locked', () => { generation++ })

/** A late reply belongs to the session that issued the request, even after a quick unlock. */
export function currentSession(): () => boolean {
  const atStart = generation
  return () => atStart === generation
}
