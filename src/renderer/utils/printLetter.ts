import type { LetterTable } from '../../shared/letterTable'

/**
 * The letter as text blocks and tables, split the way Save as PDF splits it
 * (letter-pdf.ts drawLetter): a table is found by its exact text, and the line
 * breaks that put it on a line of its own aren't printed as blank lines.
 */
export function letterParts(text: string, tables: LetterTable[] = []): Array<{ text: string } | { table: LetterTable }> {
  const parts: Array<{ text: string } | { table: LetterTable }> = []
  let at = 0
  let afterTable = false
  for (const t of tables) {
    const i = text.indexOf(t.text, at)
    if (i < 0) continue
    let before = text.slice(at, i)
    if (afterTable && before.startsWith('\n')) before = before.slice(1)
    if (before.endsWith('\n')) before = before.slice(0, -1)
    if (before) parts.push({ text: before })
    parts.push(t.empty ? { text: t.text } : { table: t })
    at = i + t.text.length
    afterTable = true
  }
  let rest = text.slice(at)
  if (afterTable && rest.startsWith('\n')) rest = rest.slice(1)
  if (rest || !afterTable) parts.push({ text: rest })
  return parts
}

/** A table of linked records as an HTML table, built with textContent only */
function tableElement(doc: Document, t: LetterTable): HTMLTableElement {
  const table = doc.createElement('table')
  const right = (i: number) => t.align[i] === 'right'
  const row = (section: HTMLElement, cells: string[], tag: 'th' | 'td') => {
    const tr = doc.createElement('tr')
    cells.forEach((c, i) => {
      const cell = doc.createElement(tag)
      cell.textContent = c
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
 * spaces, which only lines up in a fixed-width font.
 */
export function printLetterText(title: string, text: string, tables?: LetterTable[]): boolean {
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.left = '-9999px'
  iframe.style.top = '-9999px'
  iframe.style.width = '0'
  iframe.style.height = '0'
  document.body.appendChild(iframe)
  const doc = iframe.contentDocument || iframe.contentWindow?.document
  if (!doc) {
    document.body.removeChild(iframe)
    return false
  }
  doc.open()
  doc.write(`<!DOCTYPE html><html><head><title></title><style>
@page { margin: 0.75in; }
body { font-family: Georgia, "Times New Roman", serif; font-size: 12pt; line-height: 1.45; color: #000; margin: 0; }
pre { font-family: inherit; white-space: pre-wrap; word-wrap: break-word; margin: 0; }
table { border-collapse: collapse; margin: 0.4em 0; font-size: 11pt; }
th, td { padding: 2px 10px 2px 0; text-align: left; vertical-align: top; }
thead th { border-bottom: 1.5px solid #000; }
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
  const cleanup = () => {
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe)
  }
  if (iframe.contentWindow) {
    iframe.contentWindow.onafterprint = cleanup
    iframe.contentWindow.focus()
    iframe.contentWindow.print()
  }
  setTimeout(cleanup, 60_000)
  return true
}
