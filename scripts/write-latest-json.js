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

const TOKEN_MAP = {
  '{list:many}': 'lists',
  '{list}': 'list',
  '{a list}': 'a list',
  '{record:many}': 'records',
  '{a record}': 'a record',
  '{record}': 'record',
  '{Activity:many}': 'Notes',
  '{activity:many}': 'notes',
  '{a activity}': 'a note',
  '{activity}': 'note',
  '{appointment:many}': 'appointments',
  '{contact:many}': 'contacts',
}

function replaceVocabTokens(text) {
  let out = text
  for (const [token, replacement] of Object.entries(TOKEN_MAP)) {
    out = out.split(token).join(replacement)
  }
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

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const version = String(pkg.version || '').trim()
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid package.json version: ${version}`)
  }

  const modalSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'components', 'shared', 'WhatsNewModal.tsx'),
    'utf8',
  )
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const entryMatch = modalSrc.match(
    new RegExp(`version:\\s*['"]${escaped}['"][\\s\\S]*?items:\\s*\\[([\\s\\S]*?)\\n\\s*\\]`),
  )
  if (!entryMatch) {
    throw new Error(`Could not find WhatsNewModal release entry for version ${version}`)
  }

  const items = []
  const itemRe = /^\s*'((?:\\'|[^'])*)'\s*,?\s*$/gm
  let m
  while ((m = itemRe.exec(entryMatch[1])) !== null) {
    const raw = m[1].replace(/\\'/g, "'")
    items.push(`- ${replaceVocabTokens(raw)}`)
  }
  if (items.length === 0) {
    throw new Error(`No items parsed from WhatsNewModal for version ${version}`)
  }

  const releaseBase = `https://github.com/J2matlock/pulse-releases/releases/download/v${version}`
  const manifest = {
    version,
    downloadUrl: `${releaseBase}/PULSE.exe`,
    downloads: {
      win: `${releaseBase}/PULSE.exe`,
      linux: `${releaseBase}/BaringaSoftPulse-${version}.AppImage`,
    },
    releaseNotes: items.join('\n'),
  }

  const outPath = parseOutArg(process.argv.slice(2))
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log(`Wrote ${outPath} (version=${version}, ${items.length} release note items).`)
}

main()
