import type { LetterTable } from './letterTable'

/** Print and Save as PDF must agree on which tables are still intact after
 * editing. A table always fills entire lines. In particular, typing one
 * more digit after its last amount must not print the old amount in a table
 * and the new digit by itself on the next line. */
export function letterParts(text: string, tables: LetterTable[] = []): Array<{ text: string } | { table: LetterTable }> {
  const parts: Array<{ text: string } | { table: LetterTable }> = []
  const draft = text.replace(/\r\n?/g, '\n')
  // Padding gives the first and last lines the same boundaries as the rest.
  // The leading newline of each match is at the block's start in the draft.
  const padded = `\n${draft}\n`
  let at = 0
  for (const table of tables) {
    if (!table.text || table.empty) continue
    const block = table.text.replace(/\r\n?/g, '\n')
    const i = padded.indexOf(`\n${block}\n`, at)
    if (i < 0) continue
    // The breaks that put a table on its own line aren't blank lines.
    const before = draft.slice(at, i).replace(/\n$/, '')
    if (before) parts.push({ text: before })
    parts.push({ table })
    at = i + block.length
    if (draft[at] === '\n') at++
  }
  if (at < draft.length || !parts.length) parts.push({ text: draft.slice(at) })
  return parts
}
