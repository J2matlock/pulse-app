/**
 * export-backup-plan.ts — "Print the backup plan" (6d): one page, as a PDF,
 * saying where the backups go, how often, where the recovery key is kept (a
 * box to tick on paper: Pulse never shows or stores the key again), and what
 * to do with a new or a dead computer, step by step. No record data.
 */
import { jsPDF, atomicWriteFileAsync } from './export-shared'
import { word } from './vocab'
import { shortDate } from '../shared/dates'

export interface BackupPlanFacts {
  /** The second place, or null when there isn't one yet */
  secondPlace: string | null
  /** Pulse's own backup folder on this computer */
  localFolder: string
  /** The last copy outside this computer */
  lastOffsiteISO: string | null
  /** Scheduled backups, if on */
  scheduledHours: number | null
  /** A recovery key exists (the key itself is never known here) */
  hasRecoveryKey: boolean
  remindAfterDays: number
}

const BLACK: [number, number, number] = [0, 0, 0]

function every(hours: number): string {
  if (hours === 24) return 'every day'
  if (hours === 168) return 'every week'
  if (hours % 24 === 0) return `every ${hours / 24} days`
  return `every ${hours} hours`
}

/** The lines of the plan, as text, so the PDF and its test read the same thing */
export function backupPlanSections(f: BackupPlanFacts, today = new Date()): Array<{ heading: string; lines: string[]; boxes?: string[] }> {
  const records = word('record', { many: true })
  return [
    {
      heading: 'Where the backups go',
      lines: [
        `On this computer: Pulse saves a backup each time it closes or locks, in ${f.localFolder}. These are lost with the computer.`,
        f.secondPlace
          ? `The second place: ${f.secondPlace}. Pulse copies a new backup there once a day while it is open, and each time you use "Back up now". It keeps the newest 10 there.`
          : 'The second place: ________________________________ (choose one in Settings > Backup: a USB drive, or a folder Mega, Dropbox, Google Drive or OneDrive keeps in sync).',
        ...(f.scheduledHours ? [`Scheduled backups: ${every(f.scheduledHours)}.`] : []),
        `Last copy outside this computer: ${f.lastOffsiteISO ? shortDate(new Date(f.lastOffsiteISO)) : 'none yet'}. Pulse reminds you on the dashboard after ${f.remindAfterDays} days without one.`,
        'Each backup is encrypted. It can only be opened with your Pulse password or your recovery key.',
        'A copy can only be as safe as the password: someone who has the file can keep guessing it. Use a long password (a few words strung together), and keep the recovery key on paper somewhere other than next to the computer.',
      ],
    },
    {
      heading: 'Where the recovery key is kept',
      lines: [
        f.hasRecoveryKey
          ? 'Pulse never shows the recovery key again and doesn\'t keep a readable copy. Tick where yours is:'
          : 'You have no recovery key yet: make one in Settings > Security, print it, then tick where it is kept:',
      ],
      // Not next to the computer: a thief who takes both has everything
      boxes: ['Printed, in a locked drawer or safe away from the computer, at:  ____________________', 'With a person I trust:  ____________________', 'Somewhere else, not next to the computer:  ____________________'],
    },
    {
      heading: 'Every week',
      lines: [
        'If the second place is a USB drive, plug it in while Pulse is open, then put it away from the computer.',
        'Check the dashboard: it says when the last copy outside this computer was made.',
        'Once a month: Settings > Backup > "Test my backup", with your password or recovery key. It opens the newest copy the way a new computer would and counts what is in it, without changing anything.',
      ],
    },
    {
      heading: 'A new computer, or this one died',
      lines: [
        '1. Install Pulse on the new computer and open it.',
        '2. Find the newest backup in your second place (its name starts with pulse-copy- and ends in .pulse-backup).',
        '3. On Pulse\'s first screen, choose "Restore from a backup" and pick that file.',
        '4. Enter your old Pulse password, or the recovery key from where you ticked above.',
        `5. Choose a password for the new computer. Your ${records}, ${word('activity', { many: true })} and files are all in the backup.`,
        'Anything entered after that backup was made is not in it, so keep the copies frequent.',
      ],
    },
    {
      heading: 'Before a support call that changes your setup',
      lines: ['Make a backup first: Settings > Backup > "Back up now". Pulse also makes one by itself before a template update.'],
    },
    { heading: '', lines: [`Printed ${shortDate(today)}. This page holds no ${records} and no password.`] },
  ]
}

export async function exportBackupPlan(f: BackupPlanFacts, destPath: string): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' })
  const left = 16, width = 216 - left * 2
  let y = 20
  doc.setTextColor(...BLACK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text(`Keeping your ${word('record', { many: true })} safe: our backup plan`, left, y)
  y += 10
  for (const s of backupPlanSections(f)) {
    if (s.heading) {
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(13)
      doc.text(s.heading, left, y)
      y += 6
    }
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(11)
    for (const line of s.lines) {
      const wrapped = doc.splitTextToSize(line, width) as string[]
      doc.text(wrapped, left, y)
      y += wrapped.length * 5 + 1
    }
    // A drawn box to tick on paper (the standard fonts have no check-box glyph)
    for (const box of s.boxes ?? []) {
      doc.setDrawColor(...BLACK)
      doc.rect(left + 1, y - 3.5, 4, 4)
      doc.text(box, left + 8, y)
      y += 7
    }
    y += 3
  }
  await atomicWriteFileAsync(destPath, Buffer.from(doc.output('arraybuffer')))
}
