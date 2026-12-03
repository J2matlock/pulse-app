/**
 * Made-up template files for tests (tests/fixtures/templates). Pulse ships no
 * templates of its own, so tests of the template format and of features that
 * need a ready-made setup use these:
 *   • library.pulse — Books, Members and a Desk log: required Title, Name
 *     and Phone (Clover Marsh has no phone), links (one placed by a
 *     `link` column entry), a stage, a form whose answers also update the
 *     linked book (later / subtract / copy), desk entries linked to a book
 *     and a member (one member has two books), every deadline rule kind,
 *     requirements, checklists, letters with {{linked:…}}, reports (two
 *     pinned), note types, a measure, a note format, help tips, dashboard
 *     cards and sample data with links, notes, history, steps done and
 *     appointments.
 *   • study-group.pulse — two layouts (variants) and a variant question.
 *   • tool-shed-v1.pulse — a single-list layout file (format 1.0).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const DIR = join(__dirname, 'fixtures', 'templates')

export const TEMPLATE_FIXTURES = {
  library: join(DIR, 'library.pulse'),
  studyGroup: join(DIR, 'study-group.pulse'),
  toolShedV1: join(DIR, 'tool-shed-v1.pulse'),
} as const

export type TemplateFixture = keyof typeof TEMPLATE_FIXTURES

/** The file as a source applyStarter / previewStarter can load */
export const templateSource = (name: TemplateFixture): { filePath: string } => ({ filePath: TEMPLATE_FIXTURES[name] })

/** The file's JSON (a fresh copy each time), to change before writing it out again */
export const readTemplate = (name: TemplateFixture) => JSON.parse(readFileSync(TEMPLATE_FIXTURES[name], 'utf8'))
