/** Error toasts never show developer text (audit 2.15 / N-28, AUDIT-061). */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { friendlyError, DEFAULT_ERROR } from '../../src/renderer/utils/friendlyError'

describe('friendlyError', () => {
  it('passes through messages written for people', () => {
    for (const message of [
      'Pulse locked before the change finished. Sign in and try again.',
      "Pulse couldn't save a copy of your current data that you can open after the restore. Nothing was replaced. Lock Pulse, sign in again and retry.",
      'Choose a hint that leaves your password a secret.',
      'Pulse locked while you were signing in. Please try again.',
      'Your data changed while Pulse was saving a copy. Nothing was replaced. Please try the restore again.',
    ]) expect(friendlyError(message)).toBe(message)
    expect(friendlyError('That record is no longer available.')).toBe('That record is no longer available.')
    expect(friendlyError("There's already a tag called that.")).toBe("There's already a tag called that.")
    expect(friendlyError('Minutes must be a whole number up to 1,440.')).toBe('Minutes must be a whole number up to 1,440.')
    expect(friendlyError('Nothing was imported, because row 4 couldn\'t be saved. Check that row in the file, then try again.'))
      .toMatch(/^Nothing was imported/)
    expect(friendlyError('Import (vCard) works with files from macOS or iCloud.')).toMatch(/^Import/)
  })

  it('replaces validation codes and raw system text with the fallback', () => {
    for (const raw of ['Invalid ID', 'Row not found', 'Grid 12 not found', 'Invalid reorder payload', 'Unknown settings key',
      'UNIQUE constraint failed: tags.name', "Error invoking remote method 'x': Error", '', 'ENOENT', 'IPC communication error',
      // Shown word for word before AUDIT-061
      'Bulk action limited to 1000 rows', 'No rows specified', 'Invalid provider ID in list', 'Expected an array of provider IDs',
      'created_at out of valid range', 'is_completed must be 0 or 1', 'Invalid log type: visit', 'Unknown settings key: foo',
      'Cell value must be a string under 100k characters', 'Template items must be a JSON array',
      'Invalid due_date (must be ISO date string)', 'Grid name is required', 'Only http/https URLs are allowed', 'Config too large',
      'Invalid visibility entry — each must have integer columnId and isVisible 0|1',
      'retentionMonths must be an integer >= 1. To delete all history, use a dedicated purge operation.',
      "Could not write file: EACCES: permission denied, open 'C:\\Users\\x\\a.pulse-checklist'",
      'TypeError: Cannot read properties of undefined (reading \'id\')', 'Column width exceeds maximum (2000px)',
      'Content too large', 'Tag is required (max 200 chars)', 'Too many headers (max 200)']) {
      expect(friendlyError(raw), raw).toBe(DEFAULT_ERROR)
    }
    expect(friendlyError(undefined, 'Could not save.')).toBe('Could not save.')
  })

  it('a name the person chose, in quotes, never turns a plain message into the fallback', () => {
    // File names often have underscores or capitals in the middle ("home_visit.pdf", "scanDoc.pdf")
    for (const plain of [
      '"home_visit_2026.exe" isn\'t a kind of file Pulse keeps. You can attach PDF, pictures (PNG, JPEG, GIF, WebP, HEIC), Word, Excel and PowerPoint files, OpenDocument text and spreadsheets, plain text, CSV and RTF.',
      '"scanDoc.pdf" is 16.2 MB; files can be up to 15 MB.',
      '"null_report.txt" is empty.',
      'There\'s already a column called "due_date". Give the new one a different name.',
      '“config.json” couldn\'t be read.',
    ]) expect(friendlyError(plain), plain).toBe(plain)
    // Developer text stays hidden even with quotes in it
    for (const raw of ['Unknown settings key: "foo_bar"', 'Invalid "due_date"', 'no such column: "x"']) expect(friendlyError(raw), raw).toBe(DEFAULT_ERROR)
  })

  it('explains a read-only database', () => {
    expect(friendlyError('READ_ONLY')).toMatch(/can't be saved right now/)
  })
})

/**
 * Messages a person can act on, often because they carry the only useful fact
 * (a size limit, a character count, what to choose instead). Each must reach
 * the screen word for word: a change to friendlyError's filter that swallows
 * one fails here, not in front of someone retrying the same thing (UX review F-05).
 */
const MUST_SHOW: string[] = [
  'Pulse closed your data. Choose the vCard file again.',
  'Pulse closed your data. Choose the backup again.',
  "Pulse couldn't reopen your data. Sign in again to try opening it.",
  'Choose the spreadsheet again and check its columns before importing.',
  'Pulse closed your data. Some files may have been saved. Start the export again.',
  'Pulse closed the file. Choose it again to start a new import.',
  'Check the column matches. Choose up to 200 columns and keep each new name to 200 characters or fewer.',
  'That vCard file is bigger than 10 MB. Split it into smaller files and try again.',
  'Give the detail a name (up to 200 characters).',
  'That letter is too long to save as a PDF. Keep it under 500,000 characters.',
  'Keep the summary under 20,000 characters and the name of who is taking over under 500.',
  "A column can't be wider than 2,000 pixels.",
  'That deadline rule has too many colors. Remove some and try again.',
  "That deadline rule isn't there any more.",
  'Give the task a title (up to 1,000 characters).',
  'Give the item a title (up to 1,000 characters).',
  "That backup file isn't there any more. Choose another.",
  "That backup couldn't be opened. It may be damaged, or made by a different copy of Pulse.",
  'Passwords can be up to 1,024 characters.',
  'Pulse locked before it could erase your data. Nothing was erased.',
  'Pulse is still working on your sign-in or data. Wait for it to finish, then try again.',
  'Enter your password (up to 1,024 characters).',
  'Enter the recovery key (up to 512 characters).',
  'A password is already set up. Unlock Pulse, then change it in Settings → Security.',
  'Pulse found existing data without its sign-in. Keep the data folder and choose "Restore from a backup".',
  "Points can't be below 0.",
  "Give the ${word('priority')} a short form (1 to 4 letters).",
  'Those color rules are too big to save. Remove some and try again.',
  "That checklist template isn't there any more.",
  'That checklist template is damaged. Make it again under Templates.',
  'That checklist file has no name.',
  'That checklist file has no items.',
  'That checklist file has an item without a title.',
  'Opening .pulse files with a double-click can only be set up on Windows.',
  "You can keep up to 20 saved views. Delete one you don't use, then save this one.",
  'Scratch notes can be up to 500,000 characters.',
  "That's too much text to copy at once.",
  'That file is too large to be a Pulse checklist.',
  'That checklist has more than 500 items, which is more than Pulse can bring in.',
  "You can import up to 1,000 ${word('contact', { many: true })} at a time.",
  "You can export up to 5,000 ${word('contact', { many: true })} at a time.",
  'Up to ${MAX_HOLIDAYS} days off can be saved.',
  "That ${word('record')} isn't archived any more, so the reason wasn't saved.",
  'Keep the reason under 1,000 characters.',
  // A column's description and starting value
  'Keep the description under 500 characters.',
  'Keep the starting value under 200 characters.',
]

/**
 * Every message main can send (fail('…') and the messages of its own error
 * classes like StageError) is either written for people — listed here and
 * passed through — or developer text that friendlyError replaces. A new
 * message that is neither fails this test: write it for people and add it
 * here, or make sure the filter catches it.
 */
const PLAIN = new Set<string>([
  ...MUST_SHOW,
  'That task no longer exists.',
  'That history entry no longer exists.',
  'READ_ONLY', // friendlyError turns it into its own sentence
  "That link can't be opened from here. Pulse only opens its own https pages.", // F-035
  // "Backup saved to … · Show" (persona study #19)
  'Pulse can only show files it saved itself.',
  "That file isn't there any more. It may have been moved or deleted.",
  // Documents Pulse 1.x left on disk (Settings → Security, security sweep M2)
  "Those files aren't there any more.",
  "Pulse couldn't open the folder. You'll find it at the place shown.",
  "Pulse couldn't remove all of the old files. Close any program that has one open, then try again.",
  // A web link clicked in the scratch notes (security sweep L2)
  'Pulse can only open web addresses that start with https:// or http://.',
  "Pulse couldn't open your browser. Copy the address into it instead.",
  '${msg} Nothing was erased.',
  "${n} new file${n === 1 ? ' was' : 's were'} added, but the ones already attached weren't added again. ${again.error}",
  "${word('activity', { cap: true })} can't be empty. To remove one, use Void.",
  "${word('contact', { cap: true })} name is required (max 500 characters).",
  "${word('priority', { cap: true })} name is required (max 100 characters).",
  "A Files column can't be changed to another type, or made from one. Add a new column instead.",
  // Summary and calculated columns
  "That column is worked out by Pulse, so it can't be typed into.",
  "A summary or calculated column can't be changed to another type, or made from one. Add a new column instead.",
  'A repeating task needs a due date. Turn off Repeat to remove the date.',
  "We couldn't save that setting. Try again.",
  "That's too much text to copy at once.",
  "Give the ${word('list')} a name.",
  "Choose at least one ${word('record')}.",
  'Unlock Pulse first to change cloud backup settings.',
  "You can change up to ${MAX_BULK_ROW_ACTION.toLocaleString('en-US')} ${word('record', { many: true })} at once.",
  'Scratch notes can be up to 500,000 characters.',
  "You can export up to 5,000 ${word('contact', { many: true })} at a time.",
  "You can import up to 1,000 ${word('contact', { many: true })} at a time.",
  'An item can only move to a group on the same checklist.',
  'Save it as a Pulse checklist file (the name ends in .pulse-checklist).',
  'Choose a Pulse checklist file (the name ends in .pulse-checklist).',
  "Pulse couldn't open that file. It may have been moved or deleted.",
  'That file is too large to be a Pulse checklist.',
  'This checklist was made by a newer version of Pulse. Update Pulse, then try again.',
  'That checklist has more than 500 items, which is more than Pulse can bring in.',
  'That checklist is too large for Pulse to bring in.',
  "Built-in deadline rules can't be deleted.",
  'Change words and features from Settings → Workspace',
  'Choose a backup file',
  'Choose the day it was done.',
  'Choose the new date and say why.',
  'Choose the options first.',
  'Choose where to save it',
  'Could not read file',
  'Enter the password or recovery key used with this backup',
  'Enter the reading as a number.',
  'Enter your current password to continue', // revoke with re-encrypt needs it to wrap the new key (P-001)
  'Enter your password to confirm.',
  'Keep at least one working day in the week.',
  "Link columns can't be changed to another type, or made from one.",
  'There\'s already a column called "${taken.name}". Give the new one a different name.',
  'Nothing to undo',
  "Numbers are filled in automatically and can't be changed.",
  'Points must be a number between 0 and 1000',
  "Pulse couldn't check your password, so nothing was erased.",
  'Pulse is already set up on this computer. Unlock it, then use Settings → Backup to restore.',
  "Pulse's own entries keep their date.",
  'Some of those dates could not be read.',
  "That ${word('activity')} is too long (max 100,000 characters).",
  "That ${word('activity')} is already there.",
  "That ${word('activity')} is no longer available.",
  "That Undo step expired. Check both ${word('list', { many: true })} and move ${word('record', { many: true })} back or remove extra copies.",
  'That draft is too long to keep. Save it, or shorten it.',
  "${word('activity', { many: true, cap: true })} older than ${CASE_NOTE_DELETE_WINDOW_MINUTES} minutes can't be deleted. Void it instead: it's kept but hidden.",
  "That ${word('contact')} no longer exists.",
  "That backup couldn't be opened, and Pulse couldn't put your previous data back on its own. A copy of it is saved at ${safetyPath}. Close Pulse, open it again, and restore that copy from Settings → Backup.",
  'Pulse locked before it could open the restored data. Sign in to open it. Your data from before the restore is saved at ${safetyPath}.',
  "That backup couldn't be opened, so Pulse put your previous data back. Nothing was lost.",
  "That backup couldn't be opened. Close Pulse and open it again. If your data is missing, restore a different backup from Settings → Backup.",
  "That can't be undone any more.",
  "That column doesn't number automatically.",
  'That column shows links. Use the link picker to change it.',
  'That file is no longer available.',
  'That form no longer exists.',
  "That kind of ${word('activity')} isn't available any more. Pick another and try again.",
  "That kind of ${word('activity')} isn't there any more. Choose another under Show.",
  'That link no longer exists.',
  "That ${word('list')} doesn't exist any more.",
  "That ${word('list')} isn't in the Trash.",
  "That ${word('list')} no longer exists. It may have been deleted.",
  "That password didn't work. Nothing was erased.",
  "That reminder setting isn't valid.",
  'That report is no longer available.',
  "That ${word('record')} is no longer available.",
  '"${meta.name}" needs a number. Use a period for decimals, like 12.50.',
  '"${meta.name}" needs a full date between ${MIN_YEAR} and ${MAX_YEAR}. Pick one from the calendar and try again.',
  "That setting isn't valid.",
  "That isn't a version number Pulse knows.",
  "That template doesn't exist any more.",
  "The backup was restored, but Pulse couldn't open it. Close Pulse, open it again and sign in with your new password.",
  "This computer isn't showing notifications from Pulse. Check that notifications are allowed for Pulse in your system settings.",
  "This kind of column can't be used as the name.",
  "Those ${word('contact')} details couldn't be saved.",
  "Those ${word('list', {}, gridId)} settings couldn't be saved.",
  "Those repeat settings couldn't be saved.",
  'To number each one automatically, add a new auto-number column.',
  'Up to ${MAX_HOLIDAYS} days off can be saved.',
  'Use "Link to another ${word(\'list\', {}, gridId)}" to add a link column.',
  "We couldn't add that template. Please try again.",
  'Open the template file again.',
  "We couldn't find that ${word('record')} or ${word('list')}.",
  "We couldn't find that ${word('record')}.",
  "We couldn't find that ${word('record', {}, gridId)}. It may have been moved to the Trash.",
  "We couldn't find that ${word('list', {}, gridId)}. It may have been moved to the Trash.",
  "We couldn't find the license file in this copy of Pulse.",
  "We couldn't open the license file. Your computer may not have an app for text files.",
  "We couldn't remove the sample data. Nothing changed. Please try again.",
  "The sample data changed. Check what will be removed and try again.",
  "Check the sample data again before removing it.",
  "We couldn't save that answer.",
  "We couldn't save that change — the ${word('record')} or column no longer exists. Reopen the ${word('list')} and try again.",
  "We couldn't save your place in setup.",
  // Updating a setup from a newer template file (6c)
  "We couldn't update your setup. Please try again.",
  "Pulse couldn't make a backup first, so your setup wasn't changed. ${describeBackupError(err)}",
  // A second place for backups (6d)
  "That change can't be replayed any more.",
  'Check the new names and keep each one to 500 characters or fewer.',
  'Type a name first.',
  'Choose a second place for backups first.',
  "The backup plan couldn't be saved. Try again, or choose a different folder.",
  'Enter your password or recovery key (up to 1,024 characters).',
  'Desktop shortcuts can only be created automatically on Windows.',
  "Pulse couldn't place a shortcut on your Desktop — right-click PULSE.exe and choose Send to → Desktop instead.",
  "We couldn't open that file. Drop a Pulse setup file whose name ends in .pulse.",
])

/** fail('…') literals, argument-schema messages and new XxxError('…') literals (not plain Error), as written in the source */
function mainMessages(): string[] {
  const out = new Set<string>()
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) { walk(p); continue }
      if (!p.endsWith('.ts')) continue
      const src = readFileSync(p, 'utf8')
      for (const m of src.matchAll(/\bfail\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g)) out.add(m[2])
      // defineHandler argument schemas answer with their own messages (src/main/ipc/ipc-define.ts)
      for (const pattern of [
        /\b(?:idArg|textArg|idListArg|z\.(?:string|number|boolean|int))\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g,
        /(?:\.(?:min|max|refine|regex)|\bschemaArg|\btextLength|\bz\.(?:custom(?:<.*?>)?|enum))\([^\n]*?,\s*(['"`])((?:\\.|(?!\1).)*)\1\s*\)/g,
        /\bfunction \w+Arg\(\s*\w+\s*=\s*(['"`])((?:\\.|(?!\1).)*)\1/g,
        // idListArg(listMessage, idMessage, …): the second message
        /\bidListArg\(\s*(?:'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`)\s*,\s*(['"`])((?:\\.|(?!\1).)*)\1/g,
      ]) {
        for (const m of src.matchAll(pattern)) out.add(m[2])
      }
      for (const m of src.matchAll(/new ([A-Z]\w*Error)\(\s*(['"`])((?:\\.|(?!\2).)*)\2/g)) {
        if (!['Error', 'TypeError', 'RangeError', 'DatabaseOpenError'].includes(m[1])) out.add(`${m[1]}|${m[3]}`)
      }
    }
  }
  walk(join(__dirname, '../../src/main'))
  return [...out].map(s => s.replace(/\\(['"`])/g, '$1'))
}

/** Fill ${…} with a sample word so the message reads as it would at run time */
function sample(literal: string): string {
  let out = ''
  for (let i = 0; i < literal.length; i++) {
    if (literal[i] === '$' && literal[i + 1] === '{') {
      let depth = 0
      let j = i + 1
      for (; j < literal.length; j++) {
        if (literal[j] === '{') depth++
        else if (literal[j] === '}' && --depth === 0) break
      }
      out += 'sample'
      i = j
    } else out += literal[i]
  }
  return out
}

describe('every main-process message', () => {
  const messages = mainMessages()

  it('finds the messages to check', () => {
    expect(messages.length).toBeGreaterThan(200)
  })

  it('is written for people or replaced by the fallback', () => {
    const wrong: string[] = []
    for (const literal of messages) {
      const [cls, text] = literal.includes('|') && /^[A-Z]\w*Error\|/.test(literal) ? literal.split(/\|(.*)/s) : [null, literal]
      // An app's own error class carries a message written for people unless it says otherwise
      const plain = cls !== null || PLAIN.has(text)
      const shown = friendlyError(sample(text), 'FALLBACK')
      if (plain ? shown === 'FALLBACK' : shown !== 'FALLBACK') wrong.push(`${plain ? 'hidden' : 'shown'}: ${text}`)
    }
    expect(wrong).toEqual([])
  })

  it('a message a person can act on reaches the screen word for word (UX review F-05)', () => {
    const known = new Set(messages)
    expect(MUST_SHOW.filter(m => !known.has(m))).toEqual([])
    expect(MUST_SHOW.filter(m => friendlyError(sample(m), 'FALLBACK') !== sample(m))).toEqual([])
  })
})
