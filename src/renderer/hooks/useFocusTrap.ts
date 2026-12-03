import { useEffect, useRef, useState } from 'react'
import { openLayer, isTopLayer, nextLayerZ } from '../components/ui/layerStack'

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href], [contenteditable="true"], summary'

export interface FocusTrapOptions {
  /**
   * Escape closes the dialog. Only the top-most open layer answers it, and it
   * gets Escape wherever focus is (src/renderer/components/ui/layerStack.ts).
   * A dialog with its own Escape handling passes it here rather than listening
   * for the key itself, so a dialog underneath never closes instead.
   */
  onEscape?: () => void
  /**
   * The dialog listens for Escape itself while focus is inside it (after a
   * keyboard drag, say, has had the chance to take it), guarded by
   * isTopLayer(); onEscape is then used only when focus is outside it.
   */
  ownEscape?: boolean
}

/**
 * Keeps Tab inside a dialog and puts it on the layer stack: a dialog opened
 * over another one takes Tab and Escape until it closes, so the one underneath
 * doesn't pull focus back to itself or close instead. Returns the dialog's
 * z-index (above everything open when it opened) for its outermost element.
 */
export function useFocusTrap(containerRef: React.RefObject<HTMLElement | null>, active: boolean, options?: FocusTrapOptions): number | undefined {
  const previousFocus = useRef<Element | null>(null)
  const onEscapeRef = useRef(options?.onEscape)
  onEscapeRef.current = options?.onEscape
  const ownEscape = options?.ownEscape ?? false
  const [z, setZ] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (!active) return

    previousFocus.current = document.activeElement

    const container = containerRef.current
    if (!container) return

    // On the stack: the dialog's place, and Escape when focus is outside it
    const layer = openLayer(() => containerRef.current, () => onEscapeRef.current?.())
    const isTop = () => isTopLayer(layer.token)
    setZ(layer.z)

    // Focus the first focusable element on the next frame, unless focus is already inside by then
    // (an autoFocus field, a focus() in the dialog's own effect, or a click): that choice stands
    const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE)
    if (firstFocusable) {
      requestAnimationFrame(() => {
        if (!container.contains(document.activeElement)) firstFocusable.focus()
      })
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (!isTop()) return
      // The help window and the guide's bubble float above dialogs and keep their own keys
      if (document.activeElement?.closest('[data-help-layer]')) return
      if (e.key === 'Escape') {
        if (ownEscape) return
        const onEscape = onEscapeRef.current
        if (!onEscape || e.defaultPrevented) return
        e.preventDefault()
        e.stopPropagation()
        onEscape()
        return
      }
      if (e.key !== 'Tab') return
      const el = containerRef.current
      if (!el) return

      const focusables = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (focusables.length === 0) { e.preventDefault(); return }

      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (!first || !last) return

      // Focus left the dialog (a click on the backdrop, or on nothing): bring it back in
      if (!el.contains(document.activeElement)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
        return
      }

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault()
          last.focus()
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      layer.close()
      setZ(undefined)
      if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected) {
        previousFocus.current.focus()
      }
    }
  }, [active, containerRef, ownEscape])

  // Before the effect has run (the first paint) it is about to be the top layer
  return z ?? (active ? nextLayerZ() : undefined)
}
