import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { licenseFilePath, isLicenseDoc } from '../src/main/license-files'

// AUDIT-088: LICENSE and THIRD_PARTY_LICENSES.txt ship in resources/ and the
// About screen opens them from there.
const ROOT = join(__dirname, '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

describe('bundled license files', () => {
  it('are listed in electron-builder extraResources', () => {
    const extra = pkg.build.extraResources as { from: string; to: string }[]
    expect(extra).toContainEqual({ from: 'LICENSE', to: 'LICENSE.txt' })
    expect(extra).toContainEqual({ from: 'THIRD_PARTY_LICENSES.txt', to: 'THIRD_PARTY_LICENSES.txt' })
    for (const e of extra) expect(existsSync(join(ROOT, e.from)), e.from).toBe(true)
  })

  it('lists the bundled runtime and the exact production archives from the lockfile', () => {
    const lock: { packages: Record<string, { version: string; dev?: boolean; optional?: boolean; resolved?: string; integrity?: string }> } =
      JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
    const inventory: {
      metadata: { component: { version: string; 'bom-ref': string } }
      components: Array<{
        name: string; version: string; 'bom-ref': string; scope?: string
        properties?: Array<{ name: string; value: string }>
        externalReferences?: Array<{ type: string; url: string; hashes?: Array<{ alg: string; content: string }> }>
      }>
      dependencies: Array<{ ref: string; dependsOn: string[] }>
    } = JSON.parse(readFileSync(join(ROOT, 'sbom.json'), 'utf8'))
    const app = inventory.metadata.component
    expect(app.version).toBe(pkg.version)
    const runtime = inventory.components.find(c => c.name === 'electron' && c.version === pkg.devDependencies.electron)
    expect(runtime).toBeDefined()
    const deps = inventory.dependencies.find(d => d.ref === app['bom-ref'])!.dependsOn
    expect(deps).toContain(runtime!['bom-ref'])
    const locations = new Set<string>()
    for (const c of inventory.components) {
      if (c === runtime) continue
      const path = c.properties?.find(p => p.name === 'cdx:npm:package:path')?.value
      expect(path, c.name).toBeTruthy()
      const entry = lock.packages[path!]!
      expect(entry, path).toBeDefined()
      expect(entry.dev, path).not.toBe(true)
      expect(entry.version, path).toBe(c.version)
      expect(c.scope === 'optional', path).toBe(!!entry.optional)
      const archive = c.externalReferences?.find(r => r.type === 'distribution')
      expect(archive?.url, path).toBe(entry.resolved)
      const digest = archive?.hashes?.find(h => h.alg === 'SHA-512')?.content
      expect(digest, path).toMatch(/^[0-9a-f]{128}$/)
      expect('sha512-' + Buffer.from(digest!, 'hex').toString('base64'), path).toBe(entry.integrity)
      locations.add(path!)
    }
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (path && !entry.dev && !entry.optional) expect(locations.has(path), path).toBe(true)
    }
  })

  it('resolve to the packaged names in a packaged app', () => {
    const extraTo = (pkg.build.extraResources as { to: string }[]).map(e => e.to)
    for (const which of ['license', 'third-party'] as const) {
      const p = licenseFilePath(which, true, '/res', '/app')
      expect(p.startsWith(join('/res'))).toBe(true)
      expect(extraTo).toContain(p.slice(join('/res').length + 1))
    }
  })

  it('resolve to the project files in development', () => {
    expect(existsSync(licenseFilePath('license', false, '/nowhere', ROOT))).toBe(true)
    expect(existsSync(licenseFilePath('third-party', false, '/nowhere', ROOT))).toBe(true)
  })

  it('accepts only the two known documents', () => {
    expect(isLicenseDoc('license')).toBe(true)
    expect(isLicenseDoc('third-party')).toBe(true)
    expect(isLicenseDoc('../../etc/passwd')).toBe(false)
    expect(isLicenseDoc(1)).toBe(false)
  })

  // AUDIT-192: the C code compiled into better_sqlite3.node needs its notices too
  it('include the statically linked SQLite and SQLite3 Multiple Ciphers notices', () => {
    const notices = readFileSync(join(ROOT, 'THIRD_PARTY_LICENSES.txt'), 'utf8')
    const native = readFileSync(join(ROOT, 'scripts', 'native-notices.txt'), 'utf8').trim()
    expect(notices).toContain(native)
    expect(native).toContain('Ulrich Telle')
    expect(native).toContain('May you do good and not evil.')
    expect(readFileSync(join(ROOT, 'scripts', 'third-party-licenses.mjs'), 'utf8')).toContain("'native-notices.txt'")
  })

  it('include the upstream texts omitted from npm archives and both parts of compound licenses', () => {
    const notices = readFileSync(join(ROOT, 'THIRD_PARTY_LICENSES.txt'), 'utf8')
    expect(notices).not.toMatch(/No license file in the package|Copyright \(c\) the package authors/)
    const sections = notices.split(/^-{60}\r?\nPackage: /m).slice(1)
    const byPackage = new Map(sections.map(section => [section.split(/\r?\n/)[0], section]))
    const upstream = (file: string) => readFileSync(join(ROOT, 'scripts', 'notices', file), 'utf8').trim()
    expect(byPackage.get('saxes@5.0.1')).toContain(upstream('saxes-5.0.1.txt'))
    expect(byPackage.get('react-remove-scroll-bar@2.3.8')).toContain(upstream('react-remove-scroll-bar-MIT.txt'))
    expect(byPackage.get('@radix-ui/react-id@1.1.1')).toContain(upstream('radix-ui-MIT.txt'))
    expect(byPackage.get('isarray@1.0.0')).toContain('Copyright (c) 2013 Julian Gruber')
    for (const license of ['MIT', 'CC0']) {
      expect(byPackage.get('type-fest@2.19.0')).toContain(upstream(`type-fest-2.19.0-${license}.txt`))
    }
    const purifier = byPackage.get(`dompurify@${pkg.dependencies.dompurify}`)
    expect(purifier).toContain('Apache License')
    expect(purifier).toContain('Mozilla Public License Version 2.0')
    for (const name of ['pako@1.0.11', 'pako@2.1.0']) {
      const notice = byPackage.get(name)
      expect(notice).toContain('(The MIT License)')
      expect(notice).toContain('(C) 1995-2013 Jean-loup Gailly and Mark Adler')
      expect(notice).toContain('This notice may not be removed or altered from any source distribution.')
    }
  })
})
