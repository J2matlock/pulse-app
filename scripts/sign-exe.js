#!/usr/bin/env node
/**
 * sign-exe.js — Sign Windows executables using jsign + Azure Trusted/Artifact Signing.
 *
 * Prerequisites:
 *   1. Java 11+ installed (java on PATH)
 *   2. jsign 7.1+ JAR at ./scripts/jsign.jar (or JSIGN_JAR env var)
 *   3. Azure CLI installed and authenticated (az login)
 *   4. Azure Trusted/Artifact Signing account configured under BARINGASOFT LLC
 *      with the Certificate Profile Signer role assigned
 *
 * Usage:
 *   node scripts/sign-exe.js <path-to-exe>
 *   node scripts/sign-exe.js          # auto-finds exe in dist/
 *
 * Environment variables (optional overrides):
 *   JSIGN_JAR              — path to jsign JAR (default: scripts/jsign.jar)
 *   AZURE_SIGNING_ENDPOINT — endpoint hostname (default: eus.codesigning.azure.net)
 *   AZURE_SIGNING_ACCOUNT  — Trusted/Artifact Signing account (default: baringasoft-pulse-sign)
 *   AZURE_CERT_PROFILE     — certificate profile name (default: BaringaSoftPulse)
 */
const { execSync, execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')

const AZURE_SIGNING_ENDPOINT = process.env.AZURE_SIGNING_ENDPOINT || 'eus.codesigning.azure.net'
const AZURE_SIGNING_ACCOUNT = process.env.AZURE_SIGNING_ACCOUNT || 'baringasoft-pulse-sign'
const AZURE_CERT_PROFILE = process.env.AZURE_CERT_PROFILE || 'BaringaSoftPulse'
const JSIGN_JAR = process.env.JSIGN_JAR || path.join(__dirname, 'jsign.jar')

function findExe(exePath) {
  if (exePath) {
    if (fs.existsSync(exePath)) return exePath
    console.error(`[sign] Specified file not found: ${exePath}`)
    process.exit(1)
  }

  if (fs.existsSync(DIST)) {
    const defaultLauncher = path.join(DIST, 'PULSE.exe')
    if (fs.existsSync(defaultLauncher)) return defaultLauncher

    const exes = fs.readdirSync(DIST).filter(f => f.endsWith('.exe'))
    if (exes.length === 1) return path.join(DIST, exes[0])
    if (exes.length > 1) {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
      const versionMatch = exes.find(f => f.includes(pkg.version))
      if (versionMatch) {
        console.log(`[sign] Multiple .exe files found, selecting version match: ${versionMatch}`)
        return path.join(DIST, versionMatch)
      }
      console.error('[sign] Multiple .exe files found in dist/. Specify which one:')
      exes.forEach(e => console.error(`  ${e}`))
      process.exit(1)
    }
  }

  console.error('[sign] No .exe file found. Pass the path as an argument or build first.')
  process.exit(1)
}

function checkPrereqs() {
  try {
    execSync('java -version', { stdio: 'pipe' })
  } catch {
    console.error('[sign] Java not found. Install JDK 11+ and ensure java is on PATH.')
    process.exit(1)
  }

  if (!fs.existsSync(JSIGN_JAR)) {
    console.error(`[sign] jsign JAR not found at: ${JSIGN_JAR}`)
    console.error('[sign] Download it:')
    console.error('  curl.exe -fSL https://github.com/ebourg/jsign/releases/download/7.1/jsign-7.1.jar -o scripts/jsign.jar')
    process.exit(1)
  }

  try {
    execSync('az account show', { stdio: 'pipe' })
  } catch {
    console.error('[sign] Azure CLI not authenticated. Run: az login')
    process.exit(1)
  }

  try {
    return execSync(
      'az account get-access-token --resource https://codesigning.azure.net --query accessToken -o tsv',
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim()
  } catch (e) {
    console.error('[sign] Failed to get Azure access token for code signing.')
    console.error('[sign] Make sure your account has the Certificate Profile Signer role.')
    console.error(e.stderr?.toString() || e.message)
    process.exit(1)
  }
}

function signExe(exePath, token) {
  const alias = `${AZURE_SIGNING_ACCOUNT}/${AZURE_CERT_PROFILE}`
  console.log(`[sign] Signing: ${path.basename(exePath)}`)
  console.log(`[sign] Endpoint: ${AZURE_SIGNING_ENDPOINT}`)
  console.log(`[sign] Alias: ${alias}`)

  const args = [
    '-jar', JSIGN_JAR,
    '--storetype', 'TRUSTEDSIGNING',
    '--keystore', AZURE_SIGNING_ENDPOINT,
    '--alias', alias,
    '--storepass', token,
    '--name', 'Pulse by BaringaSoft',
    '--url', 'https://baringasoft.com',
    '--tsaurl', 'http://timestamp.acs.microsoft.com',
    '--tsmode', 'RFC3161',
    exePath,
  ]

  try {
    execFileSync('java', args, {
      stdio: 'inherit',
      cwd: ROOT,
    })
    console.log('[sign] Signing successful!')
  } catch {
    console.error('[sign] Signing failed!')
    process.exit(1)
  }
}

const exeArg = process.argv[2]
const exePath = findExe(exeArg)
console.log('\n=== Code Signing with Azure Trusted/Artifact Signing ===')
const token = checkPrereqs()
signExe(exePath, token)
