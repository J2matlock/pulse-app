// On computers with "Automatically detect settings" enabled, Chromium can
// look for a WPAD server as soon as its network contexts exist, long before
// setup asks whether to check for updates. Leave the local app out of proxy
// discovery. Approved internet requests use a separate in-memory session
// which explicitly reads the system proxy before it can send a request.
import { net, session } from 'electron'
import { configureSpellchecker } from './spellcheck'

const proxySwitches = [
  'proxy-server', 'proxy-pac-url', 'proxy-auto-detect', 'proxy-bypass-list', 'no-proxy-server',
]

let offlineStartup = false
let onlineSession: Promise<Electron.Session> | undefined

/** Run before Electron is ready. Keep explicit operator settings intact. */
export function prepareOfflineStartup(command: Pick<Electron.CommandLine, 'hasSwitch' | 'appendSwitch'>): void {
  if (proxySwitches.some(name => command.hasSwitch(name))) return
  command.appendSwitch('no-proxy-server')
  offlineStartup = true
}

async function openOnlineSession(): Promise<Electron.Session> {
  const browser = session.fromPartition('pulse-outbound', { cache: false })
  configureSpellchecker(browser, process.platform)
  await browser.setProxy({ mode: 'system' })
  return browser
}

/** Call only after checking consent and the destination. Never retry a failed proxy setup directly. */
export async function fetchOnline(url: string, options: RequestInit): Promise<Response> {
  const init = { ...options, bypassCustomProtocolHandlers: true }
  if (!offlineStartup) return net.fetch(url, init)
  onlineSession ??= openOnlineSession().catch(error => {
    onlineSession = undefined
    throw error
  })
  const browser = await onlineSession
  options.signal?.throwIfAborted()
  return browser.fetch(url, init)
}
