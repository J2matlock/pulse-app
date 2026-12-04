#!/usr/bin/env node
/**
 * build-win.js — Cross-compile Windows launcher from Linux.
 *
 * Produces PULSE.exe — a lightweight launcher that extracts the Electron app
 * on first run (with progress bar) and launches directly on subsequent runs.
 *
 * Steps:
 *   1. electron-vite build (creates out/)
 *   2. Create staging dir with out/, package.json, package-lock.json and
 *      production node_modules (npm ci, so versions match the lock)
 *   3. Check the Windows binary that better-sqlite3-multiple-ciphers bundles
 *      (Node-API, so it works with any Electron version; nothing to download)
 *   4. Run electron-builder --win (produces win-unpacked/ directory)
 *   5. Verify win-unpacked directory
 *   6. Package win-unpacked into PULSE.exe launcher via Inno Setup
 *   7. Clean up staging dir
 *
 * Free and open source under GPL-3.0-only. Releases ship unsigned by default
 * alongside SHA256SUMS.txt (Windows SmartScreen may show "More info → Run anyway"
 * on first launch); pass --sign (or set PULSE_SIGN=1) only if Azure signing is configured.
 * The build stops unless that matches WINDOWS_BUILD_SIGNED in src/shared/buildSigning.ts,
 * which decides what the app and the public documents say about signing.
 *
 * Requires: Inno Setup 6 (native on Windows, or under Wine on Linux)
 *   Install on Linux: bash scripts/setup-innosetup.sh
 */
const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { updateSha256Sums: updateReleaseSums, windowsSigningMismatch } = require('./release-sums')
const { writeStagingPackage, STAGING_INSTALL_CMD, assertStagedDepsMatchLock } = require('./staging-deps')
const { numericWindowsVersion } = require('./win-version')

const ROOT = path.resolve(__dirname, '..')
const STAGING = path.join(ROOT, '.build-staging')
const DIST = path.join(ROOT, 'dist')
const SIGN_ENABLED = process.argv.includes('--sign') || process.env.PULSE_SIGN === '1'

function run(cmd, opts = {}) {
  console.log(`\n> ${cmd}`)
  execSync(cmd, { stdio: 'inherit', cwd: ROOT, ...opts })
}

function runQuiet(cmd, opts = {}) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8', ...opts }).trim()
}

function dirSizeBytes(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      total += dirSizeBytes(full)
    } else if (entry.isFile()) {
      total += fs.statSync(full).size
    }
  }
  return total
}

function formatDirSizeMb(dir) {
  return `${(dirSizeBytes(dir) / 1024 / 1024).toFixed(1)} MB`
}

function updateSha256Sums(filePath, filename) {
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  const hex = updateReleaseSums({ dist: DIST, version, filePath, filename })
  console.log(`[build-win] SHA-256 (${filename}): ${hex}`)
}

function validateSigningSetup() {
  try {
    execSync('java -version', { stdio: 'pipe' })
  } catch {
    console.error('[build-win] ERROR: Signing enabled (--sign) but Java is not found on PATH.')
    process.exit(1)
  }

  const jsignJar = process.env.JSIGN_JAR || path.join(ROOT, 'scripts', 'jsign.jar')
  if (!fs.existsSync(jsignJar)) {
    console.error(`[build-win] ERROR: Signing enabled (--sign) but jsign JAR not found at: ${jsignJar}`)
    process.exit(1)
  }

  const hasServicePrincipal = Boolean(
    process.env.AZURE_TENANT_ID && process.env.AZURE_CLIENT_ID && process.env.AZURE_CLIENT_SECRET
  )
  if (!hasServicePrincipal) {
    try {
      execSync('az account get-access-token --resource https://codesigning.azure.net --query accessToken -o tsv', { stdio: 'pipe' })
    } catch {
      console.error('[build-win] ERROR: Signing enabled (--sign) but Azure credentials are unavailable (set AZURE_TENANT_ID/AZURE_CLIENT_ID/AZURE_CLIENT_SECRET or run az login).')
      process.exit(1)
    }
  }
  console.log('[build-win] Signing prerequisites verified.')
}

// The app tells IT whether the .exe is signed (src/shared/buildSigning.ts); the build must match
const signingMismatch = windowsSigningMismatch(
  SIGN_ENABLED,
  fs.readFileSync(path.join(ROOT, 'src', 'shared', 'buildSigning.ts'), 'utf8'),
)
if (signingMismatch) {
  console.error(`[build-win] ERROR: ${signingMismatch}`)
  process.exit(1)
}

if (SIGN_ENABLED) {
  validateSigningSetup()
}

// ---------- cleanup from prior run ----------
if (fs.existsSync(STAGING)) {
  console.log('[build-win] Cleaning prior staging dir...')
  fs.rmSync(STAGING, { recursive: true, force: true })
}
// Remove stale exe files from dist/ (keeps non-exe files like yaml/yml)
if (fs.existsSync(DIST)) {
  const staleExes = fs.readdirSync(DIST).filter(f => f.endsWith('.exe'))
  for (const f of staleExes) {
    fs.unlinkSync(path.join(DIST, f))
    console.log(`[build-win] Removed stale: ${f}`)
  }
}

// ---------- step 1: electron-vite build ----------
console.log('\n=== Step 1: electron-vite build ===')
run('npx electron-vite build')

// ---------- step 2: create staging directory ----------
console.log('\n=== Step 2: Create staging directory ===')
fs.mkdirSync(STAGING, { recursive: true })

// Copy out/ (the bundled app)
fs.cpSync(path.join(ROOT, 'out'), path.join(STAGING, 'out'), { recursive: true })

// Copy build/ assets (icons etc.)
fs.cpSync(path.join(ROOT, 'build'), path.join(STAGING, 'build'), { recursive: true })

// Copy afterPack script
fs.mkdirSync(path.join(STAGING, 'scripts'), { recursive: true })
fs.copyFileSync(
  path.join(ROOT, 'scripts', 'afterPack.js'),
  path.join(STAGING, 'scripts', 'afterPack.js')
)

// Read the real package.json
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

// Minimal package.json + package-lock.json + license files for electron-builder
writeStagingPackage(ROOT, STAGING, pkg, {
  npmRebuild: false, // we already have the right binary
})

// Install production deps in the staging directory (clean, small tree), at
// exactly the versions in package-lock.json
console.log('[build-win] Installing production dependencies in staging...')
run(STAGING_INSTALL_CMD, { cwd: STAGING })
assertStagedDepsMatchLock(ROOT, STAGING)

// ---------- step 3: check the Windows native binary in staging ----------
console.log('\n=== Step 3: Check Windows native binary ===')
// package.json build.win.files leaves the other platforms' binaries out of the app
const stagingSqlite = path.join(STAGING, 'node_modules', 'better-sqlite3-multiple-ciphers')
const nativeWin = path.join(stagingSqlite, 'prebuilds', 'win32-x64.node')
if (!fs.existsSync(nativeWin)) {
  console.error(`[build-win] ERROR: ${nativeWin} is missing`)
  process.exit(1)
}

// Verify it's a PE32+ x64 binary (pure Node — works on Linux and Windows)
const nativeBuf = fs.readFileSync(nativeWin)
const peOffset = nativeBuf.length > 0x100 ? nativeBuf.readUInt32LE(0x3c) : -1
const isPe32PlusX64 =
  nativeBuf.length > 0x100 &&
  nativeBuf.readUInt16LE(0) === 0x5a4d &&
  peOffset + 26 <= nativeBuf.length &&
  nativeBuf.readUInt32LE(peOffset) === 0x00004550 &&
  nativeBuf.readUInt16LE(peOffset + 4) === 0x8664 &&
  nativeBuf.readUInt16LE(peOffset + 24) === 0x020b
if (!isPe32PlusX64) {
  console.error('[build-win] ERROR: Native binary is not PE32+ x64!')
  process.exit(1)
}
console.log('[build-win] Windows native binary verified (PE32+ x64)')

// Check staging node_modules size
console.log(`[build-win] Staging node_modules: ${formatDirSizeMb(path.join(STAGING, 'node_modules'))}`)

// ---------- step 4: run electron-builder ----------
console.log('\n=== Step 4: electron-builder --win ===')

// Copy @electron/fuses into staging node_modules (needed by afterPack.js)
const fusesSource = path.join(ROOT, 'node_modules', '@electron', 'fuses')
const fusesDest = path.join(STAGING, 'node_modules', '@electron', 'fuses')
if (fs.existsSync(fusesSource)) {
  fs.mkdirSync(path.join(STAGING, 'node_modules', '@electron'), { recursive: true })
  fs.cpSync(fusesSource, fusesDest, { recursive: true })
  // Also copy its dependency node-int64 if needed
  const nodeInt64Src = path.join(ROOT, 'node_modules', 'node-int64')
  const nodeInt64Dest = path.join(STAGING, 'node_modules', 'node-int64')
  if (fs.existsSync(nodeInt64Src) && !fs.existsSync(nodeInt64Dest)) {
    fs.cpSync(nodeInt64Src, nodeInt64Dest, { recursive: true })
  }
}

const electronVersion = require('electron/package.json').version
// Run from the staging dir: electron-builder 26.17+ refuses hook paths (afterPack) outside the working directory
const builderCli = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js')
run(`node "${builderCli}" --win --dir --project "${STAGING}" -c.electronVersion=${electronVersion}`, { cwd: STAGING })

// ---------- step 5: verify win-unpacked ----------
console.log('\n=== Step 5: Verify win-unpacked ===')
const stagingDist = path.join(STAGING, 'dist')
const winUnpacked = path.join(stagingDist, 'win-unpacked')
if (!fs.existsSync(winUnpacked)) {
  console.error('[build-win] ERROR: win-unpacked directory not found!')
  console.error('[build-win] Expected at:', winUnpacked)
  process.exit(1)
}
console.log(`[build-win] win-unpacked: ${formatDirSizeMb(winUnpacked)}`)

if (SIGN_ENABLED) {
  const innerExe = path.join(winUnpacked, `${pkg.build?.productName || 'Pulse by BaringaSoft'}.exe`)
  if (!fs.existsSync(innerExe)) {
    console.error(`[build-win] ERROR: inner executable not found for signing: ${innerExe}`)
    process.exit(1)
  }
  const unpackedNative = path.join(
    winUnpacked,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'better-sqlite3-multiple-ciphers',
    'prebuilds',
    'win32-x64.node'
  )
  if (!fs.existsSync(unpackedNative)) {
    console.error(`[build-win] ERROR: unpacked native addon not found for signing: ${unpackedNative}`)
    process.exit(1)
  }
  console.log('\n=== Step 5b: Sign inner application executable and native addon ===')
  run(`node "${path.join(ROOT, 'scripts', 'sign-exe.js')}" "${innerExe}"`)
  run(`node "${path.join(ROOT, 'scripts', 'sign-exe.js')}" "${unpackedNative}"`)
} else {
  console.log('[build-win] Building unsigned release (default; pass --sign or PULSE_SIGN=1 only if Azure signing is configured).')
}

// ---------- step 6: create launcher with Inno Setup ----------
console.log('\n=== Step 6: Create launcher with Inno Setup ===')
fs.mkdirSync(DIST, { recursive: true })

// Convert Linux path to Wine Z: path
function winPath(p) {
  if (process.platform === 'win32') return p
  return 'Z:' + p.split('/').join('\\')
}

// Find ISCC.exe
let isccCmd = null
if (process.platform === 'win32') {
  const winPaths = [
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
    ...(process.env.LOCALAPPDATA
      ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe')]
      : []),
  ]
  for (const p of winPaths) {
    if (fs.existsSync(p)) { isccCmd = `"${p}"`; break }
  }
  if (!isccCmd) {
    try { runQuiet('where ISCC'); isccCmd = 'ISCC' } catch {}
  }
} else {
  const winePaths = [
    path.join(process.env.HOME, '.wine/drive_c/Program Files (x86)/Inno Setup 6/ISCC.exe'),
    path.join(process.env.HOME, '.wine/drive_c/Program Files/Inno Setup 6/ISCC.exe'),
  ]
  for (const p of winePaths) {
    if (fs.existsSync(p)) {
      isccCmd = `wine "${winPath(p)}"`
      break
    }
  }
}

if (!isccCmd) {
  console.error('[build-win] ERROR: Inno Setup (ISCC.exe) not found!')
  console.error('[build-win] Install it:')
  console.error('  bash scripts/setup-innosetup.sh')
  process.exit(1)
}

console.log(`[build-win] Using ISCC: ${isccCmd}`)

const issScript = path.join(ROOT, 'scripts', 'pulse-launcher.iss')
// What Explorer shows under PULSE.exe → Properties → Details (no shell quotes allowed in them)
const launcherDetails = {
  AppProductName: pkg.build?.productName || 'Pulse by BaringaSoft',
  AppPublisher: (typeof pkg.author === 'object' ? pkg.author?.name : pkg.author) || 'BaringaSoft',
  AppCopyright: pkg.build?.copyright || '',
}
for (const [name, value] of Object.entries(launcherDetails)) {
  if (/["%]/.test(value)) {
    console.error(`[build-win] ERROR: ${name} can't contain " or %: ${value}`)
    process.exit(1)
  }
}
const defines = [
  `/DAppVersion=${pkg.version}`,
  `/DAppNumericVersion=${numericWindowsVersion(pkg.version)}`,
  ...Object.entries(launcherDetails).map(([name, value]) => `/D${name}="${value}"`),
  `/DSourcePath="${winPath(winUnpacked)}"`,
  `/DOutputDir="${winPath(DIST)}"`,
  `/DIconPath="${winPath(path.join(ROOT, 'build', 'icon.ico'))}"`,
].join(' ')

run(`${isccCmd} ${defines} "${winPath(issScript)}"`)

// Verify PULSE.exe was created
const launcherExe = path.join(DIST, 'PULSE.exe')
if (!fs.existsSync(launcherExe)) {
  console.error('[build-win] ERROR: PULSE.exe was not created!')
  process.exit(1)
}
const launcherSize = fs.statSync(launcherExe).size
console.log(`[build-win] Launcher created: PULSE.exe (${(launcherSize / 1024 / 1024).toFixed(1)} MB)`)

if (SIGN_ENABLED) {
  console.log('\n=== Step 6b: Sign PULSE.exe launcher ===')
  try {
    run(`node "${path.join(ROOT, 'scripts', 'sign-exe.js')}" "${launcherExe}"`)
  } catch (err) {
    try { fs.unlinkSync(launcherExe) } catch {}
    throw err
  }
}

updateSha256Sums(launcherExe, 'PULSE.exe')

// ---------- step 7: cleanup + restore ----------
console.log('\n=== Step 7: Cleanup ===')
fs.rmSync(STAGING, { recursive: true, force: true })
console.log('[build-win] Staging directory removed')

console.log('\n=== Build complete! ===')
// List output
if (fs.existsSync(DIST)) {
  const artifacts = fs.readdirSync(DIST).filter(f => f.endsWith('.exe') && !f.startsWith('win-'))
  for (const a of artifacts) {
    const size = fs.statSync(path.join(DIST, a)).size
    console.log(`  ${a} (${(size / 1024 / 1024).toFixed(1)} MB)`)
  }
  console.log('\n  Users download PULSE.exe — first launch extracts, subsequent launches are instant.')
}
