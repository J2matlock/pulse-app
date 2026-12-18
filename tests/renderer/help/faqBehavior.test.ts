import { describe, expect, it, vi } from 'vitest'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)

import { FAQ_ITEMS } from '../../../src/renderer/views/help/faqData'
import { helpTopic } from '../../../src/shared/help/topics'

function answer(id: string): string {
  return FAQ_ITEMS.find(item => item.id === id)!.answer
}

describe('help about existing work', () => {
  it('distinguishes first linking an amount from copying text or advancing a date', () => {
    const advice = helpTopic('form-also')!.sections!.fits!.join(' ')
    for (const text of [advice, answer('forms-linked'), answer('forms-add-on')]) {
      expect(text).toContain('leave the link blank')
      expect(text).toContain('applies the amount once')
      expect(text).toContain('does not copy an answer or advance a date')
    }
    for (const id of ['forms-add-on', 'forms-also-this-record', 'form-also-in-step']) {
      expect(answer(id)).toContain('by the difference')
    }
  })

  it('keeps form clears distinct from manual edits and explains when restoring an entry can update the date', () => {
    for (const id of ['forms-empty-linked', 'form-clear-when', 'form-also-in-step', 'form-later-date-trash']) {
      expect(answer(id)).toContain('even if you restore them from the Trash')
      expect(answer(id)).toContain('box was already empty')
      expect(answer(id)).toContain('Undoing the form')
    }
    expect(answer('form-later-date-trash')).toContain('still matches the one it set')
  })

  it('explains which samples can still be removed after an edit', () => {
    const sample = helpTopic('start-sample-data')!
    expect(sample.intro).toContain('go to the Trash')
    expect(sample.sections!.fits!.join(' ')).toContain("No, it's just a sample")
    expect(sample.sections!.why!.join(' ')).toContain('Yes, keep it')
    expect(sample.steps.join(' ')).toContain('clears your Undo history')
    expect(answer('tips-undo')).toContain('removing sample data')
  })

  it('covers the limits of backup, draft, and setup recovery', () => {
    expect(answer('sec-backups')).toContain('when you made it')
    expect(answer('sec-encrypted')).toContain('hint is visible')
    expect(answer('profile-unsent-note')).toContain('recent typing can be lost')
    expect(answer('gs-template-update')).toContain('before adding anything else')
    expect(answer('tips-undo')).toContain('restoring a backup clears')
  })

  it('distinguishes the workspace review from the extra confirmation for name-only matches', () => {
    const add = helpTopic('start-template-file')!.steps.join(' ')
    const update = helpTopic('tpl-update')!.steps.join(' ')
    for (const text of [add, update]) expect(text).toContain('I checked the name and terms and want to continue')
    expect(add).toContain('Adding as new makes separate')
    expect(update).toContain('I checked the matches below and want to update this setup')
  })

  it('distinguishes forgotten credentials from a folder this account cannot unlock', () => {
    const topic = helpTopic('sec-forgot')!
    expect(topic.steps.join(' ')).toContain('Unlock with recovery key')
    const issues = topic.sections!.mistakes!.join(' ')
    expect(issues).toContain('original computer and account')
    expect(issues).toContain('copy of the whole folder')
    expect(issues).toContain('newer version')
  })

  it('explains backup timing and both ways of confirming a restore', () => {
    for (const text of [helpTopic('backup-how')!.intro, answer('sec-backups')]) {
      expect(text).toContain('past hour')
      expect(text).toContain('Quitting while locked skips')
    }
    for (const text of [helpTopic('backup-restore')!.steps.join(' '), answer('sec-restore')]) {
      expect(text).toMatch(/scheduled backup.*Restore from file/)
      expect(text).toContain('RESTORE')
      expect(text).toContain('new password')
    }
  })

  it('warns that a saved bookkeeper export can include practice entries', () => {
    for (const text of [helpTopic('export-bookkeeper')!.steps.join(' '), answer('export-bookkeeper')]) {
      expect(text).toContain('Include sample')
      expect(text).toContain('Saved choices can turn it back on')
    }
  })

  it('distinguishes optional protection at setup from a vault needed to unlock existing data', () => {
    for (const text of [helpTopic('sec-checkup')!.steps.join(' '), answer('sec-vault')]) {
      expect(text).toContain('Pulse still encrypts your data')
      expect(text).toContain('plain text')
      expect(text).toContain('unlock existing data')
      expect(text).toContain('keyring is unlocked')
    }
  })

  it('keeps the archive switch in summary explanations and the original due date on snoozed tasks', () => {
    for (const id of ['column-summary', 'summary-and-within', 'column-summary-more']) {
      expect(answer(id)).toContain('Also count archived')
    }
    expect(answer('tasks-snooze')).toContain('due date stays the same')
  })
})
