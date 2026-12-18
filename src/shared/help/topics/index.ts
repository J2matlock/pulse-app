/**
 * Every "How do I…?" topic, by area. The list comes from an inventory of the
 * app (routes, toolbars and menus, dialogs, the command palette, every column
 * type, rule kind, form field kind, report option and Settings section, and
 * the old FAQ and tour), one topic per thing a person can do.
 */
import type { HelpPath, HelpTopic } from '../types'
import { START_TOPICS } from './start'
import { LIST_TOPICS } from './lists'
import { COLUMN_TOPICS } from './columns'
import { RECORD_TOPICS } from './records'
import { NOTE_TOPICS } from './notes'
import { DEADLINE_TOPICS } from './deadlines'
import { BOARD_TOPICS, FORM_TOPICS, LINK_TOPICS } from './links-board-forms'
import { CHECKLIST_TOPICS, LETTER_TOPICS } from './checklists-letters'
import { CALENDAR_TOPICS, DASHBOARD_TOPICS, REPORT_TOPICS } from './reports-dashboard'
import { CONTACT_TOPICS, FILE_TOPICS, IMPORT_TOPICS, TASK_TOPICS } from './tasks-contacts-files'
import { BACKUP_TOPICS, KEY_TOPICS, SECURITY_TOPICS, SETTINGS_TOPICS, TEMPLATE_TOPICS, TRASH_TOPICS } from './safety-settings'
import { DIY_SECTIONS, DIY_WORDS } from './diySections'

function mergeSections(base: HelpTopic): HelpTopic {
  const extraSections = DIY_SECTIONS[base.id]
  const extraWords = DIY_WORDS[base.id]
  if (!extraSections && !extraWords) return base
  return {
    ...base,
    ...(extraWords ? { words: [...(base.words ?? []), ...extraWords] } : {}),
    ...(extraSections ? { sections: { ...extraSections, ...(base.sections ?? {}) } } : {}),
  }
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  ...START_TOPICS, ...LIST_TOPICS, ...COLUMN_TOPICS, ...RECORD_TOPICS, ...NOTE_TOPICS,
  ...DEADLINE_TOPICS, ...LINK_TOPICS, ...BOARD_TOPICS, ...FORM_TOPICS, ...CHECKLIST_TOPICS,
  ...LETTER_TOPICS, ...REPORT_TOPICS, ...DASHBOARD_TOPICS, ...CALENDAR_TOPICS, ...TASK_TOPICS,
  ...CONTACT_TOPICS, ...FILE_TOPICS, ...IMPORT_TOPICS, ...BACKUP_TOPICS, ...SECURITY_TOPICS,
  ...SETTINGS_TOPICS, ...TEMPLATE_TOPICS, ...TRASH_TOPICS, ...KEY_TOPICS,
].map(mergeSections)

const BY_ID = new Map(HELP_TOPICS.map(t => [t.id, t]))

export function helpTopic(id: string): HelpTopic | undefined {
  return BY_ID.get(id)
}

/**
 * "Build it yourself": topics in order that end in a working setup of your
 * own, the same pieces a template file brings.
 */
export const HELP_PATHS: readonly HelpPath[] = [
  {
    id: 'path-design',
    title: 'Design your setup before you build',
    intro: 'Blueprints for how to structure people, payments, renewals, boards, or old spreadsheets before adding lists.',
    topics: ['start-blueprint-customers-payments', 'start-blueprint-renewals', 'start-blueprint-pipeline', 'start-blueprint-spreadsheet'],
  },
  {
    id: 'path-first-list',
    title: 'Your first {list}, from nothing to a working one',
    intro: 'Make {a list}, give it the columns you keep today, bring in what you have, and have its dates come due.',
    topics: ['list-new', 'col-add', 'col-dropdown', 'col-date', 'import-spreadsheet', 'dl-add-rule', 'dl-recipes', 'dash-what', 'backup-second-place'],
  },
  {
    id: 'path-two-lists',
    title: 'Two {list:many} that work together',
    intro: 'Link a second {list}, put its link column where you want it, count what is linked, and work a number out.',
    topics: ['list-new', 'link-setup', 'col-move', 'link-record', 'col-summary', 'col-calculated', 'link-page'],
  },
  {
    id: 'path-board',
    title: 'A board that moves work along',
    intro: 'Add a status, make it the {stage}, have each {stage} fill in a date and add a checklist, and put a reminder on that date.',
    topics: ['col-status', 'stage-setup', 'cl-template', 'stage-on-enter', 'dl-make-rule', 'dl-only-when', 'stage-auto-overdue', 'stage-auto-figure', 'stage-board'],
  },
  {
    id: 'path-reminders',
    title: 'Reminders that are right',
    intro: 'Choose the kind of rule, when the colors start, when it applies and how often, and get told each morning.',
    topics: ['dl-recipes', 'dl-make-rule', 'dl-colors', 'dl-only-when', 'dl-how-often-column', 'dl-days-off', 'dl-done', 'dl-reminders'],
  },
  {
    id: 'path-paperwork',
    title: 'Forms, letters and reports',
    intro: 'A form to add and update, one that changes and moves this {record} or a linked one too, a letter filled in from the {record}, and the reports you look at, counted by your own year.',
    topics: ['form-make', 'form-also', 'form-also-self', 'form-start', 'form-fix-limit', 'form-move', 'form-move-self', 'form-only-when', 'form-clear', 'letter-template', 'letter-linked', 'letter-make', 'letter-batch', 'report-new', 'set-year-start', 'report-pin', 'dash-customize'],
  },
  {
    id: 'path-notes',
    title: '{Activity:many}, time and {requirement:many}',
    intro: 'The kinds of {activity:many} you write, time and miles on them, your own numbers, a date that updates itself, and how many each {record} needs.',
    topics: ['note-kinds', 'note-add', 'note-time', 'note-measures', 'col-update-from-notes', 'req-setup', 'report-totals'],
  },
  {
    id: 'path-words-share',
    title: 'Your words, and sharing what you built',
    intro: 'Call things what you call them, turn on what you use, and save the whole setup as a template file.',
    topics: ['set-words', 'list-settings', 'set-features', 'tpl-share-setup', 'tpl-file-only'],
  },
]
