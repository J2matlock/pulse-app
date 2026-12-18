import { describe, expect, it } from 'vitest'
import { letterPartsToReview } from '../src/shared/letterReview'

describe('letter parts that need review', () => {
  it('finds repeated prompts, a choice containing a resolved field, profile holes and unknown tags', () => {
    const source = '📌 [date] or [date]. [Meet or call {{my_phone}}.] {{my_name}} {{oops}}'
    const text = '📌 [date] or [date]. [Meet or call 555.] [your name] {{oops}}'
    const spans = letterPartsToReview(source, text, ['name'], ['{{oops}}'])
    expect(spans.map(p => text.slice(p.start, p.end))).toEqual([
      '[date]', '[date]', '[Meet or call 555.]', '[your name]', '{{oops}}',
    ])
    expect(letterPartsToReview(source, '📌 Friday. Call 555. Alex', ['name'], ['{{oops}}'])).toEqual([])
  })

  it('leaves ordinary brackets, checkboxes, references and list data alone', () => {
    const source = '[ ] [x] [X] [✓] [sic] [redacted] [21] range[limit] [website](url) {{field:Details}}'
    const text = source.replace('{{field:Details}}', 'Agreed [tentative]')
    expect(letterPartsToReview(source, text)).toEqual([])
  })

  it('catches a placeholder inside ordinary brackets without counting a choice twice', () => {
    const source = '[{{missing}}] [Call {{missing}} instead]'
    const spans = letterPartsToReview(source, source, [], ['{{missing}}'])
    expect(spans.map(p => source.slice(p.start, p.end))).toEqual(['{{missing}}', '[Call {{missing}} instead]'])
  })

  it('checks the actual output of a conditional line and catches numeric prompts', () => {
    const source = 'Hello\n{{if field:Days}}Allow [12] days.'
    expect(letterPartsToReview(source, 'Hello')).toEqual([])
    expect(letterPartsToReview(source, 'Hello\nAllow [12] days.')).toEqual([{ start: 12, end: 16 }])
  })
})
