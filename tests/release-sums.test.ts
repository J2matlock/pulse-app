import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'module'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, renameSync, symlinkSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createHash } from 'crypto'
import { execFileSync } from 'child_process'

// The SHA256SUMS.txt published with a release lists only that version's files,
// never one left in dist/ by an earlier build.
const require = createRequire(import.meta.url)
const sums = require('../scripts/release-sums.js') as {
  releaseArtifactNames: (version: string) => string[]
  windowsSigningMismatch: (signEnabled: boolean, buildSigningSource: string) => string | null
}

const hex = (s: string) => createHash('sha256').update(s).digest('hex')

let dist: string
beforeEach(() => { dist = mkdtempSync(join(tmpdir(), 'pulse-sums-')) })
afterEach(() => { rmSync(dist, { recursive: true, force: true }) })

type Platform = 'linux' | 'win'
const { buildRelease, finishPlatform } = require('../scripts/release-build.js') as {
  buildRelease: (dist: string, build: (platform: Platform, dir: string) => void, root?: string) => void
  finishPlatform: (stage: string, dist: string, version: string, platform: Platform, args: string[]) => void
}
const { verifyRelease } = require('../scripts/verify-release.js') as {
  verifyRelease: (dist: string, options?: { requireSource: boolean; root: string }) => { version: string; commit?: string }
}
const { version } = require('../package.json') as { version: string }
const [image, alias, exe] = sums.releaseArtifactNames(version)

describe('release assembly', () => {
  const read = (name: string) => readFileSync(join(dist, name), 'utf8')
  const write = (name: string, text: string) => writeFileSync(join(dist, name), text)
  function build(platform: Platform, dir?: string, revision = 'new') {
    const stage = mkdtempSync(join(dist, 'builder-'))
    try {
      if (platform === 'linux') {
        mkdirSync(join(stage, 'linux-unpacked'))
        writeFileSync(join(stage, 'linux-unpacked', 'revision'), revision)
      }
      writeFileSync(join(stage, platform === 'linux' ? image : exe), platform + revision)
      finishPlatform(stage, dist, version, platform, dir ? ['--release-stage=' + dir] : [])
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  const old = (platform: Platform, dir: string) => build(platform, dir, 'old')
  const published = () => [image, alias, exe, 'linux-unpacked/revision', 'latest.json', 'RELEASE-SOURCE.json', 'SHA256SUMS.txt'].map(read)

  it('ties the local release record to clean source before and after packaging, and to every download', () => {
    const root = join(dist, 'source')
    mkdirSync(root)
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    const git = (...args: string[]) => execFileSync('git', [
      '-c', 'user.name=Builder', '-c', 'user.email=builder@localhost',
      '-c', 'core.hooksPath=disabled', '-c', 'commit.gpgsign=false', ...args,
    ], { cwd: root, env, encoding: 'utf8' }).trim()
    git('init', '-q', '--template=', '--initial-branch=main', '--object-format=sha1')
    git('commit', '-qm', 'First revision', '--allow-empty')
    const head = git('rev-parse', 'HEAD')
    const verify = () => verifyRelease(dist, { requireSource: true, root })
    buildRelease(dist, old, root)
    expect(verify().commit).toBe(head)
    const first = read('RELEASE-SOURCE.json')
    buildRelease(dist, build, root)
    const second = read('RELEASE-SOURCE.json')
    expect(second).not.toEqual(first)
    write('RELEASE-SOURCE.json', first)
    expect(() => verify()).toThrow(/RELEASE-SOURCE/)
    write('RELEASE-SOURCE.json', second)
    git('commit', '-qm', 'Other source', '--allow-empty')
    expect(() => verify()).toThrow(/RELEASE-SOURCE/)
    buildRelease(dist, (platform, dir) => {
      build(platform, dir)
      if (platform === 'linux') writeFileSync(join(root, 'new-code'), 'edited')
    }, root)
    expect(() => verify()).toThrow(/clean Git/)
    rmSync(join(root, 'new-code'))
    expect(() => verify()).toThrow(/RELEASE-SOURCE/)
    buildRelease(dist, build, dist)
    expect(JSON.parse(read('RELEASE-SOURCE.json')).commit).toBeNull()
    expect(() => verify()).toThrow(/RELEASE-SOURCE/)
    expect(verifyRelease(dist).version).toBe(version)
  })

  it('only publishes fresh outputs on two builds of the same version and keeps unrelated files', () => {
    write('other.exe', 'keep')
    write('BaringaSoftPulse-3.0.0.AppImage', 'old')
    buildRelease(dist, old)
    buildRelease(dist, build)
    expect(verifyRelease(dist).version).toBe(version)
    expect([read(image), read(alias), read(exe), read('linux-unpacked/revision')]).toEqual(['linuxnew', 'linuxnew', 'winnew', 'new'])
    expect(read('other.exe')).toBe('keep')
    expect(read('BaringaSoftPulse-3.0.0.AppImage')).toBe('old')
    expect(readdirSync(dist).filter(f => f.startsWith('.'))).toEqual([])
  })

  it.each(['linux', 'win'] as const)('a standalone %s rebuild cannot endorse the opposite platform', platform => {
    buildRelease(dist, old)
    build(platform)
    const names = platform === 'win' ? [exe] : [image, alias]
    expect(read('SHA256SUMS.txt')).toBe(names.map(name => hex(platform + 'new') + '  ' + name + '\n').join(''))
    expect(() => verifyRelease(dist)).toThrow(/missing a release entry/)
    expect(read(platform === 'win' ? image : exe)).toBe(platform === 'win' ? 'linuxold' : 'winold')
  })

  it.each(['linux', 'win'] as const)('never fills in missing %s output from a previous successful build', missing => {
    buildRelease(dist, old)
    const before = published()
    expect(() => buildRelease(dist, (platform, dir) => {
      if (platform !== missing) build(platform, dir)
    })).toThrow(/sums/)
    expect(published()).toEqual(before)
    expect(readdirSync(dist).filter(f => f.startsWith('.'))).toEqual([])
  })

  it('preserves the previous build on a failed second builder or altered candidate bytes', () => {
    buildRelease(dist, old)
    const before = published()
    expect(() => buildRelease(dist, (platform, dir) => {
      if (platform === 'win') throw new Error('compile failed')
      build(platform, dir)
    })).toThrow(/compile failed/)
    expect(() => buildRelease(dist, (platform, dir) => {
      build(platform, dir)
      if (platform === 'win') writeFileSync(join(dist, dir, image), 'changed')
    })).toThrow(/SHA-256 mismatch/)
    expect(published()).toEqual(before)
  })

  it('restores the previous build if a replacement fails after moving the first download', () => {
    buildRelease(dist, old)
    const before = published()
    const fs = require('node:fs') as typeof import('node:fs')
    const rename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).includes('.release-') && to === join(dist, alias)) throw new Error('locked')
      return rename(from, to)
    })
    try {
      expect(() => buildRelease(dist, build)).toThrow(/locked/)
    } finally {
      spy.mockRestore()
    }
    expect(published()).toEqual(before)
    expect(verifyRelease(dist).version).toBe(version)
  })

  it.skipIf(process.platform === 'win32')('refuses linked staging or output paths and preserves the target', () => {
    write('keep', 'untouched')
    symlinkSync(join(dist, 'keep'), join(dist, exe))
    expect(() => buildRelease(dist, build)).toThrow(/links/)
    expect(() => build('win')).toThrow(/links/)
    symlinkSync(dist, join(dist, '.release-ABC123'), 'dir')
    expect(() => build('win', '.release-ABC123')).toThrow(/symbolic links/)
    expect(() => build('win', '../outside')).toThrow(/Invalid release staging/)
    expect(read('keep')).toBe('untouched')
  })

  it('names the release files for a version', () => {
    expect(sums.releaseArtifactNames('4.0.1')).toEqual(['BaringaSoftPulse-4.0.1.AppImage', 'BaringaSoftPulse-x86_64.AppImage', 'PULSE.exe'])
  })
})

describe('offline release verification', () => {
  const { releaseManifest } = require('../scripts/write-latest-json.js') as {
    releaseManifest: () => { version: string; downloadUrl: string; downloads: { win: string; linux: string }; releaseNotes: string }
  }
  const manifest = releaseManifest()
  const names = sums.releaseArtifactNames(manifest.version)
  const lines = names.map(name => hex(name === 'PULSE.exe' ? 'Windows' : 'Linux') + '  ' + name)
  const checksums = lines.join('\n') + '\n'
  const write = (name: string, content: string) => writeFileSync(join(dist, name), content)

  beforeEach(() => {
    for (const name of names) write(name, name === 'PULSE.exe' ? 'Windows' : 'Linux')
    write('latest.json', JSON.stringify(manifest, null, 2) + '\n')
    write('SHA256SUMS.txt', checksums)
  })

  it('checks only the three release downloads and leaves unrelated packaging output untouched', () => {
    write('builder-debug.yml', 'unrelated')
    expect(verifyRelease(dist).version).toBe(manifest.version)
    expect(readFileSync(join(dist, 'SHA256SUMS.txt'), 'utf8')).toBe(checksums)
    expect(readFileSync(join(dist, 'builder-debug.yml'), 'utf8')).toBe('unrelated')
  })

  it('rejects missing, unexpected, duplicated, malformed and outside checksum entries before reading any downloads', () => {
    rmSync(join(dist, 'PULSE.exe'))
    for (const invalid of [
      lines.slice(1).join('\n'), checksums + lines[0], checksums + '\n', checksums.slice(1),
      checksums.replace('PULSE.exe', 'BaringaSoftPulse-0.1.0.AppImage'),
      checksums.replace('PULSE.exe', '../PULSE.exe'), checksums.replace('PULSE.exe', join(dist, 'PULSE.exe')),
      checksums.replace('PULSE.exe', './PULSE.exe'), checksums.replace('PULSE.exe', 'PULSE.exe extra'),
      checksums.replace('  ', '\t'), checksums.replace('PULSE.exe', 'PULSE.exe\0'),
    ]) {
      write('SHA256SUMS.txt', invalid)
      expect(() => verifyRelease(dist)).toThrow(/SHA256SUMS\.txt/)
    }
  })

  it('rejects any altered feed, including a duplicate key hidden by JSON.parse', () => {
    const json = JSON.stringify(manifest, null, 2) + '\n'
    for (const invalid of [
      '{', '{}', json.replace(manifest.version, '0.0.0'), json.replace('PULSE.exe', 'WRONG.exe'),
      json.replace('"win": "https', '"win": "http'), json.replace('.AppImage', '.appimage'),
      json.replace(manifest.releaseNotes.slice(0, 5), 'WRONG'),
      json.replace('{', '{"version":"0.0.0",'), json.replace('{', '{"extra":true,'),
    ]) {
      write('latest.json', invalid)
      expect(() => verifyRelease(dist)).toThrow(/latest\.json/)
    }
  })

  it('rejects a checksum mismatch and different Linux copies even with valid individual hashes', () => {
    const alias = 'BaringaSoftPulse-x86_64.AppImage'
    write(alias, 'Other Linux')
    expect(() => verifyRelease(dist)).toThrow(/SHA-256 mismatch/)
    write('SHA256SUMS.txt', checksums.replace(hex('Linux') + '  ' + alias, hex('Other Linux') + '  ' + alias))
    expect(() => verifyRelease(dist)).toThrow(/AppImage files differ/)
  })

  it.each([...names, 'latest.json', 'SHA256SUMS.txt'])('requires %s to exist and be a nonempty regular file', name => {
    const check = () => expect(() => verifyRelease(dist)).toThrow(name)
    const file = join(dist, name)
    rmSync(file)
    check()
    write(name, '')
    check()
    rmSync(file)
    mkdirSync(file)
    check()
  })

  it.skipIf(process.platform === 'win32')('refuses symlinks even when they point to matching files', () => {
    for (const name of [...names, 'latest.json', 'SHA256SUMS.txt']) {
      const file = join(dist, name)
      const target = file + '.original'
      renameSync(file, target)
      symlinkSync(target, file)
      expect(() => verifyRelease(dist)).toThrow(name)
      rmSync(file)
      renameSync(target, file)
    }
    symlinkSync(dist, join(dist, 'linked'), 'dir')
    expect(() => verifyRelease(join(dist, 'linked'))).toThrow(/symbolic links/)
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
