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
import { letterParts } from '../shared/letterParts'
import type { CellHookData } from 'jspdf-autotable'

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
  // A statement can use eight columns plus a running balance. Give wide
  // tables the list PDF's side margins and narrower gutters so a date or
  // amount doesn't lose its last digit to a second line at 11 pt.
  const wide = n >= 7
  const side = wide ? Math.min(14, l.margin) : l.margin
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
    margin: { left: side, right: side, top: l.margin, bottom: l.margin },
    styles: { font: 'helvetica', fontSize: 11, textColor: 0,
      cellPadding: wide ? { top: 1.5, bottom: 1.5, left: 1, right: 1 } : 1.5,
      lineColor: 0, lineWidth: 0, overflow: 'linebreak' },
    headStyles: { fontStyle: 'bold', textColor: 0, lineColor: 0, lineWidth: { bottom: 0.35 } },
    footStyles: { fontStyle: 'bold', textColor: 0, lineColor: 0, lineWidth: { top: 0.35 } },
    // columnStyles only affects the body. Put each numeric heading directly
    // above its figures, including on subsequent pages.
    didParseCell: ({ section, column, cell }: CellHookData) => {
      if (section !== 'foot' && right(column.index)) cell.styles.halign = 'right'
    },
  })
  return lastTableY(doc) + l.lineH
}

/** Draw a letter from y (the first line's baseline); returns where the next line would go */
export function drawLetter(doc: AutoTableDoc, text: string, tables: LetterTable[] | undefined, y: number, l: LetterLayout): number {
  for (const part of letterParts(text, tables)) {
    y = 'table' in part ? drawTable(doc, part.table, y, l) : drawLines(doc, part.text, y, l)
  }
  return y
}
