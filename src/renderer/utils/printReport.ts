import { formatReportCell, type ReportResult } from '../../shared/reports'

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
 */
export function printReportResult(title: string, subtitle: string | null, result: ReportResult): boolean {
  if (typeof document === 'undefined') return false
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  iframe.setAttribute('aria-hidden', 'true')
  document.body.appendChild(iframe)

  const doc = iframe.contentDocument
  if (!doc) {
    document.body.removeChild(iframe)
    return false
  }

  const numeric = (kind: string) => kind === 'number' || kind === 'currency'
  const showTotals = result.rows.length > 1 && result.columns.some(c => c.key in result.totals)

  const thead = `<tr>${result.columns.map(c =>
    `<th class="${numeric(c.kind) ? 'num' : ''}">${esc(c.label)}</th>`
  ).join('')}</tr>`

  const tbody = result.rows.map(r =>
    `<tr>${result.columns.map(c =>
      `<td class="${numeric(c.kind) ? 'num' : ''}">${esc(formatReportCell(r[c.key] ?? null, c.kind, c.bucket))}</td>`
    ).join('')}</tr>`
  ).join('')

  const tfoot = showTotals
    ? `<tfoot><tr>${result.columns.map((c, i) =>
        `<td class="${numeric(c.kind) ? 'num' : ''}">${esc(c.key in result.totals ? formatReportCell(result.totals[c.key] ?? null, c.kind, c.bucket) : i === 0 ? 'Total' : '')}</td>`
      ).join('')}</tr></tfoot>`
    : ''

  doc.open()
  doc.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(title || 'Report')}</title>
  <style>
    @page { margin: 0.6in; }
    body {
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
      color: #0f172a;
      font-size: 10.5pt;
      line-height: 1.4;
      margin: 0;
    }
    h1 { font-size: 16pt; margin: 0 0 4px 0; }
    .sub { color: #475569; font-size: 9.5pt; margin: 0 0 14px 0; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px 8px; border-bottom: 1px solid #cbd5e1; text-align: left; vertical-align: top; }
    th { border-bottom: 2px solid #64748b; font-weight: 600; background: #f8fafc; }
    tfoot td { border-top: 2px solid #64748b; font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <h1>${esc(title || 'Report')}</h1>
  ${subtitle ? `<p class="sub">${esc(subtitle)}</p>` : ''}
  <table>
    <thead>${thead}</thead>
    <tbody>${tbody}</tbody>
    ${tfoot}
  </table>
</body>
</html>`)
  doc.close()

  iframe.contentWindow?.focus()
  iframe.contentWindow?.print()
  setTimeout(() => {
    if (iframe.parentNode) document.body.removeChild(iframe)
  }, 5000)
  return true
}
