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
 * Like Save as PDF it says what the report covers (`covers`: list, filters, period),
 * the day and how many matched, and when lines were left out (F-023), so a cut-off
 * total never reads as the grand total.
 */
export function printReportResult(title: string, about: string | null, covers: string, result: ReportResult): boolean {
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

  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  const sub = [covers, today, `${result.matched.toLocaleString('en-US')} matched`].filter(Boolean).join('  ·  ')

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
      color: #000;
      font-size: 12pt;
      line-height: 1.4;
      margin: 0;
    }
    h1 { font-size: 16pt; margin: 0 0 4px 0; }
    .sub { font-size: 11pt; margin: 0 0 14px 0; }
    .about { font-size: 11pt; margin: 0 0 6px 0; }
    .cut { font-size: 11pt; font-weight: 600; margin: 10px 0 0 0; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px 8px; border-bottom: 1px solid #000; text-align: left; vertical-align: top; }
    th { border-bottom: 2px solid #000; font-weight: 600; }
    tfoot td { border-top: 2px solid #000; font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <h1>${esc(title || 'Report')}</h1>
  ${about ? `<p class="about">${esc(about)}</p>` : ''}
  <p class="sub">${esc(sub)}</p>
  <table>
    <thead>${thead}</thead>
    <tbody>${tbody}</tbody>
    ${tfoot}
  </table>
  ${result.truncated ? `<p class="cut">${esc(result.truncated)}</p>` : ''}
</body>
</html>`)
  doc.close()

  // Removed when printing is over, not after a fixed few seconds: whether print() waits for the
  // system dialog differs by platform, and taking the frame away mid-dialog can cancel or blank the job.
  // The long fallback only tidies up if afterprint never comes.
  const cleanup = () => { if (iframe.parentNode) iframe.parentNode.removeChild(iframe) }
  if (iframe.contentWindow) {
    iframe.contentWindow.addEventListener('afterprint', cleanup)
    iframe.contentWindow.focus()
    iframe.contentWindow.print()
  }
  setTimeout(cleanup, 10 * 60_000)
  return true
}
