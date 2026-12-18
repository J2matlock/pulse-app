/**
 * The help box's search: finds the how-to topics closest to a question typed
 * in the person's own words. Runs on the computer, no network, no AI service.
 *
 * A question and every topic go through the same steps: lower case, phrases
 * people say several ways made one ("get rid of" → delete), the workspace's
 * own words made the general ones ("customer" → record), small words dropped,
 * a light stem ("archived", "archiving" → "archiv"), then synonyms. A word not
 * in any topic is matched to the closest one within one or two letters, so
 * "calender" and "pasword" still work.
 *
 * Each topic is scored on how close the question is to its best-matching way
 * of asking (title and phrasings), plus how much of the question the topic's
 * words cover at all, plus a small nudge for the screen the person is on.
 * Pure functions, so the replay test can measure it.
 */
import { GROUPS, PHRASES } from './synonyms'
import type { HelpScreen, SectionKind } from './types'

/** Words that carry no meaning in a question ("how do I…") */
const STOP = new Set([
  'a', 'an', 'the', 'i', 'me', 'my', 'mine', 'we', 'our', 'us', 'you', 'your', 'it', 'its', 'this', 'that', 'these', 'those',
  'how', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will', 'is', 'are', 'was', 'were', 'be', 'been', 'am',
  'to', 'of', 'in', 'on', 'at', 'for', 'from', 'with', 'by', 'into', 'onto', 'about', 'as', 'and', 'or', 'so', 'if', 'then',
  'what', 'where', 'when', 'which', 'who', 'why', 'there', 'here', 'way', 'want', 'need', 'like', 'just', 'please',
  'pulse', 'thing', 'things', 'something', 'some', 'any', 'all', 'one', 'ones', 'each', 'every', 'have', 'has', 'had', 'get',
  'got', 'go', 'up', 'out', 'use', 'using', 'used', 'able', 'possible', 'let', 'put', 'keep', 'kept', 'tell', 'know', 'there',
  'too', 'also', 'still', 'again', 'very', 'really', 'way', 'ways', 'im', 'ive', 'dont', 'cant', 'isnt', 'wont',
  'stuff', 'whole', 'program', 'app', 'application', 'software',
])

/** A light stem: plurals, -ing, -ed and a final e, so word forms meet */
export function stem(word: string): string {
  let w = word
  if (w.length <= 3) return w
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y'
  else if (w.endsWith('sses')) w = w.slice(0, -2)
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1)
  if (w.endsWith('ing') && w.length > 5) {
    w = w.slice(0, -3)
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1)
  } else if (w.endsWith('ied') && w.length > 4) {
    w = w.slice(0, -3) + 'y'
  } else if (w.endsWith('ed') && w.length > 4) {
    w = w.slice(0, -2)
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1)
  }
  if (w.endsWith('e') && w.length > 4) w = w.slice(0, -1)
  return w
}

/** stem → the group's first word, stemmed */
const SYNONYM = new Map<string, string>()
for (const group of GROUPS) {
  const head = stem(group[0]!)
  for (const word of group) {
    const s = stem(word)
    if (!SYNONYM.has(s)) SYNONYM.set(s, head)
  }
}

/** Lower case words, apostrophes and "'s" dropped ("customer's" → "customer") */
function rawWords(text: string): string[] {
  return text.normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'").replace(/'s\b/g, '').replace(/'/g, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)
}

/** A phrase matched as whole words. The replacement can be a multi-word
 * vocabulary term, such as "priority level" or "activity log". */
export interface PhraseRule { from: readonly string[]; to: string }

/** Longest first, so "to do list" wins over "to do" */
function phraseRules(pairs: ReadonlyArray<readonly [string, string]>): PhraseRule[] {
  return pairs
    .map(([from, to]) => ({ from: rawWords(from), to }))
    .filter(r => r.from.length > 0)
    .sort((a, b) => b.from.length - a.from.length)
}
const PHRASE_RULES = phraseRules(PHRASES)
// The first help search indexes every topic. Most words can't begin a
// phrase. Group the built-in rules once, retaining longest-first order.
const phrasesByFirstWord = new Map<string, PhraseRule[]>()
for (const rule of PHRASE_RULES) {
  const first = rule.from[0]!
  const group = phrasesByFirstWord.get(first)
  if (group) group.push(rule)
  else phrasesByFirstWord.set(first, [rule])
}

function applyPhrases(words: string[], rules: readonly PhraseRule[]): string[] {
  if (!rules.length) return words
  const out: string[] = []
  let i = 0
  while (i < words.length) {
    const candidates = rules === PHRASE_RULES ? phrasesByFirstWord.get(words[i]!) : rules
    const rule = candidates?.find(r => r.from.every((w, k) => words[i + k] === w))
    if (rule) { out.push(...rule.to.split(' ')); i += rule.from.length } else { out.push(words[i]!); i++ }
  }
  return out
}

/** The workspace's own words → the general ones, as phrase rules ("case note" → "note") */
export type WordMap = Array<[string, string]>

export function wordRules(words: WordMap): PhraseRule[] {
  return phraseRules(words.filter(([from, to]) => from.trim() && from.trim().toLowerCase() !== to))
}

/** Text → the words the ranker compares */
export function tokens(text: string, extra: readonly PhraseRule[] = []): string[] {
  const words = applyPhrases(applyPhrases(rawWords(text.replace(/…/g, ' ')), extra), PHRASE_RULES)
  const out: string[] = []
  for (const raw of words) {
    if (STOP.has(raw)) continue
    const s = stem(raw)
    if (STOP.has(s)) continue
    out.push(SYNONYM.get(s) ?? s)
  }
  return out
}

/** Edit distance with swapped neighbours counted as one edit; gives up past `max` */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0]![j] = j
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1)
      d[i]![j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
  }
  return d[a.length]![b.length]!
}

export interface RankDoc {
  id: string
  title: string
  asks: readonly string[]
  /** Setup instructions can name the same action with a different verb. */
  entryAction?: 'tip' | 'form'
  /** Synonyms and misspellings: count toward coverage, not as a way of asking */
  words?: readonly string[]
  /** Prose (the intro): a weaker match */
  intro?: string
  /** The deeper sections' text, by section: weaker still, and a hit there names the section */
  sections?: Partial<Record<SectionKind, string>>
  screens?: readonly HelpScreen[]
}

interface IndexedDoc {
  id: string
  literal: ReadonlySet<string>
  entryAction?: RankDoc['entryAction']
  phrases: Array<{ terms: readonly string[]; mass: number }>
  bag: Set<string>
  weak: Set<string>
  /** Words only a section has, and which sections have each */
  deep: Map<string, SectionKind[]>
  screens: ReadonlySet<HelpScreen>
  /** Neighbouring word pairs in the ways of asking */
  pairs: Set<string>
}

export interface HelpIndex {
  docs: IndexedDoc[]
  idf: Map<string, number>
}

/** Keep punctuation and small words in actual names, even if the workspace
 * calls a record by the same word or the name consists only of stop words. */
function literal(text: string): string {
  return text.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function buildIndex(docs: readonly RankDoc[]): HelpIndex {
  const indexed: IndexedDoc[] = docs.map(d => {
    const labels = [d.title, ...d.asks]
    const phrases = labels.map(p => tokens(p)).filter(p => p.length > 0)
    const bag = new Set<string>([...phrases.flat(), ...(d.words ?? []).flatMap(w => tokens(w))])
    const weak = new Set(tokens(d.intro ?? '').filter(w => !bag.has(w)))
    const deep = new Map<string, SectionKind[]>()
    for (const [kind, text] of Object.entries(d.sections ?? {}) as Array<[SectionKind, string]>) {
      for (const w of new Set(tokens(text))) if (!bag.has(w)) deep.set(w, [...(deep.get(w) ?? []), kind])
    }
    const pairs = new Set<string>()
    for (const p of phrases) for (let i = 1; i < p.length; i++) pairs.add(`${p[i - 1]} ${p[i]}`)
    return {
      id: d.id, literal: new Set(labels.map(literal)), entryAction: d.entryAction,
      phrases: phrases.map(p => ({ terms: [...new Set(p)], mass: 0 })),
      bag, weak, deep, screens: new Set(d.screens ?? []), pairs,
    }
  })
  const df = new Map<string, number>()
  for (const d of indexed) for (const w of new Set([...d.bag, ...d.weak, ...d.deep.keys()])) df.set(w, (df.get(w) ?? 0) + 1)
  const n = indexed.length
  const idf = new Map<string, number>()
  for (const [w, c] of df) idf.set(w, Math.log(1 + n / c))
  // A phrase's words and their total weight are the same on every keystroke.
  for (const doc of indexed) {
    for (const p of doc.phrases) p.mass = p.terms.reduce((sum, w) => sum + idf.get(w)!, 0)
  }
  return { docs: indexed, idf }
}

/** A query word that no topic has → the nearest one that does, or null */
function nearest(word: string, idf: Map<string, number>): string | null {
  // A pasted identifier can be arbitrarily long. Reserve fuzzy matching for
  // ordinary words, keeping the edit-distance matrix bounded.
  if (word.length < 4 || word.length > 48 || /^\d+$/.test(word)) return null
  const max = word.length >= 7 ? 2 : 1
  let best: string | null = null
  let bestD = max + 1
  let bestIdf = Infinity
  for (const [w, weight] of idf) {
    if (Math.abs(w.length - word.length) > max || w.length < 3) continue
    const dist = editDistance(word, w, max)
    // Closest first; on a tie the more common word (lower idf), which is the likelier meaning
    if (dist < bestD || (dist === bestD && weight < bestIdf)) { best = w; bestD = dist; bestIdf = weight }
  }
  return bestD <= max ? best : null
}

export interface RankOptions {
  /** The screen the person is on */
  screen?: HelpScreen | null
  /** The workspace's own words → the general ones, from wordRules() */
  words?: readonly PhraseRule[]
  limit?: number
  /** Results below this score are left out */
  floor?: number
}

export interface RankHit {
  id: string
  score: number
  /** The section most of the question was found in, when it was found there rather than in the topic's ways of asking */
  section?: SectionKind
}

/** How much a word found only in the intro, or only in a section, counts against one in the title and ways of asking */
const INTRO_WEIGHT = 0.35
const SECTION_WEIGHT = 0.25

/** Question words the index knows, misspellings corrected; unknown words are left out (they can't tell topics apart) */
export function queryWords(index: HelpIndex, query: string, words?: readonly PhraseRule[]): string[] {
  const out: string[] = []
  for (const w of new Set(tokens(query, words))) {
    if (index.idf.has(w)) { out.push(w); continue }
    const near = nearest(w, index.idf)
    if (near) out.push(near)
  }
  return [...new Set(out)]
}

export function rankTopics(index: HelpIndex, query: string, opts: RankOptions = {}): RankHit[] {
  const spelling = literal(query)
  if (!spelling) return []
  // In "record a visit", record is a verb. Match a setup's own "Log a
  // visit" instructions before considering topics about records in general.
  // Require the complete phrase, leaving "give a record a priority" alone.
  const action = /^(?:(?:how|where) (?:can|do|should) i |can i )?(?:record|log|enter) (an? .+)$/.exec(spelling.replace(/\?$/, ''))?.[1]
  const variants = action && ['log', 'enter', 'record', 'take'].map(verb => `${verb} ${action}`)
  const q = queryWords(index, query, opts.words)
  const weight = (w: string): number => index.idf.get(w) ?? 0
  const qMass = q.reduce((s, w) => s + weight(w), 0)
  const qSet = new Set(q)
  const qPairs: string[] = []
  for (let i = 1; i < q.length; i++) qPairs.push(`${q[i - 1]} ${q[i]}`)

  const hits: RankHit[] = []
  for (const d of index.docs) {
    const screenBonus = opts.screen && d.screens.has(opts.screen) ? 0.05 : 0
    // A literal name beats even a perfect token match with both bonuses (1.17).
    if (d.literal.has(spelling)) {
      hits.push({ id: d.id, score: 1.2 + screenBonus })
      continue
    }
    if (d.entryAction && variants && variants.some(phrase => d.literal.has(phrase))) {
      // Keep literal matches first and the setup's instructions just above
      // the generated form description, whichever screen is open.
      hits.push({ id: d.id, score: d.entryAction === 'tip' ? 1.19 : 1.18 })
      continue
    }
    let covered = 0
    const inSection = new Map<SectionKind, number>()
    for (const w of q) {
      if (d.bag.has(w)) { covered += weight(w); continue }
      for (const kind of d.deep.get(w) ?? []) inSection.set(kind, (inSection.get(kind) ?? 0) + weight(w))
      if (d.weak.has(w)) covered += INTRO_WEIGHT * weight(w)
      else if (d.deep.has(w)) covered += SECTION_WEIGHT * weight(w)
    }
    if (covered === 0) continue
    const coverage = covered / qMass
    // The best single way of asking: cosine of the two word sets, weighted by rarity
    let best = 0
    for (const p of d.phrases) {
      let both = 0
      for (const w of p.terms) if (qSet.has(w)) both += weight(w)
      if (both === 0) continue
      const sim = both / Math.sqrt(qMass * p.mass)
      if (sim > best) best = sim
    }
    let score = 0.6 * best + 0.4 * coverage
    score += Math.min(0.12, 0.04 * qPairs.filter(p => d.pairs.has(p)).length)
    score += screenBonus
    const section = [...inSection].sort((a, b) => b[1] - a[1])[0]?.[0]
    hits.push(section ? { id: d.id, score, section } : { id: d.id, score })
  }
  const floor = opts.floor ?? 0.2
  return hits
    .filter(h => h.score >= floor)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, opts.limit ?? 8)
}
