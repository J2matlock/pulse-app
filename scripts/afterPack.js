/**
 * afterPack.js — Electron Fuses hardening (security checklist #19).
 * Runs automatically after electron-builder packages the app.
 * Flips fuses in the Electron binary to disable dangerous capabilities.
 */

const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses')
const fs = require('fs')
const path = require('path')

const { Arch } = require('electron-builder')

/** Platforms where electron-builder embeds the asar integrity hash */
function asarIntegritySupported(platform) {
  return platform === 'darwin' || platform === 'win32'
}

// Builder can warn and continue when a resource is missing. Check the final
// files after its filters have run, including the exact addon the app loads.
function assertPackagedResources(resources, platform, arch) {
  const native = `node_modules/better-sqlite3-multiple-ciphers/prebuilds/${platform}-${arch}.node`
  const required = [
    'app.asar', 'icon.png', 'LICENSE.txt', 'THIRD_PARTY_LICENSES.txt', 'TERMS.txt', 'PRIVACY.txt',
    'fonts/OFL.txt', 'fonts/LiberationSans-Regular.ttf', 'fonts/LiberationSans-Italic.ttf', 'fonts/LiberationSans-Bold.ttf',
    `app.asar.unpacked/${native}`,
  ]
  const missing = required.filter(name => {
    const stat = fs.statSync(path.join(resources, name), { throwIfNoEntry: false })
    return !stat?.isFile() || stat.size === 0
  })
  if (missing.length) throw new Error(`Missing or empty packaged files in ${resources}: ${missing.join(', ')}`)
  // A binary metadata file used to pull a whole JS dependency outside ASAR.
  // Only the platform's native SQLite add-on needs a real path on disk.
  const unpacked = path.join(resources, 'app.asar.unpacked')
  for (const name of fs.readdirSync(unpacked, { recursive: true })) {
    const stat = fs.lstatSync(path.join(unpacked, name))
    if (!stat.isDirectory() && (!stat.isFile() || name.split(path.sep).join('/') !== native)) {
      throw new Error(`Unexpected unpacked application file: ${name}`)
    }
  }
}

module.exports = async function afterPack(context) {
  const { electronPlatformName, appOutDir } = context
  const productName = context.packager.appInfo.productFilename

  const executableName = context.packager.platformSpecificBuildOptions?.executableName

  let electronBinary
  if (electronPlatformName === 'darwin') {
    electronBinary = path.join(appOutDir, `${productName}.app`)
  } else if (electronPlatformName === 'win32') {
    electronBinary = path.join(appOutDir, `${productName}.exe`)
  } else {
    // Linux — try executableName first, then productName, then package name
    const candidates = [executableName, productName, context.packager.appInfo.name].filter(Boolean)
    electronBinary = candidates
      .map(name => path.join(appOutDir, name))
      .find(p => fs.existsSync(p))
    if (!electronBinary) {
      throw new Error(`Cannot apply Electron fuses: no executable found in ${appOutDir}`)
    }
  }

  assertPackagedResources(context.packager.getResourcesDir(appOutDir), electronPlatformName, Arch[context.arch])
  console.log(`Flipping Electron fuses in: ${electronBinary}`)

  await flipFuses(electronBinary, {
    version: FuseVersion.V1,
    // Prevent ELECTRON_RUN_AS_NODE from turning the app into a plain Node process
    [FuseV1Options.RunAsNode]: false,
    // Encrypt cookies at rest
    [FuseV1Options.EnableCookieEncryption]: true,
    // Prevent --inspect from attaching a debugger to the packaged app
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    // Only load app code from the ASAR archive — prevents code injection via loose files
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    // Prevent NODE_OPTIONS env var from modifying the Electron runtime
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    // Prevent file:// protocol from gaining extra privileges
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    // Refuse to start if app.asar was changed after packaging (AUDIT-094/186).
    // electron-builder embeds the asar hash only on Windows and macOS; Electron
    // has no asar integrity check on Linux, so the fuse stays off there.
    // Before shipping a release, test-launch it on Windows AND macOS: if the
    // hash isn't embedded, this fuse stops the app from starting at all.
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: asarIntegritySupported(electronPlatformName),
    // Flipping fuses breaks the ad-hoc signature of an unsigned Apple Silicon
    // build, and macOS won't launch it. Re-sign ad hoc (real signing comes later).
    resetAdHocDarwinSignature: electronPlatformName === 'darwin' && context.arch === Arch.arm64,
  })

  console.log(`Electron fuses applied successfully (asar integrity ${asarIntegritySupported(electronPlatformName) ? 'on' : 'off'} for ${electronPlatformName}).`)
}

module.exports.asarIntegritySupported = asarIntegritySupported
module.exports.assertPackagedResources = assertPackagedResources
