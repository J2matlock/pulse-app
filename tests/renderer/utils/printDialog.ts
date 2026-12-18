import { vi } from 'vitest'

// jsdom builds the actual child document but doesn't implement system dialogs.
export function installPrintDialog() {
  const print = vi.fn<() => void>()
  const append = document.body.appendChild.bind(document.body)
  vi.spyOn(document.body, 'appendChild').mockImplementation(node => {
    append(node)
    if (node instanceof HTMLIFrameElement && node.contentWindow) {
      node.contentWindow.focus = vi.fn()
      node.contentWindow.print = print
    }
    return node
  })
  return print
}
