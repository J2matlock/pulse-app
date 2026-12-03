import React from 'react'
import { Unlock } from 'lucide-react'
import toast from 'react-hot-toast'
import type { GuideTarget, HelpTopic } from '../../../shared/help/types'
import { useEverydayModeStore } from '../../stores/everydayModeStore'
import { SecondaryButton } from '../ui/Button'
import { normLabel } from './findTarget'

export const EVERYDAY_MODE_HELP_TEXT =
  'Everyday mode is on (setup controls are hidden so nothing gets changed by accident).'

const SETUP_LOCKED_TOURS = new Set(['new-caseload', 'add-column'])

const SETUP_LOCKED_LABELS = new Set([
  'add column',
  'add a column',
  'column options',
  'column settings',
  'deadline rule',
  'new rule',
  'add deadline rule',
  'forms',
  'new form',
  'new letter',
  'new checklist template',
  'choose columns',
  'remove sample data',
  'start over',
  'import from csv or excel',
  'link settings',
  "how it's worked out",
])

/** Whether a single guide target points at a setup control hidden when Everyday mode is on */
export function isEverydayLockedTarget(target: GuideTarget, fill: (text: string) => string): boolean {
  if ('tour' in target) return SETUP_LOCKED_TOURS.has(target.tour)
  if ('css' in target) return target.css.includes('#new-col-name')
  if ('label' in target) {
    const raw = normLabel(target.label)
    const filled = normLabel(fill(target.label))
    if (SETUP_LOCKED_LABELS.has(raw) || SETUP_LOCKED_LABELS.has(filled)) return true
    const listSettings = normLabel(fill('{List} settings'))
    const listOptions = normLabel(fill('{List} options'))
    const deleteList = normLabel(fill('Delete {list}'))
    const useAsStage = normLabel(fill('Use as the {stage}'))
    const stageSettings = normLabel(fill('{Stage} settings'))
    return [listSettings, listOptions, deleteList, useAsStage, stageSettings].includes(filled)
  }
  return false
}

/** Whether a help topic teaches building or editing workspace structure hidden by Everyday mode */
export function isSetupBuilderTopic(topic: HelpTopic, fill: (text: string) => string): boolean {
  if (topic.id === 'set-everyday-mode') return false
  if (topic.area === 'columns' || topic.area === 'links' || topic.go.screen === 'templates') return true
  if (topic.quickAction) return true
  return topic.guide.some(s => isEverydayLockedTarget(s.target, fill))
}

export async function turnOffEverydayModeFromHelp(): Promise<boolean> {
  const ok = await useEverydayModeStore.getState().setEverydayMode(false)
  if (ok) {
    toast.success('Everyday mode is off — setup controls are visible again.')
  } else {
    toast.error("Couldn't turn off Everyday mode. Try again.")
  }
  return ok
}

export function EverydayModeBanner(): React.ReactElement {
  return (
    <div
      role="status"
      data-testid="help-everyday-mode-banner"
      className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-base text-slate-900 dark:text-slate-50"
    >
      <span>{EVERYDAY_MODE_HELP_TEXT}</span>
      <SecondaryButton
        size="compact"
        icon={<Unlock className="w-4 h-4" />}
        onClick={() => void turnOffEverydayModeFromHelp()}
      >
        Turn off Everyday mode
      </SecondaryButton>
    </div>
  )
}
