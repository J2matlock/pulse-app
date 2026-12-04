/**
 * Dashboard cards (W10 §4): which cards there are, and the order and
 * visibility people chose (settings `dashboard_layout`). Cards added in a
 * later version show up at the end when they're on by default.
 */
import type { FeatureKey } from '../../../../shared/features'

export type CardKey = 'summary' | 'whatsDue' | 'today' | 'requirements' | 'stages' | 'missingInfo' | 'dueForService' | 'quotas' | 'recentActivity' | 'recentlyArchived'

export interface CardDef {
  key: CardKey
  /** Plain title; {tokens} are filled from the workspace words */
  title: string
  feature?: FeatureKey
  /** Only offered when a deadline rule of this kind exists */
  needsRuleKind?: 'meter' | 'quota'
  defaultOn: boolean
}

export const CARD_DEFS: CardDef[] = [
  { key: 'summary', title: 'Summary counts', defaultOn: true },
  { key: 'whatsDue', title: "What's due", defaultOn: true },
  // Events (no record) stay on the calendar with the Appointments feature off, so this card does too
  { key: 'today', title: 'Today on the calendar', defaultOn: true },
  { key: 'requirements', title: '{Requirement:many} this period', feature: 'requirements', defaultOn: true },
  { key: 'stages', title: '{Stage:many}', feature: 'stages', defaultOn: true },
  { key: 'missingInfo', title: 'Missing information', defaultOn: true },
  { key: 'dueForService', title: 'Due for service', needsRuleKind: 'meter', defaultOn: true },
  { key: 'quotas', title: 'Running low', needsRuleKind: 'quota', defaultOn: true },
  { key: 'recentActivity', title: 'Recent {activity:many}', defaultOn: false },
  // Used to be a link beside the deadline tabs; a card at the end now (UX D-20)
  { key: 'recentlyArchived', title: 'Recently archived {record:many}', defaultOn: true },
]

export interface SavedLayout { order: string[]; hidden: string[] }

export function parseLayout(raw: string | null | undefined): SavedLayout | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as unknown
    // A template file's (or an older) layout is a plain list of cards to show, in order. It sets
    // only those: a card it doesn't list keeps its default, so cards that are on by default, or
    // offered after the file was saved (a quota rule added later, a newer Pulse), still show
    if (Array.isArray(v)) {
      return { order: v.filter((x): x is string => typeof x === 'string'), hidden: [] }
    }
    if (v && typeof v === 'object') {
      const o = v as { order?: unknown; hidden?: unknown }
      const strings = (x: unknown) => Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []
      return { order: strings(o.order), hidden: strings(o.hidden) }
    }
  } catch { /* unreadable: defaults */ }
  return null
}

/** Every card that can show here, in order, with whether it's on */
export function resolveLayout(saved: SavedLayout | null, available: (def: CardDef) => boolean): Array<{ def: CardDef; on: boolean }> {
  const defs = CARD_DEFS.filter(available)
  const byKey = new Map(defs.map(d => [d.key as string, d]))
  const ordered: CardDef[] = []
  for (const k of saved?.order ?? []) { const d = byKey.get(k); if (d && !ordered.includes(d)) ordered.push(d) }
  // Layouts saved before "What's due" was a card get it right after the counts, where it used to sit
  const due = byKey.get('whatsDue')
  if (saved && due && !ordered.includes(due) && !saved.hidden.includes('whatsDue')) {
    const at = ordered.findIndex(d => d.key === 'summary')
    ordered.splice(at + 1, 0, due)
  }
  for (const d of defs) if (!ordered.includes(d)) ordered.push(d)
  return ordered.map(def => ({
    def,
    on: saved ? (saved.order.includes(def.key) ? !saved.hidden.includes(def.key) : saved.hidden.includes(def.key) ? false : def.defaultOn) : def.defaultOn,
  }))
}

export function layoutToSave(cards: Array<{ def: CardDef; on: boolean }>): SavedLayout {
  return { order: cards.map(c => c.def.key), hidden: cards.filter(c => !c.on).map(c => c.def.key) }
}
