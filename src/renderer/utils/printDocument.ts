import { pulseEvents } from '../events'

/**
 * Keep the print document until the system dialog closes. Some platforms
 * return from print() immediately. A lock must also clear the private copy
 * if the dialog is still open or the platform never sends afterprint.
 */
export function printDocument(write: (doc: Document) => void): boolean {
  if (typeof document === 'undefined') return false
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;border:0'
  iframe.tabIndex = -1
  iframe.setAttribute('aria-hidden', 'true')
  let timer: ReturnType<typeof setTimeout> | undefined
  const cleanup = () => {
    clearTimeout(timer)
    beforeLock()
    afterLock()
    iframe.remove()
  }
  const beforeLock = pulseEvents.on('app:locking', cleanup)
  const afterLock = pulseEvents.on('app:locked', cleanup)
  try {
    document.body.appendChild(iframe)
    const frame = iframe.contentWindow
    const doc = iframe.contentDocument ?? frame?.document
    if (!doc || !frame) {
      cleanup()
      return false
    }
    write(doc)
    frame.addEventListener('afterprint', cleanup, { once: true })
    timer = setTimeout(cleanup, 10 * 60_000)
    frame.focus()
    frame.print()
    return true
  } catch {
    cleanup()
    return false
  }
}
