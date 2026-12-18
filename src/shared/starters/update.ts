/**
 * Updating a setup from a newer version of the same template file (6c):
 * what an update would do, item by item, so the window can show it before
 * anything changes. Main works it out (src/main/starter-update.ts).
 *
 * An update only adds or adjusts setup. It never deletes or renames a list,
 * column, choice or stage, never changes a column's type, and never touches
 * a record, note, file, link between records or anything else people typed.
 */
import type { TipParts } from './helpTips'

/** What kind of setup item a line is about */
export const UPDATE_KINDS = ['list', 'column', 'link', 'rule', 'stage', 'form', 'letter', 'report', 'checklist', 'note_type', 'requirement', 'tip'] as const
export type UpdateKind = typeof UPDATE_KINDS[number]

/**
 * What the update does with one item:
 *   add        new in the template: added
 *   change     the template changed it and you hadn't: updated
 *   kept       you changed it (or Pulse can't tell): yours stays; you may take the template's instead
 *   copy       you changed it: yours stays, the new version is added beside it under another name
 *   removed    you removed it: not added back
 *   gone       no longer in the template: left as it is
 *   unmatched  couldn't be matched to anything here: left alone
 *   cannot     the template changed something an update never changes (a column's type, a link)
 */
export const UPDATE_ACTIONS = ['add', 'change', 'kept', 'copy', 'removed', 'gone', 'unmatched', 'cannot'] as const
export type UpdateAction = typeof UPDATE_ACTIONS[number]

export interface UpdateItem {
  /** Stable within one plan: "<kind>:<key in the file>" */
  id: string
  kind: UpdateKind
  /** Its name in the file (or here, for "gone") */
  name: string
  action: UpdateAction
  /** One plain sentence: what the template suggests, the copy's name, why it's left alone */
  detail?: string
  /** "kept" items whose template version can be taken instead (rules, column settings, stages) */
  canTake?: boolean
  /** Matched by name, not from an earlier update (a workspace set up before updates existed) */
  byName?: boolean
  /** Its name here, when it differs from the file's (renamed here, or paired with "This is the same as…") */
  hereName?: string
}

/** What can be paired by hand when the file's name found nothing here (6c-2) */
export const PAIR_KINDS = ['list', 'column', 'link', 'form'] as const
export type PairKind = typeof PAIR_KINDS[number]

/**
 * Something in the file that found no match here by name, shown beside what
 * here found no match in the file, so a person can say "This is the same
 * as…" (a column renamed "Rent Due Date" is the template's "Paid through").
 * Nothing is paired without a yes; a suggestion is only shown.
 */
export interface PairChoice {
  /** The file's item, as an UpdateItem id: "<kind>:<key in the file>" */
  item: string
  kind: PairKind
  /** Its name in the file */
  name: string
  /** The list it is in here (lists: null) */
  listName: string | null
  /** What here it could be: same kind (a column of a kind it can hold), not matched to anything else */
  candidates: Array<{ id: number; name: string }>
  /** Pulse's guess, never applied by itself: which one, and why, in short phrases */
  suggested?: { id: number; why: string[] }
  /** Paired now (sent back in `pairs`) */
  chosen?: number
  /** Board stages ride with their column: set when this column is the file's stage column */
  stage?: boolean
}

export interface UpdateGroup {
  /** The file's list key; null for items that belong to the whole setup (letters, note types) */
  listKey: string | null
  /** The list's name here (or in the file, when it's new) */
  listName: string
  /** A list from before Pulse kept track, matched to this one by its name (shown so the match can be checked) */
  matchedByName?: boolean
  items: UpdateItem[]
}

/** A change to the name or terms that travel with the whole workspace. */
export interface SetupReview {
  currentName: string | null
  currentTerms: string | null
  token: string
}

export interface UpdatePlan {
  review?: SetupReview
  templateId: string
  templateName: string
  /** The version this setup is at now; null when it isn't known */
  fromVersion: number | null
  toVersion: number | null
  /** Set up before Pulse kept track: everything was matched by list and column names */
  byName: boolean
  /** "What's new" notes from the file for the versions after `fromVersion` */
  changes: Array<{ version: number; notes: string[] }>
  groups: UpdateGroup[]
  /** Nothing would be added or changed */
  nothingToDo: boolean
  /** What found no match, to pair by hand ("This is the same as…") */
  pairs: PairChoice[]
}

export interface UpdateOptions {
  reviewed?: string
  variant?: string
  /** Ids of "kept" items whose template version should be taken instead */
  take: string[]
  /** "This is the same as…": the file's item (PairChoice.item) → the id of the item here */
  pairs?: Record<string, number>
}

export interface UpdateResult {
  /** Where the backup made first was saved */
  backupPath: string
  /** Hand back to undo the whole update */
  undoToken: string
  added: number
  changed: number
  copies: number
  warnings: string[]
}

/**
 * Whether an opened file can update this setup:
 *   update  same template, higher version
 *   byName  this setup has no record of the template, but its lists match by name
 *   same    this setup is already at this version (or the file has none)
 *   older   this setup is at a higher version than the file
 *   none    nothing to update: add its lists as usual
 */
export const UPDATE_OFFERS = ['update', 'byName', 'same', 'older', 'none'] as const
export interface UpdateOffer {
  kind: typeof UPDATE_OFFERS[number]
  installedVersion: number | null
  fileVersion: number | null
}

/** A template this workspace was set up from (Settings) */
export interface TemplateSourceInfo {
  id: string
  name: string
  version: number | null
  appliedAt: string
  updatedAt: string | null
}

/**
 * One of a template's help tips, or a help note written in the app, for the
 * help box to search: a title and a body, and for a full topic the parts in
 * starters/helpTips.ts (`list` is set only when a tip is about one list).
 */
export interface TemplateTip extends TipParts {
  title: string
  body: string
  /** Its row in template_tips, so a note can be changed or deleted */
  id?: number
  /** Written in this app ("Write a help note for this setup…"), not brought by a file */
  own?: boolean
  /**
   * A template's tip someone changed here. An update keeps theirs and adds
   * the template's new version beside it, as it does for a changed letter.
   */
  changed?: boolean
}
