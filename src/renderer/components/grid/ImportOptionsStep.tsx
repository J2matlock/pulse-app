import React from 'react'
import { ChevronDown } from 'lucide-react'
import type { Column } from '../../../shared/types'
import { looksLikeBirthColumn } from '../../../shared/parseDate'
import { columnTraits } from '../../../shared/columnTraits'
import { useVocab } from '../../hooks/useVocab'
import { useFeature } from '../../hooks/useFeature'
import { useHoldsPeople } from '../../hooks/useRecordKind'
import type { ColumnMapping, ImportOptions, ImportPreview } from './importWizardShared'

export interface ImportOptionsStepProps {
  gridId: number
  duplicateStrategy: ImportOptions['duplicateStrategy']
  setDuplicateStrategy: (strategy: ImportOptions['duplicateStrategy']) => void
  duplicateColumnId?: number
  setDuplicateColumnId?: (id: number | undefined) => void
  cleanData: boolean
  setCleanData: (clean: boolean) => void
  createMissingLinks: boolean
  setCreateMissingLinks: (create: boolean) => void
  flipNames: boolean
  setFlipNames: (flip: boolean) => void
  mappings: ColumnMapping[]
  existingColumns: Column[]
  preview?: ImportPreview | null
  /** A "Last, First" name in an imported column, to offer flipping */
  lastFirstExample: { column: string; from: string; to: string } | null
}

/** Step 5: duplicates, cleanup, missing linked records and last-name-first names */
export function ImportOptionsStep({
  gridId, duplicateStrategy, setDuplicateStrategy, duplicateColumnId, setDuplicateColumnId,
  cleanData, setCleanData, createMissingLinks, setCreateMissingLinks,
  flipNames, setFlipNames, mappings, existingColumns, preview, lastFirstExample,
}: ImportOptionsStepProps): React.ReactElement {
  const { t } = useVocab(gridId)
  const personFields = useFeature('personFields')
  const holdsPeople = useHoldsPeople(gridId)

  const hasDobColumn = existingColumns.some(c => c.column_type === 'date' && looksLikeBirthColumn(c.name))
    || !!preview?.detectedColumns.some(c => looksLikeBirthColumn(c.originalName) && mappings.find(m => m.sourceIndex === c.index)?.action !== 'skip')
    || mappings.some(m => m.action === 'create' && looksLikeBirthColumn(m.newName ?? ''))
  const showDobOption = hasDobColumn || (personFields && holdsPeople) || duplicateStrategy === 'name_and_dob'

  // Mapped existing non-name columns (e.g. Unit #, Account #, VIN) that can identify duplicates: ones that hold
  // a value per record and could name one (a link stores none, a checkbox or notes can't tell records apart)
  const byColumnChoices = existingColumns.filter(ec => ec.is_name_column !== 1 && mappings.some(m => m.action === ec.id)
    && columnTraits(ec.column_type).storesCells && columnTraits(ec.column_type).canName)
  const showByColumn = byColumnChoices.length > 0 || duplicateStrategy === 'by_column'

  const strategyOptions: Array<{ value: ImportOptions['duplicateStrategy']; label: string }> = [
    { value: 'none', label: 'Import it anyway' },
    { value: 'by_name', label: 'Skip it' },
    ...(showDobOption ? [{ value: 'name_and_dob' as const, label: 'Skip it only if the date of birth matches too' }] : []),
    ...(showByColumn ? [{ value: 'by_column' as const, label: 'Match by another column instead' }] : []),
  ]

  return (
    <div className="px-6 py-6 space-y-6 max-w-xl">
      {/* Someone already here: plain choices, not "duplicate detection" (UX-B-34, A-22) */}
      <fieldset>
        <legend className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-3">
          If a name is already in this {t('list')}
        </legend>
        <div className="space-y-3">
          {strategyOptions.map(opt => (
            <label
              key={opt.value}
              className="flex items-center gap-3 cursor-pointer min-h-[44px]"
            >
              <input
                type="radio"
                name="duplicate-strategy"
                value={opt.value}
                checked={duplicateStrategy === opt.value}
                onChange={() => {
                  setDuplicateStrategy(opt.value)
                  if (opt.value === 'by_column' && !duplicateColumnId && byColumnChoices[0]) {
                    setDuplicateColumnId?.(byColumnChoices[0].id)
                  }
                }}
                className="w-5 h-5 text-blue-500 focus:ring-3 focus:ring-blue-500 focus:ring-offset-0"
              />
              <span className="text-base text-slate-700 dark:text-slate-200">{opt.label}</span>
            </label>
          ))}
          {duplicateStrategy === 'by_column' && byColumnChoices.length > 0 && (
            <div className="pl-8">
              <div className="relative max-w-xs">
                <select
                  aria-label="Column to check for duplicates"
                  value={String(duplicateColumnId ?? byColumnChoices[0]!.id)}
                  onChange={e => setDuplicateColumnId?.(Number(e.target.value))}
                  className="w-full appearance-none rounded-lg border border-slate-300 dark:border-slate-600
                             bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100
                             px-3 py-2 pr-8 text-base focus:outline-hidden focus:ring-3 focus:ring-blue-500
                             min-h-[44px]"
                >
                  {byColumnChoices.map(ec => (
                    <option key={ec.id} value={String(ec.id)}>{ec.name}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-slate-400" />
              </div>
            </div>
          )}
        </div>
      </fieldset>

      {/* Tidy up */}
      <div>
        <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-3">
          Tidy up
        </h3>
        <label className="flex items-center gap-3 cursor-pointer min-h-[44px]">
          <input
            type="checkbox"
            checked={cleanData}
            onChange={e => setCleanData(e.target.checked)}
            className="w-5 h-5 rounded-sm text-blue-500 focus:ring-3 focus:ring-blue-500 focus:ring-offset-0"
          />
          <div>
            <span className="text-base text-slate-700 dark:text-slate-200">
              Tidy the data as it comes in
            </span>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
              Removes extra spaces, and writes dates and phone numbers the same way
            </p>
          </div>
        </label>
        {mappings.some(m => typeof m.action === 'number' && existingColumns.find(c => c.id === m.action)?.column_type === 'link') && (
          <label className="flex items-center gap-3 cursor-pointer min-h-[44px]">
            <input
              type="checkbox"
              checked={createMissingLinks}
              onChange={e => setCreateMissingLinks(e.target.checked)}
              className="w-5 h-5 rounded-sm text-blue-500 focus:ring-3 focus:ring-blue-500 focus:ring-offset-0"
            />
            <div>
              <span className="text-base text-slate-700 dark:text-slate-200">Add linked {t('record', { many: true })} that don't exist yet</span>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                Names in link columns are matched to the other {t('list')}. Otherwise, names that match no one are listed afterwards.
              </p>
            </div>
          </label>
        )}
        {lastFirstExample && (
          <label className="flex items-center gap-3 cursor-pointer min-h-[44px]">
            <input
              type="checkbox"
              checked={flipNames}
              onChange={e => setFlipNames(e.target.checked)}
              className="w-5 h-5 rounded-sm text-blue-500 focus:ring-3 focus:ring-blue-500 focus:ring-offset-0"
            />
            <div>
              <span className="text-base text-slate-700 dark:text-slate-200">
                Change "{lastFirstExample.from}" to "{lastFirstExample.to}"
              </span>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                Names in "{lastFirstExample.column}" are written last name first
              </p>
            </div>
          </label>
        )}
      </div>
    </div>
  )
}
