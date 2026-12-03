/**
 * Links the app may hand to the system. Two doors lead there: APP_OPEN_EXTERNAL
 * (isAppLink only) and the main window's open handler (window.open, a link
 * with target="_blank"). Both refuse anything that isn't Pulse's own https
 * page (security sweep L2): a compromised window could otherwise put data in
 * a web address or an email body and hand it to the browser or mail program.
 * The one exception is an email address or phone number that is really in
 * the data (a record's email or phone column, or its contact info), so the
 * profile's contact links still open the mail or phone app: see
 * contactLinkValue and contact-links.ts.
 */

/** A contact link the window may open: `mailto:` one plain address, or `tel:` digits */
export interface ContactLinkValue { kind: 'email' | 'phone'; value: string }

const EMAIL = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,63}$/
const PHONE = /^\+?\d{3,20}$/

/**
 * The address or number in a well-formed `mailto:` / `tel:` link, or null:
 * no subject, body, cc or other part, nothing encoded, one address.
 */
export function contactLinkValue(url: string): ContactLinkValue | null {
  if (typeof url !== 'string' || url.length > 600) return null
  const m = /^(mailto|tel):([^?#]*)$/i.exec(url)
  if (!m) return null
  const value = m[2] ?? ''
  if ((m[1] ?? '').toLowerCase() === 'mailto') return EMAIL.test(value) ? { kind: 'email', value } : null
  return PHONE.test(value) ? { kind: 'phone', value } : null
}

/**
 * What the main window's open handler may pass to the system: Pulse's own
 * pages, or a contact link whose address or number `isKnownContact` finds in
 * the data. Everything else is refused.
 */
export function mayOpenFromWindow(url: string, isKnownContact: (c: ContactLinkValue) => boolean): boolean {
  if (isAppLink(url)) return true
  const contact = contactLinkValue(url)
  if (!contact) return false
  try { return isKnownContact(contact) } catch { return false }
}

/** Longest web address a note's link may hand to the browser */
export const WEB_LINK_MAX = 2048

/** Control characters, direction marks and zero-width characters: they can make an address read as something else */
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/

/**
 * A link clicked in a note (APP_OPEN_WEB_LINK): the address to open, or null.
 * http or https only, no user name or password in it, nothing hidden in it,
 * a real host, and at most WEB_LINK_MAX characters. Main still asks the
 * person before opening it (ipc-web-links.ts).
 */
export function checkWebLink(url: unknown): { href: string; host: string } | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > WEB_LINK_MAX || HIDDEN_CHARS.test(url)) return null
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password || !u.hostname) return null
  if (u.href.length > WEB_LINK_MAX || HIDDEN_CHARS.test(u.href)) return null
  return { href: u.href, host: u.host }
}

// Pulse's own pages: the source code (with the terms and privacy pages),
// releases (update downloads), voluntary sponsorship page, and the BaringaSoft website.
const APP_LINK_PREFIXES = [
  'https://github.com/J2matlock/',
  'https://github.com/sponsors/J2matlock',
  'https://baringasoft.com/',
  'https://www.baringasoft.com/',
]

/**
 * What APP_OPEN_EXTERNAL may open: https pages of Pulse's own, nothing else
 * (F-035, D-014). This channel takes a URL from the window, so a compromised
 * window could otherwise send data anywhere in it; the window's open handler
 * applies the same rule (mayOpenFromWindow).
 */
export function isAppLink(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false
    return APP_LINK_PREFIXES.some(p => u.href.startsWith(p))
  } catch {
    return false
  }
}
