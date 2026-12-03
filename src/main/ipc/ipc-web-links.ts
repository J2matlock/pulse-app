/**
 * ipc-web-links.ts — a web link clicked in a note. The window can't open
 * pages itself (its open handler refuses them, security sweep L2); it hands
 * the address here, main checks it (checkWebLink) and asks the person with a
 * native dialog showing the host and the full address. The dialog belongs to
 * main, so a compromised page can't answer it. Pulse's own pages open
 * without asking.
 */
import { BrowserWindow, dialog, shell } from 'electron'
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { ok, fail, logNonFatal } from './ipc-utils'
import { handlersFor, schemaArg } from './ipc-define'
import { checkWebLink, isAppLink } from '../external-links'

const define = handlersFor('ipc-web-links')

export const WEB_LINK_REFUSED = "Pulse can only open web addresses that start with https:// or http://."

/** The question main asks; exported for the tests */
export function webLinkQuestion(link: { href: string; host: string }): Electron.MessageBoxOptions {
  return {
    type: 'question',
    message: 'Open this web page in your browser?',
    detail: `${link.host}\n\n${link.href}`,
    buttons: ['Open', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
}

export function registerWebLinkHandlers(): void {
  define(IPC.APP_OPEN_WEB_LINK, [schemaArg(z.unknown(), WEB_LINK_REFUSED)], async (raw) => {
    const link = checkWebLink(raw)
    if (!link) return fail(WEB_LINK_REFUSED)
    if (!isAppLink(link.href)) {
      const win = BrowserWindow.getFocusedWindow()
      const question = webLinkQuestion(link)
      const { response } = win ? await dialog.showMessageBox(win, question) : await dialog.showMessageBox(question)
      if (response !== 0) return ok(false)
    }
    try {
      await shell.openExternal(link.href)
    } catch (err) {
      logNonFatal('ipc-web-links', 'open a web link', err)
      return fail("Pulse couldn't open your browser. Copy the address into it instead.")
    }
    return ok(true)
  })
}
