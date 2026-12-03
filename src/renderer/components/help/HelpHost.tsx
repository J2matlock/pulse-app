/**
 * Where the help box lives: the help window and the "Show me" guide, in a
 * layer of their own on top of the app.
 *
 * Presses inside the layer don't reach the page's "click outside" handlers,
 * so a menu or dialog the guide is pointing into stays open while the
 * person uses the bubble or the window.
 */
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { HelpWindow } from './HelpWindow'
import { GuideOverlay } from './GuideOverlay'

const KEPT_IN = ['mousedown', 'pointerdown', 'touchstart', 'click'] as const

export function HelpHost(): React.ReactElement | null {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null)
  const made = useRef(false)

  useEffect(() => {
    if (made.current) return
    made.current = true
    const el = document.createElement('div')
    el.setAttribute('data-help-layer', '')
    document.body.appendChild(el)
    // React's own listeners on this node run first (they were added when the portal mounted)
    const stop = (e: Event) => e.stopPropagation()
    setLayer(el)
    // Added on the next frame, after React has put its own listeners on the node
    const raf = requestAnimationFrame(() => { for (const type of KEPT_IN) el.addEventListener(type, stop) })
    return () => {
      cancelAnimationFrame(raf)
      for (const type of KEPT_IN) el.removeEventListener(type, stop)
      el.remove()
      made.current = false
    }
  }, [])

  if (!layer) return null
  return createPortal(
    <>
      <HelpWindow />
      <GuideOverlay />
    </>,
    layer,
  )
}
