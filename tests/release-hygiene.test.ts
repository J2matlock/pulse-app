/**
 * Release hygiene (PLAN.md 11b): every file in the public repo (its index) is
 * world-readable, so none may carry a personal email, a developer's
 * home-folder path, a co-author trailer or the name of an AI tool or vendor;
 * plans/ holds only the public design documents; and what the documents say
 * about the network and code signing matches the code.
 *
 * Patterns are built from string pieces so this file doesn't contain what it bans.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { join, relative } from 'path'
import { WINDOWS_BUILD_SIGNED } from '../src/shared/buildSigning'
import { BUILT_IN_GOOGLE_CLIENT_ID, DIRECT_DRIVE_BACKUP } from '../src/shared/directDriveBackup'
import { updateText } from '../src/renderer/utils/platformText'
import { SECURITY_SUMMARY_TEXT } from '../src/renderer/components/shared/SecuritySummaryDialog'
import { DIY_SECTIONS } from '../src/shared/help/topics/diySections'

const ROOT = join(__dirname, '..')
const piece = (...parts: string[]) => parts.join('')

/** Made-up user folders that tests and docs use as examples */
const PLACEHOLDER_USERS = new Set(['u', 'x', 'me', 'you', 'user', 'username', 'name', 'test', 'testuser', 'otheruser', 'sam', 'jane', 'bob'])

const FORBIDDEN: Array<{ label: string; pattern: RegExp }> = [
  { label: 'personal email address', pattern: new RegExp(piece('@(gm', 'ail|out', 'look|hot', 'mail|ya', 'hoo|icl', 'oud|proton', '(mail)?)\\.'), 'i') },
  { label: 'co-author trailer', pattern: new RegExp(piece('co-auth', 'ored-by'), 'i') },
  { label: 'AI tool or vendor name', pattern: new RegExp(piece('\\b(cla', 'ude|anthro', 'pic|open', 'ai|chat', 'gpt|gem', 'ini|copi', 'lot|anti', 'gravity|co', 'dex|gpt-\\d)\\b'), 'i') },
  { label: 'AI model name', pattern: new RegExp(piece('\\b(Op', 'us|Son', 'net|Hai', 'ku)\\b')) },
  { label: 'AI assistant reference', pattern: new RegExp(piece('\\bAI (sessions?|agents?|assist', 'ants?)\\b|coding assist', 'ant'), 'i') },
  { label: 'wrong recovery key format (24-word)', pattern: new RegExp(['\\b24', '[-\\s]word\\b'].join(''), 'i') },
]

/** A user's home folder on Linux, macOS or Windows; the name is checked against PLACEHOLDER_USERS */
const HOME_PATH = /(?:\/home\/|\/[Uu]sers\/|[A-Za-z]:\\{1,2}[Uu]sers\\{1,2})([A-Za-z0-9._-]+)/g

/** Third-party notices quote their authors' own addresses */
const THIRD_PARTY = new Set([
  'THIRD_PARTY_LICENSES.txt', 'licenses.txt', 'scripts/native-notices.txt', 'sbom.json',
  'scripts/notices/react-remove-scroll-bar-MIT.txt', 'scripts/notices/type-fest-2.19.0-MIT.txt',
])

const EXCLUDED_FILES = new Set([
  'tests/release-hygiene.test.ts',
  'package-lock.json',
])

const BINARY_EXTS = new Set(['.png', '.ico', '.icns', '.jpg', '.jpeg', '.gif', '.webp', '.ttf', '.otf', '.woff', '.woff2', '.pdf', '.xlsx', '.xls', '.zip', '.gz', '.db', '.bmp', '.jar', '.exe'])

/** The design documents that stay public; everything else in plans/ is local */
const PUBLIC_PLANS = new Set([
  'plans/BUILD_PLAN.md',
  'plans/Pulse_Complete_Spec.md',
  'plans/UPGRADE_PLAN.md',
  'plans/PERF_NOTES.md',
  'plans/SECURITY_ARCHITECTURE_BRIEF.md',
  'plans/security-review/security-at-a-glance.md',
])

const TEXT_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.sh', '.py', '.css', '.html', '.iss'])

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === '.git' || entry === 'out' || entry === 'dist') continue
      walk(full, out)
    } else if (st.isFile()) {
      const dot = entry.lastIndexOf('.')
      const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : ''
      if (TEXT_EXTS.has(ext)) out.push(full)
    }
  }
  return out
}

/** Every file in the repo's index, as repo-relative paths */
function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean)
}

/** Tracked text files and their contents (binaries, lock files and files missing from the working tree skipped) */
function trackedText(): Array<{ rel: string; content: string }> {
  const out: Array<{ rel: string; content: string }> = []
  for (const rel of trackedFiles()) {
    if (EXCLUDED_FILES.has(rel)) continue
    const dot = rel.lastIndexOf('.')
    if (dot > rel.lastIndexOf('/') && BINARY_EXTS.has(rel.slice(dot).toLowerCase())) continue
    const full = join(ROOT, rel)
    if (!existsSync(full) || !statSync(full).isFile()) continue
    const buf = readFileSync(full)
    if (buf.subarray(0, 8000).includes(0)) continue
    out.push({ rel, content: buf.toString('utf8') })
  }
  return out
}

/** The sentence around index `at` (sentences end at ". " or a line break) */
function sentenceAround(text: string, at: number): string {
  const before = text.slice(0, at)
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n')) + 1
  const rest = text.slice(at)
  const ends = [rest.search(/\.\s/), rest.indexOf('\n')].filter(i => i >= 0)
  return text.slice(start, at + (ends.length ? Math.min(...ends) : rest.length))
}

describe('release hygiene: nothing personal or private in the public repo', () => {
  it('finds no personal email, home-folder path, co-author trailer or AI tool name in any tracked file', () => {
    const hits: string[] = []
    for (const { rel, content } of trackedText()) {
      for (const { label, pattern } of FORBIDDEN) {
        if (label === 'personal email address' && THIRD_PARTY.has(rel)) continue
        // People may well ask about a 24-word key; only what Pulse says about its own key counts
        if (label === 'wrong recovery key format (24-word)' && rel.startsWith('tests/')) continue
        const m = pattern.exec(content)
        if (m) hits.push(`${rel}: contains ${label} (${m[0]})`)
      }
      for (const m of content.matchAll(HOME_PATH)) {
        if (!PLACEHOLDER_USERS.has((m[1] ?? '').toLowerCase())) hits.push(`${rel}: contains a home-folder path (${m[0]})`)
      }
    }
    expect(hits).toEqual([])
  })

  it('keeps only the public design documents in plans/', () => {
    const extra = trackedFiles().filter(f => f.startsWith('plans/') && !PUBLIC_PLANS.has(f))
    expect(extra, 'plans/ is local except the public design documents; untrack these with git rm --cached').toEqual([])
  })

  it('uses GPL-3.0-only open-source wording with no stale PolyForm or FSL-1.1 text in any tracked file', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { license?: string }
    expect(pkg.license).toBe('GPL-3.0-only')
    const licenseText = readFileSync(join(ROOT, 'LICENSE'), 'utf8')
    expect(licenseText).toContain('GNU GENERAL PUBLIC LICENSE')

    const leaks: string[] = []
    const bad = [
      { label: 'stale PolyForm wording', pattern: /\bPolyForm\b/i },
      { label: 'stale FSL-1.1 wording', pattern: /\bFSL-1\.1\b/i },
      { label: 'stale source-available wording', pattern: /\bsource-available\b/i },
    ]
    for (const { rel, content } of trackedText()) {
      if (THIRD_PARTY.has(rel)) continue
      for (const { label, pattern } of bad) {
        if (pattern.test(content)) leaks.push(`${rel} (${label})`)
      }
    }
    expect(leaks).toEqual([])
  })
})

describe('release hygiene: what the documents say about the network matches the code', () => {
  // Pulse goes online on its own only for the update check. Direct Google Drive
  // backup is switched off by DIRECT_DRIVE_BACKUP (false in 4.0), so the documents
  // say it isn't there; a synced folder's own app does any uploading.
  // Post-quantum key exchange depends on the server.
  const CLAIM_FILES = [
    'README.md', 'TERMS.md', 'PRIVACY.md', 'SECURITY.md', 'AGENTS.md',
    'plans/SECURITY_ARCHITECTURE_BRIEF.md', 'plans/security-review/security-at-a-glance.md',
    'src/renderer/views/help/faqData.tsx', 'src/renderer/views/PasswordSetupView.tsx',
    'src/renderer/components/shared/WhatsNewModal.tsx', 'src/renderer/components/settings/AboutSection.tsx',
  ]
  const claimTexts = (): Array<{ rel: string; content: string }> => [
    ...CLAIM_FILES.map(rel => ({ rel, content: readFileSync(join(ROOT, rel), 'utf8') })),
    ...walk(join(ROOT, 'src', 'shared', 'help')).map(f => ({ rel: relative(ROOT, f).replace(/\\/g, '/'), content: readFileSync(f, 'utf8') })),
    { rel: 'SECURITY_SUMMARY_TEXT', content: SECURITY_SUMMARY_TEXT },
  ]

  it('never says the update check is the only connection, or that Pulse sends nothing over the internet', () => {
    const untrue = [
      /only time Pulse goes online (?:by itself|is)/i,
      /nothing goes to the internet|nothing about you .* is sent/i,
      /never sends?\b[^.\n]{0,40}\bover the internet/i,
      /update check is (?:the|its) only network/i,
      /only (?:automatic )?network (?:call|request)\b/i,
      /only one feature makes network/i,
      /sends nothing anywhere/i,
      /nothing (?:is )?sent (?:to|over) the internet(?! unencrypted)/i,
      /is never sent anywhere/i,
      /zero network ports|opens zero network/i,
      /zero outbound data connections/i,
      /quantum-resistant/i,
    ]
    const hits: string[] = []
    for (const { rel, content } of claimTexts()) {
      for (const re of untrue) {
        const m = re.exec(content)
        if (m) hits.push(`${rel}: "${m[0]}"`)
      }
    }
    expect(hits).toEqual([])
  })

  it('says post-quantum key exchange only together with "when the server supports it"', () => {
    const hits: string[] = []
    for (const { rel, content } of claimTexts()) {
      for (const m of content.matchAll(/post-quantum/gi)) {
        const sentence = sentenceAround(content, m.index ?? 0)
        if (!/support|offers?\b/i.test(sentence)) hits.push(`${rel}: ${sentence.trim().slice(0, 160)}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('the legal pages and the security summary say what this build does with Google Drive', () => {
    const docs = ['TERMS.md', 'PRIVACY.md', 'SECURITY.md', 'README.md', 'AGENTS.md', 'plans/SECURITY_ARCHITECTURE_BRIEF.md', 'plans/security-review/security-at-a-glance.md']
    for (const rel of docs) {
      expect(readFileSync(join(ROOT, rel), 'utf8'), rel).toMatch(/Google Drive/)
    }
    expect(SECURITY_SUMMARY_TEXT).toMatch(/Google Drive/)
    if (DIRECT_DRIVE_BACKUP) {
      expect(SECURITY_SUMMARY_TEXT).toMatch(/127\.0\.0\.1/)
      return
    }
    // Off: every public document says so, and nothing offers to connect it
    for (const rel of docs) {
      expect(readFileSync(join(ROOT, rel), 'utf8'), rel).toMatch(/direct Google Drive backup[^.\n]{0,80}\bis not in Pulse 4\.0/i)
    }
    const offers = [
      /optional(?:ly)?,? direct Google Drive/i,
      /\bif (?:the user|you|someone|the organization) connects?\b[^.\n]{0,60}Google Drive/i,
      /\bconnect(?:s|ed)? (?:it |Pulse )?(?:straight |directly )?to (?:your |their |the user's )?(?:own )?Google Drive/i,
      /Sign in to Google Drive/,
      /127\.0\.0\.1/,
    ]
    const hits: string[] = []
    for (const { rel, content } of claimTexts()) {
      for (const re of offers) {
        const m = re.exec(content)
        if (m) hits.push(`${rel}: "${m[0]}"`)
      }
    }
    expect(hits).toEqual([])
  })

  it('direct Google Drive backup is switched on only in a build that ships a Google client ID', () => {
    // Without one, the only way to use it is registering your own Google Cloud project
    expect(DIRECT_DRIVE_BACKUP && BUILT_IN_GOOGLE_CLIENT_ID.trim() === '').toBe(false)
  })
})

describe('release hygiene: signing wording follows WINDOWS_BUILD_SIGNED', () => {
  it('matches WINDOWS_BUILD_SIGNED across app UI and public docs', () => {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
    const terms = readFileSync(join(ROOT, 'TERMS.md'), 'utf8')
    const security = readFileSync(join(ROOT, 'SECURITY.md'), 'utf8')
    const atAGlance = readFileSync(join(ROOT, 'plans', 'security-review', 'security-at-a-glance.md'), 'utf8')
    const winSteps = updateText('win32').steps.join(' ')
    const setUpdates = DIY_SECTIONS['set-updates']?.fits?.join(' ') ?? ''

    if (!WINDOWS_BUILD_SIGNED) {
      const signingDocTargets = [
        ...walk(join(ROOT, 'src')),
        join(ROOT, 'README.md'),
        join(ROOT, 'PRIVACY.md'),
        join(ROOT, 'TERMS.md'),
        join(ROOT, 'SECURITY.md'),
        join(ROOT, 'plans', 'security-review', 'security-at-a-glance.md'),
      ].filter(f => existsSync(f))

      const falseClaims: string[] = []
      const claimRe = /\bcode-signed\s+by\b|\bSigned\s+Release\b|\bVerified\s+publisher\b|\bAuthenticode-signed\b/i
      for (const file of signingDocTargets) {
        const rel = relative(ROOT, file).replace(/\\/g, '/')
        if (EXCLUDED_FILES.has(rel)) continue
        // The summary and the update steps hold both wordings and pick one by WINDOWS_BUILD_SIGNED
        if (['src/shared/buildSigning.ts', 'src/renderer/components/shared/SecuritySummaryDialog.tsx', 'src/renderer/utils/platformText.ts', 'src/shared/help/topics/diySections.ts'].includes(rel)) continue
        const content = readFileSync(file, 'utf8')
        const m = claimRe.exec(content)
        if (m) falseClaims.push(`${rel} (${m[0]})`)
      }
      expect(falseClaims).toEqual([])
      for (const copy of [winSteps, setUpdates, readme, terms, security, atAGlance, SECURITY_SUMMARY_TEXT]) {
        expect(copy).not.toMatch(/Run anyway/i)
        expect(copy).toMatch(/SmartScreen/i)
        expect(copy).toMatch(/verify.{0,70}checksum/i)
      }
      expect(winSteps).toMatch(/unsigned/i)
      expect(SECURITY_SUMMARY_TEXT).toMatch(/not signed with a paid Microsoft certificate/i)
      expect(setUpdates).toMatch(/unsigned/i)
      expect(readme).toMatch(/unsigned/i)
      expect(terms).toMatch(/without a paid Microsoft code-signing certificate/i)
      expect(security).toMatch(/Windows builds are distributed without a paid Microsoft Authenticode certificate/)
      expect(atAGlance).toMatch(/not signed with a paid Microsoft certificate/i)
    } else {
      expect(winSteps).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(SECURITY_SUMMARY_TEXT).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(setUpdates).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(readme).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(terms).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(security).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(atAGlance).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(readme).not.toMatch(/not code-signed/i)
      expect(terms).not.toMatch(/without a paid Microsoft/i)
      expect(security).not.toMatch(/without a paid Microsoft/i)
      expect(atAGlance).not.toMatch(/not signed with a paid Microsoft/i)
    }
  })
})
