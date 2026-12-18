/**
 * @vitest-environment jsdom
 *
 * A letter's Print… prints a table of linked records as a real table, as Save as
 * PDF does: the text form is lined up with spaces, which zig-zags in a letter's font.
 */
import { beforeEach, describe, it, expect, afterEach, vi } from 'vitest'
import { installPrintDialog } from './printDialog'
import { pulseEvents } from '../../../src/renderer/events'
import { printLetterText, letterParts } from '../../../src/renderer/utils/printLetter'
import type { LetterTable } from '../../../src/shared/letterTable'

const tableText = 'Date        Item      Amount\nDec 1       Rent     $100.00\nTotal                $100.00'
const table: LetterTable = {
  text: tableText,
  head: ['Date', 'Item', 'Amount'],
  body: [['Dec 1', 'Rent <b>', '$100.00']],
  totals: ['Total', '', '$100.00'],
  lines: [{ label: 'Balance', value: '$100.00' }],
  align: ['left', 'left', 'right'],
  empty: false,
}
const letter = `Dear Ann,\n\nYour statement:\n${tableText}\nThank you.`

let print: ReturnType<typeof installPrintDialog>
beforeEach(() => { print = installPrintDialog() })
afterEach(() => { pulseEvents.emit('app:locked'); vi.restoreAllMocks(); document.body.innerHTML = '' })

describe('printLetterText', () => {
  it('fails cleanly if the print dialog cannot open', () => {
    print.mockImplementationOnce(() => { throw new Error('Printing unavailable') })
    expect(printLetterText('Test', 'Private draft')).toBe(false)
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('removes any pending letter before locking', () => {
    expect(printLetterText('Test', 'Private draft')).toBe(true)
    expect(print).toHaveBeenCalledOnce()
    pulseEvents.emit('app:locking')
    expect(document.body.querySelector('iframe')).toBeNull()
  })

  it('splits the letter around the table without blank lines for its own line breaks', () => {
    expect(letterParts(letter, [table])).toEqual([{ text: 'Dear Ann,\n\nYour statement:' }, { table }, { text: 'Thank you.' }])
    expect(letterParts('Just text')).toEqual([{ text: 'Just text' }])
  })

  it('prints the table as a table, escaped, with the lines under it', () => {
    expect(printLetterText('Statement', letter, [table])).toBe(true)
    const doc = document.body.querySelector('iframe')!.contentDocument!
    const t = doc.querySelector('table')!
    expect([...t.querySelectorAll('thead th')].map(th => th.textContent)).toEqual(['Date', 'Item', 'Amount'])
    expect(t.querySelector('tbody td:nth-child(2)')!.textContent).toBe('Rent <b>')
    expect(t.querySelector('tbody b')).toBeNull()
    expect(t.querySelector('tbody td:nth-child(3)')!.className).toBe('num')
    expect(t.querySelector('thead th:nth-child(3)')!.getAttribute('scope')).toBe('col')
    const style = doc.defaultView!.getComputedStyle.bind(doc.defaultView)
    expect(style(t.querySelector('td')!).overflowWrap).toBe('anywhere')
    expect(style(t.querySelector('tfoot')!).display).toBe('table-row-group')
    expect(style(t.querySelector('tr')!).breakInside).toBe('avoid')
    expect(t.querySelector('tfoot')!.textContent).toContain('Balance')
    expect([...doc.querySelectorAll('pre')].map(p => p.textContent)).toEqual(['Dear Ann,\n\nYour statement:', 'Thank you.'])
  })

  it('formats only complete unchanged lines, even with repeated tables and Windows line endings', () => {
    const first = `${tableText}1`
    const second = `Updated ${tableText}`
    const text = [first, second, tableText, 'End'].join('\n')
    expect(letterParts(text.replaceAll('\n', '\r\n'), [table, table, table])).toEqual([
      { text: `${first}\n${second}` }, { table }, { text: 'End' },
    ])
    expect(letterParts(first, [table])).toEqual([{ text: first }])
    expect(letterParts(second, [table])).toEqual([{ text: second }])
  })

  it('a letter without tables prints as one block of text', () => {
    printLetterText('Note', 'Hello\nthere')
    const doc = document.body.querySelector('iframe')!.contentDocument!
    expect(doc.querySelector('table')).toBeNull()
    expect(doc.querySelector('pre')!.textContent).toBe('Hello\nthere')
  })
})
