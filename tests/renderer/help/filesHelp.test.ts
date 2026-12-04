/** Help about files on a record says what the app does (files audit, 2026-12-03). */
import { describe, it, expect, vi } from 'vitest'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)

import { FAQ_ITEMS } from '../../../src/renderer/views/help/faqData'
import { helpTopic } from '../../../src/shared/help/topics'

const faq = (id: string) => FAQ_ITEMS.find(f => f.id === id)!.answer as string
const topicText = (id: string) => JSON.stringify(helpTopic(id))

describe('help about files', () => {
  it('names every kind of file Pulse keeps, the limits, and that the same file asks first', () => {
    const text = faq('files-add')
    for (const kind of ['PDF', 'PNG', 'JPEG', 'GIF', 'WebP', 'HEIC', 'Word', 'Excel', 'PowerPoint', 'OpenDocument', 'CSV', 'RTF']) expect(text).toContain(kind)
    expect(text).toMatch(/15 MB each and 50 at a time/)
    expect(text).toMatch(/already on the \{record\} asks before/)
  })

  it('describes the buttons beside a file, since there is no menu', () => {
    expect(topicText('file-open')).not.toMatch(/its menu/i)
    expect(topicText('file-open')).toMatch(/buttons beside it/)
  })

  it('says edits in an opened copy stay outside Pulse, and that files are in backups but never in a template file', () => {
    expect(faq('files-safety')).toMatch(/aren't saved back into Pulse/)
    // Opened copies go to the computer's temporary files folder, not the data folder
    expect(faq('files-safety')).toMatch(/temporary files folder \(not with your Pulse data/)
    expect(topicText('file-open')).toMatch(/temporary files folder/)
    // A move takes the files; Copy and Duplicate leave them with the original
    expect(topicText('rec-move-list')).toMatch(/go with it on a move; a copy has none of them/)
    expect(topicText('rec-duplicate')).toMatch(/stay with the original/)
    expect(faq('files-safety')).toMatch(/never holds files/)
    expect(faq('gs-workspace-share')).toMatch(/the files kept on them/)
    expect(topicText('tpl-share-setup')).toMatch(/the files kept on them/)
    expect(faq('files-room')).toMatch(/part of every backup/)
    expect(faq('files-room')).toMatch(/files of \{record:many\} in the Trash/)
  })
})
