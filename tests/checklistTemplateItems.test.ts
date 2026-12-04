/** A checklist template's items are stored in two shapes; every reader must show the words of both. */
import { describe, it, expect } from 'vitest'
import { readChecklistTemplateItems } from '../src/shared/checklistTemplateItems'

describe('readChecklistTemplateItems', () => {
  it('reads the plain text a template file brings', () => {
    expect(readChecklistTemplateItems('["Check for damage","Clear the due date"]')).toEqual([
      { title: 'Check for damage', priority: 'normal' },
      { title: 'Clear the due date', priority: 'normal' },
    ])
  })

  it('reads what the editors save, keeping each priority', () => {
    expect(readChecklistTemplateItems('[{"title":"Call back","priority":"high"},{"title":"File it"}]')).toEqual([
      { title: 'Call back', priority: 'high' },
      { title: 'File it', priority: 'normal' },
    ])
  })

  it('reads a list that mixes both, and never throws on stored data', () => {
    expect(readChecklistTemplateItems('["One",{"title":"Two","priority":"nope"},7,null]')).toEqual([
      { title: 'One', priority: 'normal' },
      { title: 'Two', priority: 'normal' },
      { title: '', priority: 'normal' },
      { title: '', priority: 'normal' },
    ])
    expect(readChecklistTemplateItems('not json')).toEqual([])
    expect(readChecklistTemplateItems('{"title":"x"}')).toEqual([])
    expect(readChecklistTemplateItems(null)).toEqual([])
  })
})
