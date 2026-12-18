#!/usr/bin/env node
/**
 * Offline verification of the files selected for publication. Other packaging
 * output (such as linux-unpacked/) is never used as a release asset.
 * Usage: npm run verify:release [-- --dist /path/to/dist --require-source]
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const { execFileSync } = require('child_process')
const { releaseArtifactNames, sha256Descriptor } = require('./release-sums')

const SOURCE = 'RELEASE-SOURCE.json'
const ROOT = path.resolve(__dirname, '..')

// A source archive may sit inside an unrelated checkout. Never attribute
// its build to the parent repository or to a dirty working tree.
function cleanRevision(root = ROOT) {
  if (!fs.existsSync(path.join(root, '.git'))) return null
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  try {
    const [top, head] = git('rev-parse', '--show-toplevel', '--verify', 'HEAD').split(/\r?\n/)
    if (path.relative(root, top) || !/^[a-f0-9]{40}$/.test(head)) return null
    return git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none') ? null : head
  } catch {
    return null
  }
}

// This local record prevents accidental release mix-ups. It is not a signature.
function sourceReceipt(commit, sums) {
  const checksums = createHash('sha256').update(sums).digest('hex')
  return Buffer.from(JSON.stringify({ commit, checksums }, null, 2) + '\n')
}

function readReleaseFile(dir, name, read, limit = Infinity) {
  const file = path.join(dir, name)
  const before = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!before?.isFile() || !before.size || before.size > limit) {
    throw new Error(`${name} must be a nonempty regular file within its size limit. Check for missing files and links.`)
  }
  // Check the opened file as well as its path. O_NOFOLLOW is unavailable on Windows.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
      throw new Error(`${name} changed while opening it.`)
    }
    const value = read(fd)
    const after = fs.lstatSync(file)
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino ||
        after.size !== opened.size || after.ctimeMs !== opened.ctimeMs) {
      throw new Error(`${name} changed during verification.`)
    }
    return value
  } finally {
    fs.closeSync(fd)
  }
}

function releaseDirectory(dist) {
  const dir = path.resolve(dist)
  if (!fs.lstatSync(dir).isDirectory() || path.relative(dir, fs.realpathSync.native(dir))) {
    throw new Error('Choose a release directory without symbolic links.')
  }
  return dir
}

function verifyRelease(dist, { requireSource = false, root = ROOT } = {}) {
  const { releaseManifest, manifestText } = require('./write-latest-json')
  const dir = releaseDirectory(dist)
  const manifest = releaseManifest()
  // Compare the exact output, including duplicate or unexpected JSON keys
  // that would otherwise be hidden by parsing the supplied manifest.
  const expected = Buffer.from(manifestText(manifest))
  const actual = readReleaseFile(dir, 'latest.json', fd => fs.readFileSync(fd), expected.length)
  if (!actual.equals(expected)) {
    throw new Error('latest.json differs from the current update feed. Check the version, download links and release notes.')
  }

  const names = releaseArtifactNames(manifest.version)
  const text = readReleaseFile(dir, 'SHA256SUMS.txt', fd => fs.readFileSync(fd, 'utf8'), 4096)
  const hashes = new Map()
  for (const line of text.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line)
    if (!match || !names.includes(match[2]) || hashes.has(match[2])) {
      throw new Error('SHA256SUMS.txt contains a malformed, unexpected or duplicate entry.')
    }
    hashes.set(match[2], match[1].toLowerCase())
  }
  if (hashes.size !== names.length) throw new Error('SHA256SUMS.txt is missing a release entry.')

  // Never open a path supplied by the checksum file. Only the current
  // package version and our own release filenames determine what is read.
  for (const name of names) {
    if (readReleaseFile(dir, name, sha256Descriptor) !== hashes.get(name)) {
      throw new Error(`SHA-256 mismatch for ${name}.`)
    }
  }
  if (hashes.get(names[0]) !== hashes.get(names[1])) {
    throw new Error('The stable and versioned Linux AppImage files differ.')
  }
  if (requireSource) {
    const commit = cleanRevision(root)
    if (!commit) throw new Error('Use a clean Git checkout of the source revision to publish a release.')
    const receipt = readReleaseFile(dir, SOURCE, fd => fs.readFileSync(fd), 1024)
    if (!receipt.equals(sourceReceipt(commit, text))) {
      throw new Error('RELEASE-SOURCE.json does not match this commit and checksum file. Rebuild with npm run package:all from a clean checkout.')
    }
    return { ...manifest, commit }
  }
  return manifest
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2)
    const requireSource = args.at(-1) === '--require-source'
    if (requireSource) args.pop()
    if (args.length && (args.length !== 2 || args[0] !== '--dist' || !args[1])) {
      throw new Error('Usage: node scripts/verify-release.js [--dist DIRECTORY] [--require-source]')
    }
    const release = verifyRelease(args[1] ?? path.join(ROOT, 'dist'), { requireSource })
    console.log(`Verified Pulse ${release.version} update feed and all three download checksums. Both Linux copies match.`)
    if (requireSource) console.log(`SOURCE_COMMIT=${release.commit}`)
  } catch (err) {
    console.error('Release verification failed:', err.message)
    process.exitCode = 1
  }
}

module.exports = { verifyRelease, releaseDirectory, readReleaseFile, SOURCE, cleanRevision, sourceReceipt }
