/**
 * The lines Pulse writes in a record's log when a checklist item is ticked or
 * un-ticked. They are ordinary app-written entries (log_type 'system'), told
 * apart by how their text starts, so the writer in main, the log's "Show"
 * choice and the Change history PDF all read these constants. The text must
 * never change: entries already in people's logs are matched by it.
 */

export const CHECKLIST_DONE_PREFIX = 'Completed checklist item: '
export const CHECKLIST_REOPENED_PREFIX = 'Reopened checklist item: '
const PREFIXES = [CHECKLIST_DONE_PREFIX, CHECKLIST_REOPENED_PREFIX] as const

/** The log line for a ticked (done) or un-ticked (reopened) checklist item */
export function checklistLogLine(done: boolean, title: string): string {
  return `${done ? CHECKLIST_DONE_PREFIX : CHECKLIST_REOPENED_PREFIX}${title}`
}

/** Whether a log entry is one of the checklist lines above */
export function isChecklistLogLine(entry: { log_type: string; content: string }): boolean {
  return entry.log_type === 'system' && PREFIXES.some(p => entry.content.startsWith(p))
}

/**
 * The same test in SQL, for a `case_log` row (optionally behind a table alias).
 * substr() compares exactly and case for case, like startsWith(); LIKE would
 * ignore case and treat % and _ in a prefix as wildcards.
 */
export function checklistLogSql(alias = ''): string {
  const col = (name: string) => (alias ? `${alias}.${name}` : name)
  const starts = PREFIXES.map(p => `substr(${col('content')}, 1, ${p.length}) = '${p.replace(/'/g, "''")}'`)
  return `(${col('log_type')} = 'system' AND (${starts.join(' OR ')}))`
}

/**
 * Special values of the log's kind filter (CaseLogQuery.logType), beside 'system'
 * (everything Pulse wrote) and note kind keys. Kind keys are lower-case letters,
 * digits and _ only, so a value with a hyphen can never be someone's kind.
 */
export const LOG_FILTER_CHECKLIST = 'checklist-items'
export const LOG_FILTER_CHANGES = 'changes-without-checklist'
