/**
 * The tour, played by the help box's guide: each tour step becomes a guide
 * step on the real screen, so there is one mechanism for both.
 */
import type { GuideStep } from '../../../shared/help/types'
import { STEPS, tourSteps, type TourStep } from '../shared/tourSteps'
import { featureNow } from '../../hooks/useFeature'
import { screenOfHash } from './findTarget'

/** Tour steps by id, leaving out switched-off features (no walk to a hidden page) */
export function showMeSteps(ids: string[]): TourStep[] {
  return ids
    .map(id => STEPS.find(s => s.id === id))
    .filter((s): s is TourStep => s != null && (!s.feature || featureNow(s.feature)))
}

function parseTourTarget(selector: string): GuideStep['target'] {
  const m = /^\[data-tour="([^"]+)"\]$/.exec(selector.trim())
  return m ? { tour: m[1]! } : { css: selector }
}

export function asGuideSteps(steps: TourStep[]): GuideStep[] {
  return steps.map(s => {
    const place = s.route ? screenOfHash(s.route) : null
    return {
      target: parseTourTarget(s.target),
      do: `${s.title}: ${s.subtitle}`,
      why: s.description,
      next: s.tip ?? 'When you are ready, press Next.',
      ...(place ? { place } : {}),
    }
  })
}

/** Every switched-on tour step, for "Take the tour" */
export function tourGuideSteps(): GuideStep[] {
  return asGuideSteps(tourSteps(STEPS))
}
