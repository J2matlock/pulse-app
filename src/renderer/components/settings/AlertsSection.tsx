import React, { useEffect, useState } from 'react'
import { Bell, Pencil, Trash2 } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useAlertStore, usedByText } from '../../stores/alertStore'
import { useGridStore } from '../../stores/gridStore'
import type { ParsedAlertRule } from '../../../shared/types'
import { AlertRuleEditor } from '../alerts/AlertRuleEditor'
import { DeleteRuleConfirm } from '../alerts/DeleteRuleConfirm'
import { IPC } from '../../../shared/ipc-channels'
import { ruleSummary } from '../../../shared/ruleSummary'
import { resolveAlertColor } from '../../utils/alertColors'
import { ContactRequirementsSettings } from '../contact-req/ContactRequirementsSettings'
import { safeInvoke } from '../../utils/safeInvoke'
import { useFeature } from '../../hooks/useFeature'
import { useVocab } from '../../hooks/useVocab'
import { FeatureOffer } from '../shared/FeatureOffer'
import { FEATURE_SUGGESTIONS } from '../../../shared/featureSuggestions'
import { DaysOffSection } from './DaysOffSection'
import { RemindersSection } from './RemindersSection'
import { BackgroundSection } from './BackgroundSection'
import { EmptyState } from '../shared/EmptyState'
import { useEverydayMode } from '../../stores/everydayModeStore'

export function AlertsSection(): React.ReactElement {
  const { t, f } = useVocab(null)
  const everydayMode = useEverydayMode()
  const showRequirements = useFeature('requirements')
  const showReminders = useFeature('notifications')
  const { rules: alertRules, isLoaded: alertsLoaded, loadRules: loadAlertRules } = useAlertStore(useShallow(s => ({
    rules: s.rules, isLoaded: s.isLoaded, loadRules: s.loadRules,
  })))
  const [editingAlertRule, setEditingAlertRule] = useState<ParsedAlertRule | null | undefined>(undefined)
  const [deleting, setDeleting] = useState<ParsedAlertRule | null>(null)
  // A rule made here does nothing until a date column uses it, which happens in the list, not
  // in Settings: the new card says so (E-07)
  const [justCreatedId, setJustCreatedId] = useState<number | null>(null)
  // Column names for the summaries ("45 days after Referral date"), from the columns that use the rules
  const usage = useAlertStore(s => s.usage)
  const storeColumns = useGridStore(s => s.columns)
  const storeHidden = useGridStore(s => s.hiddenColumns)
  // ...and the other columns of the lists that use them ("Every Pump every years", "45 days after Referral date")
  const [listColumns, setListColumns] = useState<Record<number, string>>({})
  const usedLists = [...new Set(usage.map(u => u.grid_id))].sort((a, b) => a - b).join(',')
  useEffect(() => {
    let alive = true
    for (const id of usedLists.split(',').filter(Boolean).map(Number)) {
      void safeInvoke(IPC.GRID_GET, id, false).then(r => {
        if (!alive || !r.ok || !r.data) return
        const names = Object.fromEntries([...r.data.columns, ...r.data.hiddenColumns].map(c => [c.id, c.name]))
        setListColumns(s => ({ ...s, ...names }))
      })
    }
    return () => { alive = false }
  }, [usedLists])
  const columnName = (id: number) => usage.find(u => u.column_id === id)?.column_name
    ?? [...storeColumns, ...storeHidden].find(c => c.id === id)?.name ?? listColumns[id]

  // Load when opened, not only once at unlock: rules come and go with template files and sample
  // data, and "Used by" changes whenever a column gets or loses a rule
  useEffect(() => {
    void loadAlertRules()
  }, [loadAlertRules])

  return (
    <>
      {/* The tab is named for deadline rules, so they come first (E-15) */}
      <section className="space-y-3 pb-4 border-b border-slate-200 dark:border-slate-700" aria-labelledby="deadline-rules-heading">
      <h2 id="deadline-rules-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100">Deadline rules</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        A deadline rule works out when a date comes due, and colors it as it gets close. One rule can be used by many columns.
      </p>

      {alertRules.length === 0 && alertsLoaded && (
        <EmptyState size="panel" icon={<Bell />} title="No deadline rules yet"
          description={`To make one, click the ⋯ on a date column in ${t('list', { article: true })} and choose "Deadline rule…".`} />
      )}

      <div className="space-y-2">
        {alertRules.map(rule => {
          const summary = ruleSummary(rule, columnName)
          const uses = usage.filter(u => u.rule_id === rule.id)
          return (
          <div
            key={rule.id}
            className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
          >
            <div className="min-w-0 flex-1">
              <p className="text-base font-medium text-slate-700 dark:text-slate-300 truncate">
                {rule.name}
                {rule.is_system === 1 && (
                  <span className="ml-2 text-sm text-slate-500 dark:text-slate-400">(built-in)</span>
                )}
              </p>
              {rule.description && rule.description !== rule.name && (
                <p className="text-sm text-slate-500 dark:text-slate-400 truncate">{rule.description}</p>
              )}
              {/* What it does, in plain words, and its colors (D-16); not repeated when it is the name (E-35) */}
              {summary !== rule.name && summary !== rule.description && (
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">{summary}</p>
              )}
              {rule.id === justCreatedId && uses.length === 0 ? (
                <p role="status" className="text-sm text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-900/30 rounded-md px-2 py-1 mt-1">
                  Not used yet. To use it, open a date column's ⋯ menu in your {t('list')} and choose "Deadline rule".
                </p>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400 truncate">Used by: {usedByText(uses)}</p>
              )}
              <span className="flex items-center gap-1 mt-1" aria-hidden="true">
                {[...rule.thresholds].sort((a, b) => b.daysBefore - a.daysBefore).map((t, i) => {
                  const { className, style } = resolveAlertColor(t.bgClass)
                  return <span key={i} title={t.label} className={`inline-block w-4 h-4 rounded-sm border border-slate-300 dark:border-slate-600 ${className}`} style={style} />
                })}
              </span>
            </div>
            {!everydayMode && (
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                onClick={() => setEditingAlertRule(rule)}
                className="hit-44 p-2 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 hover:text-blue-600"
                title="Edit"
                aria-label="Edit"
                style={{ minHeight: 44, minWidth: 44 }}
              >
                <Pencil className="w-4 h-4" />
              </button>
              {rule.is_system !== 1 && (
                <button
                  onClick={() => setDeleting(rule)}
                  className="hit-44 p-2 rounded-sm hover:bg-red-50 dark:hover:bg-red-900/20 text-slate-500 dark:text-slate-400 hover:text-red-600"
                  title="Delete"
                  aria-label="Delete"
                  style={{ minHeight: 44, minWidth: 44 }}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
            )}
          </div>
          )
        })}
      </div>

      {!everydayMode && (
        <button
          onClick={() => setEditingAlertRule(null)}
          className="btn-primary flex items-center gap-2"
          style={{ minHeight: 44 }}
        >
          <Bell className="w-4 h-4" />
          Add deadline rule
        </button>
      )}

      <DeleteRuleConfirm rule={deleting} onDone={() => setDeleting(null)} />

      {editingAlertRule !== undefined && (
        <AlertRuleEditor
          rule={editingAlertRule ?? undefined}
          onClose={createdId => { setEditingAlertRule(undefined); if (createdId !== undefined) setJustCreatedId(createdId); void loadAlertRules() }}
        />
      )}
      </section>

      {showRequirements ? <ContactRequirementsSettings /> : (
        <section className="space-y-3 pb-4 border-b border-slate-200 dark:border-slate-700" aria-labelledby="requirements-heading">
          <h2 id="requirements-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100">{t('requirement', { many: true, cap: true })}</h2>
          <FeatureOffer feature="requirements" always message={f(FEATURE_SUGGESTIONS.requirements.message)} />
        </section>
      )}

      {showReminders ? <RemindersSection summary={<DailySummaryToggle />} /> : (
        <section className="space-y-3 pb-4 border-b border-slate-200 dark:border-slate-700" aria-labelledby="reminders-heading">
          <h2 id="reminders-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100">Reminders</h2>
          <DailySummaryToggle />
          {/* An off feature leaves a trace where its controls would be (E-20) */}
          <FeatureOffer feature="notifications" always message={FEATURE_SUGGESTIONS.notifications.message} />
        </section>
      )}
      {/* With Reminders off it still shows while it's on: it's the only way to turn it off */}
      <BackgroundSection remindersOff={!showReminders} />
      <DaysOffSection />
    </>
  )
}

/** Turn the once-a-day "morning briefing" on or off. */
function DailySummaryToggle(): React.ReactElement {
  const [enabled, setEnabled] = useState(true)
  useEffect(() => {
    void safeInvoke(IPC.SETTINGS_GET, 'briefing_enabled').then(r => { if (r.ok) setEnabled(r.data !== 'false') })
  }, [])
  async function toggle(next: boolean) {
    setEnabled(next)
    const res = await safeInvoke(IPC.SETTINGS_UPDATE, 'briefing_enabled', next ? 'true' : 'false')
    if (!res.ok) setEnabled(!next)
  }
  return (
    <label className="flex items-start gap-3 cursor-pointer select-none" style={{ minHeight: 44 }}>
      <input type="checkbox" checked={enabled} onChange={e => void toggle(e.target.checked)}
        className="mt-1 w-5 h-5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-3 focus:ring-blue-500 flex-shrink-0" />
      <span>
        <span className="block text-base font-medium text-slate-800 dark:text-slate-100">Summary when I first unlock Pulse</span>
        <span className="block text-sm text-slate-600 dark:text-slate-300">The first time you unlock Pulse each day, show what's overdue, due today, and due this week.</span>
      </span>
    </label>
  )
}
