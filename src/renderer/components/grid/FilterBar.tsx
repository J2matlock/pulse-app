import React, { useState, useRef } from 'react'
import toast from 'react-hot-toast'
import { X, Filter, Save, Tag } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGridStore } from '../../stores/gridStore'
import { ROW_TAG_COLUMN_ID, ANY_DEADLINE_COLUMN_ID } from '../../../shared/types'
import { Tooltip } from '../shared/Tooltip'
import { useVocab } from '../../hooks/useVocab'
import { OPERATOR_LABELS, NO_VALUE_OPS, filterValueLabel, includeBlankSuffix } from './filterOptions'

export function FilterBar(): React.ReactElement | null {
  const { t } = useVocab()
  const records = t('record', { many: true })
  const rows = useGridStore(s => s.rows)
  const hiddenColumns = useGridStore(s => s.hiddenColumns)
  const { activeFilters, filterMode, columns } = useGridStore(useShallow(s => ({
    activeFilters: s.activeFilters, filterMode: s.filterMode,
    columns: s.columns,
  })))

  const { removeFilter, clearFilters, setFilterMode, saveFilter } = useGridStore(useShallow(s => ({
    removeFilter: s.removeFilter, clearFilters: s.clearFilters,
    setFilterMode: s.setFilterMode, saveFilter: s.saveFilter,
  })))

  const [saveNameInput, setSaveNameInput] = useState('')
  const [showSaveName, setShowSaveName] = useState(false)
  const chipBarRef = useRef<HTMLDivElement>(null)

  async function handleSaveFilter() {
    const trimmed = saveNameInput.trim()
    if (!trimmed) return
    // Only the filters: picking it later must not change the columns, sort or layout
    if (!(await saveFilter(trimmed))) return
    toast.success(`Saved "${trimmed}". Pick it under Filter any time.`)
    setSaveNameInput('')
    setShowSaveName(false)
  }

  if (activeFilters.length === 0) {
    // Render nothing when no filters are active (FilterControls in GridToolbar opens the builder)
    return null
  }

  return (
    <>
      {/* Active filter chips */}
      {activeFilters.length > 0 && (
        <div ref={chipBarRef} className="flex items-center gap-2 px-4 py-1.5 bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 flex-wrap" role="status" aria-live="polite" aria-atomic="true" aria-label={`${activeFilters.length} active filter${activeFilters.length !== 1 ? 's' : ''}`}>
          <Filter className="w-4 h-4 text-blue-500 flex-shrink-0" />
          {activeFilters.length >= 2 && (
            // A labelled choice, not a pill that looks like a label (UX-B-17)
            <label className="flex items-center gap-2 text-base text-blue-800 dark:text-blue-200">
              Show {records} that match
              <select
                value={filterMode}
                onChange={e => setFilterMode(e.target.value === 'or' ? 'or' : 'and')}
                className="input text-base py-0.5"
                style={{ minHeight: 36 }}
                data-testid="filter-match-mode"
              >
                <option value="and">all of these</option>
                <option value="or">any of these</option>
              </select>
            </label>
          )}
          {activeFilters.map((f, i) => {
            // A saved view often hides the column it filters on
            const col = f.columnId === ROW_TAG_COLUMN_ID ? null : (columns.find(c => c.id === f.columnId) ?? hiddenColumns.find(c => c.id === f.columnId))
            return (
              <span
                key={i}
                className="flex items-center gap-1.5 bg-white dark:bg-slate-800 border border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300 text-sm px-2.5 py-0.5 rounded-full"
              >
                {f.columnId === ANY_DEADLINE_COLUMN_ID
                  ? <span className="font-medium">Any deadline</span>
                  : f.columnId === ROW_TAG_COLUMN_ID
                  ? <><Tag className="w-3 h-3" /><span className="font-medium">Tags</span></>
                  : <span className="font-medium">{col?.name ?? `Col ${f.columnId}`}</span>
                }
                <span className="text-blue-400">{OPERATOR_LABELS[f.operator]}</span>
                {!NO_VALUE_OPS.includes(f.operator) && (
                  <span>{filterValueLabel(f, rows)}</span>
                )}
                {f.includeBlank && <span>{includeBlankSuffix(f).trim()}</span>}
                <button
                  onClick={() => removeFilter(i)}
                  className="hit-44 ml-0.5 text-blue-400 hover:text-blue-700 dark:hover:text-blue-100"
                  title="Remove this filter"
                  aria-label={`Remove filter: ${f.columnId === ROW_TAG_COLUMN_ID ? 'Tags' : (col?.name ?? `Col ${f.columnId}`)} ${OPERATOR_LABELS[f.operator]}${!NO_VALUE_OPS.includes(f.operator) ? ` ${filterValueLabel(f, rows)}` : ''}${includeBlankSuffix(f)}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            )
          })}
          <button
            onClick={clearFilters}
            className="hit-44 text-base text-blue-500 hover:text-blue-700 dark:hover:text-blue-300 ml-1"
          >
            Clear all
          </button>
          {!showSaveName && (
            <Tooltip content="Keep these filters to use again with one click" placement="bottom">
              <button
                onClick={() => setShowSaveName(true)}
                className="hit-44 flex items-center gap-1 text-base text-blue-700 hover:text-blue-900 dark:text-blue-300 dark:hover:text-blue-100"
                title="Save this filter"
              >
                <Save className="w-3.5 h-3.5" />
                Save this filter
              </button>
            </Tooltip>
          )}
          {showSaveName && (
            <form
              onSubmit={e => { e.preventDefault(); void handleSaveFilter() }}
              className="flex items-center gap-1.5"
            >
              <input
                autoFocus
                aria-label="Filter name"
                className="input py-0.5 text-base"
                style={{ minHeight: 36, width: 140 }}
                value={saveNameInput}
                onChange={e => setSaveNameInput(e.target.value)}
                placeholder="Filter name…"
              />
              <button type="submit" className="btn-primary text-base" style={{ minHeight: 36, padding: '0 10px' }}>Save</button>
              <button type="button" onClick={() => setShowSaveName(false)} className="btn-secondary text-base" style={{ minHeight: 36, padding: '0 8px' }}
                aria-label="Cancel" title="Cancel">
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          )}
        </div>
      )}
    </>
  )
}

export { FilterControls } from './FilterControls'
