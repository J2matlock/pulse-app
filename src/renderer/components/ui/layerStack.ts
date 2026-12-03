/**
 * One stack for everything that floats over the app and can be dismissed:
 * dialogs (ui/Dialog and the shells with their own markup), menus, popovers,
 * the first look and hint bubbles. It knows the order things were opened in,
 * so one rule holds everywhere:
 *
 * - Whatever opened last is on top: each layer's z-index comes from its place
 *   in the stack (layerZ), not from a fixed number per kind, so a dialog
 *   opened from a menu, or a menu from a dialog, is never drawn underneath.
 * - Escape dismisses only the topmost layer. When focus is inside it, the key
 *   goes to it as usual (a field inside it can still use Escape for itself);
 *   when focus is anywhere else (on the page, or inside a layer underneath),
 *   the stack hands Escape to the topmost layer and nothing underneath sees it.
 *   A layer's own key handlers check isTopLayer() before acting.
 * - An outside click dismisses only the topmost layer: a dialog's backdrop
 *   ignores a click that began while something was open above it.
 *
 * The help window and the "Show me" guide are not in the stack. They sit in
 * their own layer above all of it (LAYER.help, LAYER.guide), handle their own
 * keys, and Escape pressed inside them never reaches anything underneath.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

/** The first layer's z-index; each one opened above it adds LAYER_STEP */
export const LAYER_BASE = 200
export const LAYER_STEP = 10
/** Stays under toasts, tooltips and the help box (layers.ts) */
export const LAYER_MAX = 880

interface Entry {
  token: symbol
  rank: number
  /** The layer's own element(s), for "is focus inside it?" (the first is the layer itself) */
  el: () => HTMLElement | null | Array<HTMLElement | null>
  /** Dismiss it; left out: Escape does nothing while it is on top (it still swallows the key) */
  onEscape?: () => void
}

const stack: Entry[] = []

/** Open layers, oldest first (tests) */
export function openLayerCount(): number {
  return stack.length
}

function top(): Entry | undefined {
  return stack[stack.length - 1]
}

function elsOf(entry: Entry): HTMLElement[] {
  const v = entry.el()
  return (Array.isArray(v) ? v : [v]).filter((x): x is HTMLElement => !!x)
}

/** Escape pressed with focus outside the top layer: it is the top layer's, and only its */
function onKeyDownCapture(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  const t = top()
  if (!t) return
  const target = e.target instanceof Node ? e.target : null
  // The help window and the guide keep their own keys
  if (target instanceof Element && target.closest('[data-help-layer]')) return
  if (target && elsOf(t).some(el => el.contains(target))) return
  e.preventDefault()
  e.stopPropagation()
  t.onEscape?.()
}

let listening = false
function listen(): void {
  if (listening || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  listening = true
  // On the window, capturing: before any key handler on the page, so nothing underneath acts first
  window.addEventListener('keydown', onKeyDownCapture, true)
}
function unlisten(): void {
  if (!listening || stack.length > 0) return
  listening = false
  window.removeEventListener('keydown', onKeyDownCapture, true)
}

export interface LayerHandle {
  token: symbol
  /** Its z-index: above every layer open when it opened */
  z: number
  close: () => void
}

/** Put a layer on the stack; close() takes it off */
function nextRank(): number {
  return stack.length === 0 ? 0 : Math.max(...stack.map(s => s.rank)) + 1
}

export function openLayer(el: Entry['el'], onEscape?: () => void): LayerHandle {
  const rank = nextRank()
  const entry: Entry = { token: Symbol('layer'), rank, el, onEscape }
  stack.push(entry)
  listen()
  return {
    token: entry.token,
    z: layerZ(rank),
    close: () => {
      const i = stack.indexOf(entry)
      if (i >= 0) stack.splice(i, 1)
      unlisten()
    },
  }
}

/** The z-index the next layer to open will get */
export function nextLayerZ(): number {
  return layerZ(nextRank())
}

export function layerZ(rank: number): number {
  return Math.min(LAYER_BASE + rank * LAYER_STEP, LAYER_MAX)
}

/** Is this layer (by token, or by its element) the topmost one? */
export function isTopLayer(which: symbol | HTMLElement | null | undefined): boolean {
  const t = top()
  if (!t || !which) return false
  return typeof which === 'symbol' ? t.token === which : elsOf(t)[0] === which
}

/**
 * Is something open above this layer? False when it isn't on the stack at all
 * (then nothing is known to be above it). A layer's own key and click
 * handlers ask this before acting, so the one underneath never takes a key or
 * a click meant for the one above.
 */
export function hasLayerAbove(which: symbol | HTMLElement | null | undefined): boolean {
  if (!which) return false
  const i = stack.findIndex(e => (typeof which === 'symbol' ? e.token === which : elsOf(e)[0] === which))
  return i >= 0 && i < stack.length - 1
}

/** Dismiss the topmost layer (a lower layer's handler got a key meant for the one above it) */
export function escapeTopLayer(): boolean {
  const t = top()
  if (!t) return false
  t.onEscape?.()
  return true
}

/**
 * A layer while `active`: its place in the stack, its z-index, and whether it
 * is on top. `onEscape` is read when Escape comes, so it can change freely.
 */
export function useLayer(ref: React.RefObject<HTMLElement | null>, active: boolean, onEscape?: () => void, also?: React.RefObject<HTMLElement | null>): { z: number | undefined; isTop: () => boolean } {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape
  const tokenRef = useRef<symbol | null>(null)
  const [z, setZ] = useState<number | undefined>(undefined)
  const hasEscape = onEscape !== undefined

  useEffect(() => {
    if (!active) return
    // `also`: another element whose keys stay its own (a name being typed under its menu)
    const handle = openLayer(() => (also ? [ref.current, also.current] : ref.current), hasEscape ? () => onEscapeRef.current?.() : undefined)
    tokenRef.current = handle.token
    setZ(handle.z)
    return () => {
      handle.close()
      tokenRef.current = null
      setZ(undefined)
    }
  }, [active, ref, hasEscape, also])

  const isTop = useCallback(() => isTopLayer(tokenRef.current), [])
  // Before the effect has run (the first paint), the layer is about to be the top one
  return { z: z ?? (active ? layerZ(nextRank()) : undefined), isTop }
}
