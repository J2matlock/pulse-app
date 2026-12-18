import { useEffect, useRef, useState } from 'react'
import { openLayer, isTopLayer, nextLayerZ } from '../components/ui/layerStack'

const FOCUSABLE = 'button, input, select, textarea, [tabindex], a[href], [contenteditable="true"], summary'

/** Query at the moment of the keypress. Forms often hide or disable a whole
 * section after the first field has received focus. */
function tabStops(root: HTMLElement): HTMLElement[] {
  const visible = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => {
    if (el.matches(':disabled, input[type="hidden"]') || el.closest('[hidden], [inert]')) return false
    if (el.hasAttribute('tabindex') && el.tabIndex < 0) return false
    // Chromium can check ancestors and collapsed sections in one call.
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true })
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement && !node.open && !node.querySelector(':scope > summary')?.contains(el)) return false
      const style = getComputedStyle(node)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
      if (node === root) break
    }
    return true
  })
  // A named radio group occupies a single place in the native Tab order.
  return visible.filter(el => {
    if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true
    const group = visible.filter((other): other is HTMLInputElement =>
      other instanceof HTMLInputElement && other.type === 'radio' && other.name === el.name && other.form === el.form)
    return (group.find(radio => radio.checked) ?? group[0]) === el
  })
}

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
    const frame = requestAnimationFrame(() => {
      if (!isTop() || !container.isConnected || container.contains(document.activeElement)) return
      const target = tabStops(container)[0] ?? container
      target.focus()
    })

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
      if (e.key !== 'Tab' || e.defaultPrevented) return
      const el = containerRef.current
      if (!el) return

      const focusables = tabStops(el)
      if (focusables.length === 0) { e.preventDefault(); el.focus(); return }

      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (!first || !last) return

      // Focus left the dialog (a click on the backdrop, or on nothing): bring it back in
      if (!el.contains(document.activeElement) || document.activeElement === el) {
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
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', handleKeyDown)
      const restoreFocus = isTop()
      layer.close()
      setZ(undefined)
      if (restoreFocus && previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected) {
        previousFocus.current.focus()
      }
    }
  }, [active, containerRef, ownEscape])

  // Before the effect has run (the first paint) it is about to be the top layer
  return z ?? (active ? nextLayerZ() : undefined)
}
