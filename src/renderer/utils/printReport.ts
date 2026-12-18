import { printDocument } from './printDocument'
import { reportPrintSections, type ReportResult } from '../../shared/reports'

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Print a ReportResult cleanly via a hidden same-origin iframe so any user can
 * print a board-ready report directly from ReportBuilder without saving a PDF first.
 * Like Save as PDF it says what the report covers (`covers`: list, filters, period),
 * the day and how many matched, and when lines were left out (F-023), so a cut-off
 * total never reads as the grand total.
 */
export function printReportResult(title: string, about: string | null, covers: string, result: ReportResult): boolean {
  return printDocument(doc => writeReport(doc, title, about, covers, result))
}

function writeReport(doc: Document, title: string, about: string | null, covers: string, result: ReportResult): void {
  const numeric = (kind: string) => kind === 'number' || kind === 'currency'
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  const sub = [covers, today, `${result.matched.toLocaleString('en-US')} matched`].filter(Boolean).join('  ·  ')
  const sections = reportPrintSections(result).map(({ part, columns, body, footer }) => {
    const style = (i: number) => numeric(columns[i]!.kind) ? 'num' : ''
    const headings = columns.map((c, i) => `<th scope="col" class="${style(i)}">${esc(c.label)}</th>`).join('')
    const row = (cells: string[]) => `<tr>${cells.map((cell, i) => `<td class="${style(i)}">${esc(cell)}</td>`).join('')}</tr>`
    const lineWidth = part ? '<colgroup><col style="width: 0.55in" />' + '<col />'.repeat(columns.length - 1) + '</colgroup>' : ''
    return `<section>
      <h1>${esc(title || 'Report')}${part ? ' · ' + esc(part) : ''}</h1>
      ${about ? `<p class="about">${esc(about)}</p>` : ''}
      <p class="sub">${esc(sub)}</p>
      ${result.truncated ? `<p class="cut">${esc(result.truncated)}</p>` : ''}
      <table>
        ${lineWidth}
        <thead><tr>${headings}</tr></thead>
        <tbody>${body.map(row).join('')}</tbody>
        ${footer ? `<tfoot>${row(footer)}</tfoot>` : ''}
      </table>
    </section>`
  })

  doc.open()
  doc.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(title || 'Report')}</title>
  <style>
    @page { margin: 0.55in; ${result.columns.length > 5 ? 'size: landscape;' : ''} }
    section + section { break-before: page; }
    section { overflow-wrap: anywhere; }
    body {
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
      color: #000;
      font-size: 12pt;
      line-height: 1.4;
      margin: 0;
    }
    h1 { font-size: 16pt; margin: 0 0 4px 0; }
    .sub { font-size: 11pt; margin: 0 0 14px 0; }
    .about { font-size: 11pt; margin: 0 0 6px 0; }
    .cut { font-size: 11pt; font-weight: 600; margin: 0 0 10px; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 11pt; }
    tr { break-inside: avoid; }
    th, td { padding: 5px 4px; border-bottom: 1px solid #000; text-align: left; vertical-align: top; }
    th { border-bottom: 2px solid #000; font-weight: 600; }
    tfoot { display: table-row-group; break-inside: avoid; }
    tfoot td { border-top: 2px solid #000; font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  ${sections.join('\n')}
</body>
</html>`)
  doc.close()
}
