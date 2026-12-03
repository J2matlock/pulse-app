/**
 * Template files: a letter's tables of linked records ({{table: … }},
 * src/shared/letterTable.ts) name a link and columns of the file's own
 * lists. Each must read against one of them: opening the file
 * (parseStarter) refuses one that doesn't, saying which letter and why, with
 * the same reading Pulse uses to fill the letter in; check_starter.py says
 * the same for the template checks.
 */
import { parseTableBlock, tableKindOf, isTableKey, type TableScope, type TableFarLink } from '../letterTable'
import { holdsOne, type Cardinality } from '../links'

interface FileList { key: string; name: string; columns: Array<{ name: string; column_type: string; config?: string }>; links?: Array<{ to: string; label_forward: string; label_backward: string; cardinality?: Cardinality }> }

/** A table placeholder (up to TABLE_MAX_LENGTH, 1500, as placeholders.ts reads it) */
const TABLE_RE = /\{\{\s*(table\s*:[^{}\n]{1,1500}?)\s*\}\}/gi

/** What a table on a letter for list `l` could name, from the file */
export function starterTableScope(lists: FileList[], l: FileList): TableScope {
  const info = (x: FileList) => x.columns.filter(c => c.column_type !== 'link').map(c => ({ name: c.name, kind: tableKindOf({ column_type: c.column_type, config: c.config ?? null }) }))
  // A linked list's own links that give each of its records at most one, and the lists beyond them ("System.Address")
  const far = (x: FileList): TableFarLink[] => {
    const out: TableFarLink[] = []
    for (const link of x.links ?? []) {
      const to = lists.find(y => y.key === link.to)
      if (to && holdsOne(link.cardinality ?? 'many_to_one', 'forward')) out.push({ link: link.label_forward, listName: to.name, columns: info(to) })
    }
    for (const from of lists) {
      for (const link of from.links ?? []) if (link.to === x.key && holdsOne(link.cardinality ?? 'many_to_one', 'backward')) out.push({ link: link.label_backward, listName: from.name, columns: info(from) })
    }
    return out
  }
  const links: TableScope['links'] = []
  for (const link of l.links ?? []) {
    const to = lists.find(x => x.key === link.to)
    if (to) links.push({ label: link.label_forward, listName: to.name, columns: info(to), far: far(to) })
  }
  for (const from of lists) {
    for (const link of from.links ?? []) if (link.to === l.key) links.push({ label: link.label_backward, listName: from.name, columns: info(from), far: far(from) })
  }
  return { links, own: info(l) }
}

/** The first table in these letters that reads against none of the lists, as a sentence; null when all read */
export function starterTableProblem(lists: FileList[], letters: Array<{ name: string; content: string }>): string | null {
  for (const letter of letters) {
    for (const m of letter.content.matchAll(TABLE_RE)) {
      const key = m[1]!.trim()
      if (!isTableKey(key)) continue
      let first: string | null = null
      let fits = false
      for (const l of lists) {
        const r = parseTableBlock(key, starterTableScope(lists, l), `“${l.name}”`)
        if (r.ok) { fits = true; break }
        // The message from a list that has the link says more than "no such link"
        if (first === null || !/no link called/.test(r.message)) first = r.message
      }
      if (!fits) return `the letter “${letter.name}” has a table that fits none of its lists. ${first ?? 'It names a link the file doesn\'t have.'}`
    }
  }
  return null
}

/** For a file with variants: a letter goes with every variant, so fitting one variant's lists is enough */
export function starterFileTableProblem(sets: FileList[][], letters: Array<{ name: string; content: string }>): string | null {
  const problems = sets.map(set => starterTableProblem(set, letters))
  return problems.every(Boolean) ? problems[0]! : null
}
