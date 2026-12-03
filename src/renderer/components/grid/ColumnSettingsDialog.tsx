import { isWorkedOutType } from '../../../shared/workedOut'
import React from 'react'
import { Activity, Asterisk, CalendarDays, Columns3, Link2, List, Palette } from 'lucide-react'
import type { Column, ParsedAlertRule } from '../../../shared/types'
import { takesDeadlineRule } from '../../../shared/types'
import { canBeRequired } from '../../../shared/requiredFields'
import { canBeStage, stageConfigOf } from '../../../shared/stages'
import { Dialog } from '../ui/Dialog'
import { SecondaryButton } from '../ui/Button'
import { useFeature } from '../../hooks/useFeature'
import { useVocab } from '../../hooks/useVocab'
import { DoneChecklistPicker } from './DoneChecklistPicker'
import { NoteUpdatePicker } from './NoteUpdatePicker'
import { CalendarColumnSwitch } from './CalendarColumnSwitch'
import { dateOnlyOn } from './dateOnly'
import { SettingSwitchRow } from './SettingSwitchRow'
import { MoreSettings } from '../settings/MoreSettings'
import { ExplainOptions } from '../help/ExplainOptions'
import { ColumnAboutFields } from './ColumnAboutFields'

export interface ColumnSettingsDialogProps {
  column: Column
  /** The column's parsed config */
  colConfig: Record<string, unknown> & { log_changes?: boolean; required?: boolean; date_only?: boolean; note_updates?: unknown; done_checklist_id?: number | null }
  /** A link column whose link type was found: its settings can open */
  hasLinkType: boolean
  currentAlertRule: ParsedAlertRule | undefined
  onClose: () => void
  onToggleLogChanges: () => void
  onToggleRequired: () => void
  onToggleDateOnly: () => void
  onOpenColorRules: () => void
  onOpenEditOptions: () => void
  onOpenStageSettings: () => void
  onOpenLinkSettings: () => void
  onNoteUpdatesChange: (types: string[]) => void
  onDoneChecklistChange: (templateId: number | null) => void
  /** Save the column's description or starting value ("What this column is for", "Start new … with") */
  onSaveColumn: (updates: Partial<Column>) => Promise<boolean>
}

/** Column settings (G-21): required, choices, colors, changes in notes, stage, links, deadline extras */
export function ColumnSettingsDialog({
  column, colConfig, hasLinkType, currentAlertRule, onClose, onToggleLogChanges, onToggleRequired, onToggleDateOnly, onOpenColorRules,
  onOpenEditOptions, onOpenStageSettings, onOpenLinkSettings, onNoteUpdatesChange, onDoneChecklistChange, onSaveColumn,
}: ColumnSettingsDialogProps): React.ReactElement {
  const { t } = useVocab()
  const checklistsOn = useFeature('checklists')
  const stagesOn = useFeature('stages')
  // A summary is worked out: nothing marks it done, no note moves it, and it has no changes to keep
  const workedOut = isWorkedOutType(column.column_type)
  const doneChecklistShown = takesDeadlineRule(column.column_type) && !workedOut && !!currentAlertRule && checklistsOn
  // A modal: focus goes in, Tab stays in, Escape closes, focus comes back (AUDIT-047)
  return (
    <Dialog open onClose={onClose} title={<>“{column.name}” settings</>} size="md"
      footer={<SecondaryButton onClick={onClose}>Close</SecondaryButton>}>
      <ExplainOptions topic="col-settings" className="mb-3" />
      <ColumnAboutFields column={column} onSave={onSaveColumn} />
      <div onClick={e => { if ((e.target as HTMLElement).closest('button[data-opens]')) onClose() }}>
      {/* The on/off settings are real switches with a line each on what they do (B-10) */}
      {canBeRequired(column.column_type) && (
        <SettingSwitchRow
          icon={<Asterisk className="w-4 h-4" />}
          label="Must be filled in"
          description="Empty cells show “Missing” and are listed in the Missing information report."
          checked={!!colConfig.required}
          onChange={onToggleRequired}
        />
      )}

      {/* A date with a rule says how it stands beside the date; some lists only want the date */}
      {column.column_type === 'date' && currentAlertRule && (
        <SettingSwitchRow
          icon={<CalendarDays className="w-4 h-4" />}
          label="Show only the date"
          description="Hide words like “in 5 days”; the color stays, and the words show when you point at the cell."
          checked={dateOnlyOn(colConfig)}
          onChange={onToggleDateOnly}
        />
      )}

      {/* Its deadlines on the Calendar, or not (the Calendar's "Which deadlines…" menu writes the same setting) */}
      {takesDeadlineRule(column.column_type) && currentAlertRule && <CalendarColumnSwitch columnId={column.id} />}

      <hr className="my-2 border-slate-200 dark:border-slate-700" />

      <button
        data-opens
        className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
        onClick={onOpenColorRules}
      >
        <Palette className="w-4 h-4" />
        Color rules for this column…
      </button>

      {/* The choices of a dropdown or status column (B-46) */}
      {(column.column_type === 'dropdown' || column.column_type === 'status') && (
        <button
        data-opens
          className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
          onClick={onOpenEditOptions}
        >
          <List className="w-4 h-4" />
          Edit the choices…
        </button>
      )}

      {/* Stage (W06): one status or dropdown column per list drives the board */}
      {stagesOn && canBeStage(column.column_type) && (
        <button
        data-opens
          className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
          onClick={onOpenStageSettings}
        >
          <Columns3 className="w-4 h-4" />
          {stageConfigOf(column) ? `${t('stage', { cap: true })} settings…` : `Use as the ${t('stage')}…`}
        </button>
      )}

      {/* Link columns (W04): names, how many, or remove the link */}
      {hasLinkType && (
        <button
        data-opens
          className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
          onClick={onOpenLinkSettings}
        >
          <Link2 className="w-4 h-4" />
          Link settings…
        </button>
      )}


      {takesDeadlineRule(column.column_type) && !workedOut && (
        <div className="mt-2 border-t border-slate-200 dark:border-slate-700 pt-2">
          <NoteUpdatePicker
            value={Array.isArray(colConfig.note_updates) ? colConfig.note_updates : []}
            onChange={onNoteUpdatesChange}
          />
        </div>
      )}

      {/* Few use these: folded away, open when one is set (Q1c) */}
      {!workedOut && <MoreSettings changed={!!colConfig.log_changes || (doneChecklistShown && colConfig.done_checklist_id != null)} className="mt-2" data-testid="column-settings-more">
        <SettingSwitchRow
          icon={<Activity className="w-4 h-4" />}
          label="Keep a history of changes"
          description={`Write every change to this column into the ${t('record')}'s notes.`}
          checked={!!colConfig.log_changes}
          onChange={onToggleLogChanges}
        />
        {doneChecklistShown && (
          <DoneChecklistPicker value={colConfig.done_checklist_id ?? null} onChange={onDoneChecklistChange} />
        )}
      </MoreSettings>}
      </div>
    </Dialog>
  )
}
