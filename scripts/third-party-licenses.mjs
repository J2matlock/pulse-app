// Regenerates the dependency documents for IT reviewers:
//   sbom.json                 CycloneDX 1.6 SBOM of what ships (production deps + Electron)
//   licenses.txt              one line per package, with a count per license
//   THIRD_PARTY_LICENSES.txt  every package's license text
//
//   npm run licenses
//
// Run after dependencies change (see the pre-release skill), with node_modules
// installed from package-lock.json. The site build copies these three files into docs/.
import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CYCLONEDX = '@cyclonedx/cyclonedx-npm@6.0.1'
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

const readJson = f => JSON.parse(readFileSync(f, 'utf-8'))

const app = readJson(join(root, 'package.json'))

// ── Packages that ship ───────────────────────────────────────────────
// Production dependencies, plus Electron: it's a devDependency for
// electron-builder, but its runtime is inside every build.
// `npm query .prod` lists every installed production package, including
// optional and deduped ones that a walk of `npm ls` can miss.
const prod = JSON.parse(execFileSync(npm, ['query', '.prod'], { cwd: root, maxBuffer: 64 << 20 }).toString())
const pkgs = new Map()
for (const p of prod) {
  if (!p.location) continue // the app itself
  const key = `${p.name}@${p.version}`
  if (!pkgs.has(key)) pkgs.set(key, { name: p.name, version: p.version, path: p.path })
}
const electronDir = join(root, 'node_modules', 'electron')
const electron = readJson(join(electronDir, 'package.json'))
pkgs.set(`electron@${electron.version}`, { name: 'electron', version: electron.version, path: electronDir })

function licenseOf(dir) {
  const p = readJson(join(dir, 'package.json'))
  const lic = p.license ?? p.licenses
  const id = typeof lic === 'string' ? lic
    : Array.isArray(lic) ? lic.map(l => l.type ?? l).join(' OR ')
    : lic?.type ?? 'UNKNOWN'
  const repo = typeof p.repository === 'string' ? p.repository : p.repository?.url ?? p.homepage ?? ''
  const key = `${p.name}@${p.version}`
  const files = readdirSync(dir).filter(f => /^(licen[cs]e|copying)(\.|-|$)/i.test(f)).sort()
  const texts = files.map(file => readFileSync(join(dir, file), 'utf8').trim())
  if (!texts.length && key === 'isarray@1.0.0') {
    const section = readFileSync(join(dir, 'README.md'), 'utf8').split('## License')[1]
    texts.push(section?.trim().replaceAll('&lt;', '<').replaceAll('&gt;', '>'))
  }
  if (!texts.length) {
    for (const file of upstream.get(key) ?? []) {
      texts.push(readFileSync(join(root, 'scripts', 'notices', file), 'utf8').trim())
    }
  }
  if (!texts.length || texts.some(text => !text)) throw new Error(`Missing license text for ${key}`)
  // The package's root license only covers the MIT part of MIT AND Zlib.
  if (p.name === 'pako' && id.includes('Zlib')) {
    const source = readFileSync(join(dir, 'lib', 'zlib', 'deflate.js'), 'utf8')
    const header = source.match(/^\/\/ \(C\) [^\n]*(?:\n\/\/[^\n]*)*/m)?.[0]
    if (!header?.includes('This notice may not be removed or altered')) {
      throw new Error(`Review the Zlib notice in ${key}`)
    }
    texts.push(header.replace(/^\/\/ ?/gm, ''))
  }
  const text = texts.join('\n\n').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '')
  return { id, repo: repo.replace(/^git\+/, '').replace(/\.git$/, ''), text }
}

// These npm archives omit upstream license files. Keep exact copies here
// so a new version needs review and generation never fetches notices.
const upstream = new Map([
  // https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE
  ...[
    'react-compose-refs@1.1.2', 'react-context@1.1.2', 'react-id@1.1.1',
    'react-use-callback-ref@1.1.1', 'react-use-escape-keydown@1.1.1', 'react-use-layout-effect@1.1.1',
  ].map(key => ['@radix-ui/' + key, ['radix-ui-MIT.txt']]),
  // 2.3.8 declares MIT. Upstream first published its text after that release.
  // https://github.com/theKashey/react-remove-scroll-bar/blob/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE
  ['react-remove-scroll-bar@2.3.8', ['react-remove-scroll-bar-MIT.txt']],
  // https://github.com/lddubeau/saxes/blob/v5.0.1/LICENSE
  ['saxes@5.0.1', ['saxes-5.0.1.txt']],
  // https://github.com/sindresorhus/type-fest/tree/v2.19.0 (license-mit and license-cc0)
  ['type-fest@2.19.0', ['type-fest-2.19.0-MIT.txt', 'type-fest-2.19.0-CC0.txt']],
])

// Notices for C code compiled into better_sqlite3.node (SQLite, SQLite3
// Multiple Ciphers and its components). npm metadata can't see these.
const NATIVE_NOTICES = readFileSync(join(root, 'scripts', 'native-notices.txt'), 'utf-8').trim()

const list = [...pkgs.values()]
  .map(p => ({ ...p, ...licenseOf(p.path) }))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

// ── licenses.txt ─────────────────────────────────────────────────────
const counts = {}
for (const p of list) counts[p.id] = (counts[p.id] ?? 0) + 1
const date = new Date().toISOString().slice(0, 10)
writeFileSync(join(root, 'licenses.txt'), [
  `Pulse by BaringaSoft ${app.version} — third-party license summary (${date})`,
  `Pulse itself is licensed under ${app.license} (see LICENSE).`,
  `${list.length} packages ship with Pulse (production dependencies and the Electron runtime).`,
  'Compiled into better-sqlite3-multiple-ciphers: SQLite (public domain) and SQLite3 Multiple Ciphers (MIT) with its components; notices are at the end of THIRD_PARTY_LICENSES.txt.',
  '',
  'Licenses:',
  ...Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id, n]) => `  ${String(n).padStart(4)}  ${id}`),
  '',
  'Packages:',
  ...list.map(p => `  ${p.name}@${p.version} — ${p.id}${p.repo ? ` — ${p.repo}` : ''}`),
  '',
].join('\n'))

// ── THIRD_PARTY_LICENSES.txt ─────────────────────────────────────────
const rule = '-'.repeat(60)
writeFileSync(join(root, 'THIRD_PARTY_LICENSES.txt'), [
  'THIRD-PARTY SOFTWARE LICENSES',
  '='.repeat(60),
  '',
  `Pulse by BaringaSoft ${app.version} includes the following third-party software.`,
  "Each package's license is reproduced below. Electron also bundles Chromium",
  'and Node.js; their licenses ship with the app as LICENSES.chromium.html.',
  '',
  ...list.flatMap(p => [
    rule,
    `Package: ${p.name}@${p.version}`,
    `License: ${p.id}`,
    ...(p.repo ? [`Repository: ${p.repo}`] : []),
    '',
    p.text,
    '',
  ]),
  '='.repeat(60),
  NATIVE_NOTICES,
  // Not an npm package: the font PDFs use for names outside Windows-1252 (build/fonts)
  rule,
  'Font: Liberation Sans 2.1.5 (build/fonts, shipped as resources/fonts)',
  'License: OFL-1.1',
  'Repository: https://github.com/liberationfonts/liberation-fonts',
  '',
  readFileSync(join(root, 'build', 'fonts', 'OFL.txt'), 'utf-8').trim(),
  '',
].join('\n'))

// ── sbom.json ────────────────────────────────────────────────────────
execFileSync(npx, ['--yes', CYCLONEDX, '--omit', 'dev', '--spec-version', '1.6', '--flatten-components', '--output-reproducible',
  '--output-format', 'JSON', '--output-file', 'sbom.json'], { cwd: root, stdio: 'inherit' })
const sbom = readJson(join(root, 'sbom.json'))
// npm ls can omit integrity and optional flags on an existing install. Use the locked archive
// at this exact path, including nested copies of the same package.
const lock = readJson(join(root, 'package-lock.json')).packages
for (const component of sbom.components) {
  const location = component.properties?.find(p => p.name === 'cdx:npm:package:path')?.value?.replaceAll('\\', '/')
  const entry = lock[location]
  const archive = component.externalReferences?.find(r => r.type === 'distribution')
  if (!entry || entry.dev || !archive || archive.url !== entry.resolved || component.version !== entry.version
    || !entry.integrity?.startsWith('sha512-')) throw new Error(`No matching locked archive for ${location}`)
  const content = Buffer.from(entry.integrity.slice('sha512-'.length), 'base64').toString('hex')
  if (content.length !== 128 || archive.hashes?.some(h => h.alg === 'SHA-512' && h.content !== content)) {
    throw new Error(`Unexpected archive integrity for ${location}`)
  }
  if (entry.optional) component.scope = 'optional'
  archive.hashes = [{ alg: 'SHA-512', content }]
  archive.comment = 'npm archive URL and SHA-512 from package-lock.json'
}
if (!sbom.components.some(c => c.name === 'electron')) {
  sbom.components.push({
    type: 'framework',
    name: 'electron',
    version: electron.version,
    'bom-ref': `pkg:npm/electron@${electron.version}`,
    purl: `pkg:npm/electron@${electron.version}`,
    licenses: [{ license: { id: licenseOf(electronDir).id } }],
    description: 'Application runtime (Chromium and Node.js), bundled into every build',
  })
}
// Electron is included by the packager. Its npm installer is a development
// tool, so its tarball digest does not describe the bundled browser runtime.
const runtime = sbom.components.find(c => c.name === 'electron')
const appDeps = sbom.dependencies.find(d => d.ref === sbom.metadata.component['bom-ref'])
if (!appDeps.dependsOn.includes(runtime['bom-ref'])) appDeps.dependsOn.push(runtime['bom-ref'])
sbom.metadata.timestamp = new Date().toISOString()
writeFileSync(join(root, 'sbom.json'), JSON.stringify(sbom, null, 2) + '\n')

// The SBOM and the license files must describe the same packages
const purlName = c => (c.group ? `${c.group}/` : '') + c.name + '@' + c.version
const inSbom = new Set(sbom.components.map(purlName))
const notInSbom = list.map(p => `${p.name}@${p.version}`).filter(k => !inSbom.has(k))
const notInList = [...inSbom].filter(k => !pkgs.has(k))
if (notInSbom.length || notInList.length) {
  console.warn(`SBOM and license list differ. Only in licenses: ${notInSbom.join(', ') || '-'}. Only in SBOM: ${notInList.join(', ') || '-'}`)
  process.exitCode = 1
}

console.log(`${list.length} packages; ${Object.keys(counts).length} licenses; SBOM ${sbom.components.length} components`)
