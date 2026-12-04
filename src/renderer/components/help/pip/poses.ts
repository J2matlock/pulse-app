/**
 * Pip's resting shapes: one per pose, 16 stars each. Index i is the same star
 * in every pose, so a mood change moves each star to its new place.
 */
import { AMBER, BLUE, CYAN, VIEW_CENTER, type PipNode, type PipPose } from './types'

/** Every mood name the app may pass; `thumbsUp` and `helpful` are kept as aliases */
export const PIP_MOODS = [
  'idle',
  'welcome',
  'listening',
  'thinking',
  'puzzled',
  'guiding',
  'thumbs-up',
  'thumbsUp',
  'celebrate',
  'eureka',
  'calm',
  'helpful',
] as const
export type PipMood = (typeof PIP_MOODS)[number]

/** The moods that have a pose of their own */
export const POSE_KEYS = [
  'idle',
  'welcome',
  'listening',
  'thinking',
  'puzzled',
  'guiding',
  'thumbs-up',
  'celebrate',
  'eureka',
  'calm',
] as const
export type PoseKey = (typeof POSE_KEYS)[number]

/** What data-pip-mood says: `thumbsUp` reads as `thumbs-up`, `helpful` stays itself */
export type CanonicalMood = Exclude<PipMood, 'thumbsUp'>

function node(x: number, y: number, r = 2.3, color = CYAN, opacity = 0.95): PipNode {
  return { x, y, r, color, opacity }
}

export const POSES: Record<PoseKey, PipPose> = {
  idle: {
    eyes: [0, 1],
    mouth: [2, 3, 4, 5, 6],
    ambient: [7, 8, 9, 10, 11, 12, 15],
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
    eyes: [0, 1],
    mouth: [2, 3, 4, 5, 6],
    ambient: [10, 11, 12, 13, 14, 15],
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
    eyes: [0, 1],
    mouth: [2, 3, 4],
    ambient: [9, 10, 11, 12, 13, 14, 15],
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
    eyes: [],
    mouth: [],
    ambient: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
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
    eyes: [],
    mouth: [],
    ambient: [9, 10, 11, 12, 13, 14, 15],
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
    eyes: [],
    mouth: [],
    ambient: [11, 12, 13, 14, 15],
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
    eyes: [],
    mouth: [],
    ambient: [14, 15],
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
    eyes: [0, 1],
    mouth: [2, 3, 4, 5, 6],
    ambient: [7, 8, 9, 10, 11, 12, 13, 14, 15],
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
    eyes: [],
    mouth: [],
    ambient: [0, 7, 8, 9, 15],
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
    eyes: [],
    mouth: [],
    ambient: [14, 15],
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

export function normalizeMood(mood: PipMood): CanonicalMood {
  return mood === 'thumbsUp' ? 'thumbs-up' : mood
}

export function poseKeyForMood(mood: CanonicalMood): PoseKey {
  return mood === 'helpful' ? 'welcome' : mood
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function rotatePose(pose: PipPose, angleDeg: number): PipPose {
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

// The guide overlay re-renders while it glides, so one object per angle keeps
// the engine's per-pose caches (shape assignments) from being rebuilt each time
const rotated = new Map<number, PipPose>()

/** The pose a mood rests in; guiding turns about (48, 48) to point at the target */
export function resolveTargetPose(mood: CanonicalMood, pointAngle?: number | null): PipPose {
  const key = poseKeyForMood(mood)
  const base = POSES[key]
  if (key !== 'guiding' || !pointAngle) return base
  const angle = Math.round(pointAngle)
  const hit = rotated.get(angle)
  if (hit) return hit
  if (rotated.size > 400) rotated.clear()
  const made = rotatePose(base, angle)
  rotated.set(angle, made)
  return made
}
