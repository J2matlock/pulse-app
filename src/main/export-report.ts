/**
 * export-report.ts — a built report as CSV or PDF (generalization W10 §6.3).
 * Numbers stay numbers in the CSV; text is guarded against spreadsheet formulas.
 */
import Papa from 'papaparse'
import type { CellHookData } from 'jspdf-autotable'
import { jsPDF, autoTable, atomicWriteFileAsync, sanitizeCsvFormula, savedDateFormat } from './export-shared'
import { formatReportCell, reportPrintSections, type ReportCell, type ReportColumn, type ReportResult } from '../shared/reports'
import { formatDateAs, type DateFormat } from '../shared/cellText'

/**
 * Numbers stay numbers; dates follow Settings → Date format like every export
 * (X-20). Month, quarter and year groups ("2026-10") aren't full dates and stay as they are.
 */
function csvCell(v: ReportCell, col: ReportColumn, dateFormat: DateFormat): string | number {
  if (typeof v === 'number') return v
  const text = v ?? ''
  // A year or quarter of a year that doesn't start in January reads as on screen ("Jul 2026 – Jun 2027"), never a bare code
  if ((col.bucket === 'year' || col.bucket === 'quarter') && / FY\d{2}/.test(text)) return sanitizeCsvFormula(formatReportCell(text, col.kind, col.bucket))
  return sanitizeCsvFormula(col.kind === 'date' ? formatDateAs(text, dateFormat) : text)
}

export function reportToCsv(result: ReportResult, dateFormat: DateFormat = savedDateFormat()): string {
  const data: Array<Array<string | number>> = result.rows.map(r => result.columns.map(c => csvCell(r[c.key] ?? null, c, dateFormat)))
  const hasTotals = result.columns.some(c => c.key in result.totals) && result.rows.length > 1
  if (hasTotals) data.push(result.columns.map((c, i) => c.key in result.totals ? csvCell(result.totals[c.key] ?? null, c, dateFormat) : i === 0 ? 'Total' : ''))
  // The screen and the PDF say when lines were left out; so does the CSV, or its Total reads as the sum of what's shown (F-023)
  if (result.truncated) data.push(result.columns.map((_c, i) => i === 0 ? sanitizeCsvFormula(result.truncated!) : ''))
  return '﻿' + Papa.unparse({ fields: result.columns.map(c => sanitizeCsvFormula(c.label)), data })
}

export function buildReportPdf(title: string, subtitle: string, result: ReportResult): Buffer {
  const doc = new jsPDF({ orientation: result.columns.length > 5 ? 'landscape' : 'portrait', unit: 'mm', format: 'letter' })
  const margin = 14
  const width = doc.internal.pageSize.width - margin * 2
  const bottom = doc.internal.pageSize.height - 18
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  const pageParts = new Map<number, string>()

  for (const [index, section] of reportPrintSections(result).entries()) {
    if (index) doc.addPage()
    const firstPage = doc.getNumberOfPages()
    let y = 18
    // Conditions can exceed a whole page (two groups of up to 20 filters).
    // Finish the description above the table rather than printing off the page.
    const paragraph = (text: string, size: number, bold: boolean) => {
      doc.setFontSize(size)
      doc.setFont('helvetica', bold ? 'bold' : 'normal')
      doc.setTextColor(25)
      const lines = doc.splitTextToSize(text, width) as string[]
      for (const line of lines) {
        if (y > bottom) { doc.addPage(); y = 18 }
        doc.text(line, margin, y)
        y += size === 16 ? 7 : 5
      }
    }
    const { part, columns, body, footer } = section
    paragraph([title, part].filter(Boolean).join('  ·  '), 16, true)
    paragraph([subtitle, today, `${result.matched.toLocaleString('en-US')} matched`].filter(Boolean).join('  ·  '), 11, false)
    if (y + 24 > bottom) { doc.addPage(); y = 18 }
    if (result.truncated) paragraph(result.truncated, 11, true)
    const numeric = (c: ReportColumn) => c.kind === 'number' || c.kind === 'currency'
    // Reserve room for values and their signs instead of letting a long text
    // column squeeze the last digits of a payment onto a separate line.
    const sizes = columns.map((c, i) => {
      if (part && i === 0) return 14
      if (!numeric(c)) return 0
      doc.setFont('helvetica', 'normal')
      let required = 0
      for (const row of body) required = Math.max(required, doc.getTextWidth(row[i]!))
      doc.setFont('helvetica', 'bold')
      if (footer) required = Math.max(required, doc.getTextWidth(footer[i]!))
      return Math.min(Math.max(required + 4, 16), width / columns.length)
    })
    autoTable(doc, {
      startY: y + 2,
      head: [columns.map(c => c.label)],
      body,
      ...(footer ? { foot: [footer] } : {}),
      showFoot: 'lastPage',
      rowPageBreak: 'avoid',
      styles: { fontSize: 11, cellPadding: 1.8, textColor: 0 },
      headStyles: { fillColor: [71, 85, 105], textColor: 255 },
      footStyles: { fillColor: [226, 232, 240], textColor: 20, fontStyle: 'bold' },
      columnStyles: Object.fromEntries(columns.map((c, i) => [i, {
        ...(numeric(c) ? { halign: 'right', minCellWidth: sizes[i] } : {}),
        ...(part && i === 0 ? { cellWidth: 14 } : {}),
      }])),
      margin: { left: margin, right: margin, bottom: 17 },
      didParseCell: (data: CellHookData) => {
        const c = columns[data.column.index]
        if (c && numeric(c)) data.cell.styles.halign = 'right'
      },
    })
    for (let p = firstPage; p <= doc.getNumberOfPages(); p++) pageParts.set(p, part)
  }
  const pages = doc.getNumberOfPages()
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(80)
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    const page = [pageParts.get(p), `Page ${p} of ${pages}`].filter(Boolean).join('  ·  ')
    const suffix = '  ·  CONFIDENTIAL'
    const room = width - doc.getTextWidth(page + suffix) - 8
    const clean = title.replace(/\s+/g, ' ').trim()
    const short = doc.getTextWidth(clean) > room ? (doc.splitTextToSize(clean, room - 5) as string[])[0] + '…' : clean
    doc.text(short + suffix, margin, doc.internal.pageSize.height - 8)
    doc.text(page, doc.internal.pageSize.width - margin, doc.internal.pageSize.height - 8, { align: 'right' })
  }
  return Buffer.from(doc.output('arraybuffer'))
}

export async function writeReport(destPath: string, format: 'csv' | 'pdf', title: string, subtitle: string, result: ReportResult): Promise<void> {
  if (format === 'csv') await atomicWriteFileAsync(destPath, reportToCsv(result), 'utf8')
  else await atomicWriteFileAsync(destPath, buildReportPdf(title, subtitle, result))
}
