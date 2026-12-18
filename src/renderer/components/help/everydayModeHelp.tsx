import React from 'react'
import { Unlock } from 'lucide-react'
import toast from 'react-hot-toast'
import type { GuideTarget, HelpTopic, QuickActionKind } from '../../../shared/help/types'
import { setupHidden, useEverydayModeStore } from '../../stores/everydayModeStore'
import { SecondaryButton } from '../ui/Button'
import { normLabel } from './findTarget'

export const EVERYDAY_MODE_HELP_TEXT =
  "Everyday mode is on: setup tools are hidden so they aren't changed by accident. Anyone can switch it off."

/** Under a setup list Settings shows read-only in Everyday mode */
export function EverydayReadOnlyNote(): React.ReactElement {
  return (
    <p className="text-base text-slate-600 dark:text-slate-300" data-testid="everyday-read-only">
      Changing these is hidden while Everyday mode is on.
    </p>
  )
}

/**
 * Which quick actions change setup (lists, columns, rules, features, the library's editors).
 * Everyday mode hides those; adding a record, opening its page, switching to a board that is
 * already set up and starting a report are day-to-day work.
 */
const CHANGES_SETUP: Record<QuickActionKind, boolean> = {
  'create-starter-list': true,
  'add-dropdown-column': true,
  'add-stage-column': true,
  'switch-board-view': false,
  'add-date-column': true,
  'add-amount-column': true,
  'add-starter-record': false,
  'open-first-record': false,
  'open-link-setup': true,
  'open-deadline-rule': true,
  'open-new-form': true,
  'open-new-checklist': true,
  'open-new-letter': true,
  'open-new-report': false,
  'enable-feature': true,
}

export function changesSetup(kind: QuickActionKind): boolean {
  return CHANGES_SETUP[kind]
}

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
  'rename',
  'change type',
  'edit the choices',
  'set up board lanes',
  'manage forms',
  'show or hide columns',
  'move column to the trash',
  'save words',
  'open a template file',
  // The dashboard's cards, and a report's "Show on dashboard"
  'customize',
  'show on dashboard',
])

/**
 * Topics about Words & features and template files, which Everyday mode hides as a whole, and
 * about Settings it shows read-only or hides then (note kinds, note formats and own numbers,
 * requirements, days off, Start over), the sidebar's list order and color rules
 */
const SETUP_TOPIC_IDS = new Set([
  'set-words', 'set-features', 'tpl-update', 'tpl-file-only', 'tpl-sample-data', 'start-sample-data',
  'note-kinds', 'note-formats', 'note-measures', 'note-time', 'note-mileage', 'req-setup', 'dl-days-off', 'set-erase', 'list-reorder',
  'list-color-rules', 'list-copy-color-rules',
])

/** Whether a single guide target points at a setup control hidden when Everyday mode is on */
export function isEverydayLockedTarget(target: GuideTarget, fill: (text: string) => string): boolean {
  if ('tour' in target) return SETUP_LOCKED_TOURS.has(target.tour)
  if ('css' in target) return target.css.includes('#new-col-name') || target.css.includes('#feature-')
  if ('label' in target) {
    if (target.template) return target.template === 'checklist'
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
  if (SETUP_TOPIC_IDS.has(topic.id)) return true
  if (topic.area === 'columns' || topic.go.screen === 'templates') return true
  if (topic.quickAction && changesSetup(topic.quickAction.kind)) return true
  return topic.guide.some(s => isEverydayLockedTarget(s.target, fill))
}

/**
 * For a path into setup that Everyday mode hides elsewhere (an event, a link, a cell):
 * when it is on, say so with the way to switch it off, and tell the caller to stop.
 */
export function refuseInEverydayMode(): boolean {
  if (!setupHidden()) return false
  toast(tt => <EverydayModeToast id={tt.id} />, { id: 'everyday-mode-refused', duration: 8000 })
  return true
}

function EverydayModeToast({ id }: { id: string }): React.ReactElement {
  return (
    <span className="flex flex-wrap items-center gap-3 text-base">
      <span>{EVERYDAY_MODE_HELP_TEXT}</span>
      <SecondaryButton size="compact" icon={<Unlock className="w-4 h-4" />}
        onClick={() => { toast.dismiss(id); void turnOffEverydayModeFromHelp() }}>
        Turn off Everyday mode
      </SecondaryButton>
    </span>
  )
}

export async function turnOffEverydayModeFromHelp(): Promise<boolean> {
  const ok = await useEverydayModeStore.getState().setEverydayMode(false)
  if (ok) {
    toast.success('Everyday mode is off — setup tools are showing again.')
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
