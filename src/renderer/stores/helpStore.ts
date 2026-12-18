/**
 * The "How do I…?" help box: whether its window is open, which topic it
 * shows, where it sits, and the "Show me" guide running on the real screen.
 *
 * Where the window and the guide's bubble sit, how big they are and the
 * pointer's speed are per-viewer conveniences kept in localStorage (wrapped,
 * since it can throw); nothing here is ever record data.
 */
import { create } from 'zustand'
import { SECTION_KINDS, type GuideQuickAction, type GuideStep, type HelpTopic, type SectionKind, type TemplateTip } from '../../shared/help/types'
import { helpTopic } from '../../shared/help/topics'
import { catalogTopic } from '../../shared/help/catalog'
import { EMPTY_SETUP, asSetupSummary, setupTopics, tipTopic, type SetupSummary } from '../../shared/help/setup'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'
import { draftFromNote, emptyDraft, type NoteDraft } from '../../shared/help/noteDraft'
import { FEATURE_TOPIC, needStateOf, prereqTopic, unmetPrereqs, type NeedState } from '../../shared/help/needs'
import { FEATURES, isOn, type FeatureKey, type FeatureMap } from '../../shared/features'
import { useWorkspaceStore } from './workspaceStore'
import { useGridStore } from './gridStore'
import { pulseEvents } from '../events'
import { currentSession } from '../utils/workspaceSession'

export interface HelpRect { x: number; y: number; w: number; h: number }
export type PointerSpeed = 'slower' | 'normal' | 'faster'
export const POINTER_SPEEDS: readonly PointerSpeed[] = ['slower', 'normal', 'faster']

/** How long the pointer takes to glide to its target, by speed */
export const GLIDE_MS: Record<PointerSpeed, number> = { slower: 2200, normal: 1300, faster: 650 }
/** With "Keep going by itself" on, how long each step stays after the pointer arrives */
export const AUTO_STEP_MS: Record<PointerSpeed, number> = { slower: 9000, normal: 6500, faster: 4000 }

/** The bubble's smallest and largest size, as a multiple of its normal size (15 px text, 44 px buttons at 1) */
export const BUBBLE_SCALE_MIN = 1
export const BUBBLE_SCALE_MAX = 1.8

export interface GuideState {
  /** The topic whose steps play (null for the tour) */
  topicId: string | null
  title: string
  steps: GuideStep[]
  index: number
  /** "Keep going by itself" */
  auto: boolean
  paused: boolean
  /** Where the person dragged the bubble, kept for the rest of this guide */
  bubbleAt: { x: number; y: number } | null
  /** The step it was dragged on: there it stays even over the target; later steps move it aside if it would cover theirs */
  bubbleAtStep: number
  /** Bumped by "Show this step again", so the pointer glides once more */
  replay: number
  /**
   * The topics to come back to after this one, nearest first: this guide is
   * a prerequisite ("Show me how to do that first") of the first of them
   */
  then?: string[]
}

interface HelpStore {
  open: boolean
  minimized: boolean
  topicId: string | null
  /** The section the topic opens at ("Explain these options" opens "The options, one by one"; a search hit in a section opens that one) */
  section: SectionKind | null
  /** How often the person has opened each kind of section: the one they open most starts open */
  sectionOpens: Partial<Record<SectionKind, number>>
  query: string
  rect: HelpRect | null
  guide: GuideState | null
  speed: PointerSpeed
  bubbleScale: number
  tips: TemplateTip[]
  /** The open workspace in plain words ("This setup") */
  setup: SetupSummary
  /** Topics made at runtime: this setup's, and its template's own tips; same shape as the built-in ones */
  runtimeTopics: HelpTopic[]
  /** The help note being written or changed in the window ("Write a help note for this setup…"); kept if the window closes */
  noteDraft: NoteDraft | null
  /** Brief celebratory Pip mood triggered after completing a step or quick action */
  pipFlash: 'thumbs-up' | 'celebrate' | null

  ask: (query?: string) => void
  openTopic: (id: string, section?: SectionKind) => void
  /** A section was opened by the person (remembered) */
  noteSectionOpened: (kind: SectionKind) => void
  backToResults: () => void
  setQuery: (q: string) => void
  close: () => void
  minimize: () => void
  restore: () => void
  setRect: (r: HelpRect) => void
  /** "Show me": runs what the topic needs first, if anything is missing, then comes back to it */
  startGuide: (topicId: string, opts?: { then?: string[] }) => void
  startSteps: (title: string, steps: GuideStep[]) => void
  goToStep: (index: number) => void
  next: () => void
  back: () => void
  again: () => void
  stop: () => void
  completeGuide: () => void
  setAuto: (on: boolean) => void
  setPaused: (on: boolean) => void
  setSpeed: (s: PointerSpeed) => void
  setBubbleAt: (at: { x: number; y: number } | null) => void
  setBubbleScale: (s: number) => void
  /** Open the note editor in the window: a new note, or this one to change */
  editNote: (tip?: TemplateTip) => void
  setNoteDraft: (d: NoteDraft | null) => void
  /** Reads this setup and the template's tips again (cheap; done whenever the box opens) */
  loadRuntime: () => Promise<void>
  flashPip: (mood: 'thumbs-up' | 'celebrate', durationMs?: number) => void
}

const PREFS_KEY = 'pulse-help-box'

interface Prefs { rect?: HelpRect; speed?: PointerSpeed; bubbleScale?: number; sectionOpens?: Partial<Record<SectionKind, number>> }

function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return {}
    const p = JSON.parse(raw) as Prefs
    const rect = p.rect && [p.rect.x, p.rect.y, p.rect.w, p.rect.h].every(n => typeof n === 'number' && Number.isFinite(n)) ? p.rect : undefined
    const speed = p.speed && POINTER_SPEEDS.includes(p.speed) ? p.speed : undefined
    const bubbleScale = typeof p.bubbleScale === 'number' && Number.isFinite(p.bubbleScale) ? clampScale(p.bubbleScale) : undefined
    const opens: Partial<Record<SectionKind, number>> = {}
    for (const k of SECTION_KINDS) {
      const n = p.sectionOpens?.[k]
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) opens[k] = Math.floor(n)
    }
    return { rect, speed, bubbleScale, sectionOpens: opens }
  } catch {
    return {}
  }
}

function writePrefs(patch: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch }))
  } catch { /* a private window or blocked storage: the size just isn't remembered */ }
}

export function clampScale(s: number): number {
  return Math.min(BUBBLE_SCALE_MAX, Math.max(BUBBLE_SCALE_MIN, Math.round(s * 100) / 100))
}

const prefs = readPrefs()
let runtimeRequest = 0
let pipFlashTimer: ReturnType<typeof setTimeout> | null = null

export const useHelpStore = create<HelpStore>((set, get) => ({
  open: false,
  minimized: false,
  topicId: null,
  section: null,
  sectionOpens: prefs.sectionOpens ?? {},
  query: '',
  rect: prefs.rect ?? null,
  guide: null,
  speed: prefs.speed ?? 'normal',
  bubbleScale: prefs.bubbleScale ?? 1,
  tips: [],
  setup: EMPTY_SETUP,
  runtimeTopics: [],
  noteDraft: null,
  pipFlash: null,

  ask: (query) => {
    set({ open: true, minimized: false, topicId: null, section: null, ...(query !== undefined ? { query } : {}) })
    void get().loadRuntime()
  },
  openTopic: (id, section) => {
    if (!findTopic(id)) return
    set({ open: true, minimized: false, topicId: id, section: section ?? null })
    // Opened from outside the window (Explain these options, Ctrl+K): after an unlock nothing else has read the setup
    void get().loadRuntime()
  },
  noteSectionOpened: (kind) => {
    const opens = { ...get().sectionOpens, [kind]: (get().sectionOpens[kind] ?? 0) + 1 }
    set({ sectionOpens: opens })
    writePrefs({ sectionOpens: opens })
  },
  backToResults: () => set({ topicId: null, section: null }),
  setQuery: (q) => set({ query: q }),
  close: () => set({ open: false, minimized: false }),
  minimize: () => set({ minimized: true }),
  restore: () => set({ open: true, minimized: false }),
  setRect: (r) => { set({ rect: r }); writePrefs({ rect: r }) },

  startGuide: (topicId, opts) => {
    const topic = findTopic(topicId)
    if (!topic || topic.guide.length === 0) return
    const then = opts?.then ?? []
    // Something it needs isn't there yet: the guide that makes it first, then back to this one
    const [first] = unmetPrereqs(topic, needStateNow())
    if (first && 'feature' in first && then.length < MAX_CHAIN) {
      const def = FEATURES.find(f => f.key === first.feature)
      const featLabel = def?.label ?? first.feature
      set({
        guide: {
          topicId: FEATURE_TOPIC,
          title: `Turn on ${featLabel}`,
          steps: featurePrereqSteps(first.feature),
          index: 0,
          auto: false,
          paused: false,
          bubbleAt: null,
          bubbleAtStep: -1,
          replay: 0,
          then: [topicId, ...then],
        },
      })
      return
    }
    const pre = first ? prereqTopic(first) : null
    if (pre && pre !== topicId && then.length < MAX_CHAIN && findTopic(pre)?.guide.length) {
      get().startGuide(pre, { then: [topicId, ...then] })
      return
    }
    const onProfile = typeof window !== 'undefined' && window.location.hash.startsWith('#/profile/')
    const firstPlace = topic.guide[0]?.place ?? topic.go
    let steps = topic.guide
    if ((firstPlace.screen === 'profile' || topic.needs?.includes('recordPage')) && !onProfile) {
      steps = [
        {
          target: { tour: 'profile-icon' },
          do: 'Open {a record} first to see its page.',
          why: 'This guide shows something on {a record}\'s page.',
          next: 'Click the page icon on a row, and the guide carries on.',
          place: firstPlace.list ? { screen: 'grid', list: firstPlace.list } : { screen: 'grid' },
        },
        ...topic.guide,
      ]
    }
    set({ guide: { topicId, title: topic.title, steps, index: 0, auto: false, paused: false, bubbleAt: null, bubbleAtStep: -1, replay: 0, ...(then.length ? { then } : {}) } })
  },
  startSteps: (title, steps) => {
    if (steps.length === 0) return
    set({ guide: { topicId: null, title, steps, index: 0, auto: false, paused: false, bubbleAt: null, bubbleAtStep: -1, replay: 0 } })
  },
  goToStep: (index) => {
    const g = get().guide
    if (!g || index < 0 || index >= g.steps.length) return
    set({ guide: { ...g, index } })
  },
  next: () => {
    const g = get().guide
    if (!g) return
    if (g.index >= g.steps.length - 1) {
      set({ guide: null })
      if (g.then?.length) void carryOn(g.topicId, g.then)
      return
    }
    set({ guide: { ...g, index: g.index + 1 } })
  },
  back: () => {
    const g = get().guide
    if (g && g.index > 0) set({ guide: { ...g, index: g.index - 1 } })
  },
  again: () => {
    const g = get().guide
    if (g) set({ guide: { ...g, replay: g.replay + 1 } })
  },
  stop: () => set({ guide: null }),
  completeGuide: () => {
    const g = get().guide
    if (!g) return
    set({ guide: null })
    if (g.then?.length) void carryOn(g.topicId, g.then)
  },
  setAuto: (on) => {
    const g = get().guide
    if (g) set({ guide: { ...g, auto: on, paused: false } })
  },
  setPaused: (on) => {
    const g = get().guide
    if (g) set({ guide: { ...g, paused: on } })
  },
  setSpeed: (s) => { set({ speed: s }); writePrefs({ speed: s }) },
  setBubbleAt: (at) => {
    const g = get().guide
    if (g) set({ guide: { ...g, bubbleAt: at, bubbleAtStep: g.index } })
  },
  setBubbleScale: (s) => {
    const scale = clampScale(s)
    set({ bubbleScale: scale })
    writePrefs({ bubbleScale: scale })
  },

  editNote: (tip) => {
    const { id: _id, own: _own, changed: _changed, ...note } = tip ?? { title: '', body: '' }
    set({ open: true, minimized: false, noteDraft: tip ? draftFromNote(tip.id ?? null, note) : emptyDraft() })
  },
  setNoteDraft: (d) => set({ noteDraft: d }),

  loadRuntime: async () => {
    // Either can fail on its own: the built-in topics still answer
    const active = currentSession()
    const request = ++runtimeRequest
    const [tips, setup] = await Promise.all([safeInvoke(IPC.TEMPLATE_TIPS_LIST), safeInvoke(IPC.HELP_SETUP_SUMMARY)])
    // A delayed answer can belong to a closed workspace or an earlier edit.
    if (!active() || request !== runtimeRequest) return
    const t = tips.ok && Array.isArray(tips.data) ? tips.data.filter(x => x && typeof x.title === 'string' && typeof x.body === 'string') : get().tips
    const st = setup.ok ? asSetupSummary(setup.data) : get().setup
    set({ tips: t, setup: st, runtimeTopics: [...setupTopics(st), ...t.map(tipTopic)] })
  },
  flashPip: (mood, durationMs = 1500) => {
    if (pipFlashTimer !== null) clearTimeout(pipFlashTimer)
    set({ pipFlash: mood })
    pipFlashTimer = setTimeout(() => {
      pipFlashTimer = null
      set({ pipFlash: null })
    }, durationMs)
  },
}))

/** Most prerequisites one guide leads through before its own steps (a list, a date column, a rule …) */
const MAX_CHAIN = 8

/** Two-step tailored prerequisite guide that spotlights the exact feature checkbox and offers a 1-click switch */
export function featurePrereqSteps(key: FeatureKey): GuideStep[] {
  const def = FEATURES.find(f => f.key === key)
  const featLabel = def?.label ?? key
  const quickAction: GuideQuickAction = {
    kind: 'enable-feature',
    feature: key,
    featureKey: key,
    label: `Turn on ${featLabel}`,
    summary: `Turns on ${featLabel} for this workspace.`,
  }
  return [
    {
      target: { css: '[data-settings-tab="workspace"]' },
      do: 'Click "Words & features" in the Settings list.',
      why: `"${featLabel}" is switched off right now, and features are turned on here.`,
      next: 'Scroll to Features on the right, or click the button below to turn it on right now.',
      place: { screen: 'settings', tab: 'workspace' },
      quickAction,
    },
    {
      target: { css: `#feature-${key}` },
      do: `Tick "${featLabel}" under Features.`,
      why: def?.description ?? `Turns on "${featLabel}" so its menus and pages appear.`,
      next: `"${featLabel}" turns on at once. Click "Done, carry on" to continue.`,
      place: { screen: 'settings', tab: 'workspace' },
      quickAction,
    },
  ]
}

/** What is there now, for a topic's needs: this setup, the features on, the open list's records */
export function needStateNow(): NeedState {
  const grid = useGridStore.getState()
  return needStateFrom(useHelpStore.getState().setup, useWorkspaceStore.getState().features, grid.rows.length, grid.grids?.length ?? 0)
}

/** The same from the parts (for a component that subscribes to each) */
export function needStateFrom(setup: SetupSummary, features: FeatureMap | null | undefined, rows: number, sidebarLists: number): NeedState {
  const on = new Set(FEATURES.filter(f => isOn(features, f.key)).map(f => f.key))
  const state = needStateOf(setup, on, rows)
  // The sidebar's lists count too: This setup may not have been read yet
  return { ...state, lists: Math.max(state.lists, sidebarLists) }
}

/**
 * A prerequisite's guide has finished: read the setup again (a list may have
 * been made) and carry on with the topic it was for, which runs whatever it
 * still needs first. If the same thing is still missing (the person didn't
 * make it), open that topic in the window, where it says what is missing and
 * offers the guide again, rather than going round in a circle.
 */
async function carryOn(justRan: string | null, then: string[]): Promise<void> {
  const [nextId, ...rest] = then
  if (!nextId) return
  const active = currentSession()
  await useHelpStore.getState().loadRuntime()
  if (!active() || useHelpStore.getState().guide) return
  const topic = findTopic(nextId)
  if (!topic) return
  const [first] = unmetPrereqs(topic, needStateNow())
  if (first && prereqTopic(first) === justRan) {
    useHelpStore.setState({ open: true, minimized: false, topicId: nextId, section: null, noteDraft: null })
    return
  }
  useHelpStore.getState().startGuide(nextId, { then: rest })
}

/** Opened this many times before the person's most-opened kind of section starts open by itself */
export const SECTION_HABIT = 3

/** The kind of section to start open on a topic that has these: the person's habit, if they have one */
export function habitSection(opens: Partial<Record<SectionKind, number>>, has: readonly SectionKind[]): SectionKind | null {
  let best: SectionKind | null = null
  for (const k of has) if ((opens[k] ?? 0) >= SECTION_HABIT && (best === null || (opens[k] ?? 0) > (opens[best] ?? 0))) best = k
  return best
}

/** A topic by id: this setup's and its template's first, then the catalog, then the built-in ones */
export function findTopic(id: string): HelpTopic | undefined {
  return useHelpStore.getState().runtimeTopics.find(t => t.id === id) ?? catalogTopic(id) ?? helpTopic(id)
}

// Locked: clear workspace-specific setup introspection, notes, and drafts from memory (A24-11)
pulseEvents.on('app:locked', () => {
  useHelpStore.setState({
    open: false,
    minimized: false,
    topicId: null,
    section: null,
    query: '',
    guide: null,
    tips: [],
    setup: EMPTY_SETUP,
    runtimeTopics: [],
    noteDraft: null,
    pipFlash: null,
  })
})
