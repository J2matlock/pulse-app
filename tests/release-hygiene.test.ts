/**
 * Release hygiene (PLAN.md 11b): ensure shipped source, scripts, and public
 * documentation contain no personal emails or developer home-directory paths.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync, existsSync } from 'fs'
import { join, relative } from 'path'
import { WINDOWS_BUILD_SIGNED } from '../src/shared/buildSigning'
import { updateText } from '../src/renderer/utils/platformText'
import { SECURITY_SUMMARY_TEXT } from '../src/renderer/components/shared/SecuritySummaryDialog'
import { DIY_SECTIONS } from '../src/shared/help/topics/diySections'

const ROOT = join(__dirname, '..')

const FORBIDDEN: Array<{ label: string; pattern: RegExp }> = [
  { label: 'personal handle email', pattern: new RegExp(['j2matlock', '@'].join(''), 'i') },
  { label: 'personal gmail address', pattern: new RegExp(['@gmail', '\\.com'].join(''), 'i') },
  { label: 'Linux developer home path', pattern: new RegExp(['/home/', 'jmatlock'].join(''), 'i') },
  { label: 'macOS developer home path', pattern: new RegExp(['/Users/', 'jmatlock'].join(''), 'i') },
  { label: 'wrong recovery key format (24-word)', pattern: new RegExp(['\\b24', '[-\\s]word\\b'].join(''), 'i') },
]

const EXCLUDED_FILES = new Set([
  'scripts/native-notices.txt',
  'tests/release-hygiene.test.ts',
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

describe('release hygiene: no personal emails or home paths in shipped files', () => {
  it('finds zero personal emails or developer home paths across src, docs, scripts, and public markdown', () => {
    const targets = [
      ...walk(join(ROOT, 'src')),
      ...walk(join(ROOT, 'docs')),
      ...walk(join(ROOT, 'scripts')),
      join(ROOT, 'README.md'),
      join(ROOT, 'PRIVACY.md'),
      join(ROOT, 'TERMS.md'),
      join(ROOT, 'package.json'),
    ].filter(f => existsSync(f))

    const hits: string[] = []
    for (const file of targets) {
      const rel = relative(ROOT, file).replace(/\\/g, '/')
      if (EXCLUDED_FILES.has(rel)) continue
      const content = readFileSync(file, 'utf8')
      for (const { label, pattern } of FORBIDDEN) {
        if (pattern.test(content)) {
          hits.push(`${rel}: contains ${label}`)
        }
      }
    }
    expect(hits).toEqual([])
  })

  it('uses GPL-3.0-only open-source wording with no stale PolyForm or FSL-1.1 text in shipped 4.0 app text and public docs', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { license?: string }
    expect(pkg.license).toBe('GPL-3.0-only')
    const licenseText = readFileSync(join(ROOT, 'LICENSE'), 'utf8')
    expect(licenseText).toContain('GNU GENERAL PUBLIC LICENSE')

    const docTargets = [
      ...walk(join(ROOT, 'src')),
      ...walk(join(ROOT, 'scripts')),
      join(ROOT, 'licenses.txt'),
      join(ROOT, 'README.md'),
      join(ROOT, 'PRIVACY.md'),
      join(ROOT, 'TERMS.md'),
    ].filter(f => existsSync(f))

    const leaks: string[] = []
    const bad = [
      { label: 'stale PolyForm wording', pattern: /\bPolyForm\b/i },
      { label: 'stale FSL-1.1 wording', pattern: /\bFSL-1\.1\b/i },
      { label: 'stale source-available wording', pattern: /\bsource-available\b/i },
    ]
    for (const file of docTargets) {
      const rel = relative(ROOT, file).replace(/\\/g, '/')
      if (EXCLUDED_FILES.has(rel)) continue
      const content = readFileSync(file, 'utf8')
      for (const { label, pattern } of bad) {
        if (pattern.test(content)) leaks.push(`${rel} (${label})`)
      }
    }
    expect(leaks).toEqual([])
  })

  it('matches WINDOWS_BUILD_SIGNED across app UI and public docs', () => {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
    const terms = readFileSync(join(ROOT, 'TERMS.md'), 'utf8')
    const winSteps = updateText('win32').steps.join(' ')
    const setUpdates = DIY_SECTIONS['set-updates']?.fits?.join(' ') ?? ''

    if (!WINDOWS_BUILD_SIGNED) {
      const signingDocTargets = [
        ...walk(join(ROOT, 'src')),
        join(ROOT, 'README.md'),
        join(ROOT, 'PRIVACY.md'),
        join(ROOT, 'TERMS.md'),
      ].filter(f => existsSync(f))

      const falseClaims: string[] = []
      const claimRe = /\bcode-signed\s+by\b|\bSigned\s+Release\b|\bVerified\s+publisher\b/i
      for (const file of signingDocTargets) {
        const rel = relative(ROOT, file).replace(/\\/g, '/')
        if (EXCLUDED_FILES.has(rel)) continue
        const content = readFileSync(file, 'utf8')
        const m = claimRe.exec(content)
        if (m) falseClaims.push(`${rel} (${m[0]})`)
      }
      expect(falseClaims).toEqual([])
      expect(winSteps).toMatch(/More info.*Run anyway/i)
      expect(SECURITY_SUMMARY_TEXT).toMatch(/not signed with a paid Microsoft certificate/i)
      expect(setUpdates).toMatch(/More info.*Run anyway/i)
      expect(readme).toMatch(/More info.*Run anyway/i)
      expect(terms).toMatch(/without a paid Microsoft code-signing certificate/i)
    } else {
      expect(winSteps).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(SECURITY_SUMMARY_TEXT).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(setUpdates).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(readme).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(terms).toMatch(/Authenticode-signed by BARINGASOFT LLC/)
      expect(readme).not.toMatch(/not code-signed/i)
      expect(terms).not.toMatch(/without a paid Microsoft/i)
    }
  })
})
