/**
 * Stacking layers for the shared components, lowest first. Only components in
 * this folder (and the help box) use them, so a menu opened from a dialog always sits above it
 * and a toast above both (before, 11 different z-values meant a z-50 dialog
 * could open underneath a z-[200] one).
 *
 * Full class names, so Tailwind finds them when it scans the source.
 */
export const LAYER = {
  /**
   * Dialog backdrop and panel. Each open dialog, menu and popover also takes a
   * z-index from its place on the layer stack (layerStack.ts, 200 up to 880),
   * so whatever opened last is drawn on top; these classes are the floor.
   */
  dialog: 'z-[200]',
  /** Menus, popovers and pickers, also when opened from a dialog */
  popover: 'z-[250]',
  /** Toasts and tooltips: above every stacked layer */
  toast: 'z-[900]',
  /** The help window: stays open over dialogs and menus while the person works */
  help: 'z-[1000]',
  /** The "Show me" guide (dim, pointer, bubble): in front of everything, the help window included */
  guide: 'z-[1100]',
} as const

export type Layer = keyof typeof LAYER
