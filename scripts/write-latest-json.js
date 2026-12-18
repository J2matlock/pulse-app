#!/usr/bin/env node
/**
 * Generate latest.json for the in-app update checker (src/main/ipc/ipc-app.ts).
 * Reads version from package.json and release notes from WhatsNewModal.tsx.
 *
 * Usage:
 *   node scripts/write-latest-json.js [--out dist/latest.json]
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

// Use the actual release entries and the same neutral terms as a new workspace.
// Parsing JSX by line or keeping a second dictionary can omit notes or break a release.
const tsRequire = require('tsx/cjs/api').require
const { RELEASES } = tsRequire('../src/renderer/components/shared/WhatsNewModal.tsx', __filename)
const { fillVocab, GENERIC_VOCAB } = tsRequire('../src/shared/vocab.ts', __filename)

function replaceVocabTokens(text) {
  const out = fillVocab(text, GENERIC_VOCAB)
  const leftover = out.match(/\{[^{}]+\}/)
  if (leftover) {
    throw new Error(`Unmapped vocab token in WhatsNewModal item: ${leftover[0]} (${text})`)
  }
  return out
}

function parseOutArg(argv) {
  const idx = argv.indexOf('--out')
  if (idx !== -1) {
    const val = argv[idx + 1]
    if (!val) throw new Error('--out requires a file path argument')
    return path.resolve(val)
  }
  return path.join(ROOT, 'dist', 'latest.json')
}

function releaseManifest() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const version = String(pkg.version || '').trim()
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid package.json version: ${version}`)
  }

  const entry = RELEASES.find(r => r.version === version)
  if (!entry?.items.length) {
    throw new Error(`Could not find WhatsNewModal release notes for version ${version}`)
  }
  const items = entry.items.map(item => `- ${replaceVocabTokens(item)}`)

  const releaseBase = `https://github.com/J2matlock/pulse-releases/releases/download/v${version}`
  return {
    version,
    downloadUrl: `${releaseBase}/PULSE.exe`,
    downloads: {
      win: `${releaseBase}/PULSE.exe`,
      linux: `${releaseBase}/BaringaSoftPulse-${version}.AppImage`,
    },
    releaseNotes: items.join('\n'),
  }
}

function manifestText(manifest) {
  return JSON.stringify(manifest, null, 2) + '\n'
}

function main() {
  const manifest = releaseManifest()
  const outPath = parseOutArg(process.argv.slice(2))
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, manifestText(manifest), 'utf8')
  console.log(`Wrote ${outPath} (version=${manifest.version}).`)
}

if (require.main === module) main()
module.exports = { releaseManifest, manifestText }
