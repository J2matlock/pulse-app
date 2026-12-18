/**
 * The SVG skeleton Pip is drawn into. Still (reduced motion, tiny) it is drawn
 * once from the pose. Animated, React renders fixed pools of lines, stars,
 * sparks and rings once and the frame loop moves them (writer.ts), so a frame
 * costs attribute writes, not a React render.
 */
import React, { useState } from 'react'
import { mixColor, restFrame } from './engine'
import { round2 } from './poses'
import { BLUE, CYAN, POOL, type PipFrame, type PipPose } from './types'

export interface PipSvgProps {
  uid: string
  size: number
  pose: PipPose
  animated: boolean
  compact: boolean
  tiny: boolean
  svgRef?: (el: SVGSVGElement | null) => void
}

function Defs({ uid }: { uid: string }): React.ReactElement {
  return (
    <defs>
      <radialGradient id={`${uid}-bg`} cx="50%" cy="45%" r="55%">
        <stop offset="0%" stopColor="#1e3471" />
        <stop offset="65%" stopColor="#111e3a" />
        <stop offset="100%" stopColor="#070b1b" />
      </radialGradient>
      <radialGradient id={`${uid}-aura`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.28" />
        <stop offset="65%" stopColor="#3b82f6" stopOpacity="0.1" />
        <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={`${uid}-warm`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.34" />
        <stop offset="65%" stopColor="#f97316" stopOpacity="0.12" />
        <stop offset="100%" stopColor="#f97316" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={`${uid}-flare`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#f0f9ff" stopOpacity="0.7" />
        <stop offset="55%" stopColor="#67e8f9" stopOpacity="0.22" />
        <stop offset="100%" stopColor="#67e8f9" stopOpacity="0" />
      </radialGradient>
      {/* Effects may spill just past the backdrop, never across the card's words */}
      <clipPath id={`${uid}-clip`}>
        <circle cx="48" cy="48" r="46.5" />
      </clipPath>
      <linearGradient id={`${uid}-glaze`} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="#baf1ff" stopOpacity=".44" />
        <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
      </linearGradient>
      <filter id={`${uid}-glow`} x="-35%" y="-35%" width="170%" height="170%">
        <feGaussianBlur stdDeviation="1.5" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    </defs>
  )
}

function Backdrop({ uid }: { uid: string }): React.ReactElement {
  // High-contrast dark backdrop so cyan and amber read on light, dark and Bliss cards alike
  return (
    <g>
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
      <path d="M11 41 A38 38 0 0 1 85 41" stroke={`url(#${uid}-glaze)`} strokeWidth="1.5" strokeLinecap="round" />
      <path d="M18 38h.1 M31 17h.1 M43 23h.1 M61 16h.1 M78 37h.1 M69 49h.1 M16 55h.1 M29 76h.1 M67 72h.1 M57 81h.1"
        stroke="#c3edff" strokeWidth="1.5" strokeLinecap="round" opacity="0.48" />
    </g>
  )
}

function edgeColor(pose: PipPose, a: number, b: number): string {
  return mixColor(pose.nodes[a]?.color ?? CYAN, pose.nodes[b]?.color ?? BLUE, 0.5)
}

function StillPip({ uid, size, pose, tiny }: PipSvgProps): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" fill="none" aria-hidden="true">
      <Defs uid={uid} />
      <Backdrop uid={uid} />
      <ellipse cx="48" cy="48" rx="28" ry="28" fill={`url(#${uid}-aura)`} />
      <g strokeLinecap="round">
        {pose.edges.map(([a, b, weight]) => {
          const from = pose.nodes[a]
          const to = pose.nodes[b]
          if (!from || !to) return null
          return (
            <line
              key={`${Math.min(a, b)}-${Math.max(a, b)}`}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={edgeColor(pose, a, b)}
              strokeWidth={round2(1.05 + weight * 1.15)}
              strokeOpacity={round2(Math.min(0.92, weight * 0.88))}
            />
          )
        })}
      </g>
      <g filter={tiny ? undefined : `url(#${uid}-glow)`}>
        {pose.nodes.map((n, idx) => (
          <circle key={idx} data-pip-node={idx} cx={n.x} cy={n.y} r={n.r} fill={n.color} fillOpacity={n.opacity} />
        ))}
        {!tiny && pose.eyes.map(i => {
          const eye = pose.nodes[i]
          return eye && <circle key={i} cx={eye.x - eye.r * 0.24} cy={eye.y - eye.r * 0.33} r={eye.r * 0.42} fill="#f0f9ff" />
        })}
      </g>
    </svg>
  )
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i)
}

function LivePip({ uid, size, pose, compact, svgRef }: PipSvgProps): React.ReactElement {
  // Drawn once from the pose Pip first showed; after that only the loop moves these
  const [first] = useState<PipFrame>(() => restFrame(pose))
  const sparks = compact ? POOL.particles.compact : POOL.particles.full
  const rings = compact ? POOL.rings.compact : POOL.rings.full
  return (
    <svg ref={svgRef} width={size} height={size} viewBox="0 0 96 96" fill="none" aria-hidden="true">
      <Defs uid={uid} />
      <Backdrop uid={uid} />
      <ellipse data-pip-aura="cool" cx="48" cy="48" rx="28" ry="28" fill={`url(#${uid}-aura)`} />
      <ellipse data-pip-aura="warm" cx="48" cy="48" rx="28" ry="28" fill={`url(#${uid}-warm)`} opacity="0" />
      <circle data-pip-aura="flare" cx="48" cy="48" r="30" fill={`url(#${uid}-flare)`} opacity="0" />
      <g fill="none" clipPath={`url(#${uid}-clip)`}>
        {range(rings).map(i => (
          <circle key={i} data-pip-ring={i} cx="48" cy="48" r="1" stroke={CYAN} strokeOpacity="0" />
        ))}
      </g>
      <g data-pip-body="true">
        <g strokeLinecap="round">
          {range(POOL.edges).map(i => {
            const e = first.edges[i]
            const a = e ? first.nodes[e.from] : undefined
            const b = e ? first.nodes[e.to] : undefined
            return a && b && e ? (
              <line
                key={i}
                data-pip-edge={i}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke={mixColor(a.color, b.color, 0.5)}
                strokeWidth={round2(1.05 + e.weight * 1.15)}
                strokeOpacity={round2(Math.min(0.92, e.weight * 0.88))}
              />
            ) : (
              <line key={i} data-pip-edge={i} x1="48" y1="48" x2="48" y2="48" stroke={CYAN} strokeOpacity="0" />
            )
          })}
        </g>
        <g filter={`url(#${uid}-glow)`}>
          {first.nodes.map((n, idx) => (
            <circle key={idx} data-pip-node={idx} cx={n.x} cy={n.y} r={n.r} fill={n.color} fillOpacity={n.opacity} />
          ))}
        </g>
      </g>
      <g filter={`url(#${uid}-glow)`} clipPath={`url(#${uid}-clip)`} strokeLinecap="round">
        {range(sparks).map(i => (
          <React.Fragment key={i}>
            <line data-pip-spark={i} x1="48" y1="48" x2="48" y2="48" stroke={CYAN} strokeOpacity="0" />
            <circle data-pip-spark={i} cx="48" cy="48" r="0" fill={CYAN} fillOpacity="0" />
          </React.Fragment>
        ))}
      </g>
    </svg>
  )
}

export function PipSvg(props: PipSvgProps): React.ReactElement {
  return props.animated ? <LivePip {...props} /> : <StillPip {...props} />
}
