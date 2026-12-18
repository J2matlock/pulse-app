/** Short bits of acting. Lids, cheeks and smiles follow the face so the
 * same movement also reads on the offset faces in Welcome and Listening. */
import { blendFrames, bump, clamp, easeOutCubic, lerp, mixColor, restFrame, rotateAbout, smoothstep } from './engine'
import { addBurst, addDot, addGlint, addRing, addStreak } from './particles'
import { POSES } from './poses'
import { AMBER, BLUE, CYAN, ROSE, WHITE, type ActFn, type PipFrame, type PipNode } from './types'

const TAU = Math.PI * 2
const glow = (p: number) => smoothstep(0, 0.23, p) * (1 - smoothstep(0.72, 1, p))

interface Face {
  eyes: PipNode[]
  mouth: PipNode[]
  x: number
  y: number
  lip: PipNode
}

type Expression = (f: PipFrame, p: number, face: Face, env: number) => void

function expression(perform: Expression): ActFn {
  return (f, _t, p, ctx) => {
    const env = glow(p)
    const hasFace = ctx.rest.eyes.length === 2 && ctx.rest !== POSES.welcome
    const pose = hasFace ? ctx.rest : POSES.idle
    // A symbol can smile back. Lower the welcoming hand first. No extra
    // stars or cut to another drawing, including mid-way through a morph.
    if (!hasFace) Object.assign(f, blendFrames(f, restFrame(pose), env))
    const eyes = pose.eyes.map(i => f.nodes[i]!)
    const mouth = pose.mouth.map(i => f.nodes[i]!)
    const lip = mouth[Math.floor(mouth.length / 2)]!
    const x = (eyes[0]!.x + eyes[1]!.x) / 2
    const y = (eyes[0]!.y + eyes[1]!.y) / 2
    perform(f, p, { eyes, mouth, x, y, lip }, env)
  }
}

function blink(f: PipFrame, eyes: PipNode[], k: number, happy = false): void {
  for (const eye of eyes) {
    eye.r *= 1 - 0.9 * k
    const y = eye.y + (happy ? -1.5 : 1.5)
    for (const side of [-1, 1]) {
      addStreak(f, eye.x, y, eye.x + 3.8 * side, eye.y, { color: CYAN, width: 2.2, opacity: k, local: true })
    }
  }
}

function blushCheeks(f: PipFrame, eyes: PipNode[], env: number): void {
  eyes.forEach((eye, i) => {
    const x = eye.x + (i ? 3 : -3)
    for (let k = -1; k <= 1; k++) {
      addStreak(f, x + 3 * k - 0.8, eye.y + 7, x + 3 * k + 0.8, eye.y + 4.5, { color: ROSE, width: 1.9, opacity: env, local: true })
    }
  })
  f.aura.warm += 0.4 * env
}

function smile(mouth: PipNode[], k: number): void {
  mouth.forEach((n, i) => {
    n.y += (Math.sin(i * Math.PI / (mouth.length - 1)) * 5 - 3) * k
    n.x += (i - (mouth.length - 1) / 2) * k
  })
}

function pucker(face: Face, k: number): void {
  const cx = face.x
  const cy = face.y + 14
  face.mouth.forEach((n, i) => {
    const a = TAU * i / face.mouth.length
    n.x = lerp(n.x, cx + 3 * Math.cos(a), k)
    n.y = lerp(n.y, cy + 3.5 * Math.sin(a), k)
    n.r *= 1 - 0.34 * k
  })
}

const peek = expression((f, p, { eyes, x, y }, env) => {
  const crouch = smoothstep(0, 0.26, p) - smoothstep(0.46, 0.68, p)
  const pop = bump(p, 0.52, 0.93)
  f.body.ty += 13 * crouch - 4 * pop
  f.body.sy *= 1 - 0.19 * crouch + 0.06 * pop
  f.body.rot += 7 * crouch - 5 * pop
  blink(f, eyes, crouch)
  for (const eye of eyes) eye.r *= 1 + 0.42 * pop
  for (let i = -2; i <= 2; i++) {
    const h = y + 15 + 3 * Math.cos(i)
    addStreak(f, x + i * 10 - 5, h + 1, x + i * 10 + 5, h - 1, { color: BLUE, width: 3, r: 2, opacity: env })
  }
  addGlint(f, x + 21, y - 10, 6 * pop, { color: AMBER, spin: 90 * p, opacity: pop })
})

const giggle = expression((f, p, face, env) => {
  const s = Math.sin(TAU * 2.7 * p)
  const laugh = s * s * env
  f.body.rot += 6 * s * env
  f.body.ty -= 3.6 * laugh
  f.body.sy *= 1 - 0.09 * laugh
  smile(face.mouth, 1.2 * env)
  blink(f, face.eyes, env, true)
  blushCheeks(f, face.eyes, 0.75 * env)
  for (const side of [-1, 1]) {
    const x = face.x + side * 21
    for (let j = -1; j <= 1; j++) {
      addStreak(f, x, face.y + 4 * j, x + side * (4 + 4 * laugh), face.y + 7 * j,
        { color: AMBER, width: 1.6, opacity: env, local: true })
    }
  }
})

const bow = expression((f, p, { eyes, mouth }, env) => {
  const dip = smoothstep(0.08, 0.39, p) - smoothstep(0.56, 0.91, p)
  f.body.ty += 8 * dip - 2 * env
  f.body.rot += 13 * dip - 2 * env
  f.body.sy *= 1 - 0.18 * dip
  for (const eye of eyes) eye.y += 6 * dip
  for (const n of mouth) n.y += 3 * dip
  blink(f, eyes, dip)
  const twinkle = bump(p, 0.49, 0.98)
  addGlint(f, 69, 23, 6 * twinkle, { color: AMBER, opacity: twinkle, spin: 90 * p })
})

const stretch: ActFn = (f, _t, p, ctx) => {
  const long = smoothstep(0, 0.44, p) - smoothstep(0.58, 0.86, p)
  const recoil = bump(p, 0.69, 0.98)
  const s = 0.18 * long - 0.08 * recoil
  f.body.sx *= 1 - s * 0.75
  f.body.sy *= 1 + s
  f.body.rot += 6 * long * Math.sin(TAU * p)
  const reach = Math.sin(Math.PI * long / 2)
  for (const i of ctx.rest.ambient) {
    const n = f.nodes[i]!
    n.x += (n.x - 48) * 0.17 * reach
    if (n.y < 46) n.y -= 3 * reach
  }
  for (const side of [-1, 1]) {
    addStreak(f, 48 + side * 21, 39, 48 + side * (20 + 8 * reach), 39 - 16 * reach, { color: CYAN, opacity: reach, width: 2, r: 2.5, local: true })
  }
}

const blush = expression((f, p, face, env) => {
  f.body.rot -= 9 * env
  f.body.ty += 2.6 * env
  const shy = bump(p, 0.2, 0.82)
  for (const eye of face.eyes) {
    eye.x += 2 * shy
    eye.y += 3 * shy
  }
  blink(f, face.eyes, bump(p, 0.19, 0.49))
  blushCheeks(f, face.eyes, env)
  smile(face.mouth, env * 0.68)
})

const curious = expression((f, p, { eyes, mouth }, env) => {
  const lean = smoothstep(0, 0.34, p) - smoothstep(0.6, 1, p)
  f.body.rot += 14 * lean - 5 * bump(p, 0.7, 1)
  f.body.sx *= 1 + 0.07 * env
  f.body.sy *= 1 + 0.07 * env
  eyes.forEach((eye, i) => {
    eye.r *= 1 + (i ? -0.22 : 0.36) * lean
    eye.y += (i ? 1 : -2) * lean
    const y = eye.y - 7
    addStreak(f, eye.x - 4, y - lean, eye.x + 4, y + 2 * lean, { color: AMBER, opacity: lean, width: 2, local: true })
  })
  smile(mouth, -0.5 * lean)
})

const yawn = expression((f, p, face, env) => {
  const inhale = bump(p, 0.02, 0.96) ** 2
  f.body.ty -= 4 * inhale
  f.body.rot -= 7 * env
  f.body.sy *= 1 + 0.12 * inhale
  pucker(face, env)
  blink(f, face.eyes, env)
  for (let i = 0; i < 2; i++) {
    const age = clamp((p - i * 0.21 - 0.09) / 0.66)
    const x = 61 + 5 * Math.sin(4 * age) + i * 8
    const y = 35 - 16 * age
    const k = Math.sin(Math.PI * age)
    const style = { color: WHITE, width: 1.8, opacity: k }
    addStreak(f, x - 3, y - 3, x + 3, y - 3, style)
    addStreak(f, x + 3, y - 3, x - 3, y + 3, style)
    addStreak(f, x - 3, y + 3, x + 3, y + 3, style)
  }
})

const sneeze = expression((f, p, face) => {
  const windup = smoothstep(0.03, 0.41, p) - smoothstep(0.42, 0.57, p)
  const blow = bump(p, 0.45, 0.7)
  const recover = bump(p, 0.64, 1)
  f.body.rot += -15 * windup + 19 * blow - 3 * recover
  f.body.ty += -3 * windup + 7 * blow
  f.body.sy *= 1 + 0.11 * windup - 0.17 * blow
  blink(f, face.eyes, bump(p, 0.34, 0.81))
  pucker(face, windup)
  addBurst(f, { cx: face.x + 6, cy: face.y + 22, age: p - 0.54, count: 11, speed: 69, life: 0.46,
    gravity: 42, colors: [AMBER, CYAN, WHITE], seed: 17, r: 1.5, width: 1.8 })
})

const whistle = expression((f, p, face, env) => {
  f.body.rot -= 7 * Math.sin(TAU * p) * env
  pucker(face, env)
  for (const eye of face.eyes) {
    eye.x += 2 * env
    eye.y -= 2 * env
  }
  for (let i = 0; i < 2; i++) {
    const a = clamp((p - i * 0.22 - 0.13) / 0.65)
    const x = face.x + 6 + a * 16 + 3 * Math.sin(TAU * a)
    const y = face.y + 10 - 32 * a
    const style = { color: i ? CYAN : AMBER, width: 2.3, opacity: Math.sin(Math.PI * a) }
    addStreak(f, x, y - 9, x - 1, y, { ...style, r: 3 })
    addStreak(f, x, y - 9, x + 4, y - 7, style)
  }
})

const bowTie = expression((f, p, face, env) => {
  const x = face.x
  const y = face.lip.y + 10
  f.body.ty -= 4 * env
  f.body.rot += Math.sin(TAU * p) * 7 * env
  const w = (12 + 3 * bump(p, 0.15, 0.42)) * env
  for (const side of [-1, 1]) {
    const style = { color: ROSE, width: 3.2, opacity: env, local: true }
    for (const dy of [-5, 0, 5]) addStreak(f, x, y, x + w * side, y + dy * env, style)
    addStreak(f, x + w * side, y - 5, x + w * side, y + 5, style)
  }
  addDot(f, x, y, { r: 3, color: AMBER, opacity: env, local: true })
  const g = bump(p, 0.34, 0.84)
  addGlint(f, x + w, y - 5, 5 * g, { color: WHITE, spin: 120 * p, opacity: g, local: true })
})

const wave = expression((f, p, face, env) => {
  const a = 27 * Math.sin(TAU * p * 2.45) * env
  f.body.tx -= 4 * env
  f.body.rot -= 6 * env
  const x = face.x + 22
  const y = face.y + 11
  const [wx, wy] = rotateAbout(x + 6, y - 15 * env, a, x, y)
  const arm = { color: CYAN, width: 2.2, opacity: env, local: true, r: 3 }
  addStreak(f, x - 5, y + 5, x, y, arm)
  addStreak(f, x, y, wx, wy, arm)
  for (const j of [-1, 0, 1]) {
    const [fx, fy] = rotateAbout(wx + 6 * j, wy - 10 + 2 * Math.abs(j), a * 1.38, wx, wy)
    addStreak(f, wx, wy, fx, fy, { ...arm, color: AMBER, r: 2 })
  }
  smile(face.mouth, 0.48 * env)
})

const hug = expression((f, p, face, env) => {
  const squeeze = bump(p, 0.22, 0.92)
  f.body.sx *= 1 + 0.11 * squeeze
  f.body.sy *= 1 - 0.13 * squeeze
  blink(f, face.eyes, squeeze, true)
  smile(face.mouth, 0.7 * env)
  for (const side of [-1, 1]) {
    const x = face.x + side * 24
    const y = face.y + 13
    const style = { width: 2.6, color: AMBER, opacity: env, local: true }
    addStreak(f, x, y - 6, x, y + 6, style)
    addStreak(f, x, y + 6, face.x + side * (21 - 17 * squeeze), y + 11, { ...style, r: 3 })
  }
  blushCheeks(f, face.eyes, squeeze)
})

const tiptoe: ActFn = (f, _t, p, ctx) => {
  const step = 3 * p
  const side = Math.sin(Math.PI * step)
  const lift = side * side * glow(p)
  f.body.ty -= 4 * lift
  f.body.rot += side * 5 * glow(p)
  f.body.tx += 7 * Math.sin(TAU * p) * glow(p)
  for (const i of ctx.rest.ambient) {
    const n = f.nodes[i]!
    n.y -= 1.4 * Math.cos(TAU * step + i) * glow(p)
  }
  for (let i = 0; i < 3; i++) {
    const t = clamp((step - i * 0.8) / 1.3)
    const x = 30 + 16 * i
    const y = 82 - 4 * (i % 2)
    addStreak(f, x - 1, y, x + 2, y - 3, { color: AMBER, width: 3.6, opacity: Math.sin(Math.PI * t) })
  }
}

const bubble = expression((f, p, face) => {
  const blow = smoothstep(0, 0.21, p) - smoothstep(0.41, 0.66, p)
  pucker(face, blow)
  f.body.tx -= 4 * blow
  const rise = smoothstep(0.3, 0.78, p)
  const x = face.x + 11 + 10 * rise
  const y = face.y + 8 - 26 * rise
  const r = 10 * easeOutCubic(p / 0.64)
  const a = smoothstep(0.08, 0.32, p) * (1 - smoothstep(0.74, 0.79, p))
  for (const n of face.eyes) {
    n.x += 2 * a
    n.y -= 2 * a * rise
  }
  addRing(f, { cx: x, cy: y, r, width: 1.6, color: CYAN, opacity: a })
  addStreak(f, x - r * 0.66, y - r * 0.26, x - r * 0.32, y - r * 0.66, { color: WHITE, width: 2, opacity: a })
  const age = clamp((p - 0.74) / 0.26)
  for (let i = 0; i < 7; i++) {
    const angle = TAU * i / 7
    const d = r + 7 * easeOutCubic(age)
    addDot(f, x + d * Math.cos(angle), y + d * Math.sin(angle),
      { color: mixColor(WHITE, CYAN, age), r: 1.8, opacity: Math.sin(Math.PI * age) })
  }
})

export const GESTURES = { peek, giggle, bow, stretch, blush, curious, yawn, sneeze, whistle, bowTie, wave, hug, tiptoe, bubble }
