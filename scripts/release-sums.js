/**
 * release-sums.js — SHA256SUMS.txt for the version being built, and the
 * signed/unsigned check that build-win.js runs before it builds.
 *
 * The short filenames are reused across releases. Never inherit a digest
 * from another run, even when the version and bytes on disk still match.
 */
const crypto = require('crypto')
const fs = require('fs')

/** Every file a release of `version` publishes that the sums file covers */
function releaseArtifactNames(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Invalid release version.')
  return [`BaringaSoftPulse-${version}.AppImage`, 'BaringaSoftPulse-x86_64.AppImage', 'PULSE.exe']
}

function sha256Descriptor(fd) {
  const hash = crypto.createHash('sha256')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  let bytesRead
  while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
    hash.update(buf.subarray(0, bytesRead))
  }
  return hash.digest('hex')
}

function sha256File(filePath) {
  const fd = fs.openSync(filePath, 'r')
  try {
    return sha256Descriptor(fd)
  } finally {
    fs.closeSync(fd)
  }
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

module.exports = { releaseArtifactNames, sha256File, sha256Descriptor, windowsSigningMismatch }
