/**
 * Prints a filled plain-text letter through a hidden iframe (Electron blocks window.open).
 * Uses textContent only — never interpolates user data into HTML strings.
 */
export function printLetterText(title: string, text: string): boolean {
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
</style></head><body></body></html>`)
  doc.close()
  doc.title = title
  const pre = doc.createElement('pre')
  pre.textContent = text
  doc.body.appendChild(pre)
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
