/**
 * Render the actual SVG and animation code into an offline review page.
 * Usage: npm run preview:pip. No workspace, Electron or network needed.
 */
import { createHash } from 'node:crypto'
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { require as tsRequire } from 'tsx/cjs/api'
import { build } from 'vite'
import yazl from 'yazl'

const part = mod => tsRequire('../src/renderer/components/help/pip/' + mod, import.meta.url)
const { PipSvg } = part('PipSvg.tsx')
const { POSES, POSE_KEYS } = part('poses.ts')
const { ACT_TICKETS, PIP_ACTS, BOOP_ACTS, FIDGET_ACTS } = part('repertoire.ts')
const svg = renderToStaticMarkup(createElement(PipSvg, {
  uid: 'PIPID', size: 66, pose: POSES.idle, animated: true, tiny: false, compact: false,
}))
const output = resolve('.tmp/worktrees/pip')
mkdirSync(output, { recursive: true })
const result = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  define: { __PIP_SVG__: JSON.stringify(svg) },
  build: {
    write: false,
    target: 'es2022',
    lib: { entry: resolve('scripts/pip-browser.ts'), name: 'PipPreview', formats: ['iife'] },
  },
})
const files = (Array.isArray(result) ? result[0] : result).output
if (files.length !== 1 || files[0].type !== 'chunk') throw new Error('Expected one local script')
const script = '/*! Pulse by BaringaSoft · GPL-3.0-only · source and license at https://baringasoft.com/license.html */\n' + files[0].code
writeFileSync(resolve(output, 'pip.js'), script)

// Distribute the editable sources for this exact browser build. Keep an
// explicit list so unrelated application and workspace files stay out.
const sources = [
  'LICENSE', 'package.json', 'package-lock.json', 'scripts/pip-browser.ts', 'scripts/pip-preview.mjs',
  ...[
    'acts.ts', 'compose.ts', 'constellations.ts', 'engine.ts', 'gestures.ts', 'lightPlay.ts',
    'moods.ts', 'particles.ts', 'PipSvg.tsx', 'poses.ts', 'repertoire.ts', 'types.ts', 'writer.ts',
  ].map(name => 'src/renderer/components/help/pip/' + name),
]
const expected = new Set(sources.map(name => resolve(name)))
for (const dependency of files[0].moduleIds) {
  if (!expected.has(resolve(dependency))) throw new Error('Missing Pip source for ' + dependency)
}
const archive = new yazl.ZipFile()
const stamp = { mtime: new Date(2000, 0, 1, 12), forceDosTimestamp: true, mode: 0o100644 }
for (const path of sources.sort()) archive.addBuffer(readFileSync(path), path, stamp)
archive.addBuffer(Buffer.from([
  'Pulse by BaringaSoft · Pip for the web · GPL-3.0-only',
  'Copyright © 2026 BaringaSoft. See LICENSE for the full terms.',
  'https://github.com/J2matlock/pulse-app',
  '',
  'Extract this folder. Using Node.js 22.14 or newer in the 22 or 24 series, run',
  '  npm ci --ignore-scripts',
  '  npm run preview:pip',
  '',
  'The browser script and standalone gallery are written to',
  '.tmp/worktrees/pip/pip.js and .tmp/worktrees/pip/index.html.',
  'The npm files match Pulse so the build uses the same dependencies.',
  'Only the web player, animation source and build instructions are included here.',
  '',
].join('\n')), 'README.txt', stamp)
const checksum = createHash('sha256').update(script).digest('hex')
archive.addBuffer(Buffer.from(checksum + '  pip.js\n'), 'SHA256SUMS', stamp)
const writing = pipeline(archive.outputStream, createWriteStream(resolve(output, 'pip-source.zip')))
archive.end()
await writing

const label = key => key.replace(/([A-Z])/g, c => ' ' + c.toLowerCase()).replace(/^[a-z]/, c => c.toUpperCase())
const rate = key => ({ 1: 'Rare', 2: 'Occasional', 4: 'Familiar' }[ACT_TICKETS[key]] ?? 'On arrival')
const cards = PIP_ACTS.map(key => `<button type="button" data-preview-act="${key}"${rate(key) === 'Rare' ? ' data-rare' : ''} aria-pressed="false">
  <span></span><b>${label(key)}</b><small>${rate(key)}${FIDGET_ACTS.includes(key) ? ' · Idle' : ''}</small>
</button>`)
const sheet = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pip · Motion library</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#080f1c;color:#ebf9ff;font:16px/1.45 system-ui,sans-serif}
main{max-width:1360px;margin:auto;padding:2rem}header,nav,label{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{justify-content:space-between}p{margin:.3em 0;color:#c1d7ee}h1{margin:0;letter-spacing:-.04em;font-size:clamp(28px,4vw,44px)}
.tag{font-weight:650;letter-spacing:.12em;color:#5fe7fc}nav{padding:16px 0 20px}
button,select{border:1px solid #304666;background:#101e34;color:inherit;font:inherit;border-radius:12px;padding:8px;min-height:44px;cursor:pointer}
:focus-visible{outline:3px solid #ffce73;outline-offset:3px}button:hover,button[aria-pressed=true]{border-color:#74e3ff;background:#132b48}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(142px,1fr));gap:10px}
.grid button{display:grid;justify-items:center;align-content:center;padding:12px 4px}
button span{display:grid;place-items:center;height:var(--size);margin:0 0 .4rem}
small{color:#a2c6e8;font-size:15px}.grid button[data-rare] small{color:#fcd17a}
button svg{display:block;height:var(--size);width:var(--size)}
output{margin-inline-start:auto;color:#7de9ff}input{accent-color:#27d3ea}
@media(max-width:580px){main{padding:14px}.grid{grid-template-columns:repeat(2,1fr)}}
</style></head>
<body><main data-pip-sheet>
<header><div><div class="tag">PULSE &nbsp; / &nbsp; MOTION LIBRARY</div><h1>Meet Pip’s ${cards.length} animations</h1></div>
<p>${POSE_KEYS.length} moods &nbsp;·&nbsp; ${FIDGET_ACTS.length} regular idle gestures</p></header>
<p>Select a card to replay its movement. Drag the slider to compare the same moment in every animation.</p>
<p>All ${BOOP_ACTS.length} greetings can also appear while full-size Pip waits for a question. In the greeting rotation, familiar gestures appear four times as often as rare ones.</p>
<p>With reduced motion on, use the slider to inspect stills.</p>
<nav aria-label="Preview controls"><label>Mood <select data-mood-control>${POSE_KEYS.map(s => `<option value="${s}">${label(s)}</option>`).join('')}</select></label>
<label>Size <select data-size-control><option value="96">96 px</option><option value="66">Help · 66 px</option><option value="40">Compact · 40 px</option><option value="132">132 px</option></select></label>
<label>Progress <input data-frame-control type="range" min="0" max="100" value="50"></label>
<output data-preview-words aria-live="polite"></output></nav>
<div class="grid">${cards.join('\n')}</div></main>
<script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
writeFileSync(resolve(output, 'index.html'), sheet)
console.log(`Built ${cards.length} animation previews in ${output}/index.html`)
