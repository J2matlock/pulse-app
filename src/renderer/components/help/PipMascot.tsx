/**
 * Pip — Pulse's glowing constellation help companion.
 * Built in pure crisp SVG with 16 morphing constellation nodes and weighted
 * connecting edges across 10 expressive moods, while respecting reduced-motion
 * settings automatically.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { motionReduced } from '../../utils/reducedMotion'

export type PipMood =
  | 'idle'
  | 'welcome'
  | 'listening'
  | 'thinking'
  | 'puzzled'
  | 'guiding'
  | 'thumbs-up'
  | 'thumbsUp'
  | 'celebrate'
  | 'eureka'
  | 'calm'
  | 'helpful'

export interface PipMascotProps {
  mood?: PipMood
  speech?: string
  compact?: boolean
  tiny?: boolean
  /** Optional pointer angle in degrees for 'guiding' arrow pose (0=right, 90=down, 180=left, -90=up) */
  pointAngle?: number | null
}

type CanonicalMood = Exclude<PipMood, 'thumbsUp'>
type PoseKey = Exclude<CanonicalMood, 'helpful'>

interface ConstellationNode {
  x: number
  y: number
  r: number
  color: string
  opacity: number
}

type ConstellationEdge = readonly [number, number, number]

interface ConstellationPose {
  nodes: readonly ConstellationNode[]
  edges: readonly ConstellationEdge[]
  blinkIndices?: readonly number[]
  ambientIndices?: readonly number[]
}

interface RenderEdge {
  key: string
  from: number
  to: number
  weight: number
  color: string
}

interface RenderPose {
  nodes: readonly ConstellationNode[]
  edges: readonly RenderEdge[]
}

const CYAN = '#22d3ee'
const BLUE = '#3b82f6'
const AMBER = '#f59e0b'

const HIDE_KEY = 'pulse_hide_pip'
const VIEW_CENTER = 48
const MORPH_DURATION_MS = 380
const BOOP_CLEAR_MS = 3400
const DEFAULT_SPEECH =
  "Hi, I'm Pip! Ask how to do anything below, and I'll walk you right to it."

const BOOP_CYCLE: readonly CanonicalMood[] = [
  'thumbs-up',
  'celebrate',
  'eureka',
  'welcome',
  'idle',
] as const

const BOOP_QUIPS: readonly string[] = [
  'Nice!',
  'Point me at anything you want to build!',
  'Boop! Press F1 anytime to summon me.',
  '100% offline: your questions and records never leave this computer.',
  'Press the guide button on any topic and I will point right to the real control!',
]

function node(
  x: number,
  y: number,
  r = 2.3,
  color = CYAN,
  opacity = 0.95,
): ConstellationNode {
  return { x, y, r, color, opacity }
}

const POSES: Record<PoseKey, ConstellationPose> = {
  idle: {
    blinkIndices: [0, 1],
    ambientIndices: [7, 8, 9, 10, 11, 12, 15],
    nodes: [
      node(37, 42, 3.4, CYAN, 1),
      node(59, 42, 3.4, CYAN, 1),
      node(34, 54, 2.1, CYAN, 0.92),
      node(41, 59, 2.3, CYAN, 0.95),
      node(48, 61, 2.6, AMBER, 1),
      node(55, 59, 2.3, CYAN, 0.95),
      node(62, 54, 2.1, CYAN, 0.92),
      node(48, 17, 2.2, BLUE, 0.85),
      node(75, 32, 2.0, BLUE, 0.8),
      node(75, 64, 2.0, BLUE, 0.8),
      node(48, 79, 2.2, BLUE, 0.85),
      node(21, 64, 2.0, BLUE, 0.8),
      node(21, 32, 2.0, BLUE, 0.8),
      node(33, 30, 1.7, BLUE, 0.7),
      node(63, 30, 1.7, BLUE, 0.7),
      node(48, 28, 2.0, AMBER, 0.9),
    ],
    edges: [
      [2, 3, 0.9],
      [3, 4, 0.95],
      [4, 5, 0.95],
      [5, 6, 0.9],
      [7, 8, 0.45],
      [8, 9, 0.45],
      [9, 10, 0.45],
      [10, 11, 0.45],
      [11, 12, 0.45],
      [12, 7, 0.45],
      [12, 13, 0.35],
      [13, 0, 0.35],
      [13, 15, 0.4],
      [15, 14, 0.4],
      [14, 1, 0.35],
      [14, 8, 0.35],
      [7, 15, 0.4],
      [0, 2, 0.25],
      [1, 6, 0.25],
    ],
  },

  welcome: {
    blinkIndices: [0, 1],
    ambientIndices: [10, 11, 12, 13, 14, 15],
    nodes: [
      node(31, 41, 3.1, CYAN, 1),
      node(49, 41, 3.1, CYAN, 1),
      node(29, 53, 2.0, CYAN, 0.92),
      node(35, 58, 2.2, CYAN, 0.95),
      node(40, 60, 2.5, AMBER, 1),
      node(45, 58, 2.2, CYAN, 0.95),
      node(51, 53, 2.0, CYAN, 0.92),
      node(66, 57, 2.5, BLUE, 0.95),
      node(69, 46, 2.7, CYAN, 1),
      node(59, 42, 2.2, AMBER, 0.95),
      node(65, 29, 2.2, CYAN, 0.95),
      node(72, 25, 2.5, AMBER, 1),
      node(78, 31, 2.2, CYAN, 0.95),
      node(80, 41, 2.0, CYAN, 0.9),
      node(22, 27, 2.0, AMBER, 0.85),
      node(41, 22, 1.9, BLUE, 0.8),
    ],
    edges: [
      [2, 3, 0.9],
      [3, 4, 0.95],
      [4, 5, 0.95],
      [5, 6, 0.9],
      [7, 8, 0.85],
      [8, 9, 0.85],
      [8, 10, 0.9],
      [8, 11, 0.95],
      [8, 12, 0.9],
      [8, 13, 0.85],
      [14, 0, 0.35],
      [14, 15, 0.35],
      [15, 1, 0.35],
      [0, 2, 0.25],
      [1, 6, 0.25],
    ],
  },

  listening: {
    ambientIndices: [9, 10, 11, 12, 13, 14, 15],
    nodes: [
      node(30, 38, 3.3, CYAN, 1),
      node(47, 35, 3.3, CYAN, 1),
      node(33, 52, 2.1, CYAN, 0.9),
      node(40, 54, 2.2, BLUE, 0.9),
      node(47, 51, 2.1, CYAN, 0.9),
      node(19, 32, 2.0, BLUE, 0.8),
      node(25, 22, 2.2, AMBER, 0.92),
      node(38, 22, 1.9, BLUE, 0.8),
      node(22, 48, 1.9, BLUE, 0.78),
      node(60, 33, 2.2, CYAN, 0.95),
      node(64, 46, 2.7, AMBER, 1),
      node(60, 59, 2.2, CYAN, 0.95),
      node(71, 26, 2.0, BLUE, 0.85),
      node(77, 38, 2.3, CYAN, 0.92),
      node(77, 54, 2.3, CYAN, 0.92),
      node(71, 66, 2.0, BLUE, 0.85),
    ],
    edges: [
      [5, 6, 0.55],
      [6, 7, 0.55],
      [7, 1, 0.45],
      [5, 0, 0.45],
      [5, 8, 0.45],
      [8, 2, 0.4],
      [2, 3, 0.8],
      [3, 4, 0.8],
      [9, 10, 0.95],
      [10, 11, 0.95],
      [12, 13, 0.85],
      [13, 14, 0.9],
      [14, 15, 0.85],
      [1, 9, 0.35],
      [10, 13, 0.4],
      [10, 14, 0.4],
    ],
  },

  thinking: {
    ambientIndices: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    nodes: [
      node(48, 48, 3.6, AMBER, 1),
      node(48, 34, 2.7, CYAN, 1),
      node(60, 55, 2.7, CYAN, 1),
      node(36, 55, 2.7, CYAN, 1),
      node(74, 34, 2.5, BLUE, 0.92),
      node(48, 77, 2.5, BLUE, 0.92),
      node(22, 34, 2.5, BLUE, 0.92),
      node(48, 19, 2.3, AMBER, 0.95),
      node(72, 62, 2.1, CYAN, 0.88),
      node(24, 62, 2.1, CYAN, 0.88),
      node(61, 25, 1.8, BLUE, 0.78),
      node(69, 48, 1.8, BLUE, 0.78),
      node(35, 25, 1.8, BLUE, 0.78),
      node(27, 48, 1.8, BLUE, 0.78),
      node(60, 70, 1.8, BLUE, 0.78),
      node(36, 70, 1.8, BLUE, 0.78),
    ],
    edges: [
      [1, 2, 0.95],
      [2, 3, 0.95],
      [3, 1, 0.95],
      [0, 1, 0.7],
      [0, 2, 0.7],
      [0, 3, 0.7],
      [4, 5, 0.65],
      [5, 6, 0.65],
      [6, 4, 0.65],
      [1, 7, 0.55],
      [2, 8, 0.55],
      [3, 9, 0.55],
      [7, 10, 0.45],
      [10, 4, 0.45],
      [4, 11, 0.45],
      [11, 8, 0.45],
      [8, 14, 0.45],
      [14, 5, 0.45],
      [5, 15, 0.45],
      [15, 9, 0.45],
      [9, 13, 0.45],
      [13, 6, 0.45],
      [6, 12, 0.45],
      [12, 7, 0.45],
    ],
  },

  puzzled: {
    ambientIndices: [9, 10, 11, 12, 13, 14, 15],
    nodes: [
      node(34, 32, 2.4, CYAN, 0.98),
      node(39, 23, 2.5, CYAN, 1),
      node(49, 20, 2.7, CYAN, 1),
      node(59, 24, 2.6, CYAN, 1),
      node(62, 34, 2.7, CYAN, 1),
      node(55, 43, 2.6, CYAN, 1),
      node(48, 50, 2.6, CYAN, 1),
      node(48, 59, 2.6, CYAN, 1),
      node(48, 72, 3.8, AMBER, 1),
      node(24, 44, 1.7, BLUE, 0.65),
      node(22, 60, 1.6, BLUE, 0.6),
      node(32, 74, 1.6, BLUE, 0.6),
      node(72, 46, 1.7, BLUE, 0.65),
      node(74, 62, 1.6, BLUE, 0.6),
      node(64, 74, 1.6, BLUE, 0.6),
      node(27, 24, 1.9, AMBER, 0.85),
    ],
    edges: [
      [0, 1, 1],
      [1, 2, 1],
      [2, 3, 1],
      [3, 4, 1],
      [4, 5, 1],
      [5, 6, 1],
      [6, 7, 1],
      [15, 0, 0.3],
      [9, 10, 0.25],
      [10, 11, 0.25],
      [12, 13, 0.25],
      [13, 14, 0.25],
    ],
  },

  guiding: {
    ambientIndices: [11, 12, 13, 14, 15],
    nodes: [
      node(76, 48, 4.0, AMBER, 1),
      node(62, 36, 2.7, CYAN, 1),
      node(50, 26, 2.5, CYAN, 0.95),
      node(62, 60, 2.7, CYAN, 1),
      node(50, 70, 2.5, CYAN, 0.95),
      node(20, 48, 2.4, BLUE, 0.92),
      node(34, 48, 2.5, BLUE, 0.95),
      node(48, 48, 2.7, CYAN, 1),
      node(62, 48, 2.8, CYAN, 1),
      node(55, 40, 2.0, CYAN, 0.88),
      node(55, 56, 2.0, CYAN, 0.88),
      node(26, 36, 1.9, BLUE, 0.72),
      node(26, 60, 1.9, BLUE, 0.72),
      node(38, 38, 1.8, BLUE, 0.75),
      node(38, 58, 1.8, BLUE, 0.75),
      node(81, 48, 2.0, AMBER, 0.9),
    ],
    edges: [
      [5, 6, 0.95],
      [6, 7, 0.95],
      [7, 8, 0.95],
      [8, 0, 1],
      [2, 1, 0.95],
      [1, 0, 1],
      [0, 3, 1],
      [3, 4, 0.95],
      [7, 9, 0.6],
      [9, 1, 0.6],
      [7, 10, 0.6],
      [10, 3, 0.6],
      [11, 13, 0.4],
      [13, 7, 0.4],
      [12, 14, 0.4],
      [14, 7, 0.4],
      [0, 15, 0.55],
    ],
  },

  'thumbs-up': {
    ambientIndices: [14, 15],
    nodes: [
      node(22, 46, 2.3, BLUE, 0.92),
      node(22, 68, 2.3, BLUE, 0.92),
      node(33, 68, 2.4, BLUE, 0.95),
      node(33, 45, 2.5, CYAN, 1),
      node(41, 32, 2.7, CYAN, 1),
      node(45, 20, 3.5, AMBER, 1),
      node(52, 23, 2.6, AMBER, 0.98),
      node(50, 38, 2.6, CYAN, 1),
      node(68, 39, 2.7, CYAN, 1),
      node(71, 47, 2.6, CYAN, 0.98),
      node(69, 56, 2.6, CYAN, 0.98),
      node(64, 65, 2.5, CYAN, 0.95),
      node(50, 68, 2.5, CYAN, 0.95),
      node(56, 48, 2.0, BLUE, 0.8),
      node(34, 21, 2.0, AMBER, 0.88),
      node(61, 21, 2.0, AMBER, 0.88),
    ],
    edges: [
      [0, 1, 0.8],
      [1, 2, 0.8],
      [2, 3, 0.85],
      [3, 0, 0.8],
      [3, 4, 1],
      [4, 5, 1],
      [5, 6, 1],
      [6, 7, 1],
      [7, 8, 0.95],
      [8, 9, 0.95],
      [9, 10, 0.95],
      [10, 11, 0.95],
      [11, 12, 0.95],
      [12, 2, 0.9],
      [7, 13, 0.5],
      [13, 8, 0.55],
      [13, 9, 0.55],
      [13, 10, 0.55],
      [5, 14, 0.4],
      [5, 15, 0.4],
    ],
  },

  celebrate: {
    ambientIndices: [7, 8, 9, 10, 11, 12, 13, 14, 15],
    nodes: [
      node(35, 39, 3.1, CYAN, 1),
      node(61, 39, 3.1, CYAN, 1),
      node(32, 52, 2.3, CYAN, 0.96),
      node(40, 60, 2.5, CYAN, 0.98),
      node(48, 63, 2.9, AMBER, 1),
      node(56, 60, 2.5, CYAN, 0.98),
      node(64, 52, 2.3, CYAN, 0.96),
      node(48, 15, 3.2, AMBER, 1),
      node(69, 21, 2.8, AMBER, 0.96),
      node(80, 42, 2.6, CYAN, 0.94),
      node(74, 69, 2.6, AMBER, 0.96),
      node(48, 80, 2.5, CYAN, 0.94),
      node(22, 69, 2.6, AMBER, 0.96),
      node(16, 42, 2.6, CYAN, 0.94),
      node(27, 21, 2.8, AMBER, 0.96),
      node(48, 32, 2.3, AMBER, 0.95),
    ],
    edges: [
      [2, 3, 0.95],
      [3, 4, 1],
      [4, 5, 1],
      [5, 6, 0.95],
      [15, 7, 0.75],
      [15, 8, 0.7],
      [15, 14, 0.7],
      [1, 8, 0.7],
      [1, 9, 0.7],
      [6, 10, 0.7],
      [4, 11, 0.75],
      [2, 12, 0.7],
      [0, 13, 0.7],
      [0, 14, 0.7],
      [7, 8, 0.4],
      [8, 9, 0.4],
      [9, 10, 0.4],
      [10, 11, 0.4],
      [11, 12, 0.4],
      [12, 13, 0.4],
      [13, 14, 0.4],
      [14, 7, 0.4],
    ],
  },

  eureka: {
    ambientIndices: [0, 7, 8, 9, 15],
    nodes: [
      node(48, 18, 3.4, AMBER, 1),
      node(35, 22, 2.5, CYAN, 0.98),
      node(61, 22, 2.5, CYAN, 0.98),
      node(29, 34, 2.6, CYAN, 1),
      node(67, 34, 2.6, CYAN, 1),
      node(36, 49, 2.5, CYAN, 0.98),
      node(60, 49, 2.5, CYAN, 0.98),
      node(41, 35, 2.4, AMBER, 1),
      node(48, 44, 2.7, AMBER, 1),
      node(55, 35, 2.4, AMBER, 1),
      node(40, 58, 2.3, BLUE, 0.92),
      node(56, 58, 2.3, BLUE, 0.92),
      node(41, 67, 2.2, BLUE, 0.9),
      node(55, 67, 2.2, BLUE, 0.9),
      node(48, 75, 2.6, BLUE, 0.95),
      node(48, 28, 2.2, AMBER, 0.95),
    ],
    edges: [
      [0, 1, 0.95],
      [1, 3, 0.95],
      [3, 5, 0.95],
      [5, 10, 0.9],
      [0, 2, 0.95],
      [2, 4, 0.95],
      [4, 6, 0.95],
      [6, 11, 0.9],
      [7, 8, 0.95],
      [8, 9, 0.95],
      [8, 10, 0.85],
      [8, 11, 0.85],
      [7, 15, 0.7],
      [15, 9, 0.7],
      [10, 11, 0.85],
      [10, 12, 0.85],
      [11, 13, 0.85],
      [12, 13, 0.85],
      [12, 14, 0.85],
      [13, 14, 0.85],
    ],
  },

  calm: {
    ambientIndices: [14, 15],
    nodes: [
      node(48, 17, 2.6, CYAN, 0.98),
      node(32, 22, 2.4, CYAN, 0.95),
      node(64, 22, 2.4, CYAN, 0.95),
      node(23, 28, 2.4, BLUE, 0.92),
      node(73, 28, 2.4, BLUE, 0.92),
      node(25, 48, 2.4, BLUE, 0.92),
      node(71, 48, 2.4, BLUE, 0.92),
      node(34, 66, 2.4, CYAN, 0.95),
      node(62, 66, 2.4, CYAN, 0.95),
      node(48, 78, 2.8, CYAN, 1),
      node(36, 48, 2.8, AMBER, 1),
      node(45, 57, 3.2, AMBER, 1),
      node(53, 47, 2.8, AMBER, 1),
      node(61, 37, 3.1, AMBER, 1),
      node(48, 30, 1.8, BLUE, 0.72),
      node(48, 66, 1.8, BLUE, 0.72),
    ],
    edges: [
      [0, 1, 0.9],
      [1, 3, 0.9],
      [3, 5, 0.9],
      [5, 7, 0.9],
      [7, 9, 0.95],
      [9, 8, 0.95],
      [8, 6, 0.9],
      [6, 4, 0.9],
      [4, 2, 0.9],
      [2, 0, 0.9],
      [10, 11, 1],
      [11, 12, 1],
      [12, 13, 1],
      [0, 14, 0.35],
      [11, 15, 0.35],
      [15, 9, 0.35],
    ],
  },
}

function readHiddenPref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HIDE_KEY) === '1'
  } catch {
    return false
  }
}

function writeHiddenPref(hidden: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(HIDE_KEY, hidden ? '1' : '0')
  } catch {
    // ignore storage errors
  }
}

function normalizeMood(mood: PipMood): CanonicalMood {
  return mood === 'thumbsUp' ? 'thumbs-up' : mood
}

function poseKeyForMood(mood: CanonicalMood): PoseKey {
  return mood === 'helpful' ? 'welcome' : mood
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t))
  return 1 - Math.pow(1 - clamped, 3)
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const num = Number.parseInt(clean, 16)
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

function lerpHexColor(hexA: string, hexB: string, t: number): string {
  if (hexA === hexB || t <= 0) return hexA
  if (t >= 1) return hexB
  const [r1, g1, b1] = parseHexRgb(hexA)
  const [r2, g2, b2] = parseHexRgb(hexB)
  const r = Math.round(lerp(r1, r2, t))
  const g = Math.round(lerp(g1, g2, t))
  const b = Math.round(lerp(b1, b2, t))
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`
}

function rotatePoseAroundCenter(pose: ConstellationPose, angleDeg: number): ConstellationPose {
  if (!angleDeg) return pose
  const rad = (angleDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return {
    ...pose,
    nodes: pose.nodes.map(n => {
      const dx = n.x - VIEW_CENTER
      const dy = n.y - VIEW_CENTER
      return {
        ...n,
        x: round2(VIEW_CENTER + dx * cos - dy * sin),
        y: round2(VIEW_CENTER + dx * sin + dy * cos),
      }
    }),
  }
}

function resolveTargetPose(mood: CanonicalMood, pointAngle?: number | null): ConstellationPose {
  const key = poseKeyForMood(mood)
  const base = POSES[key]
  if (key === 'guiding' && pointAngle) {
    return rotatePoseAroundCenter(base, pointAngle)
  }
  return base
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`
}

function interpolatePoses(
  from: ConstellationPose,
  to: ConstellationPose,
  progress: number,
): RenderPose {
  const t = easeOutCubic(progress)
  const nodes = to.nodes.map((toNode, idx) => {
    const fromNode = from.nodes[idx] ?? toNode
    return {
      x: round2(lerp(fromNode.x, toNode.x, t)),
      y: round2(lerp(fromNode.y, toNode.y, t)),
      r: round2(lerp(fromNode.r, toNode.r, t)),
      color: lerpHexColor(fromNode.color, toNode.color, t),
      opacity: round2(lerp(fromNode.opacity, toNode.opacity, t)),
    }
  })

  const edgeMap = new Map<string, { from: number; to: number; wFrom: number; wTo: number }>()
  for (const [a, b, w] of from.edges) {
    const k = edgeKey(a, b)
    edgeMap.set(k, { from: Math.min(a, b), to: Math.max(a, b), wFrom: w, wTo: 0 })
  }
  for (const [a, b, w] of to.edges) {
    const k = edgeKey(a, b)
    const prev = edgeMap.get(k)
    if (prev) {
      prev.wTo = w
    } else {
      edgeMap.set(k, { from: Math.min(a, b), to: Math.max(a, b), wFrom: 0, wTo: w })
    }
  }

  const edges: RenderEdge[] = []
  for (const [key, entry] of edgeMap) {
    const weight = round2(lerp(entry.wFrom, entry.wTo, t))
    if (weight <= 0.02) continue
    const nA = nodes[entry.from]
    const nB = nodes[entry.to]
    const color = lerpHexColor(nA?.color ?? CYAN, nB?.color ?? BLUE, 0.5)
    edges.push({ key, from: entry.from, to: entry.to, weight, color })
  }

  return { nodes, edges }
}

function toStaticRenderPose(pose: ConstellationPose): RenderPose {
  return {
    nodes: pose.nodes,
    edges: pose.edges.map(([a, b, weight]) => {
      const from = Math.min(a, b)
      const to = Math.max(a, b)
      const nA = pose.nodes[from]
      const nB = pose.nodes[to]
      return {
        key: edgeKey(a, b),
        from,
        to,
        weight,
        color: lerpHexColor(nA?.color ?? CYAN, nB?.color ?? BLUE, 0.5),
      }
    }),
  }
}

function applyAmbientMotion(
  pose: RenderPose,
  targetMeta: ConstellationPose,
  phaseSec: number,
  blinking: boolean,
): RenderPose {
  const ambientSet = new Set(targetMeta.ambientIndices ?? [])
  const blinkSet = new Set(targetMeta.blinkIndices ?? [])

  const nodes = pose.nodes.map((n, idx) => {
    const isBlink = blinking && blinkSet.has(idx)
    const isAmbient = ambientSet.has(idx)
    const driftScale = isAmbient ? 1.05 : 0.35
    const dx = Math.sin(phaseSec * 1.7 + idx * 1.3) * driftScale
    const dy = Math.cos(phaseSec * 1.4 + idx * 0.9) * driftScale
    const twinkle = isAmbient ? 0.88 + 0.12 * Math.sin(phaseSec * 2.8 + idx) : 1
    return {
      ...n,
      x: round2(n.x + dx),
      y: round2(n.y + dy),
      r: round2(isBlink ? Math.max(0.7, n.r * 0.35) : n.r),
      opacity: round2(n.opacity * (isBlink ? 0.45 : twinkle)),
    }
  })

  return { nodes, edges: pose.edges }
}

export function PipMascot({
  mood = 'idle',
  speech,
  compact = false,
  tiny = false,
  pointAngle = null,
}: PipMascotProps): React.ReactElement {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [hidden, setHidden] = useState<boolean>(() => readHiddenPref())
  const [boopStep, setBoopStep] = useState<number | null>(null)
  const [blinking, setBlinking] = useState(false)
  const [hoverParallax, setHoverParallax] = useState({ x: 0, y: 0 })

  const reduced = motionReduced()
  const activeMood: CanonicalMood =
    boopStep !== null ? BOOP_CYCLE[boopStep]! : normalizeMood(mood)

  const targetPose = useMemo(
    () => resolveTargetPose(activeMood, pointAngle),
    [activeMood, pointAngle],
  )

  const [animatedPose, setAnimatedPose] = useState<RenderPose>(() =>
    toStaticRenderPose(targetPose),
  )

  const currentSnapshotRef = useRef<ConstellationPose>(targetPose)
  const morphRef = useRef<{
    from: ConstellationPose
    to: ConstellationPose
    startMs: number
  }>({
    from: targetPose,
    to: targetPose,
    startMs: 0,
  })
  const blinkingRef = useRef(blinking)
  blinkingRef.current = blinking

  // Update morph endpoints whenever targetPose changes under animated mode
  useEffect(() => {
    if (hidden || reduced || tiny) {
      currentSnapshotRef.current = targetPose
      morphRef.current = { from: targetPose, to: targetPose, startMs: 0 }
      return
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    morphRef.current = {
      from: currentSnapshotRef.current,
      to: targetPose,
      startMs: now,
    }
  }, [targetPose, hidden, reduced, tiny])

  // Periodic natural blink for eye-bearing poses
  useEffect(() => {
    if (hidden || reduced || tiny) {
      setBlinking(false)
      return
    }
    let clearBlink: ReturnType<typeof setTimeout> | undefined
    const blinkInterval = setInterval(() => {
      setBlinking(true)
      clearBlink = setTimeout(() => setBlinking(false), 140)
    }, 3800)
    return () => {
      clearInterval(blinkInterval)
      if (clearBlink) clearTimeout(clearBlink)
    }
  }, [hidden, reduced, tiny])

  // Single requestAnimationFrame morph + ambient constellation loop (disabled when reduced or tiny)
  useEffect(() => {
    if (hidden || reduced || tiny) return
    let rafId = 0
    const startEpoch = typeof performance !== 'undefined' ? performance.now() : Date.now()

    const tick = (now: number) => {
      const morph = morphRef.current
      const elapsed = Math.max(0, now - morph.startMs)
      const progress = morph.startMs === 0 ? 1 : Math.min(1, elapsed / MORPH_DURATION_MS)
      const interpolated = interpolatePoses(morph.from, morph.to, progress)

      currentSnapshotRef.current = {
        nodes: interpolated.nodes,
        edges: morph.to.edges,
        blinkIndices: morph.to.blinkIndices,
        ambientIndices: morph.to.ambientIndices,
      }

      const phaseSec = (now - startEpoch) / 1000
      setAnimatedPose(applyAmbientMotion(interpolated, morph.to, phaseSec, blinkingRef.current))
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [hidden, reduced, tiny])

  // Auto-clear boop mood + quip after 3.4s, resetting on each click
  useEffect(() => {
    if (boopStep === null) return
    const timer = setTimeout(() => setBoopStep(null), BOOP_CLEAR_MS)
    return () => clearTimeout(timer)
  }, [boopStep])

  function handleBoop(): void {
    setBoopStep(prev => (prev === null ? 0 : (prev + 1) % BOOP_CYCLE.length))
  }

  function toggleHidden(): void {
    const next = !hidden
    setHidden(next)
    writeHiddenPref(next)
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>): void {
    if (reduced || tiny) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2
    setHoverParallax({ x: round2(nx * 2.5), y: round2(ny * 2.5) })
  }

  function handlePointerLeave(): void {
    if (hoverParallax.x !== 0 || hoverParallax.y !== 0) {
      setHoverParallax({ x: 0, y: 0 })
    }
  }

  const displayPose = useMemo(
    () => (reduced || tiny ? toStaticRenderPose(targetPose) : animatedPose),
    [reduced, tiny, targetPose, animatedPose],
  )

  const svgSize = tiny ? 24 : compact ? 40 : 66

  const svgEl = (
    <svg
      width={svgSize}
      height={svgSize}
      viewBox="0 0 96 96"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={`${uid}-bg`} cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor="#172554" />
          <stop offset="65%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#070b14" />
        </radialGradient>
        <radialGradient id={`${uid}-aura`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.28" />
          <stop offset="65%" stopColor="#3b82f6" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
        </radialGradient>
        <filter id={`${uid}-glow`} x="-35%" y="-35%" width="170%" height="170%">
          <feGaussianBlur stdDeviation="1.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* High-contrast dark-slate backdrop circle so cyan & amber pop on light and dark cards */}
      <circle
        cx="48"
        cy="48"
        r="42"
        fill={`url(#${uid}-bg)`}
        stroke="#38bdf8"
        strokeOpacity="0.42"
        strokeWidth="1.4"
        data-pip-backdrop="true"
      />

      {/* Subtle cursor-parallax glow aura */}
      <ellipse
        cx={round2(48 + hoverParallax.x * 1.4)}
        cy={round2(48 + hoverParallax.y * 1.4)}
        rx="28"
        ry="28"
        fill={`url(#${uid}-aura)`}
      />

      {/* Constellation connecting edges */}
      <g strokeLinecap="round">
        {displayPose.edges.map(edge => {
          const fromNode = displayPose.nodes[edge.from]
          const toNode = displayPose.nodes[edge.to]
          if (!fromNode || !toNode) return null
          return (
            <line
              key={edge.key}
              x1={fromNode.x}
              y1={fromNode.y}
              x2={toNode.x}
              y2={toNode.y}
              stroke={edge.color}
              strokeWidth={round2(1.05 + edge.weight * 1.15)}
              strokeOpacity={round2(Math.min(0.92, edge.weight * 0.88))}
            />
          )
        })}
      </g>

      {/* 16 glowing constellation nodes */}
      <g
        filter={tiny ? undefined : `url(#${uid}-glow)`}
        transform={
          hoverParallax.x || hoverParallax.y
            ? `translate(${round2(hoverParallax.x * 0.45)} ${round2(hoverParallax.y * 0.45)})`
            : undefined
        }
      >
        {displayPose.nodes.map((n, idx) => (
          <circle
            key={idx}
            data-pip-node={idx}
            cx={n.x}
            cy={n.y}
            r={n.r}
            fill={n.color}
            fillOpacity={n.opacity}
          />
        ))}
      </g>
    </svg>
  )

  if (tiny) {
    return hidden ? (
      <></>
    ) : (
      <span
        className="inline-flex items-center shrink-0"
        data-testid="pip-mascot-tiny"
        data-pip-mood={activeMood}
      >
        {svgEl}
      </span>
    )
  }

  if (compact) {
    return hidden ? (
      <></>
    ) : (
      // Decoration beside the words: not a Tab stop or something read out; a click still says hello
      <span
        aria-hidden="true"
        onClick={handleBoop}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        data-testid="pip-mascot-compact"
        data-pip-mood={activeMood}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full hover:bg-blue-50 dark:hover:bg-slate-800 p-1"
      >
        {svgEl}
      </span>
    )
  }

  if (hidden) {
    return (
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={toggleHidden}
          className="hit-44 min-h-11 inline-flex items-center gap-2 text-base text-slate-600 dark:text-slate-300 underline hover:no-underline rounded-lg px-2 py-1 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
        >
          <Eye className="w-4 h-4" aria-hidden="true" />
          Show companion
        </button>
      </div>
    )
  }

  const shownSpeech =
    boopStep !== null ? BOOP_QUIPS[boopStep]! : speech ?? DEFAULT_SPEECH

  return (
    <div
      data-testid="pip-mascot"
      data-pip-mood={activeMood}
      className="flex items-center gap-3 rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-slate-800/80 p-3"
    >
      <button
        type="button"
        onClick={handleBoop}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        aria-label="Say hello to Pip, your Pulse guide"
        className="hit-44 min-h-11 min-w-11 shrink-0 rounded-lg hover:bg-blue-100/70 dark:hover:bg-slate-700/70 p-1 transition-colors focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
      >
        {svgEl}
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-base font-bold text-blue-700 dark:text-blue-300">
            Pip · your offline helper
          </span>
          <button
            type="button"
            onClick={toggleHidden}
            className="hit-44 min-h-11 inline-flex items-center gap-1 text-base text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 rounded-lg px-2 py-1 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          >
            <EyeOff className="w-4 h-4" aria-hidden="true" />
            Hide companion
          </button>
        </div>
        <p className="text-base leading-snug text-slate-800 dark:text-slate-100">
          {shownSpeech}
        </p>
      </div>
    </div>
  )
}
