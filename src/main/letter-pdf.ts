/**
 * A letter's text on PDF pages, with any table of linked records drawn as a
 * real table: 11 pt black like the list PDFs, money and numbers right-aligned,
 * the header row repeated on every page it runs onto, the totals and the
 * lines under it after the last row.
 *
 * Tables are found in the text by their exact plain-text form (what filling
 * in the letter put there). Where someone changed that part of the text
 * before saving, it isn't found and prints as the text it now is.
 */
import { autoTable, lastTableY, type AutoTableDoc } from './export-shared'
import type { LetterTable } from '../shared/letterTable'

export interface LetterLayout { margin: number; fontSize: number; lineH: number }

/** Body text from y downwards, a new page when it runs out; returns where the next line goes */
function drawLines(doc: AutoTableDoc, text: string, y: number, l: LetterLayout): number {
  const pageW = doc.internal.pageSize.getWidth(), pageH = doc.internal.pageSize.getHeight()
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(l.fontSize)
  doc.setTextColor(0)
  for (const line of doc.splitTextToSize(text, pageW - l.margin * 2) as string[]) {
    if (y + l.lineH > pageH - l.margin) { doc.addPage(); y = l.margin }
    doc.text(line, l.margin, y)
    y += l.lineH
  }
  return y
}

function drawTable(doc: AutoTableDoc, t: LetterTable, y: number, l: LetterLayout): number {
  const n = t.head.length
  const right = (i: number) => t.align[i] === 'right'
  const foot: Array<Array<string | Record<string, unknown>>> = []
  if (t.totals) foot.push(t.totals.map((v, i) => ({ content: v, styles: { halign: right(i) ? 'right' : 'left' } })))
  for (const line of t.lines) {
    foot.push(n === 1
      ? [{ content: `${line.label}: ${line.value}`, styles: { halign: 'left' } }]
      : [{ content: line.label, colSpan: n - 1, styles: { halign: 'right' } }, { content: line.value, styles: { halign: 'right' } }])
  }
  // The table's first line sits where a text line's top would be
  autoTable(doc, {
    startY: Math.max(l.margin, y - l.lineH * 0.75),
    head: [t.head],
    body: t.body,
    ...(foot.length ? { foot } : {}),
    theme: 'plain',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    margin: { left: l.margin, right: l.margin, top: l.margin, bottom: l.margin },
    styles: { font: 'helvetica', fontSize: 11, textColor: 0, cellPadding: 1.5, lineColor: 0, lineWidth: 0, overflow: 'linebreak' },
    headStyles: { fontStyle: 'bold', textColor: 0, lineColor: 0, lineWidth: { bottom: 0.35 } },
    footStyles: { fontStyle: 'bold', textColor: 0, lineColor: 0, lineWidth: { top: 0.35 } },
    columnStyles: Object.fromEntries(t.head.map((_, i) => [i, { halign: right(i) ? 'right' : 'left' }])),
  })
  return lastTableY(doc) + l.lineH
}

/** Draw a letter from y (the first line's baseline); returns where the next line would go */
export function drawLetter(doc: AutoTableDoc, text: string, tables: LetterTable[] | undefined, y: number, l: LetterLayout): number {
  let at = 0
  let afterTable = false
  for (const t of tables ?? []) {
    const i = text.indexOf(t.text, at)
    if (i < 0) continue
    let before = text.slice(at, i)
    // The table was put on a line of its own: those line breaks aren't lines of text
    if (afterTable && before.startsWith('\n')) before = before.slice(1)
    if (before.endsWith('\n')) before = before.slice(0, -1)
    if (before) y = drawLines(doc, before, y, l)
    y = t.empty ? drawLines(doc, t.text, y, l) : drawTable(doc, t, y, l)
    at = i + t.text.length
    afterTable = true
  }
  let rest = text.slice(at)
  if (afterTable && rest.startsWith('\n')) rest = rest.slice(1)
  return rest || !afterTable ? drawLines(doc, rest, y, l) : y
}
