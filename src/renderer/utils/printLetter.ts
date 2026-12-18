import { printDocument } from './printDocument'
import type { LetterTable } from '../../shared/letterTable'
import { letterParts } from '../../shared/letterParts'

export { letterParts }

/** A table of linked records as an HTML table, built with textContent only */
function tableElement(doc: Document, t: LetterTable): HTMLTableElement {
  const table = doc.createElement('table')
  const right = (i: number) => t.align[i] === 'right'
  const row = (section: HTMLElement, cells: string[], tag: 'th' | 'td') => {
    const tr = doc.createElement('tr')
    cells.forEach((c, i) => {
      const cell = doc.createElement(tag)
      cell.textContent = c
      if (tag === 'th') cell.scope = 'col'
      if (right(i)) cell.className = 'num'
      tr.appendChild(cell)
    })
    section.appendChild(tr)
  }
  row(table.createTHead(), t.head, 'th')
  const body = table.createTBody()
  for (const r of t.body) row(body, r, 'td')
  if (t.totals || t.lines.length) {
    const foot = table.createTFoot()
    if (t.totals) row(foot, t.totals, 'td')
    const n = t.head.length
    for (const line of t.lines) {
      const tr = doc.createElement('tr')
      if (n === 1) {
        const td = doc.createElement('td')
        td.textContent = `${line.label}: ${line.value}`
        tr.appendChild(td)
      } else {
        const label = doc.createElement('td')
        label.colSpan = n - 1
        label.className = 'num'
        label.textContent = line.label
        const value = doc.createElement('td')
        value.className = 'num'
        value.textContent = line.value
        tr.append(label, value)
      }
      foot.appendChild(tr)
    }
  }
  return table
}

/**
 * Prints a filled plain-text letter through a hidden iframe (Electron blocks window.open).
 * Uses textContent only — never interpolates user data into HTML strings. Tables of
 * linked records print as real tables, as in Save as PDF: their text is lined up with
 * spaces, which only lines up in a fixed-width font. Returns true when the
 * print request was made. The dialog gives us no result for Print vs Cancel.
 */
export function printLetterText(title: string, text: string, tables?: LetterTable[]): boolean {
  return printDocument(doc => writeLetter(doc, title, text, tables))
}

function writeLetter(doc: Document, title: string, text: string, tables?: LetterTable[]): void {
  doc.open()
  doc.write(`<!DOCTYPE html><html><head><title></title><style>
@page { margin: 0.75in; }
body { font-family: Georgia, "Times New Roman", serif; font-size: 12pt; line-height: 1.45; color: #000; margin: 0; }
pre { font-family: inherit; white-space: pre-wrap; word-wrap: break-word; margin: 0; }
table { border-collapse: collapse; width: 100%; margin: 0.4em 0; font-size: 11pt; }
th, td { padding: 2px 10px 2px 0; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
tr { break-inside: avoid; }
thead th { border-bottom: 1.5px solid #000; }
tfoot:last-child { display: table-row-group; break-inside: avoid; }
tfoot tr:first-child td { border-top: 1.5px solid #000; }
tfoot td { font-weight: bold; }
.num { text-align: right; }
</style></head><body></body></html>`)
  doc.close()
  doc.title = title
  for (const part of letterParts(text, tables)) {
    if ('table' in part) { doc.body.appendChild(tableElement(doc, part.table)); continue }
    const pre = doc.createElement('pre')
    pre.textContent = part.text
    doc.body.appendChild(pre)
  }
}
