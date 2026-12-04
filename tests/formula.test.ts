/**
 * The formula language's stored and shown text (src/shared/formula.ts): what
 * is saved must read back as the very calculation that was typed, brackets
 * and all, or a date difference inside brackets turns into number + date.
 */
import { describe, it, expect } from 'vitest'
import { parseFormula, readStoredFormula, formulaText, formulaWithNames, type FormulaColumn, type FormulaNode, type FormulaOp } from '../src/shared/formula'

const columns: FormulaColumn[] = [
  { id: 1, name: 'Charged', kind: 'number' },
  { id: 2, name: 'Paid', kind: 'number' },
  { id: 3, name: 'Billed on', kind: 'date' },
  { id: 4, name: 'Sent on', kind: 'date' },
  { id: 5, name: 'Rate', kind: 'number' },
]

const canonical = (text: string): string => {
  const p = parseFormula(text, columns)
  if (!p.ok) throw new Error(p.error)
  return p.canonical
}

describe('a formula with brackets', () => {
  it('keeps the brackets around a date difference added to a number', () => {
    const stored = canonical('[Charged] + ([Billed on] - [Sent on])')
    expect(stored).toBe('[#1] + ([#3] - [#4])')
    // Read back and checked again, it is still a number plus a number of days
    expect(parseFormula(formulaText(stored, columns), columns)).toMatchObject({ ok: true, canonical: stored })
    expect(formulaText(stored, columns)).toBe('Charged + (Billed on − Sent on)')
    expect(formulaWithNames(stored, id => columns.find(c => c.id === id)?.name)).toBe('[Charged] + ([Billed on] - [Sent on])')
  })

  it('keeps what was typed for brackets on the right of the same level', () => {
    expect(canonical('Charged + (Paid + Rate)')).toBe('[#1] + ([#2] + [#5])')
    expect(canonical('Charged * (Paid * Rate)')).toBe('[#1] * ([#2] * [#5])')
    expect(canonical('Charged - (Paid - Rate)')).toBe('[#1] - ([#2] - [#5])')
    // Brackets that change nothing on the left, and around a single term, still go
    expect(canonical('(Charged + Paid) + Rate')).toBe('[#1] + [#2] + [#5]')
    expect(canonical('((Charged)) * (2)')).toBe('[#1] * 2')
  })

  it('writes a very small number so it reads back', () => {
    const stored = canonical('Charged * 0.0000001')
    expect(stored).toBe('[#1] * 0.0000001')
    expect(readStoredFormula(stored)).toEqual({ t: 'bin', op: '*', a: { t: 'col', id: 1 }, b: { t: 'num', v: 0.0000001 } })
  })

  it('reads back as the same calculation, for any mix of + − × ÷, brackets, dates and numbers', () => {
    // A small seeded generator, so a failure can be repeated
    let seed = 20261203
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const nums = [0, 1, 2.5, 12, 0.05, 1000, 0.0000015, 123456.75]
    const ops: FormulaOp[] = ['+', '-', '*', '/']
    const leaf = (): FormulaNode => {
      const k = rand(4)
      return k === 0 ? { t: 'num', v: nums[rand(nums.length)]! } : k === 1 ? { t: 'today' } : { t: 'col', id: 1 + rand(columns.length) }
    }
    const tree = (depth: number): FormulaNode => {
      if (depth <= 0 || rand(4) === 0) return leaf()
      if (rand(6) === 0) return { t: 'neg', a: tree(depth - 1) }
      return { t: 'bin', op: ops[rand(ops.length)]!, a: tree(depth - 1), b: tree(depth - 1) }
    }
    const asText = (n: FormulaNode): string => {
      // Fully bracketed, as someone careful might type it
      switch (n.t) {
        case 'num': return String(n.v).includes('e') ? n.v.toFixed(10) : String(n.v)
        case 'col': return `[#${n.id}]`
        case 'today': return 'today'
        case 'neg': return `-(${asText(n.a)})`
        case 'bin': return `(${asText(n.a)} ${n.op} ${asText(n.b)})`
      }
    }
    // Brackets around one term don't count: compare trees with them read away
    for (let i = 0; i < 2000; i++) {
      const t = tree(1 + rand(4))
      const typed = readStoredFormula(asText(t))
      expect(typed, asText(t)).not.toBeNull()
      const stored = readStoredFormula(asText(t))!
      // Through the stored form and the shown form, the tree stays the same
      const p = parseFormula(asText(t), columns.map(c => ({ ...c, kind: 'number' as const })))
      if (!p.ok) throw new Error(`${asText(t)}: ${p.error}`)
      expect(readStoredFormula(p.canonical), asText(t)).toEqual(stored)
      const shown = formulaText(p.canonical, columns)
      const again = parseFormula(shown, columns.map(c => ({ ...c, kind: 'number' as const })))
      if (!again.ok) throw new Error(`${shown}: ${again.error}`)
      expect(again.canonical, shown).toBe(p.canonical)
    }
  })

  it('checks the kinds the same way after saving: a date difference stays a number', () => {
    for (const text of ['Charged + (Billed on - Sent on)', 'Charged - (Billed on - Sent on) * Rate', '(Billed on - Sent on) / (today - Sent on)', 'Rate * (Charged + (today - Billed on))']) {
      const stored = canonical(text)
      expect(parseFormula(formulaText(stored, columns), columns), text).toMatchObject({ ok: true, canonical: stored })
    }
  })
})
