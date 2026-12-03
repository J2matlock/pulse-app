/**
 * "How it's worked out…" for a summary or calculated column: what it does
 * now (or why it can't), and the same fields Add a column shows, to change it.
 */
import React, { useState } from 'react'
import toast from 'react-hot-toast'
import { friendlyError } from '../../utils/friendlyError'
import { AlertTriangle } from 'lucide-react'
import type { Column } from '../../../shared/types'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { useGridStore } from '../../stores/gridStore'
import { ExplainOptions } from '../help/ExplainOptions'
import {
  FormulaFields, SummaryFields, formulaDraftOf, formulaFromDraft, summaryDraftOf, summaryFromDraft, useWorkedOutSources,
  type FormulaDraft, type SummaryDraft,
} from './WorkedOutFields'

export function WorkedOutDialog({ column, allColumns, onClose }: {
  column: Column
  /** The list's columns, hidden ones too */
  allColumns: Column[]
  onClose: () => void
}): React.ReactElement {
  const info = useGridStore(s => s.workedOutInfo[column.id])
  const updateColumn = useGridStore(s => s.updateColumn)
  const isSummary = column.column_type === 'summary'
  const sources = useWorkedOutSources(isSummary ? column.grid_id : null)
  const [summary, setSummary] = useState<SummaryDraft>(() => summaryDraftOf(column))
  const [formula, setFormula] = useState<FormulaDraft>(() => formulaDraftOf(column, allColumns))
  const [saving, setSaving] = useState(false)

  async function save() {
    let cfg: Record<string, unknown> = {}
    try { cfg = JSON.parse(column.config || '{}') as Record<string, unknown> } catch { /* start again */ }
    if (isSummary) {
      const r = summaryFromDraft(summary)
      if (!r.ok) { toast.error(friendlyError(r.error)); return }
      cfg.summary = r.summary
    } else {
      const r = formulaFromDraft(formula, allColumns, column.id)
      if (!r.ok) { toast.error(friendlyError(r.error)); return }
      cfg.formula = r.formula
    }
    setSaving(true)
    try {
      if (await updateColumn(column.id, { config: JSON.stringify(cfg) })) onClose()
    } finally { setSaving(false) }
  }

  return (
    <Dialog open onClose={onClose} size="lg" title={<>How “{column.name}” is worked out</>}
      footer={<>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton busy={saving} onClick={() => void save()}>Save</PrimaryButton>
      </>}>
      <ExplainOptions topic={column.column_type === 'summary' ? 'col-summary' : 'col-calculated'} className="mb-3" />
      <div className="space-y-4">
        {info?.problem && (
          <p role="alert" className="flex items-start gap-2 rounded-lg border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3 text-base text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 mt-1 flex-shrink-0" aria-hidden="true" />{info.problem}
          </p>
        )}
        {isSummary
          ? <SummaryFields sources={sources} draft={summary} onChange={setSummary} />
          : <FormulaFields columns={allColumns} selfId={column.id} draft={formula} onChange={setFormula} />}
      </div>
    </Dialog>
  )
}
