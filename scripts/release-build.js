#!/usr/bin/env node
/**
 * Only package:all issues a complete SHA256SUMS.txt. Each standalone build
 * replaces it with just the platform it produced, leaving other binaries alone.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { releaseArtifactNames, sha256Descriptor } = require('./release-sums')
const { releaseDirectory, readReleaseFile, verifyRelease, SOURCE, cleanRevision, sourceReceipt } = require('./verify-release')

const ROOT = path.resolve(__dirname, '..')
const SUMS = 'SHA256SUMS.txt'
const FEED = 'latest.json'
const UNPACKED = 'linux-unpacked'

function existing(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })
}

// Move only named outputs. Keep the old files beside dist's new ones until
// all moves succeed. A failed rollback must leave the originals recoverable.
function replaceOutputs(stage, dist, names) {
  releaseDirectory(stage)
  releaseDirectory(dist)
  for (const name of names) {
    for (const dir of [stage, dist]) {
      const stat = existing(path.join(dir, name))
      if (!stat && dir === dist) continue
      if (!(name === UNPACKED ? stat?.isDirectory() : stat?.isFile())) {
        throw new Error(`Unexpected or missing ${name} in ${dir}. Check for links.`)
      }
    }
  }
  const backup = fs.mkdtempSync(path.join(dist, '.previous-'))
  const moved = []
  function move(from, to) {
    fs.renameSync(from, to)
    moved.push([to, from])
  }
  try {
    // Withdraw the old sums first and install the new ones last. Even an
    // interrupted move cannot leave an apparently complete mixed release.
    for (const name of [...names].reverse()) {
      const target = path.join(dist, name)
      if (existing(target)) move(target, path.join(backup, name))
    }
    for (const name of names) move(path.join(stage, name), path.join(dist, name))
  } catch (err) {
    for (const [from, to] of moved.reverse()) {
      try {
        fs.renameSync(from, to)
      } catch (rollbackError) {
        throw new AggregateError([err, rollbackError], `Could not restore all previous outputs. Check ${backup}`)
      }
    }
    fs.rmdirSync(backup)
    throw err
  }
  fs.rmSync(backup, { recursive: true })
}

function finishPlatform(stage, dist, version, platform, args = process.argv.slice(2)) {
  releaseDirectory(stage)
  fs.mkdirSync(dist, { recursive: true })
  releaseDirectory(dist)
  const destination = args.find(arg => arg.startsWith('--release-stage='))
  const dir = destination?.slice('--release-stage='.length)
  if (destination && !/^\.release-[a-zA-Z0-9]{6}$/.test(dir)) throw new Error('Invalid release staging directory.')
  const output = dir ? releaseDirectory(path.join(dist, dir)) : dist
  const [image, alias, exe] = releaseArtifactNames(version)
  const linux = platform === 'linux'
  const names = linux ? [image, alias] : [exe]
  const digest = name => readReleaseFile(stage, name, sha256Descriptor)
  const hash = digest(names[0])
  if (linux) {
    fs.copyFileSync(path.join(stage, image), path.join(stage, alias), fs.constants.COPYFILE_EXCL)
    fs.chmodSync(path.join(stage, alias), 0o755)
    if (digest(alias) !== hash) throw new Error('The Linux AppImage copies differ.')
  }
  const receipt = dir ? `.${platform}-sums` : SUMS
  const lines = names.map(name => `${hash}  ${name}\n`).join('')
  fs.writeFileSync(path.join(stage, receipt), lines, { flag: 'wx' })
  if (linux) names.push(UNPACKED)
  replaceOutputs(stage, output, [...names, receipt])
  console.log(lines.trimEnd())
}

function runBuilder(platform, dir) {
  execFileSync(process.execPath, [path.join(__dirname, `build-${platform}.js`), `--release-stage=${dir}`],
    { cwd: ROOT, stdio: 'inherit' })
}

function buildRelease(dist, build = runBuilder, root = ROOT) {
  const { releaseManifest, manifestText } = require('./write-latest-json')
  const before = cleanRevision(root)
  const manifest = releaseManifest()
  fs.mkdirSync(dist, { recursive: true })
  releaseDirectory(dist)
  const stage = fs.mkdtempSync(path.join(dist, '.release-'))
  try {
    let sums = ''
    for (const platform of ['linux', 'win']) {
      build(platform, path.basename(stage))
      releaseDirectory(stage)
      sums += readReleaseFile(stage, `.${platform}-sums`, fd => fs.readFileSync(fd, 'utf8'), 4096)
    }
    fs.writeFileSync(path.join(stage, SUMS), sums, { flag: 'wx' })
    fs.writeFileSync(path.join(stage, FEED), manifestText(manifest), { flag: 'wx' })
    verifyRelease(stage)
    const commit = before && cleanRevision(root) === before ? before : null
    fs.writeFileSync(path.join(stage, SOURCE), sourceReceipt(commit, sums), { flag: 'wx' })
    replaceOutputs(stage, dist, [...releaseArtifactNames(manifest.version), UNPACKED, FEED, SOURCE, SUMS])
    if (!commit) console.log('Local build. No clean Git revision recorded for publication.')
    console.log(`Verified Pulse ${manifest.version} update feed and all three download checksums. Both Linux copies match.`)
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

if (require.main === module) buildRelease(path.join(ROOT, 'dist'))

module.exports = { buildRelease, finishPlatform }
