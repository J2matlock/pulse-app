import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, matchesGlob } from 'path'
import { createRequire } from 'module'
import { RELEASES } from '../src/renderer/components/shared/WhatsNewModal'
import { fillVocab, GENERIC_VOCAB } from '../src/shared/vocab'

const ROOT = join(__dirname, '..')
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')

function scratch() {
  return mkdtempSync(join(tmpdir(), 'pulse-packaging-'))
}

describe('update feed', () => {
  it('assembles both packages and the feed through the release builder', () => {
    const { scripts } = JSON.parse(read('package.json'))
    expect(scripts['verify:release']).toBe('node scripts/verify-release.js')
    expect(scripts['package:all']).toBe('node scripts/release-build.js')
    for (const platform of ['linux', 'win']) {
      expect(read(`scripts/build-${platform}.js`)).toContain(`finishPlatform(stagingDist, DIST, pkg.version, '${platform}')`)
    }
  })

  it('includes all current release notes in neutral words with the correct download filenames', () => {
    const dir = scratch()
    try {
      const file = join(dir, 'latest.json')
      execFileSync(process.execPath, [join(ROOT, 'scripts/write-latest-json.js'), '--out', file], {
        cwd: dir, stdio: ['ignore', 'ignore', 'inherit'],
      })
      const manifest = JSON.parse(readFileSync(file, 'utf8'))
      const { version } = JSON.parse(read('package.json'))
      const notes = RELEASES.find(r => r.version === version)?.items
      expect(notes?.length).toBeGreaterThan(0)
      expect(manifest.version).toBe(version)
      expect(manifest.releaseNotes).toEqual(notes?.map(item => '- ' + fillVocab(item, GENERIC_VOCAB)).join('\n'))
      expect(manifest.releaseNotes).not.toMatch(/\{[^{}]+\}/)
      const base = 'https://github.com/J2matlock/pulse-releases/releases/download/v' + version
      expect(manifest.downloadUrl).toBe(base + '/PULSE.exe')
      expect(manifest.downloads).toEqual({ win: base + '/PULSE.exe', linux: base + '/BaringaSoftPulse-' + version + '.AppImage' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('macOS entitlements', () => {
  // AUDIT-191: keep the hardened runtime as tight as Electron allows
  it('allows the V8 JIT but not unsigned executable memory', () => {
    const plist = read('build/entitlements.mac.plist')
    expect(plist).toContain('<key>com.apple.security.cs.allow-jit</key>')
    expect(plist).not.toContain('<key>com.apple.security.cs.allow-unsigned-executable-memory</key>')
  })
})

describe('app.asar contents', () => {
  // AUDIT-187: source maps and the SQLite C sources aren't needed at runtime
  it('leaves out node_modules source maps and the native module sources', () => {
    const files = JSON.parse(read('package.json')).build.files as string[]
    expect(files).toContain('!**/node_modules/**/*.map')
    expect(files).toContain('!**/node_modules/better-sqlite3-multiple-ciphers/{deps,src}${/*}')
    // The compiled module itself must still ship (and be unpacked from the asar)
    expect(files.some(f => f.includes('/build') && f.startsWith('!'))).toBe(false)
    expect(JSON.parse(read('package.json')).build.asarUnpack).toContain('**/*.node')
    expect(JSON.parse(read('package.json')).build.asar.smartUnpack).toBe(false)
  })
})

describe('native database module', () => {
  // better-sqlite3-multiple-ciphers 13 bundles a Node-API binary for every
  // platform; each build keeps its own and leaves the rest out
  const build = JSON.parse(read('package.json')).build
  const dropped = (platform: 'linux' | 'win' | 'mac') => (build[platform].files as string[]).join(' ')
  it('keeps only the requested architecture for each platform', () => {
    for (const arch of ['x64', 'arm64']) {
      const excludes = (build.files as string[]).filter(f => f.startsWith('!')).map(f => f.slice(1).replace('${arch}', arch))
      for (const target of ['linux', 'win32', 'darwin']) {
        for (const candidate of ['x64', 'arm64']) {
          const name = `node_modules/better-sqlite3-multiple-ciphers/prebuilds/${target}-${candidate}.node`
          expect(excludes.some(pattern => matchesGlob(name, pattern)), name).toBe(candidate !== arch)
        }
      }
    }
  })

  it("ships only the platform's own prebuilt binaries", () => {
    expect(dropped('linux')).toMatch(/!\*\*\/node_modules\/better-sqlite3-multiple-ciphers\/prebuilds\/\{win32,darwin,linuxmusl\}-\*\.node/)
    expect(dropped('win')).toMatch(/prebuilds\/\{linux,linuxmusl,darwin\}-\*\.node/)
    expect(dropped('mac')).toMatch(/prebuilds\/\{linux,linuxmusl,win32\}-\*\.node/)
  })
})

describe('Linux package', () => {
  const pkg = JSON.parse(read('package.json'))
  it('builds only the AppImage', () => {
    expect(pkg.build.linux.target).toEqual(['AppImage'])
    expect(pkg.build.deb).toBeUndefined()
  })

  it('matches the desktop file to the running window and declares the template MIME type once', () => {
    expect(pkg.desktopName).toBe(pkg.build.linux.executableName + '.desktop')
    expect(pkg.build.linux.syncDesktopName).toBe(true)
    expect(pkg.build.fileAssociations).toContainEqual(expect.objectContaining({ ext: 'pulse', mimeType: 'application/x-pulse-template' }))
    expect(pkg.build.linux.mimeTypes ?? []).not.toContain('application/x-pulse-template')
  })

  it('does not turn the sandbox off', () => {
    // Empty arguments override the AppImage target's unsafe default. Its
    // generated AppRun can also disable sandboxing when user namespaces fail.
    expect(pkg.build.linux.executableArgs).toEqual([])
    expect(pkg.build.linux.extraFiles).toContainEqual({ from: 'build/AppRun', to: 'AppRun' })
    for (const file of ['build/AppRun', 'src/main/index.ts']) {
      expect(read(file)).not.toMatch(/(?:no-sandbox|disable-gpu-sandbox|disable-setuid-sandbox)/)
    }
    expect(read('src/main/index.ts')).not.toContain('ozone-platform-hint')
    expect(read('scripts/build-linux.js')).toContain('--appimage-extract')
    expect(JSON.stringify(pkg.build)).not.toContain('no-sandbox')
    expect(read('README.md')).not.toContain('--no-sandbox')
  })
})

describe('final packaged files', () => {
  const { assertPackagedResources } = createRequire(import.meta.url)('../scripts/afterPack.js') as {
    assertPackagedResources: (resources: string, platform: string, arch: string) => void
  }

  it('requests x64 explicitly for both downloads regardless of the build host', () => {
    expect(read('scripts/build-linux.js')).toContain('--linux --x64 --project')
    expect(read('scripts/build-win.js')).toContain('--win --x64 --dir')
  })

  it('preserves old downloads on a failed Windows build and replaces only the launcher on success', () => {
    const { finishPlatform } = createRequire(import.meta.url)('../scripts/release-build.js') as {
      finishPlatform: (stage: string, dist: string, version: string, platform: 'win') => void
    }
    const dir = scratch()
    try {
      const stage = mkdtempSync(join(dir, 'stage-'))
      const staged = join(stage, 'PULSE.exe')
      const previous = join(dir, 'PULSE.exe')
      const other = join(dir, 'other.exe')
      const sums = join(dir, 'SHA256SUMS.txt')
      const finish = () => finishPlatform(stage, dir, '4.0.0', 'win')
      writeFileSync(other, 'keep')
      writeFileSync(previous, 'old')
      writeFileSync(sums, 'original sums')
      expect(finish).toThrow()
      writeFileSync(staged, '')
      expect(finish).toThrow(/empty/)
      expect(readFileSync(previous, 'utf8')).toBe('old')
      expect(readFileSync(sums, 'utf8')).toBe('original sums')
      writeFileSync(staged, 'new')
      const expected = createHash('sha256').update('new').digest('hex')
      finish()
      expect(readFileSync(previous, 'utf8')).toBe('new')
      expect(readFileSync(other, 'utf8')).toBe('keep')
      expect(readFileSync(sums, 'utf8')).toBe(expected + '  PULSE.exe\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['win32', 'linux'])('requires the native addon, app, fonts and offline documents for %s', platform => {
    const dir = scratch()
    try {
      const extra = JSON.parse(read('package.json')).build.extraResources
      for (const item of extra) cpSync(join(ROOT, item.from), join(dir, item.to), { recursive: true })
      writeFileSync(join(dir, 'app.asar'), 'fixture')
      const native = join(dir, 'app.asar.unpacked/node_modules/better-sqlite3-multiple-ciphers/prebuilds')
      mkdirSync(native, { recursive: true })
      writeFileSync(join(native, platform + '-arm64.node'), 'other architecture')
      const check = () => assertPackagedResources(dir, platform, 'x64')
      expect(check).toThrow(platform + '-x64.node')
      writeFileSync(join(native, platform + '-x64.node'), 'fixture')
      expect(check).toThrow('Unexpected unpacked application file')
      rmSync(join(native, platform + '-arm64.node'))
      const loose = join(native, 'index.js')
      writeFileSync(loose, 'fixture')
      expect(check).toThrow('Unexpected unpacked application file')
      rmSync(loose)
      expect(check).not.toThrow()
      writeFileSync(join(dir, 'TERMS.txt'), '')
      rmSync(join(dir, 'fonts'), { recursive: true })
      expect(check).toThrow(/TERMS\.txt.*LiberationSans/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Electron fuses', () => {
  // AUDIT-094/186: electron-builder embeds the asar hash on Windows and macOS only
  const afterPack = createRequire(import.meta.url)('../scripts/afterPack.js') as { asarIntegritySupported: (p: string) => boolean }
  it('checks asar integrity on Windows and macOS, never on Linux', () => {
    expect(afterPack.asarIntegritySupported('win32')).toBe(true)
    expect(afterPack.asarIntegritySupported('darwin')).toBe(true)
    expect(afterPack.asarIntegritySupported('linux')).toBe(false)
    expect(read('scripts/afterPack.js')).toContain('[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: asarIntegritySupported(electronPlatformName)')
  })
})

describe('Windows launcher', () => {
  it('checks the existing data folder even when the launcher folder is writable', () => {
    const iss = read('scripts/pulse-launcher.iss')
    expect(iss).toMatch(/if DirExists\(PulseDataDir\) then\s+Result := IsDirWritable\(PulseDataDir\) and/)
    expect(iss).toMatch(/if FileExists\(TestFile\) then\s+Exit;/)
    expect(iss).toContain('keep its PulseData folder beside it')
  })

  it('leaves running copies alone and asks the user to quit before replacing a busy executable', () => {
    const iss = read('scripts/pulse-launcher.iss')
    expect(iss).toContain('CloseApplications=no')
    expect(iss).not.toMatch(/taskkill|CloseApplications=force/i)
    expect(iss).toContain('TFileStream.Create(GetInnerExePath, fmOpenReadWrite or fmShareExclusive)')
    expect(iss).toMatch(/if Extracted then[\s\S]*?LaunchApp;[\s\S]*?else\s+begin\s+Result := CanReplaceApp;/)
    expect(iss).toContain('choose Quit')
  })

  it('repairs missing app files and retries a failed launch on the next open', () => {
    const iss = read('scripts/pulse-launcher.iss')
    expect(iss).toContain('if FileExists(GetVersionFilePath) and HasAppFiles then')
    for (const file of ['app.asar', 'TERMS.txt', 'PRIVACY.txt', 'win32-x64.node']) expect(iss).toContain(file)
    expect(iss).toMatch(/if not Exec\(ExePath,[^\n]+ then\s+begin\s+DeleteFile\(GetVersionFilePath\)/)
  })

  it('replaces an earlier build with the same version when its contents changed', () => {
    const { windowsPayloadHash } = createRequire(import.meta.url)('../scripts/win-version.js') as { windowsPayloadHash: (dir: string) => string }
    const dir = scratch()
    try {
      mkdirSync(join(dir, 'resources'))
      const file = join(dir, 'resources', 'app.asar')
      writeFileSync(file, 'first')
      const first = windowsPayloadHash(dir)
      expect(windowsPayloadHash(dir)).toBe(first)
      writeFileSync(file, 'other')
      expect(windowsPayloadHash(dir)).not.toBe(first)
      writeFileSync(join(dir, 'resources', '.jekyll-metadata'), 'unused')
      expect(() => windowsPayloadHash(dir)).toThrow('Hidden file in Windows payload')
      expect(read('scripts/build-win.js')).toContain('/DPayloadHash=${windowsPayloadHash(winUnpacked)}')
      const iss = read('scripts/pulse-launcher.iss')
      expect(iss).toContain("Trim(StoredVersion) = '{#AppVersion}-{#PayloadHash}'")
      expect(iss).toContain("SaveStringToFile(GetVersionFilePath, '{#AppVersion}-{#PayloadHash}'")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("clears the old version's app files before extracting", () => {
    const iss = read('scripts/pulse-launcher.iss')
    expect(iss).toContain('[InstallDelete]')
    expect(iss).toContain('Type: filesandordirs; Name: "{app}\\resources"')
  })

  // Inno shows the Ready page anyway when no page comes before it
  it('goes straight to unpacking, and a cut-short unpacking is never taken as finished', () => {
    const code = read('scripts/pulse-launcher.iss').split('[Code]')[1] ?? ''
    expect(code).toMatch(/if CurPageID = wpReady then\s+PostMessage\(WizardForm\.NextButton\.Handle, BM_CLICK, 0, 0\)/)
    expect(code).toMatch(/if CurStep = ssInstall then\s+DeleteFile\(GetVersionFilePath\)/)
    // The unpacking page's own words: no unfilled placeholder, and stopping says it unpacks again
    const iss = read('scripts/pulse-launcher.iss')
    expect(iss).toMatch(/^StatusExtractFiles=[^%\n]*$/m)
    expect(iss).toMatch(/^ExitSetupMessage=.*unpacks again/m)
  })

  it("names the app, its version and publisher in the exe's details, not an installer", () => {
    const iss = read('scripts/pulse-launcher.iss')
    for (const line of ['VersionInfoVersion={#AppNumericVersion}', 'VersionInfoCompany={#AppPublisher}', 'VersionInfoCopyright={#AppCopyright}', 'VersionInfoDescription={#AppProductName}', 'AppPublisher={#AppPublisher}']) {
      expect(iss).toContain(line)
    }
    const build = read('scripts/build-win.js')
    expect(build).toContain('/DAppNumericVersion=${numericWindowsVersion(pkg.version)}')
    expect(build).toContain('AppCopyright: pkg.build?.copyright')
  })

  it('writes the version resource as four numbers, dropping a pre-release part', () => {
    const { numericWindowsVersion } = createRequire(import.meta.url)('../scripts/win-version.js') as { numericWindowsVersion: (v: string) => string }
    expect(numericWindowsVersion('4.0.0')).toBe('4.0.0.0')
    expect(numericWindowsVersion('4.0.1-beta.1')).toBe('4.0.1.0')
    expect(numericWindowsVersion('4.1.0+build.7')).toBe('4.1.0.0')
    expect(numericWindowsVersion('4.2')).toBe('4.2.0.0')
  })
})
