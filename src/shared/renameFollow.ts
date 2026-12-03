/**
 * Renames that follow (src/main/rename-follow.ts): when a column, a link's
 * name, a list, a choice or stage, a form, a report or a note type is
 * renamed, what names it by name follows in the same step. What main tells
 * the window afterwards, and the words it's said in.
 */

/** The kinds of thing that can be renamed */
export const RENAMED_KINDS = ['column', 'link', 'choice', 'list', 'form', 'report', 'note_type'] as const
export type RenamedKind = typeof RENAMED_KINDS[number]

/** The kinds of thing that can name something by its name */
export const FOLLOWER_KINDS = ['letter', 'report', 'rule', 'form', 'column', 'view', 'filter', 'group', 'format', 'tip'] as const
export type FollowerKind = typeof FOLLOWER_KINDS[number]

/** One thing, many: "letter", "letters" */
export const FOLLOWER_WORDS: Record<FollowerKind, [string, string]> = {
  letter: ['letter', 'letters'],
  report: ['report', 'reports'],
  rule: ['deadline rule', 'deadline rules'],
  form: ['form', 'forms'],
  column: ['column setting', 'column settings'],
  view: ['saved view', 'saved views'],
  filter: ['saved filter', 'saved filters'],
  group: ['grouping', 'groupings'],
  format: ['color rule', 'color rules'],
  tip: ['help topic', 'help topics'],
}

/** Something that still names the old name and was left as it was */
export interface LeftBehind {
  kind: FollowerKind
  id: number
  name: string
  /** Why it wasn't changed, in a sentence */
  why: string
}

/** Pushed to the window (IPC.RENAME_FOLLOWED) after a rename that changed or left something */
export interface RenameNotice {
  /** Hand back to "Fix them" (IPC.RENAME_FIX); the rename's Undo puts everything back with it */
  token: string
  thing: RenamedKind
  from: string
  to: string
  /** What now says the new name too, counted by kind, in FOLLOWER_KINDS order */
  followed: Array<{ kind: FollowerKind; count: number }>
  /** What may still mean the old name */
  left: LeftBehind[]
}

const andList = (xs: string[]): string => xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

/** "3 letters and 1 report" */
export function followedWords(followed: RenameNotice['followed']): string {
  return andList(followed.map(f => `${f.count} ${FOLLOWER_WORDS[f.kind][f.count === 1 ? 0 : 1]}`))
}

/** The toast after a rename everything followed: "“Rent due date” is used in 3 letters and 1 report too." */
export function followedMessage(n: Pick<RenameNotice, 'to' | 'followed'>): string {
  return `“${n.to}” is now used in ${followedWords(n.followed)} too.`
}

/** The heading when something was left: "2 letters may still mean “Paid through”" */
export function leftTitle(n: Pick<RenameNotice, 'from' | 'left'>): string {
  const kinds = [...new Set(n.left.map(l => l.kind))]
  const what = kinds.length === 1
    ? `${n.left.length} ${FOLLOWER_WORDS[kinds[0]!][n.left.length === 1 ? 0 : 1]}`
    : `${n.left.length} things`
  return `${what} may still mean “${n.from}”`
}
