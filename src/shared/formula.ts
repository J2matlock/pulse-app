/**
 * Calculated columns: the small formula language (+ − × ÷, brackets, numbers,
 * other columns of the same record, and one date taken from another for the
 * days between). A real tokenizer and recursive-descent parser: nothing is
 * ever evaluated as code. The window uses it to check a formula as it's
 * typed; main uses the same parse to save it and to turn it into SQL
 * (src/main/worked-out.ts), so what's accepted and what's worked out agree.
 *
 * Stored form: the canonical text with each column as `[#id]`, so renaming a
 * column doesn't break the formula. Shown form: the names, written as they
 * would be typed (formulaText). Template files carry the names (`[Name]`).
 */

export const FORMULA_MAX_LENGTH = 500
const MAX_DEPTH = 40
const MAX_NODES = 200

/** What a column can be in a calculation: a number, a date, or not usable (with why) */
export type FormulaInputKind = 'number' | 'date'

export interface FormulaColumn {
  id: number
  name: string
  /** null: it can't be used; `typeLabel` says what it is ("a phone number column") */
  kind: FormulaInputKind | null
  typeLabel?: string
}

export type FormulaOp = '+' | '-' | '*' | '/'

export type FormulaNode =
  | { t: 'num'; v: number }
  | { t: 'col'; id: number }
  /** Today's date, worked out on the day the value is read */
  | { t: 'today' }
  | { t: 'neg'; a: FormulaNode }
  | { t: 'bin'; op: FormulaOp; a: FormulaNode; b: FormulaNode }

export type FormulaParse =
  | { ok: true; ast: FormulaNode; refs: number[]; canonical: string }
  | { ok: false; error: string; at: number }

type Token =
  | { k: 'num'; v: number; at: number; text: string }
  | { k: 'col'; id: number; at: number; text: string }
  | { k: 'today'; at: number; text: string }
  | { k: 'op'; op: FormulaOp; at: number; text: string }
  | { k: 'open'; at: number }
  | { k: 'close'; at: number }

class FormulaError extends Error {
  constructor(message: string, readonly at: number) { super(message) }
}

const OPS: Record<string, FormulaOp> = {
  '+': '+', '-': '-', '−': '-', '*': '*', '×': '*', '·': '*', '/': '/', '÷': '/',
}
const SHOWN_OP: Record<FormulaOp, string> = { '+': '+', '-': '−', '*': '×', '/': '÷' }
const STOP = new Set(['(', ')', '[', ']', ...Object.keys(OPS)])

const norm = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase()
const isWordChar = (ch: string | undefined): boolean => !!ch && /[\p{L}\p{N}_]/u.test(ch)

function tokenize(text: string, columns: readonly FormulaColumn[]): Token[] {
  // Longest names first, so "Last reading" wins over "Last"
  const byName = [...columns].filter(c => norm(c.name)).sort((a, b) => norm(b.name).length - norm(a.name).length)
  const byId = new Map(columns.map(c => [c.id, c]))
  const lower = text.toLowerCase()
  const out: Token[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '(') { out.push({ k: 'open', at: i }); i++; continue }
    if (ch === ')') { out.push({ k: 'close', at: i }); i++; continue }
    if (ch === '[') {
      const end = text.indexOf(']', i + 1)
      if (end < 0) throw new FormulaError("There's a “[” without a “]” to close it.", i)
      const inner = text.slice(i + 1, end)
      const idMatch = /^#(\d{1,12})$/.exec(inner.trim())
      const col = idMatch ? byId.get(Number(idMatch[1])) : byName.find(c => norm(c.name) === norm(inner))
      if (!col) throw new FormulaError(idMatch ? 'This calculation uses a column that was deleted.' : `We don't know a column called “${inner.trim()}”.`, i)
      out.push({ k: 'col', id: col.id, at: i, text: col.name })
      i = end + 1
      continue
    }
    // "today": the date the value is read. Ahead of bare column names, so a column called Today is written [Today]
    if (lower.startsWith('today', i) && !isWordChar(text[i - 1]) && !isWordChar(text[i + 5])) {
      out.push({ k: 'today', at: i, text: text.slice(i, i + 5) })
      i += 5
      continue
    }
    // A column name, when one starts here and ends at a word boundary
    const name = byName.find(c => {
      const n = c.name.trim().toLowerCase()
      return lower.startsWith(n, i) && !(isWordChar(n[n.length - 1]) && isWordChar(text[i + n.length]))
    })
    if (name) {
      out.push({ k: 'col', id: name.id, at: i, text: name.name })
      i += name.name.trim().length
      continue
    }
    if (OPS[ch]) { out.push({ k: 'op', op: OPS[ch]!, at: i, text: ch }); i++; continue }
    // "Feet x Rate": a lone x between two things is times
    if ((ch === 'x' || ch === 'X') && !isWordChar(text[i + 1]) && !isWordChar(text[i - 1])) { out.push({ k: 'op', op: '*', at: i, text: ch }); i++; continue }
    const num = /^\$?(\d[\d,]*(\.\d*)?|\.\d+)(%?)/.exec(text.slice(i))
    if (num && !isWordChar(text[i + num[0].length])) {
      const digits = num[1]!
      if (digits.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(digits)) throw new FormulaError(`“${num[0]}” isn't a number Pulse can read. Write it without commas.`, i)
      let v = Number(digits.replace(/,/g, ''))
      if (num[3]) v /= 100
      if (!Number.isFinite(v) || Math.abs(v) > 1e15) throw new FormulaError(`“${num[0]}” is too big a number.`, i)
      out.push({ k: 'num', v, at: i, text: num[0] })
      i += num[0].length
      continue
    }
    // Something else: the words up to the next operator or bracket, as a name we don't know
    let j = i
    while (j < text.length && !STOP.has(text[j]!)) j++
    const word = text.slice(i, j).trim()
    if (!isWordChar(ch) && word.length <= 1) throw new FormulaError(`“${ch}” can't be used here. Use numbers, column names, + − × ÷ and brackets.`, i)
    throw new FormulaError(`We don't know a column called “${word}”.`, i)
  }
  return out
}

/** Recursive descent over the tokens: expr := term ((+|-) term)*, term := factor ((*|/) factor)*, factor := -factor | primary */
function parseTokens(tokens: Token[], textLength: number): FormulaNode {
  let pos = 0
  let nodes = 0
  const peek = (): Token | undefined => tokens[pos]
  const where = (): number => peek()?.at ?? textLength
  const describe = (t: Token): string => t.k === 'num' || t.k === 'col' || t.k === 'today' ? t.text : t.k === 'op' ? t.text : t.k === 'open' ? '(' : ')'
  const count = (n: FormulaNode): FormulaNode => {
    if (++nodes > MAX_NODES) throw new FormulaError('That calculation is too long.', where())
    return n
  }

  function primary(depth: number, after: Token | undefined): FormulaNode {
    if (depth > MAX_DEPTH) throw new FormulaError('That calculation has too many brackets inside each other.', where())
    const t = peek()
    if (!t) {
      throw new FormulaError(after ? `Something is missing after “${describe(after)}”.` : 'Type what to work out, for example Price × Quantity.', textLength)
    }
    if (t.k === 'num') { pos++; return count({ t: 'num', v: t.v }) }
    if (t.k === 'col') { pos++; return count({ t: 'col', id: t.id }) }
    if (t.k === 'today') { pos++; return count({ t: 'today' }) }
    if (t.k === 'open') {
      pos++
      if (peek()?.k === 'close') throw new FormulaError("There's nothing inside “( )”.", t.at)
      const inner = expr(depth + 1, t)
      if (peek()?.k !== 'close') throw new FormulaError("There's a “(” without a “)” to close it.", t.at)
      pos++
      return inner
    }
    if (t.k === 'close') throw new FormulaError(after ? `Something is missing after “${describe(after)}”.` : "There's a “)” without a “(” before it.", t.at)
    throw new FormulaError(after ? `Something is missing between “${describe(after)}” and “${t.text}”.` : `Something is missing before “${t.text}”.`, t.at)
  }

  function factor(depth: number, after: Token | undefined): FormulaNode {
    const t = peek()
    if (t?.k === 'op' && (t.op === '-' || t.op === '+')) {
      pos++
      const a = factor(depth + 1, t)
      return t.op === '-' ? count({ t: 'neg', a }) : a
    }
    return primary(depth, after)
  }

  function term(depth: number, after: Token | undefined): FormulaNode {
    let a = factor(depth, after)
    for (let t = peek(); t?.k === 'op' && (t.op === '*' || t.op === '/'); t = peek()) {
      pos++
      a = count({ t: 'bin', op: t.op, a, b: factor(depth, t) })
    }
    return a
  }

  function expr(depth: number, after: Token | undefined): FormulaNode {
    let a = term(depth, after)
    for (let t = peek(); t?.k === 'op' && (t.op === '+' || t.op === '-'); t = peek()) {
      pos++
      a = count({ t: 'bin', op: t.op, a, b: term(depth, t) })
    }
    return a
  }

  const ast = expr(0, undefined)
  const rest = peek()
  if (rest) {
    if (rest.k === 'close') throw new FormulaError("There's a “)” without a “(” before it.", rest.at)
    const prev = tokens[pos - 1]
    throw new FormulaError(`Put + − × or ÷ between “${prev ? describe(prev) : ''}” and “${describe(rest)}”.`, rest.at)
  }
  return ast
}

type Kind = 'number' | 'date'

/** Each value is a number, except a date column; a date only ever takes another date away */
function check(n: FormulaNode, cols: Map<number, FormulaColumn>, selfId: number | undefined): Kind {
  switch (n.t) {
    case 'num': return 'number'
    case 'today': return 'date'
    case 'col': {
      const c = cols.get(n.id)
      if (!c) throw new FormulaError('This calculation uses a column that was deleted.', 0)
      if (n.id === selfId) throw new FormulaError("A calculated column can't use itself.", 0)
      if (!c.kind) throw new FormulaError(`“${c.name}” is ${c.typeLabel ?? 'a column of another kind'}, so it can't be used in a calculation. Use number, money, date, summary or calculated columns.`, 0)
      return c.kind
    }
    case 'neg': {
      if (check(n.a, cols, selfId) === 'date') throw new FormulaError(dateMessage(n.a, cols), 0)
      return 'number'
    }
    case 'bin': {
      const a = check(n.a, cols, selfId), b = check(n.b, cols, selfId)
      if (a === 'date' && b === 'date' && n.op === '-') return 'number'
      if (a === 'date') throw new FormulaError(dateMessage(n.a, cols), 0)
      if (b === 'date') throw new FormulaError(dateMessage(n.b, cols), 0)
      return 'number'
    }
    default: { const never: never = n; return never }
  }
}

function dateMessage(n: FormulaNode, cols: Map<number, FormulaColumn>): string {
  const name = n.t === 'col' ? cols.get(n.id)?.name : n.t === 'today' ? 'Today' : undefined
  return `${name ? `“${name}” is a date. ` : ''}A date can only be taken away from another date, which gives the days between them.`
}

/** The columns a formula reads, each once */
export function formulaRefs(n: FormulaNode, out: Set<number> = new Set()): number[] {
  if (n.t === 'col') out.add(n.id)
  else if (n.t === 'neg') formulaRefs(n.a, out)
  else if (n.t === 'bin') { formulaRefs(n.a, out); formulaRefs(n.b, out) }
  return [...out]
}

const PREC: Record<FormulaOp, number> = { '+': 1, '-': 1, '*': 2, '/': 2 }
function prec(n: FormulaNode): number {
  return n.t === 'bin' ? PREC[n.op] : 3
}

/** A number as it would be typed: never "1e-7", which the tokenizer can't read back */
function numberText(v: number): string {
  const s = String(v)
  const e = /^(-?)(\d)(?:\.(\d+))?e([-+]\d+)$/.exec(s)
  if (!e) return s
  const decimals = (e[3]?.length ?? 0) - Number(e[4])
  return decimals > 0 ? v.toFixed(Math.min(100, decimals)) : s
}

function render(n: FormulaNode, ref: (id: number) => string, op: (o: FormulaOp) => string): string {
  switch (n.t) {
    case 'num': return numberText(n.v)
    case 'col': return ref(n.id)
    case 'today': return 'today'
    case 'neg': { const a = render(n.a, ref, op); return prec(n.a) < 3 ? `-(${a})` : `-${a}` }
    case 'bin': {
      const p = PREC[n.op]
      const a = render(n.a, ref, op)
      let b = render(n.b, ref, op)
      // Anything of the same level on the right keeps its brackets, so the text reads back as
      // the same calculation: a + (b − c) is not (a + b) − c when b − c is the days between two dates
      if (prec(n.b) <= p) b = `(${b})`
      return `${prec(n.a) < p ? `(${a})` : a} ${op(n.op)} ${b}`
    }
    default: { const never: never = n; return never }
  }
}

/** Parse and check a formula against the list's columns; `selfId` is the column it's for */
export function parseFormula(text: string, columns: readonly FormulaColumn[], selfId?: number): FormulaParse {
  try {
    if (text.length > FORMULA_MAX_LENGTH) throw new FormulaError('That calculation is too long.', FORMULA_MAX_LENGTH)
    const tokens = tokenize(text, columns)
    if (tokens.length === 0) throw new FormulaError('Type what to work out, for example Price × Quantity.', 0)
    const ast = parseTokens(tokens, text.length)
    check(ast, new Map(columns.map(c => [c.id, c])), selfId)
    return { ok: true, ast, refs: formulaRefs(ast), canonical: render(ast, id => `[#${id}]`, o => o) }
  } catch (err) {
    if (err instanceof FormulaError) return { ok: false, error: err.message, at: err.at }
    return { ok: false, error: "We couldn't read that calculation.", at: 0 }
  }
}

/** Parse a stored formula (canonical `[#id]` text) without checking kinds: for reading, never throws */
export function readStoredFormula(canonical: string): FormulaNode | null {
  try {
    const ids = [...canonical.matchAll(/\[#(\d{1,12})\]/g)].map(m => Number(m[1]))
    const cols: FormulaColumn[] = ids.map(id => ({ id, name: `#${id}`, kind: 'number' }))
    return parseTokens(tokenize(canonical, cols), canonical.length)
  } catch { return null }
}

/** How a column is written in a formula people read: its name, in [ ] when it couldn't be read back bare */
function nameAsTyped(name: string, columns: readonly FormulaColumn[], id: number): string {
  const bare = name.trim()
  if (!bare || /[[\]]/.test(bare)) return `[${bare}]`
  const back = parseFormula(bare, columns.map(c => ({ ...c, kind: 'number' as const })))
  return back.ok && back.ast.t === 'col' && back.ast.id === id ? bare : `[${bare}]`
}

/** A stored formula as people read it: names and × ÷ −. A column that's gone shows as [deleted column] */
export function formulaText(canonical: string, columns: readonly FormulaColumn[]): string {
  const ast = readStoredFormula(canonical)
  if (!ast) return canonical
  const byId = new Map(columns.map(c => [c.id, c]))
  return render(ast, id => {
    const c = byId.get(id)
    return c ? nameAsTyped(c.name, columns, id) : '[deleted column]'
  }, o => SHOWN_OP[o])
}

/** A stored formula with names in [ ] for a template file, or null if it names a column that's gone */
export function formulaWithNames(canonical: string, nameOf: (id: number) => string | undefined): string | null {
  const ast = readStoredFormula(canonical)
  if (!ast) return null
  let missing = false
  const text = render(ast, id => {
    const n = nameOf(id)
    if (n === undefined) { missing = true; return '' }
    return `[${n}]`
  }, o => o)
  return missing ? null : text
}

/** Work a formula out in memory (tests check the SQL against this) */
export function evaluateFormula(n: FormulaNode, valueOf: (id: number) => number | null, today: number | null = null): number | null {
  switch (n.t) {
    case 'num': return n.v
    case 'col': return valueOf(n.id)
    // As a day number, like a date column's value here
    case 'today': return today
    case 'neg': { const a = evaluateFormula(n.a, valueOf, today); return a === null ? null : -a }
    case 'bin': {
      const a = evaluateFormula(n.a, valueOf, today), b = evaluateFormula(n.b, valueOf, today)
      if (a === null || b === null) return null
      switch (n.op) {
        case '+': return a + b
        case '-': return a - b
        case '*': return a * b
        case '/': return b === 0 ? null : a / b
        default: { const never: never = n.op; return never }
      }
    }
    default: { const never: never = n; return never }
  }
}
