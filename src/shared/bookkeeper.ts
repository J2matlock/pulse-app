/**
 * "Export for your bookkeeper…": files a bookkeeper imports into their own
 * software and checks. Pulse records who owes what and what came in; it
 * doesn't do the books. Each destination is a format confirmed from the
 * vendor's own help pages (docs/bookkeeper-export-formats.md, read
 * 2026-11-27); the others are written up there and left out.
 *
 * A list's columns are matched to what the format needs (a date, an amount
 * or money in and out, who it was from or to, what it was for, a reference,
 * a category). The match is kept per list as a named preset, by column id
 * here and by column name in template files.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { DATE_PRESETS } from './reports'

export const BOOKKEEPER_DESTINATIONS = ['qbo_bank_3', 'qbo_bank_4', 'qbo_invoices', 'plain'] as const
export type BookkeeperDestination = typeof BOOKKEEPER_DESTINATIONS[number]

/** What a column can be matched to */
export const BOOKKEEPER_ROLES = ['date', 'amount', 'moneyIn', 'moneyOut', 'payee', 'description', 'reference', 'category', 'due'] as const
export type BookkeeperRole = typeof BOOKKEEPER_ROLES[number]

/** How a format writes money: one signed amount, money in and out in two columns, or a charge that can't be negative */
export type MoneyStyle = 'signed' | 'in_out' | 'charge'

export interface DestinationInfo {
  label: string
  /** One sentence under the choice */
  about: string
  headers: readonly string[]
  /** Besides the money: the roles it uses, those it can't do without first */
  roles: readonly Exclude<BookkeeperRole, 'amount' | 'moneyIn' | 'moneyOut'>[]
  required: readonly Exclude<BookkeeperRole, 'amount' | 'moneyIn' | 'moneyOut'>[]
  money: MoneyStyle
  /** The workspace's date format (the vendor asks which while importing), or always YYYY-MM-DD */
  dates: 'workspace' | 'iso'
  /** A byte-order mark first (so Excel reads accents), or none (so the first header is exactly the vendor's) */
  bom: boolean
  maxRows: number | null
  maxBytes: number | null
  /** Most invoices one file may hold */
  maxDocuments: number | null
  /** Who checked it and where (shown in the dialog) */
  vendor: string
  /** Bank transactions: the bookkeeping software may already pull these in from the bank (the dialog says so) */
  bankFeed: boolean
}

/** Said before a bank-transactions file is written: importing it as well as the bank's own feed counts the payments twice */
export const BANK_FEED_WARNING = 'If your bookkeeping software already pulls these payments in from your bank automatically, importing this file as well will count them twice. Ask your bookkeeper which of the two to use.'

export const DESTINATIONS: Record<BookkeeperDestination, DestinationInfo> = {
  qbo_bank_3: {
    label: 'QuickBooks Online: bank transactions (3 columns)',
    about: 'Date, Description and Amount, with money out as a minus amount. Upload it in QuickBooks under Bank transactions, "Upload from file".',
    headers: ['Date', 'Description', 'Amount'], roles: ['date', 'description', 'payee'], required: ['date'],
    money: 'signed', dates: 'workspace', bom: false, maxRows: 1000, maxBytes: 350 * 1024, maxDocuments: null, vendor: 'QuickBooks', bankFeed: true,
  },
  qbo_bank_4: {
    label: 'QuickBooks Online: bank transactions (4 columns)',
    about: 'Date, Description, Credit (money in) and Debit (money out), each amount in one of the two. Upload it in QuickBooks under Bank transactions, "Upload from file".',
    headers: ['Date', 'Description', 'Credit', 'Debit'], roles: ['date', 'description', 'payee'], required: ['date'],
    money: 'in_out', dates: 'workspace', bom: false, maxRows: 1000, maxBytes: 350 * 1024, maxDocuments: null, vendor: 'QuickBooks', bankFeed: true,
  },
  qbo_invoices: {
    label: 'QuickBooks Online: invoices',
    about: 'One line per charge: invoice number, customer, invoice date, due date and amount. Import it in QuickBooks under Settings, "Import data", Invoices. It can\'t hold refunds or discounts, and QuickBooks doesn\'t take it when sales tax is set up there.',
    headers: ['Invoice number', 'Customer', 'Invoice date', 'Due date', 'Item amount', 'Item description'],
    roles: ['date', 'reference', 'payee', 'due', 'description'], required: ['date', 'reference', 'payee'],
    money: 'charge', dates: 'workspace', bom: false, maxRows: 1000, maxBytes: null, maxDocuments: 100, vendor: 'QuickBooks', bankFeed: false,
  },
  plain: {
    label: 'Any accountant: plain CSV',
    about: 'Date, Description, Category, Amount, Payee and Reference, one row each, dates as 2026-03-31 and money out as a minus amount. Opens in any spreadsheet.',
    headers: ['Date', 'Description', 'Category', 'Amount', 'Payee', 'Reference'], roles: ['date', 'description', 'category', 'payee', 'reference'], required: ['date'],
    money: 'signed', dates: 'iso', bom: true, maxRows: null, maxBytes: null, maxDocuments: null, vendor: '', bankFeed: false,
  },
}

/** What each role is called in the dialog, and the sentence under it */
export const ROLE_WORDS: Record<BookkeeperRole, { label: string; help: string }> = {
  date: { label: 'Date', help: 'The day the money was paid, received or charged.' },
  amount: { label: 'Amount', help: 'One column with the money.' },
  moneyIn: { label: 'Money in', help: 'What was received.' },
  moneyOut: { label: 'Money out', help: 'What was paid out or refunded.' },
  payee: { label: 'Who it was from or to', help: 'A name, or a link to the person or business.' },
  description: { label: 'What it was for', help: 'Left blank, the record\'s name is used.' },
  reference: { label: 'Reference or receipt number', help: 'An invoice, receipt or check number.' },
  category: { label: 'Category or account', help: 'What the bookkeeper files it under.' },
  due: { label: 'Due date', help: 'Left blank, the invoice date is used.' },
}

/** Column choices by id (in the database) or by name (in a template file) */
export interface BookkeeperMatch<T = number> {
  date?: T | null
  amount?: T | null
  moneyIn?: T | null
  moneyOut?: T | null
  /** The one amount column holds money out (payments made), so it's written as a minus */
  amountIsOut?: boolean
  payee?: T | null
  description?: T | null
  reference?: T | null
  category?: T | null
  due?: T | null
}

/** Which records go in by their date: a report's preset, two dates, or everything */
export type BookkeeperRange = { preset: typeof DATE_PRESETS[number]; days?: number } | { from: string; to: string } | { all: true }

export interface BookkeeperSpec {
  destination: BookkeeperDestination
  match: BookkeeperMatch
  range: BookkeeperRange
  /** Sample records are left out unless this is ticked */
  includeSample?: boolean
}

/** A saved match, so next month is two clicks */
export interface BookkeeperPreset {
  name: string
  destination: BookkeeperDestination
  match: BookkeeperMatch
  range?: BookkeeperRange | null
  includeSample?: boolean
}

export const PRESET_NAME_MAX = 80
export const MAX_PRESETS = 20
/** The ranges the dialog offers (the workspace's year for "this year", "last year" and "year to date") */
export const BOOKKEEPER_RANGES = ['this_month', 'last_month', 'this_quarter', 'this_year', 'last_year', 'year_to_date'] as const

const id = z.number().int().positive().nullable().optional()
export const bookkeeperMatchSchema = z.object({
  date: id, amount: id, moneyIn: id, moneyOut: id, amountIsOut: z.boolean().optional(),
  payee: id, description: id, reference: id, category: id, due: id,
}).strict()

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const bookkeeperRangeSchema = z.union([
  z.object({ preset: z.enum(DATE_PRESETS), days: z.number().int().min(1).max(3650).optional() }).strict(),
  z.object({ from: ymd, to: ymd }).strict(),
  z.object({ all: z.literal(true) }).strict(),
])

export const bookkeeperSpecSchema = z.object({
  destination: z.enum(BOOKKEEPER_DESTINATIONS),
  match: bookkeeperMatchSchema,
  range: bookkeeperRangeSchema,
  includeSample: z.boolean().optional(),
}).strict()

export const bookkeeperPresetSchema = z.object({
  name: z.string().trim().check(textLength({ min: 1, max: PRESET_NAME_MAX })),
  destination: z.enum(BOOKKEEPER_DESTINATIONS),
  match: bookkeeperMatchSchema,
  range: bookkeeperRangeSchema.nullable().optional(),
  includeSample: z.boolean().optional(),
}).strict()

/** A preset as a template file carries it, on its list (`lists[].bookkeeperExports`): columns by name */
const nameOrNull = z.string().check(textLength({ min: 1, max: 100 })).nullable().optional()
export const portableBookkeeperSchema = z.object({
  name: z.string().trim().check(textLength({ min: 1, max: PRESET_NAME_MAX })),
  destination: z.enum(BOOKKEEPER_DESTINATIONS),
  columns: z.object({
    date: nameOrNull, amount: nameOrNull, moneyIn: nameOrNull, moneyOut: nameOrNull, amountIsOut: z.boolean().optional(),
    payee: nameOrNull, description: nameOrNull, reference: nameOrNull, category: nameOrNull, due: nameOrNull,
  }).strict(),
  range: bookkeeperRangeSchema.nullable().optional(),
}).strict()
export type PortableBookkeeper = z.infer<typeof portableBookkeeperSchema>

/** What a column can be matched to, by how it behaves (src/shared/letterTable.ts's kinds) */
export function roleTakes(role: BookkeeperRole, kind: 'text' | 'number' | 'money' | 'date' | 'choice' | 'yesno' | null): boolean {
  switch (role) {
    case 'date': case 'due': return kind === 'date'
    case 'amount': case 'moneyIn': case 'moneyOut': return kind === 'number' || kind === 'money'
    case 'payee': case 'description': case 'category': return kind === 'text' || kind === 'choice'
    case 'reference': return kind === 'text' || kind === 'choice' || kind === 'number'
  }
}

// ── The preview and the result ─────────────────────────────────────────────

export interface BookkeeperColumnInfo { id: number; name: string; kind: 'text' | 'number' | 'money' | 'date' | 'choice' | 'yesno' | null }

/** bookkeeper:options — what the dialog needs for a list */
export interface BookkeeperOptions {
  listName: string
  columns: BookkeeperColumnInfo[]
  /** Pulse's guesses from column types and names, per destination */
  guesses: Record<BookkeeperDestination, BookkeeperMatch>
  presets: BookkeeperPreset[]
  /** How dates are written for the workspace's date format: "03/31/2026" */
  dateExample: string
  hasSample: boolean
}

/** bookkeeper:preview — exactly what the file would hold, and anything that stops it */
export interface BookkeeperPreview {
  headers: string[]
  /** The first rows, as they'll be written */
  rows: string[][]
  count: number
  /** Records left out, and why */
  skipped: { noDate: number; noAmount: number; negative: number; incomplete: number }
  /** Why the file can't be made, in plain words; empty when it can */
  refusals: string[]
}

/** The column names a file's preset uses, so a file can be checked against its list */
export function portableBookkeeperColumns(p: PortableBookkeeper): string[] {
  return BOOKKEEPER_ROLES.flatMap(r => { const v = p.columns[r]; return typeof v === 'string' ? [v] : [] })
}

/** What an update compares: a list's presets by name, columns by name, in one order */
export function bookkeeperShape(presets: PortableBookkeeper[]): unknown[] {
  const low = (s: string) => s.trim().toLowerCase()
  return [...presets].sort((a, b) => low(a.name).localeCompare(low(b.name))).map(p => ({
    name: low(p.name), destination: p.destination, range: p.range ?? null, amountIsOut: !!p.columns.amountIsOut,
    columns: Object.fromEntries(BOOKKEEPER_ROLES.flatMap(r => { const v = p.columns[r]; return typeof v === 'string' ? [[r, low(v)]] : [] })),
  }))
}
