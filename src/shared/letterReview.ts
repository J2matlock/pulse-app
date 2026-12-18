/** Main's MY_FIELDS leaves these printable prompts when the profile is incomplete. */
export const PROFILE_HOLES = {
  name: '[your name]', title: '[your title]', org: '[your organization]', phone: '[your phone]', email: '[your email]',
}
export type EmptyProfileField = keyof typeof PROFILE_HOLES

export interface BatchLetterReview {
  count: number
  total: number
  token: string
}

export interface LetterPart {
  start: number
  end: number
}

/**
 * Review prompts written into the template, without treating bracketed values
 * brought in from a list as instructions. Leave checkboxes, references, links
 * and indices alone. A prompt can itself contain a field, e.g. [Call {{my_phone}}].
 * Never remove or rewrite text. The author can keep intentional brackets.
 */
export function letterPartsToReview(source: string, text: string, empty: EmptyProfileField[] = [], unknown: string[] = []): LetterPart[] {
  if (!text.includes('[') && !text.includes('{{') && unknown.length === 0) return []
  const prompts = new Set<string>(empty.map(key => PROFILE_HOLES[key]))
  const prefixes = new Set<string>()
  for (const m of source.matchAll(/\[[^\[\]]+\]/g)) {
    const part = m[0]
    const inside = part.slice(1, -1).trim()
    if (!inside || /^(?:✓|✔|sic|redacted|[a-z])$/i.test(inside)) continue
    if (m.index > 0 && /[\p{L}\p{N}]/u.test(source[m.index - 1]!)) continue
    const after = source.slice(m.index + part.length, m.index + part.length + 12)
    if (after.startsWith('(')) continue
    if (/^\d+$/.test(inside) && !/^\s*(?:days?|weeks?|months?|years?|hours?)\b/i.test(after)) continue
    if (!/[\p{L}\p{N}_]/u.test(inside)) continue
    const key = part.indexOf('{{')
    if (key < 0) prompts.add(part)
    else if (key > 1) prefixes.add(part.slice(0, key))
  }

  const parts: LetterPart[] = []
  const dynamic = [...prefixes]
  for (const m of text.matchAll(/\[[^\[\]]+\]/g)) {
    if (prompts.has(m[0]) || dynamic.some(prefix => m[0].startsWith(prefix))) {
      parts.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  // Check tags independently. Even an ordinary pair of brackets can
  // surround an unresolved tag. Prefer the outer prompt if both match.
  for (const m of text.matchAll(/\{\{[^{}\n]*\}\}/g)) {
    parts.push({ start: m.index, end: m.index + m[0].length })
  }
  // Malformed or nested tags reported by the resolver can fall outside the simple patterns.
  for (const tag of unknown) {
    if (!tag || /^\{\{[^{}\n]*\}\}$/.test(tag)) continue
    for (let start = text.indexOf(tag); start >= 0; start = text.indexOf(tag, start + tag.length)) {
      parts.push({ start, end: start + tag.length })
    }
  }
  parts.sort((a, b) => a.start - b.start || b.end - a.end)
  let end = 0
  return parts.filter(part => {
    if (part.start < end) return false
    end = part.end
    return true
  })
}
