import { modText } from '../../shared/shortcuts'

/** True on macOS, where shortcuts use Cmd instead of Ctrl. */
export const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent)

/** The shortcut modifier: Ctrl, or Cmd on a Mac (Ctrl works there too). */
export function isMod(e: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return e.ctrlKey || (IS_MAC && e.metaKey)
}

/**
 * The key pressed, with a letter always small: Caps Lock turns Ctrl+Z into "Z", and Caps Lock
 * with Shift turns Ctrl+Shift+D into "d", so letter shortcuts compare this and test Shift apart.
 */
export function keyOf(e: { key: string }): string {
  return e.key.length === 1 ? e.key.toLowerCase() : e.key
}

/** Help text that says "Ctrl+…", with ⌘ in place of Ctrl on a Mac */
export function modHelp(text: string): string {
  return modText(text, IS_MAC)
}
