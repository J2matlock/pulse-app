/**
 * A second place for backups (6d): what Settings and the dashboard show.
 * Main works it out (src/main/backup-second-place.ts).
 */

/** What is inside a backup, counted read-only */
export interface BackupContents { lists: number; records: number; notes: number; files: number }

/** "Test my backup" */
export interface SecondPlaceTestResult {
  ok: boolean
  atISO: string
  /** The backup that was tested */
  backupPath: string | null
  madeAt: string | null
  contents: BackupContents | null
  /** Why it didn't pass, in plain words */
  error: string | null
}

/**
 * Why the dashboard shows its backup line:
 *   none         no second place chosen
 *   unreachable  the folder isn't there (a USB drive not plugged in, a folder moved)
 *   failed       the last copy there didn't work
 *   stale        the last copy outside this computer is older than the reminder days, or there isn't one
 */
export const SECOND_PLACE_REMINDERS = ['none', 'unreachable', 'failed', 'stale'] as const
export type SecondPlaceReminder = typeof SECOND_PLACE_REMINDERS[number]

export interface SecondPlaceStatus {
  /** The folder, or null when none is chosen */
  dir: string | null
  /** The folder is there right now */
  reachable: boolean
  /** How many of Pulse's copies are kept there */
  keep: number
  lastCopyISO: string | null
  lastCopyPath: string | null
  lastError: string | null
  /** Why the last Google Drive upload failed, while Google Drive backup is on (null: it worked, or it's off) */
  cloudError?: string | null
  /** The last backup saved anywhere outside this computer's Pulse folder (the second place, "Back up now…" or scheduled) */
  lastOffsiteISO: string | null
  lastOffsitePath: string | null
  remindAfterDays: number
  snoozeUntilISO: string | null
  lastTest: SecondPlaceTestResult | null
  /**
   * The last tidy-up there didn't remove everything it might have: files
   * named like Pulse's copies that Pulse didn't make there, and old copies
   * of its own it couldn't remove. Null when there's nothing to say.
   */
  lastPrune: { leftAlone: number; couldNotRemove: number } | null
  /** What the dashboard line says; null: nothing to say */
  reminder: SecondPlaceReminder | null
}
