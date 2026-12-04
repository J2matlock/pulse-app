/**
 * win-version.js — the four-number version Windows keeps in an .exe's
 * version resource. Inno Setup's VersionInfoVersion accepts only digits and
 * dots, so a pre-release such as 4.0.1-beta.1 is written as 4.0.1.0 (the text
 * version still shows the full one).
 */
function numericWindowsVersion(version) {
  const core = String(version).trim().split(/[-+]/)[0]
  const parts = core.split('.').map(p => (/^\d+$/.test(p) ? String(Math.min(Number(p), 65535)) : '0'))
  while (parts.length < 4) parts.push('0')
  return parts.slice(0, 4).join('.')
}

module.exports = { numericWindowsVersion }
