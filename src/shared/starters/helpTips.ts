/**
 * A help tip as a template file carries it (`helpTips`), as it is stored
 * (template_tips; the parts beyond title and body in its `guide` column,
 * migration 055) and as the help note editor writes it.
 *
 * A plain tip is `{ title, body }`, exactly as before. A full one also has
 * the questions people would type (`asks`, at least three), an `intro`,
 * numbered `steps` (each with what to do, what it is for and what happens
 * next, and optionally a thing to point at by name), `when` you would do it,
 * deeper `sections`, and `covers`: the names of the forms, reports, stages,
 * rules, letters and checklists it explains, so the guide checker
 * (shared/help/guideCheck.ts) can tell what is left unexplained.
 */
import { z } from 'zod'
import { textLength } from '../textLength'
import { TIP_WHENS } from '../help/types'

const text = (max: number) => z.string().trim().check(textLength({ min: 1, max }))
const paragraphs = z.array(text(1000)).max(10)

/** What "Show me" points at, by name (ids differ between computers) */
export const tipTargetSchema = z.union([
  z.object({
    list: text(100),
    column: text(100).optional(),
    form: text(100).optional(),
    stage: text(100).optional(),
    firstRecord: z.boolean().optional(),
  }).strict().refine(t => [t.column, t.form, t.stage, t.firstRecord || undefined].filter(x => x !== undefined).length <= 1,
    'A step points at one thing: a column, a form, a stage or the first record.'),
  z.object({ report: text(100) }).strict(),
])

export const tipStepSchema = z.object({
  do: text(300),
  why: text(300),
  next: text(300),
  target: tipTargetSchema.optional(),
}).strict()

export const tipSectionsSchema = z.object({
  why: paragraphs.optional(),
  fits: paragraphs.optional(),
  options: z.array(z.object({
    label: text(100), does: text(500), when: text(500), elsewhere: text(500).optional(), not: text(500).optional(),
  }).strict()).max(20).optional(),
  examples: z.array(z.object({
    goal: text(300), steps: z.array(text(300)).max(10).optional(), example: z.array(text(300)).min(1).max(10),
  }).strict()).max(6).optional(),
  mistakes: paragraphs.optional(),
  not: paragraphs.optional(),
  related: z.array(text(200)).max(10).optional(),
}).strict()

/** Everything a tip can carry beyond its title and body (what the `guide` column holds) */
export const tipPartsSchema = z.object({
  /** The list it is about, by name. A guide that starts with a report opens Reports first. */
  list: text(100).optional(),
  asks: z.array(text(200)).max(12).optional(),
  intro: text(1000).optional(),
  steps: z.array(tipStepSchema).max(15).optional(),
  when: z.enum(TIP_WHENS).optional(),
  sections: tipSectionsSchema.optional(),
  covers: z.array(text(100)).max(40).optional(),
}).strict()

export const helpTipSchema = z.object({
  title: text(100),
  body: text(2000),
}).extend(tipPartsSchema.shape).strict()

export type TipParts = z.infer<typeof tipPartsSchema>
export type PortableTip = z.infer<typeof helpTipSchema>
export type TipTarget = z.infer<typeof tipTargetSchema>

export const TIP_PART_KEYS = Object.keys(tipPartsSchema.shape) as Array<keyof TipParts>

/** The parts beyond title and body, or null when there are none (a plain tip) */
export function tipParts(t: TipParts): TipParts | null {
  const out: Record<string, unknown> = {}
  for (const k of TIP_PART_KEYS) {
    const v = t[k]
    if (v === undefined || (Array.isArray(v) && v.length === 0)) continue
    if (k === 'sections' && v && typeof v === 'object' && Object.values(v).every(x => x === undefined || (Array.isArray(x) && x.length === 0))) continue
    out[k] = v
  }
  return Object.keys(out).length ? out as TipParts : null
}

/** Stored parts (JSON) read back, part by part: one that can't be read is left out, never thrown */
export function readTipParts(raw: string | null | undefined): TipParts {
  if (!raw) return {}
  let v: unknown
  try { v = JSON.parse(raw) } catch { return {} }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, unknown> = {}
  for (const k of TIP_PART_KEYS) {
    const value = (v as Record<string, unknown>)[k]
    if (value === undefined) continue
    const r = tipPartsSchema.shape[k].safeParse(value)
    if (r.success && r.data !== undefined) out[k] = r.data
  }
  return out as TipParts
}
