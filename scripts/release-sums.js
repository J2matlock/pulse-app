/**
 * release-sums.js — SHA256SUMS.txt for the version being built, and the
 * signed/unsigned check that build-win.js runs before it builds.
 *
 * The sums file is published with the release, so it may list only that
 * version's own files: a line for a file left in dist/ by an earlier build
 * (an older AppImage, say) is dropped even if that file is still there.
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

/** Every file a release of `version` publishes that the sums file covers */
function releaseArtifactNames(version) {
  return [`BaringaSoftPulse-${version}.AppImage`, 'BaringaSoftPulse-x86_64.AppImage', 'PULSE.exe']
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  try {
    let bytesRead
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

/**
 * Adds or replaces `filename`'s line. Other lines stay only when they name
 * another of this version's files that is still in `dist` and still matches.
 * Returns the new hash.
 */
function updateSha256Sums({ dist, version, filePath, filename }) {
  const names = releaseArtifactNames(version)
  if (!names.includes(filename)) {
    throw new Error(`${filename} is not a release file for ${version} (expected one of ${names.join(', ')})`)
  }
  const hex = sha256File(filePath)
  const sumsPath = path.join(dist, 'SHA256SUMS.txt')
  const existing = fs.existsSync(sumsPath)
    ? fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/).filter(Boolean)
    : []
  const byName = new Map()
  for (const line of existing) {
    const match = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i)
    if (!match) continue
    const [, lineHex, name] = match
    if (name === filename || !names.includes(name)) continue
    const onDisk = path.join(dist, name)
    if (!fs.existsSync(onDisk) || sha256File(onDisk) !== lineHex.toLowerCase()) continue
    byName.set(name, `${lineHex.toLowerCase()}  ${name}`)
  }
  byName.set(filename, `${hex}  ${filename}`)
  const lines = names.filter(n => byName.has(n)).map(n => byName.get(n))
  fs.writeFileSync(sumsPath, lines.join('\n') + '\n', 'utf8')
  return hex
}

/**
 * The app's signed/unsigned wording (Security summary, help, update steps) comes
 * from WINDOWS_BUILD_SIGNED in src/shared/buildSigning.ts. A build whose signing
 * doesn't match it would tell IT something untrue, so it doesn't start.
 * Returns the reason, or null when they agree.
 */
function windowsSigningMismatch(signEnabled, buildSigningSource) {
  const m = /WINDOWS_BUILD_SIGNED\s*=\s*(true|false)\b/.exec(buildSigningSource)
  if (!m) return "Pulse couldn't read WINDOWS_BUILD_SIGNED from src/shared/buildSigning.ts."
  const declared = m[1] === 'true'
  if (declared === signEnabled) return null
  return declared
    ? 'WINDOWS_BUILD_SIGNED is true in src/shared/buildSigning.ts, so the app says the build is signed, but this build is not signing (pass --sign or PULSE_SIGN=1, or set it to false).'
    : 'WINDOWS_BUILD_SIGNED is false in src/shared/buildSigning.ts, so the app says the build is unsigned, but this build is signing (set it to true first, or build without --sign).'
}

module.exports = { releaseArtifactNames, sha256File, updateSha256Sums, windowsSigningMismatch }
