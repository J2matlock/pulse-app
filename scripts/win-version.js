/**
 * win-version.js — the four-number version Windows keeps in an .exe's
 * version resource. Inno Setup's VersionInfoVersion accepts only digits and
 * dots, so a pre-release such as 4.0.1-beta.1 is written as 4.0.1.0 (the text
 * version still shows the full one).
 */
const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const { sha256File } = require('./release-sums')

function numericWindowsVersion(version) {
  const core = String(version).trim().split(/[-+]/)[0]
  const parts = core.split('.').map(p => (/^\d+$/.test(p) ? String(Math.min(Number(p), 65535)) : '0'))
  while (parts.length < 4) parts.push('0')
  return parts.slice(0, 4).join('.')
}

// Two builds of a release candidate can share a version. Compare a stamp
// computed at build time so a USB launch doesn't have to hash hundreds of MB.
function windowsPayloadHash(dir) {
  const hash = createHash('sha256')
  // Sort the portable names. Sorting before replacing backslashes can give
  // the same files a different stamp when built on Windows.
  const names = fs.readdirSync(dir, { recursive: true }).map(name => name.split(path.sep).join('/'))
  for (const file of names.sort()) {
    const full = path.join(dir, file)
    if (fs.statSync(full).isFile()) {
      // Inno Setup under Wine can omit dotfiles. Never certify a payload
      // if the launcher could silently leave some of its inputs behind.
      if (file.split('/').some(part => part.startsWith('.'))) throw new Error(`Hidden file in Windows payload: ${file}`)
      hash.update(file).update('\0').update(sha256File(full))
    }
  }
  return hash.digest('hex')
}

module.exports = { numericWindowsVersion, windowsPayloadHash }
