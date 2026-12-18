/**
 * Reading a number out of a cell the way people type it: "$1,234.50",
 * "12 000", "-3.5". Used wherever a stored value is counted or compared
 * (deadline meters and limits, reports, number history), so they all agree.
 */

const NUMBER_RE = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/

/** The number in a cell, or null when it's empty or isn't a number ("TBD", a lone "$") */
export function parseNumberCell(value: string | null | undefined): number | null {
  if (value == null) return null
  const cleaned = value.replace(/[$,\s]/g, '')
  if (!NUMBER_RE.test(cleaned)) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/**
 * Validate new typed numbers before stripping the separators we tolerate
 * when reading historical imports. "12,50" must never silently become 1250.
 * A group can use a comma or a space. Only the whole part can have groups.
 */
export function numberInputOk(value: string): boolean {
  let text = value.trim()
  if (text.startsWith('$')) text = text.slice(1).trimStart()
  if (text[0] === '-' || text[0] === '+') {
    text = text.slice(1)
    if (text.startsWith('$') && !value.trimStart().startsWith('$')) text = text.slice(1).trimStart()
  }
  const [whole = '', fraction = '', ...extra] = text.split(/[eE]/, 3)
  if (extra.length || (text !== whole && !/^[+-]?\d+$/.test(fraction))) return false
  const [integer = '', decimals = '', ...rest] = whole.split('.', 3)
  if (rest.length || (!integer && !decimals) || (decimals && !/^\d+$/.test(decimals))) return false
  if (integer && !/^\d+$/.test(integer) && !/^\d{1,3}(,\d{3})+$/.test(integer) &&
      !/^\d{1,3}([ \u00a0\u202f]\d{3})+$/.test(integer)) return false
  return parseNumberCell(value) !== null
}
