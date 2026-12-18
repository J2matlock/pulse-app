/**
 * The "How do I…?" help box: what a topic is made of.
 *
 * Topics are plain data (no React), written with the vocabulary tokens
 * ({record}, {list:many} …) so they read in the workspace's own words. They
 * live in src/shared/help/topics/, one file per area, and are searched on the
 * computer by rank.ts: no network, no AI service.
 */
import type { FeatureKey } from '../features'
import type { TemplateTip as StoredTip } from '../starters/update'

export const HELP_AREAS = [
  'setup', 'start', 'lists', 'columns', 'records', 'notes', 'deadlines', 'links', 'board', 'forms',
  'checklists', 'letters', 'reports', 'dashboard', 'calendar', 'tasks', 'contacts', 'files',
  'import', 'backup', 'security', 'settings', 'templates', 'trash', 'keyboard',
] as const
export type HelpArea = typeof HELP_AREAS[number]

/** Shown as headings when browsing; {word} tokens are filled when shown */
export const HELP_AREA_LABELS: Record<HelpArea, string> = {
  setup: 'This setup',
  start: 'Getting started',
  lists: '{List:many}',
  columns: 'Columns',
  records: '{Record:many}',
  notes: '{Activity:many} and the {record} page',
  deadlines: 'Deadlines and reminders',
  links: 'Linking {list:many}',
  board: 'Stages and the board',
  forms: 'Forms',
  checklists: 'Checklists',
  letters: 'Letters and labels',
  reports: 'Reports',
  dashboard: 'Dashboard',
  calendar: 'Calendar and {appointment:many}',
  tasks: 'Tasks',
  contacts: '{ContactDirectory}',
  files: 'Files',
  import: 'Bringing data in and sending it out',
  backup: 'Backups',
  security: 'Password and security',
  settings: 'Settings and words',
  templates: 'Template files',
  trash: 'Trash and archive',
  keyboard: 'Keys and quick ways',
}

/** The screens a person can be on; the one they're looking at nudges the ranking */
export const HELP_SCREENS = [
  'grid', 'profile', 'dashboard', 'calendar', 'reports', 'tasks', 'contacts', 'trash',
  'snippets', 'templates', 'letters', 'settings', 'help',
] as const
export type HelpScreen = typeof HELP_SCREENS[number]

/** Settings tabs (`#/settings?tab=…`) */
export const SETTINGS_TABS = ['workspace', 'profile', 'appearance', 'security', 'backup', 'data', 'alerts', 'notes', 'about'] as const
export type SettingsTab = typeof SETTINGS_TABS[number]

/**
 * What the pointer goes to on the real screen:
 * - tour: an element marked data-tour="…"
 * - label: a control whose visible text or accessible name is this label ({word} tokens allowed)
 * - css: any other selector (rare; prefer the two above)
 * - a thing in the open workspace, by name, found when the guide runs (runtime
 *   topics from a setup or a template use these, since ids differ between computers):
 *     { list }                 the list called X (its entry in the sidebar)
 *     { list, column }         the column called C on list X (its header)
 *     { list, form }           the form called Y on list X (in "Use a form")
 *     { list, stage }          the stage called S on list X's board (its lane)
 *     { list, firstRecord }    the first record in list X (its line)
 *     { report }               the report called Z (its card on Reports)
 *   Names match without regard to case. One that no longer exists is said so, and the guide carries on.
 */
export type NamedTarget =
  /** At most one of column, form, stage and firstRecord */
  | { list: string; column?: string; form?: string; stage?: string; firstRecord?: boolean }
  | { report: string }
/** A template name only matches its library entry, even when it is also the name of an action. */
export type GuideTarget = { tour: string } | { label: string; template?: 'letter' | 'checklist' } | { css: string } | NamedTarget

/**
 * Where something is. The guide and "Take me there" only ever navigate: they
 * never click, type or change anything.
 */
export interface HelpPlace {
  screen: HelpScreen
  /** Settings tab */
  tab?: SettingsTab
  /** On the grid or a record's page: this list (by name), opened first */
  list?: string
}

/**
 * What has to be there before a topic's guide can point at anything (see
 * needs.ts): a list; a second list (to link to); a date column; a board (a
 * stage column); a link between two lists; a record; a record's page open; a
 * form; a letter; a deadline rule. A feature switch the topic needs is its
 * `feature`. Each need has a topic whose guide makes it (NEED_TOPIC), so on a
 * blank workspace the help leads through those first and then carries on.
 */
export const GUIDE_NEEDS = ['list', 'secondList', 'dateColumn', 'board', 'link', 'record', 'recordPage', 'form', 'letter', 'rule'] as const
export type GuideNeed = typeof GUIDE_NEEDS[number]

export type QuickActionKind =
  | 'create-starter-list'
  | 'add-dropdown-column'
  | 'add-stage-column'
  | 'switch-board-view'
  | 'add-date-column'
  | 'add-amount-column'
  | 'add-starter-record'
  | 'open-first-record'
  | 'open-link-setup'
  | 'open-deadline-rule'
  | 'open-new-form'
  | 'open-new-checklist'
  | 'open-new-letter'
  | 'open-new-report'
  | 'enable-feature'

export interface GuideQuickAction {
  kind: QuickActionKind
  summary: string
  feature?: FeatureKey
  featureKey?: FeatureKey
  label?: string
}

/** One step of "Show me", in the three short parts the bubble shows */
export interface GuideStep {
  target: GuideTarget
  /** What to do: "Click the + at the end of the column names" */
  do: string
  /** What it is for: "This adds a new column to the list" */
  why: string
  /** What happens next: "A box opens asking what kind of column" */
  next: string
  /** Go here first (navigation only) when the person isn't there */
  place?: HelpPlace
  /** Optional safe one-click helper for this step */
  quickAction?: GuideQuickAction
}

/** One choice on a screen, explained */
export interface OptionHelp {
  /** The choice's label as the screen shows it */
  label: string
  does: string
  when: string
  /** What it changes elsewhere in the app */
  elsewhere?: string
  /** What it doesn't do */
  not?: string
}

/** A goal-first recipe for choices that work together (deadline rules above all) */
export interface Recipe {
  /** In the person's own terms: "A reminder 30 days before each licence expires…" */
  goal: string
  /** Which choices to make, in order */
  steps: string[]
  /** A small worked example: the dates and colours that result */
  example: string[]
  /** The topic whose guide opens the screen to try it on a real column */
  tryTopic?: string
}

export interface HelpTopic {
  id: string
  area: HelpArea
  /** "Add a column" (a task, sentence case) */
  title: string
  /** One or two sentences: what it is and when you'd use it */
  intro: string
  /** Numbered steps in plain words */
  steps: string[]
  /** Ways people ask for it, at least three; each must find this topic first */
  asks: string[]
  /** Other words, synonyms and common misspellings that should find it */
  words?: string[]
  /** Screens where it's most likely what someone wants */
  screens?: HelpScreen[]
  /** Only applies with this feature on */
  feature?: FeatureKey
  /** "Take me there" */
  go: HelpPlace
  /** "Show me": at least one step */
  guide: GuideStep[]
  /** What has to be there first for the guide to work; [] when nothing (every built-in topic says) */
  needs?: GuideNeed[]
  /** The deeper parts, each opened on its own under the short version (SECTION_KINDS) */
  sections?: TopicSections
  /** When you would do it (a setup's own topics) */
  when?: TipWhen
  related?: string[]
  /** Something only a template file brings: said plainly, so build-it-yourself is never overstated */
  fileOnly?: boolean
  /** Optional safe one-click helper for this topic */
  quickAction?: GuideQuickAction
}

/** A "build it yourself" path: topics in order that end in a working setup */
export interface HelpPath {
  id: string
  title: string
  intro: string
  topics: string[]
}

/** When a topic is for: the help box says so, and the guide checker looks for the routines */
export const TIP_WHENS = ['first-day', 'every-day', 'each-week', 'each-month', 'end-of-season', 'end-of-year', 'something-wrong'] as const
export type TipWhen = typeof TIP_WHENS[number]

export const TIP_WHEN_LABELS: Record<TipWhen, string> = {
  'first-day': 'On the first day',
  'every-day': 'Every day',
  'each-week': 'Each week',
  'each-month': 'Each month',
  'end-of-season': 'At the end of a season',
  'end-of-year': 'At the end of the year',
  'something-wrong': 'When something goes wrong',
}

/**
 * The deeper parts of a topic, under the short version (what it is, the
 * steps, "Show me"). Each is optional; a heading shows only when the topic
 * has that part, and each opens on its own, closed to start with.
 */
export const SECTION_KINDS = ['why', 'fits', 'options', 'examples', 'mistakes', 'not', 'related'] as const
export type SectionKind = typeof SECTION_KINDS[number]

export const SECTION_LABELS: Record<SectionKind, string> = {
  why: 'Why you would use this',
  fits: 'How it fits with the rest',
  options: 'The options, one by one',
  examples: 'Examples',
  mistakes: 'Common mistakes and how to undo them',
  not: 'What it does not do',
  related: 'Related things you can ask',
}

export interface TopicSections {
  /** The problem it solves, with an example from ordinary work (paragraphs) */
  why?: string[]
  /** What else it affects: the dashboard, reports, letters, the board (paragraphs) */
  fits?: string[]
  /** Every choice on the screen the topic leads to ("Explain these options" opens here) */
  options?: OptionHelp[]
  /** Worked cases with the result shown (goal-first recipes) */
  examples?: Recipe[]
  /** What goes wrong and how to put it right (paragraphs) */
  mistakes?: string[]
  /** What it doesn't do, so nobody expects it to (paragraphs) */
  not?: string[]
  /** More questions to ask; each one runs as a search. The topic's `related` topics are listed with them */
  related?: string[]
}

/** The words a section holds, for the search and the label checks */
export function sectionText(s: TopicSections, kind: SectionKind): string[] {
  switch (kind) {
    case 'why': return s.why ?? []
    case 'fits': return s.fits ?? []
    case 'options': return (s.options ?? []).flatMap(o => [o.label, o.does, o.when, o.elsewhere ?? '', o.not ?? ''])
    case 'examples': return (s.examples ?? []).flatMap(r => [r.goal, ...r.steps, ...r.example])
    case 'mistakes': return s.mistakes ?? []
    case 'not': return s.not ?? []
    case 'related': return s.related ?? []
  }
}

/** The sections a topic has, in order */
export function topicSectionKinds(t: Pick<HelpTopic, 'sections' | 'related'>): SectionKind[] {
  return SECTION_KINDS.filter(k => (t.sections ? sectionText(t.sections, k).some(x => x.trim()) : false) || (k === 'related' && (t.related?.length ?? 0) > 0))
}

/**
 * A template's own help tip, or a help note written in the app. What a file
 * brings and what is stored (template_tips, migrations 053 and 055) is the
 * StoredTip part: a title and a body, and since 055 the parts of a full
 * topic (ways of asking, intro, steps with named targets, when, sections,
 * covers). tipTopic() (setup.ts) turns any of them into a help topic.
 */
export interface TemplateTip extends StoredTip {
  /** The template it came with */
  template?: string
}
