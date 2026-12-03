/**
 * Checks a template file's own guide (its helpTips) against what the file
 * sets up: npx tsx scripts/starters/check_guide.ts <file.pulse> [--json]
 *
 * Lists every form, report, board stage, deadline rule, letter and checklist
 * no tip explains, every tip naming something the file doesn't have, every
 * full topic with fewer than three ways of asking, and the standard topics
 * ("Start here", a daily routine, month-end or season-end where the setup has
 * such work, "What this does not do"). Exits 1 when there is something to fix.
 * The rules are in src/shared/help/guideCheck.ts.
 */
import { readFileSync } from 'fs'
import { checkGuide, guideProblems, guideReportLines } from '../../src/shared/help/guideCheck'

const args = process.argv.slice(2)
const file = args.find(a => !a.startsWith('--'))
if (!file) {
  console.error('Usage: npx tsx scripts/starters/check_guide.ts <file.pulse> [--json]')
  process.exit(2)
}
let data: unknown
try {
  data = JSON.parse(readFileSync(file, 'utf8'))
} catch (e) {
  console.error(`Couldn't read ${file}: ${e instanceof Error ? e.message : String(e)}`)
  process.exit(2)
}
const report = checkGuide(data)
console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : guideReportLines(report).join('\n'))
process.exit(guideProblems(report) === 0 ? 0 : 1)
