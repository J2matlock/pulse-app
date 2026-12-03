import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'module'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createHash } from 'crypto'

// The SHA256SUMS.txt published with a release lists only that version's files,
// never one left in dist/ by an earlier build.
const require = createRequire(import.meta.url)
const sums = require('../scripts/release-sums.js') as {
  releaseArtifactNames: (version: string) => string[]
  updateSha256Sums: (opts: { dist: string; version: string; filePath: string; filename: string }) => string
  windowsSigningMismatch: (signEnabled: boolean, buildSigningSource: string) => string | null
}

const hex = (s: string) => createHash('sha256').update(s).digest('hex')

let dist: string
beforeEach(() => { dist = mkdtempSync(join(tmpdir(), 'pulse-sums-')) })
afterEach(() => { rmSync(dist, { recursive: true, force: true }) })

describe('updateSha256Sums', () => {
  it('drops lines for an older version even when the old file is still in dist/', () => {
    writeFileSync(join(dist, 'BaringaSoftPulse-3.0.0.AppImage'), 'old')
    writeFileSync(join(dist, 'SHA256SUMS.txt'), `${hex('old')}  BaringaSoftPulse-3.0.0.AppImage\n${hex('stray')}  notes.txt\n`)
    writeFileSync(join(dist, 'BaringaSoftPulse-4.0.0.AppImage'), 'new')
    sums.updateSha256Sums({ dist, version: '4.0.0', filePath: join(dist, 'BaringaSoftPulse-4.0.0.AppImage'), filename: 'BaringaSoftPulse-4.0.0.AppImage' })
    expect(readFileSync(join(dist, 'SHA256SUMS.txt'), 'utf8')).toBe(`${hex('new')}  BaringaSoftPulse-4.0.0.AppImage\n`)
  })

  it('keeps this version\'s other files when they are still there and unchanged, and replaces a rebuilt one', () => {
    writeFileSync(join(dist, 'BaringaSoftPulse-4.0.0.AppImage'), 'linux')
    writeFileSync(join(dist, 'BaringaSoftPulse-x86_64.AppImage'), 'linux')
    writeFileSync(join(dist, 'PULSE.exe'), 'win-1')
    const opts = (filename: string) => ({ dist, version: '4.0.0', filePath: join(dist, filename), filename })
    sums.updateSha256Sums(opts('BaringaSoftPulse-4.0.0.AppImage'))
    sums.updateSha256Sums(opts('BaringaSoftPulse-x86_64.AppImage'))
    sums.updateSha256Sums(opts('PULSE.exe'))
    writeFileSync(join(dist, 'PULSE.exe'), 'win-2')
    sums.updateSha256Sums(opts('PULSE.exe'))
    expect(readFileSync(join(dist, 'SHA256SUMS.txt'), 'utf8').split('\n').filter(Boolean)).toEqual([
      `${hex('linux')}  BaringaSoftPulse-4.0.0.AppImage`,
      `${hex('linux')}  BaringaSoftPulse-x86_64.AppImage`,
      `${hex('win-2')}  PULSE.exe`,
    ])
  })

  it('drops a line whose file is gone or no longer matches', () => {
    writeFileSync(join(dist, 'BaringaSoftPulse-x86_64.AppImage'), 'changed since')
    writeFileSync(join(dist, 'SHA256SUMS.txt'), `${hex('before')}  BaringaSoftPulse-x86_64.AppImage\n${hex('gone')}  BaringaSoftPulse-4.0.0.AppImage\n`)
    writeFileSync(join(dist, 'PULSE.exe'), 'win')
    sums.updateSha256Sums({ dist, version: '4.0.0', filePath: join(dist, 'PULSE.exe'), filename: 'PULSE.exe' })
    expect(readFileSync(join(dist, 'SHA256SUMS.txt'), 'utf8')).toBe(`${hex('win')}  PULSE.exe\n`)
  })

  it('refuses a file that is not one of this version\'s release files', () => {
    writeFileSync(join(dist, 'BaringaSoftPulse-3.0.0.AppImage'), 'old')
    expect(() => sums.updateSha256Sums({ dist, version: '4.0.0', filePath: join(dist, 'BaringaSoftPulse-3.0.0.AppImage'), filename: 'BaringaSoftPulse-3.0.0.AppImage' })).toThrow(/not a release file/)
  })

  it('names the release files for a version', () => {
    expect(sums.releaseArtifactNames('4.0.1')).toEqual(['BaringaSoftPulse-4.0.1.AppImage', 'BaringaSoftPulse-x86_64.AppImage', 'PULSE.exe'])
  })
})

describe('windowsSigningMismatch: the app\'s signed/unsigned wording follows the build', () => {
  it('passes when both say unsigned or both say signed', () => {
    expect(sums.windowsSigningMismatch(false, 'export const WINDOWS_BUILD_SIGNED = false\n')).toBeNull()
    expect(sums.windowsSigningMismatch(true, 'export const WINDOWS_BUILD_SIGNED = true\n')).toBeNull()
  })

  it('stops a build whose text would say something untrue about signing', () => {
    expect(sums.windowsSigningMismatch(false, 'export const WINDOWS_BUILD_SIGNED = true\n')).toMatch(/WINDOWS_BUILD_SIGNED is true/)
    expect(sums.windowsSigningMismatch(true, 'export const WINDOWS_BUILD_SIGNED = false\n')).toMatch(/WINDOWS_BUILD_SIGNED is false/)
    expect(sums.windowsSigningMismatch(false, '// nothing here')).toMatch(/couldn't read/)
  })

  it('matches the real buildSigning.ts', () => {
    const src = readFileSync(join(__dirname, '../src/shared/buildSigning.ts'), 'utf8')
    expect(sums.windowsSigningMismatch(/WINDOWS_BUILD_SIGNED\s*=\s*true/.test(src), src)).toBeNull()
  })
})
