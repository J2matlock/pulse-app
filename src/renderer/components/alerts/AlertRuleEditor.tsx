/**
 * AlertRuleEditor — Modal for creating/editing alert rules.
 * Built-in (is_system=1) rules are view-only. Rule kinds, "Only when…",
 * working days and the live preview are in RuleKindFields (W05 §6).
 */
import React, { useState } from 'react'
import { Plus, Trash2, AlertCircle, Pipette } from 'lucide-react'
import toast from 'react-hot-toast'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton } from '../ui/Button'
import { useShallow } from 'zustand/react/shallow'
import { useAlertStore } from '../../stores/alertStore'
import type { ParsedAlertRule, AlertThreshold } from '../../../shared/types'
import { resolveAlertColor } from '../../utils/alertColors'
import { toRuleInterval, hasInterval, describeInterval, type RuleInterval } from '../../../shared/ruleInterval'
import { useVocab } from '../../hooks/useVocab'
import { useFeature } from '../../hooks/useFeature'
import { useGridStore } from '../../stores/gridStore'
import { draftFromRule, draftToConfig, draftToCondition, type RuleDraft } from './ruleDraft'
import { useRuleList } from './useRuleList'
import { ruleSummary } from '../../../shared/ruleSummary'
import { usedByText } from '../../stores/alertStore'
import { actsAs } from '../../../shared/workedOut'
import { KindCards, KindFields, ConditionFields, IntervalFromColumn, RulePreview, previewRule, EmptyMissingFields } from './RuleKindFields'
import { RuleColorKey } from './RuleColorKey'
import { MoreSettings } from '../settings/MoreSettings'
import { SecondaryButton } from '../ui/Button'
import { ExplainOptions } from '../help/ExplainOptions'
import { AutoMoveRuleFields } from '../stages/AutoMoveRuleFields'
import type { AutoMove } from '../../../shared/autoMoves'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'

// ── Color palette ──────────────────────────────────────────────────────────────
// 3 rows: subtle (low-urgency) → medium → vivid (high-urgency)
const COLOR_ROWS: Array<{ label: string; colors: Array<{ hex: string; name: string }> }> = [
  {
    label: 'Subtle',
    colors: [
      { hex: '#bbf7d0', name: 'Mint' },
      { hex: '#fef08a', name: 'Lemon' },
      { hex: '#fed7aa', name: 'Peach' },
      { hex: '#fecaca', name: 'Blush' },
      { hex: '#e9d5ff', name: 'Lavender' },
      { hex: '#bfdbfe', name: 'Sky' },
    ],
  },
  {
    label: 'Medium',
    colors: [
      { hex: '#4ade80', name: 'Green' },
      { hex: '#facc15', name: 'Amber' },
      { hex: '#fb923c', name: 'Orange' },
      { hex: '#f87171', name: 'Coral' },
      { hex: '#c084fc', name: 'Purple' },
      { hex: '#60a5fa', name: 'Blue' },
    ],
  },
  {
    label: 'Vivid',
    colors: [
      { hex: '#16a34a', name: 'Forest' },
      { hex: '#d97706', name: 'Amber dark' },
      { hex: '#ea580c', name: 'Deep orange' },
      { hex: '#dc2626', name: 'Crimson' },
      { hex: '#9333ea', name: 'Violet' },
      { hex: '#2563eb', name: 'Royal blue' },
    ],
  },
]

// Special animated options (CSS class, not hex)
const PULSE_OPTIONS = [
  // hex matches each class's own colour in globals.css, so the swatch previews it
  { value: 'alert-pulse',      label: 'Pulsing red',      hex: '#dc2626' },
  { value: 'alert-pulse-dark', label: 'Dark pulsing red', hex: '#b91c1c' },
]

// Preset intervals — covers the most common social-work/care cycles.
// Months/years are calendar-based (an annual review stays on the same date).
const INTERVAL_PRESETS: Array<{ key: string; label: string; days: number; months: number }> = [
  { key: 'd0',   label: 'Date is the deadline', days: 0,  months: 0 },
  { key: 'd30',  label: '30 days after',        days: 30, months: 0 },
  { key: 'd90',  label: '90 days after',        days: 90, months: 0 },
  { key: 'm1',   label: '1 month after',        days: 0,  months: 1 },
  { key: 'm6',   label: '6 months after',       days: 0,  months: 6 },
  { key: 'm12',  label: '1 year after',         days: 0,  months: 12 },
  { key: 'm24',  label: '2 years after',        days: 0,  months: 24 },
  { key: 'm36',  label: '3 years after',        days: 0,  months: 36 },
]

type IntervalUnit = 'days' | 'months' | 'years' | 'workingDays'

function initialInterval(rule?: ParsedAlertRule): { key: string; amount: string; unit: IntervalUnit } {
  const iv = toRuleInterval(rule)
  const preset = INTERVAL_PRESETS.find(p => p.days === iv.days && p.months === iv.months)
  if (preset) return { key: preset.key, amount: '', unit: 'days' }
  if (iv.months > 0) {
    return iv.months % 12 === 0
      ? { key: 'custom', amount: String(iv.months / 12), unit: 'years' }
      : { key: 'custom', amount: String(iv.months), unit: 'months' }
  }
  return { key: 'custom', amount: String(iv.days), unit: 'days' }
}

interface Props {
  rule?: ParsedAlertRule
  /** The column the rule is being set up on, when opened from a column (for "this column" and the preview) */
  columnId?: number
  onClose: (createdRuleId?: number) => void
}

// ── Color Picker sub-component ─────────────────────────────────────────────────
function ColorPicker({
  value,
  onChange,
  disabled,
}: {
  value: string
  onChange: (v: string) => void
  disabled: boolean
}): React.ReactElement {
  const { t: w } = useVocab(null)
  const isPulse = PULSE_OPTIONS.some(p => p.value === value)
  const isCustom = !isPulse && value.startsWith('#') &&
    !COLOR_ROWS.some(row => row.colors.some(c => c.hex === value))

  return (
    <div className="space-y-2">
      {/* Palette rows */}
      {COLOR_ROWS.map(row => (
        <div key={row.label} className="flex items-center gap-1.5">
          <span className="text-sm text-slate-500 dark:text-slate-400 w-12 flex-shrink-0">{row.label}</span>
          <div className="flex gap-1.5">
            {row.colors.map(c => (
              <button
                key={c.hex}
                type="button"
                title={c.name}
                aria-label={c.name}
                disabled={disabled}
                onClick={() => onChange(c.hex)}
                className={`hit-44 w-8 h-8 rounded-lg border-2 transition-all focus:outline-hidden focus-visible:ring-3 focus-visible:ring-offset-1 focus-visible:ring-blue-500 disabled:cursor-not-allowed ${
                  value === c.hex
                    ? 'border-slate-800 dark:border-white scale-110 shadow-lg'
                    : 'border-transparent hover:scale-110 hover:border-slate-400 hover:shadow-md'
                }`}
                style={{ backgroundColor: c.hex }}
              />
            ))}
          </div>
        </div>
      ))}

      {/* Pulse row */}
      <div className="flex items-center gap-1.5">
        <span className="text-sm text-slate-500 dark:text-slate-400 w-12 flex-shrink-0">Pulse</span>
        <div className="flex gap-1.5">
          {PULSE_OPTIONS.map(p => (
            <button
              key={p.value}
              type="button"
              title={p.label}
              aria-label={p.label}
              aria-pressed={value === p.value}
              disabled={disabled}
              onClick={() => onChange(p.value)}
              className={`hit-44 w-8 h-8 rounded-lg border-2 transition-all focus:outline-hidden focus-visible:ring-3 focus-visible:ring-offset-1 focus-visible:ring-blue-500 disabled:cursor-not-allowed ${
                value === p.value
                  ? 'border-slate-800 dark:border-white scale-110 shadow-lg'
                  : 'border-transparent hover:scale-110 hover:border-slate-400 hover:shadow-md'
              } ${p.value}`}
              style={{ backgroundColor: p.hex }}
            />
          ))}
          <span className="text-sm text-slate-500 dark:text-slate-400 self-center ml-1">
            Animated blink — for overdue items
          </span>
        </div>
      </div>

      {/* Custom color */}
      <div className="flex items-center gap-2 pt-1 border-t border-slate-200 dark:border-slate-600">
        <Pipette className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 flex-shrink-0" />
        <span className="text-sm text-slate-500 dark:text-slate-400 flex-shrink-0">Custom:</span>
        <div className="relative flex-shrink-0">
          <input
            type="color"
            disabled={disabled}
            value={isCustom ? value : '#ffffff'}
            onChange={e => onChange(e.target.value)}
            aria-label="Pick any color"
            className="w-11 h-11 rounded-lg cursor-pointer border-2 disabled:cursor-not-allowed p-0 overflow-hidden"
            style={{
              borderColor: isCustom ? '#1e293b' : '#e2e8f0',
            }}
            title="Pick any color"
          />
        </div>
        {isCustom && (
          <span className="text-sm text-slate-500 dark:text-slate-400 font-mono">{value}</span>
        )}
        {!isCustom && (
          <span className="text-sm text-slate-500 dark:text-slate-400">Click to choose any color</span>
        )}
      </div>

      {/* Live preview */}
      <div className="flex items-center gap-3 p-2.5 rounded-lg border border-slate-200 dark:border-slate-600">
        <span className="text-sm text-slate-500 dark:text-slate-400 flex-shrink-0">Preview:</span>
        <div
          className={`flex-1 rounded-sm px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-200 ${resolveAlertColor(value).className}`}
          style={resolveAlertColor(value).style}
        >
          {w('record', { cap: true })} name · Column name
        </div>
      </div>
    </div>
  )
}

// ── Main component ─────────────────────────────────────────────────────────────
export function AlertRuleEditor({ rule, columnId, onClose }: Props): React.ReactElement {
  const { createRule, updateRule } = useAlertStore(useShallow(s => ({
    createRule: s.createRule, updateRule: s.updateRule,
  })))
  const isSystem = rule?.is_system === 1
  const isNew = !rule
  const { t: w } = useVocab(null)

  const [name, setName] = useState(rule?.name ?? '')
  const [description, setDescription] = useState(rule?.description ?? '')

  const init = initialInterval(rule)
  const [intervalKey, setIntervalKey] = useState(init.key)
  const [customAmount, setCustomAmount] = useState(init.amount)
  const [customUnit, setCustomUnit] = useState<IntervalUnit>(init.unit)
  const [endOfMonth, setEndOfMonth] = useState(!!rule?.end_of_month)
  const [draft, setDraft] = useState<RuleDraft>(() => {
    const d = draftFromRule(rule)
    // A deadline column has no date of its own, so "after the date in this column" can't apply
    const gs = useGridStore.getState()
    const onDeadlineColumn = gs.columns.concat(gs.hiddenColumns).find(c => c.id === columnId)?.column_type === 'deadline'
    return !rule && onDeadlineColumn ? { ...d, kind: 'calendar' } : d
  })
  // 0 = leave the date, 1 = a day off moves to the working day before, 2 = to the next one
  const [businessDays, setBusinessDays] = useState<0 | 1 | 2>(rule?.business_days === 2 ? 2 : rule?.business_days ? 1 : 0)
  const patchDraft = (patch: Partial<RuleDraft>) => setDraft(d => ({ ...d, ...patch }))
  // The list the rule works in: from the columns that use it, not whichever list is open (D-09)
  const ruleList = useRuleList(rule?.id, columnId)
  const { columns, rows } = ruleList
  const ownColumnId = ruleList.columnId
  // Editing a shared rule from one of its columns: change it for all, or copy it for this column
  const sharedHere = !isNew && columnId !== undefined && ruleList.uses.length > 1
  const [makeCopy, setMakeCopy] = useState(false)
  // Other columns to work from; the rule's own column is offered as "this column"
  const otherColumns = columns.filter(c => c.id !== ownColumnId)
  // A rule on a summary that counts linked records: "due while" starts at "fewer than 1"
  const ownColumn = columns.find(c => c.id === ownColumnId)
  const ownCountsLinks = !!ownColumn && ownColumn.column_type === 'summary' && actsAs(ownColumn) === 'number'

  const [thresholds, setThresholds] = useState<AlertThreshold[]>(
    rule?.thresholds ?? [
      { daysBefore: 60,  bgClass: '#bbf7d0', label: 'Upcoming' },
      { daysBefore: 30,  bgClass: '#facc15', label: 'Due soon' },
      { daysBefore: 14,  bgClass: '#fb923c', label: 'Urgent' },
      { daysBefore: 0,   bgClass: '#dc2626', label: 'Due today' },
      { daysBefore: -1,  bgClass: 'alert-pulse-dark', label: 'Overdue' },
    ]
  )
  const [expandedThreshold, setExpandedThreshold] = useState<number | null>(null)
  // An existing rule shows its colors to edit; a new one starts with the standard set as a key
  const [editColors, setEditColors] = useState(!isNew)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Moves on the board this column's rule makes (6b-3); null = not touched, nothing to save
  const [autoMoves, setAutoMoves] = useState<AutoMove[] | null>(null)
  const stagesOn = useFeature('stages')

  /** Save the board moves for the rule's column; false (with the problem shown) when they couldn't be */
  async function saveAutoMoves(): Promise<boolean> {
    if (autoMoves === null || ownColumnId === undefined) return true
    const moves = autoMoves.filter(m => m.when !== 'step' || draft.kind === 'sequence')
    const res = await safeInvoke(IPC.AUTO_MOVES_SET_FOR_COLUMN, ownColumnId, moves)
    if (!res.ok) { setError(friendlyError(res.error)); toast.error(friendlyError(res.error)); return false }
    const gridId = useGridStore.getState().activeGridId
    if (res.data.length && gridId) await useGridStore.getState().loadGrid(gridId)
    return true
  }

  const interval: RuleInterval = (() => {
    if (intervalKey !== 'custom') {
      const p = INTERVAL_PRESETS.find(x => x.key === intervalKey) ?? { days: 0, months: 0 }
      return { days: p.days, months: p.months, endOfMonth }
    }
    const n = Math.max(0, parseInt(customAmount, 10) || 0)
    if (customUnit === 'days' || customUnit === 'workingDays') return { days: n, months: 0, endOfMonth }
    return { days: 0, months: customUnit === 'years' ? n * 12 : n, endOfMonth }
  })()
  const isInterval = draft.kind === 'interval'
  // "10 working days after the date entered" is saved as a rule counted from this column (D-18)
  const workingDayInterval = isInterval && intervalKey === 'custom' && customUnit === 'workingDays'
  // How often from a column needs a plain interval of the rule's own for records where it's blank
  const fromColumn = isInterval && draft.ivFromColumn
  const fallbackProblem = !fromColumn ? null
    : workingDayInterval ? 'Choose days, months or years for when that column is blank.'
      : interval.days > 0 || interval.months > 0 ? null : 'Choose how often it is due when that column is blank.'
  const savedDraft: RuleDraft = workingDayInterval && !fromColumn
    ? { ...draft, kind: 'relative', relAnchor: 'self', relAmount: customAmount, relUnit: 'businessDays', relDirection: 'after' }
    : draft
  const intervalFields = isInterval && !workingDayInterval
    ? { interval_days: interval.days || null, interval_months: interval.months || null, end_of_month: interval.endOfMonth ? 1 : 0 }
    : { interval_days: null, interval_months: null, end_of_month: 0 }
  const previewRuleForName = previewRule(savedDraft, { id: 0, name: '', description: null, is_system: 0, thresholds: [], created_at: '', ...intervalFields }, false)
  // What a name left blank becomes: "Every 6 months", "45 days after Referral date"
  const autoName = 'error' in previewRuleForName ? 'New deadline rule' : ruleSummary(previewRuleForName, id => columns.find(c => c.id === id)?.name)
  const builtPreview = previewRule(savedDraft, {
    id: rule?.id ?? 0, name, description: null, is_system: 0, thresholds, created_at: '', ...intervalFields,
  }, businessDays)
  const preview = fallbackProblem ? { error: fallbackProblem } : builtPreview

  function addThreshold() {
    const next = thresholds.length
    setThresholds(prev => [...prev, { daysBefore: 7, bgClass: '#f87171', label: 'Alert' }])
    setExpandedThreshold(next)
  }

  function removeThreshold(i: number) {
    setThresholds(prev => prev.filter((_, idx) => idx !== i))
    setExpandedThreshold(null)
  }

  function updateThreshold(i: number, patch: Partial<AlertThreshold>) {
    setThresholds(prev => prev.map((t, idx) => idx === i ? { ...t, ...patch } : t))
  }

  function setThresholdDays(i: number, absValue: number, direction: 'before' | 'after') {
    updateThreshold(i, { daysBefore: direction === 'before' ? absValue : -absValue })
  }

  async function handleSave() {
    // A new rule is named after what it does unless someone typed a name (D-17)
    const finalName = (name.trim() || autoName).slice(0, 200)
    if (thresholds.length === 0) { setError('Add at least one color.'); return }
    if (fallbackProblem) { setError(fallbackProblem); return }
    const cfg = draftToConfig(savedDraft)
    if (!cfg.ok) { setError(cfg.error); return }
    const cond = draftToCondition(savedDraft)
    if (!cond.ok) { setError(cond.error); return }
    const engineFields = {
      kind: savedDraft.kind,
      rule_config: cfg.value ? JSON.stringify(cfg.value) : null,
      rule_condition: cond.value ? JSON.stringify(cond.value) : null,
      business_days: draft.kind !== 'quota' ? businessDays : 0,
    }
    setIsSaving(true)
    setError(null)
    try {
      if (isNew) {
        const newId = await createRule({
          name: finalName,
          description: description.trim() || null,
          is_system: 0,
          thresholds: JSON.stringify(thresholds),
          ...intervalFields,
          ...engineFields,
        })
        // The rule is made either way; a move that couldn't be saved says why
        await saveAutoMoves()
        onClose(newId ?? undefined)
      } else if (makeCopy) {
        // Shared rule, changed for this column only: a copy, which the column then uses (Decision F1)
        const ownName = columns.find(c => c.id === columnId)?.name
        const taken = new Set(useAlertStore.getState().rules.map(r => r.name.toLowerCase()))
        let copyName = `${finalName} (${ownName ?? 'copy'})`.slice(0, 200)
        for (let i = 2; taken.has(copyName.toLowerCase()); i++) copyName = `${finalName} (${ownName ?? 'copy'} ${i})`.slice(0, 200)
        const newId = await createRule({
          name: copyName,
          description: description.trim() || null,
          is_system: 0,
          thresholds: JSON.stringify(thresholds),
          ...intervalFields,
          ...engineFields,
        })
        // The rule is made either way; a move that couldn't be saved says why
        await saveAutoMoves()
        onClose(newId ?? undefined)
      } else {
        await updateRule(rule!.id, {
          name: finalName,
          description: description.trim() || null,
          thresholds: JSON.stringify(thresholds),
          ...intervalFields,
          ...engineFields,
        })
        if (!(await saveAutoMoves())) return
        onClose()
      }
    } catch {
      setError("We couldn't save this deadline rule — try again")
    } finally {
      setIsSaving(false)
    }
  }

  return (
    // Escape closes like the X and Cancel (AUDIT-046)
    <Dialog open onClose={() => onClose()} size="xl"
      title={isNew ? 'New deadline rule' : isSystem ? 'View deadline rule' : 'Edit deadline rule'}
      footer={<>
        {/* Which columns a change to a shared rule reaches, next to Save */}
        {sharedHere && !isSystem && (
          <fieldset className="w-full">
            <legend className="sr-only">Which columns get this change?</legend>
            <label className="flex items-center gap-2 text-base text-slate-800 dark:text-slate-100 cursor-pointer" style={{ minHeight: 44 }}>
              <input type="radio" name="rule-scope" className="w-5 h-5" checked={!makeCopy} onChange={() => setMakeCopy(false)} />
              Change it for all {ruleList.uses.length} columns that use it
            </label>
            <label className="flex items-center gap-2 text-base text-slate-800 dark:text-slate-100 cursor-pointer" style={{ minHeight: 44 }}>
              <input type="radio" name="rule-scope" className="w-5 h-5" checked={makeCopy} onChange={() => setMakeCopy(true)} />
              Make a copy just for "{columns.find(c => c.id === columnId)?.name ?? 'this column'}"
            </label>
          </fieldset>
        )}
        <SecondaryButton onClick={() => onClose()}>Cancel</SecondaryButton>
        {!isSystem && (
          <PrimaryButton onClick={handleSave} disabled={isSaving}>
            {isSaving ? 'Saving…' : isNew ? 'Create rule' : 'Save changes'}
          </PrimaryButton>
        )}
      </>}>
      <ExplainOptions topic="dl-make-rule" className="mb-3" />
      <div className="space-y-5">
        {isSystem && (
          <div className="flex items-start gap-2 p-3 bg-slate-50 dark:bg-slate-700 rounded-lg text-sm text-slate-600 dark:text-slate-300">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-slate-500 dark:text-slate-400" />
            <span>This is a built-in rule and cannot be edited.</span>
          </div>
        )}

        {/* Rules are shared between columns: say which (Decision F1) */}
        {!isNew && ruleList.uses.length > 0 && (
          <p className="text-base text-slate-700 dark:text-slate-200" data-testid="rule-used-by">
            <span className="font-medium">Used by:</span> {usedByText(ruleList.uses)}
          </p>
        )}

        {/* With one list there's nothing to choose, so the question isn't asked (E-16) */}
        {ruleList.choices.length > 1 && (
          <div>
            <label htmlFor="alert-rule-list" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-1">
              {ruleList.uses.length > 0 ? `Used in more than one ${w('list')}. Preview and columns from` : `Preview and columns from which ${w('list')}?`}
            </label>
            <select id="alert-rule-list" className="input" value={ruleList.gridId ?? ''} onChange={e => ruleList.setGridId(Number(e.target.value))}>
              {ruleList.choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}

        {/* How it's worked out */}
        <div>
          <h3 className="text-base font-medium text-slate-700 dark:text-slate-300 mb-2">How is this deadline worked out?</h3>
          <KindCards value={draft.kind} onChange={k => patchDraft(k === 'missing' && draft.kind !== 'missing' ? { kind: k, misCount: ownCountsLinks } : { kind: k })} disabled={isSystem} columns={ruleList.loading ? undefined : otherColumns} />
        </div>

        {ruleList.loading ? <p className="text-base text-slate-500 dark:text-slate-400">Loading the {w('list')}'s columns…</p>
          : !isInterval && <KindFields d={draft} set={patchDraft} columns={otherColumns} disabled={isSystem} own={ownColumn} />}

        {isInterval && (
        <div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-2">
            How is the deadline calculated from the date stored in the cell?
          </p>
          <div className="flex flex-wrap gap-2">
            {INTERVAL_PRESETS.map(preset => (
              <button key={preset.key} type="button"
                onClick={() => !isSystem && setIntervalKey(preset.key)}
                disabled={isSystem} aria-pressed={intervalKey === preset.key}
                className={`hit-44 px-3 py-1.5 rounded-lg text-base border transition-colors focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 ${
                  intervalKey === preset.key
                    ? 'bg-blue-600 border-blue-600 text-white font-medium'
                    : 'border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400'
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                {preset.label}
              </button>
            ))}
            <button type="button" onClick={() => !isSystem && setIntervalKey('custom')} disabled={isSystem} aria-pressed={intervalKey === 'custom'}
              className={`hit-44 px-3 py-1.5 rounded-lg text-base border transition-colors focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 ${
                intervalKey === 'custom'
                  ? 'bg-blue-600 border-blue-600 text-white font-medium'
                  : 'border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400'
              } disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              Custom…
            </button>
          </div>
          {intervalKey === 'custom' && (
            <div className="mt-2 flex items-center gap-2">
              <input type="number" min={1} className="input w-28" aria-label="How many"
                value={customAmount} onChange={e => setCustomAmount(e.target.value)}
                disabled={isSystem} placeholder="e.g. 18" />
              <select className="input w-32" aria-label="Unit" value={customUnit}
                onChange={e => setCustomUnit(e.target.value as IntervalUnit)} disabled={isSystem}>
                <option value="days">days</option>
                <option value="months">months</option>
                <option value="years">years</option>
                <option value="workingDays">working days</option>
              </select>
              <span className="text-base text-slate-600 dark:text-slate-300">after the date entered</span>
            </div>
          )}
          {hasInterval(interval) && (
            <p className="mt-2 text-sm text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/20 px-3 py-1.5 rounded-lg">
              <strong>{describeInterval(interval)}{fromColumn ? ` when ${otherColumns.find(c => c.id === draft.ivColumn)?.name ?? 'that column'} is blank` : ''}.</strong> Colors are measured from that deadline.
            </p>
          )}
          {!ruleList.loading && (
            <IntervalFromColumn d={draft} set={patchDraft} columns={otherColumns} disabled={isSystem}
              fallback={interval.days > 0 || interval.months > 0 ? describeInterval({ ...interval, endOfMonth: false }) : null} />
          )}
        </div>
        )}

        {!ruleList.loading && <EmptyMissingFields d={draft} set={patchDraft} columns={otherColumns} disabled={isSystem} />}

        {/* Right as they are for most rules; open when one is set (Q1c) */}
        <MoreSettings changed={endOfMonth || businessDays !== 0 || draft.condOn} data-testid="rule-more">
          {isInterval && (
            <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" className="w-5 h-5" checked={endOfMonth} disabled={isSystem}
                onChange={e => setEndOfMonth(e.target.checked)} />
              Due by the end of that month
            </label>
          )}
          {/* A quota's date is the end of its period; moving it would only hide its warnings */}
          {draft.kind !== 'quota' && (
          <fieldset>
            <legend className="text-base font-medium text-slate-700 dark:text-slate-300">If it lands on a weekend or day off</legend>
            {([[0, 'Leave it on that day'], [1, 'Move it to the working day before'], [2, 'Move it to the next working day']] as const).map(([v, text]) => (
              <label key={v} className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
                <input type="radio" name="rule-days-off" className="w-5 h-5" checked={businessDays === v} disabled={isSystem} onChange={() => setBusinessDays(v)} />
                {text}
              </label>
            ))}
          </fieldset>
          )}

          {!ruleList.loading && <ConditionFields d={draft} set={patchDraft} columns={columns} disabled={isSystem} />}
        </MoreSettings>

        {/* On a list with a board: the record moves by itself when this becomes overdue (6b-3) */}
        {/* Hidden with Stages off: the moves are kept as they are (autoMoves stays null) */}
        {!ruleList.loading && ownColumnId !== undefined && stagesOn && (
          <AutoMoveRuleFields columns={columns} columnId={ownColumnId} disabled={isSystem}
            steps={draft.kind === 'sequence' ? draft.seqSteps.map(s => s.label.trim()) : null} onChange={setAutoMoves} />
        )}

        {/* Name and description, under More: a new rule is named after what it does (D-17) */}
        <details open={!isNew} className="rounded-lg border border-slate-200 dark:border-slate-600 px-3">
          <summary className="hit-44 flex items-center text-base font-medium text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
            More: name and description
          </summary>
          <div className="space-y-3 pb-3">
            <div>
              <label htmlFor="alert-rule-name" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-1">Rule name</label>
              <input id="alert-rule-name" className="input" value={name} onChange={e => setName(e.target.value)}
                disabled={isSystem} placeholder={autoName} />
            </div>
            <div>
              <label htmlFor="alert-rule-description" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description <span className="font-normal text-slate-500 dark:text-slate-400">— optional</span>
              </label>
              <input id="alert-rule-description" className="input" value={description} onChange={e => setDescription(e.target.value)}
                disabled={isSystem} placeholder="Brief description of this rule" />
            </div>
          </div>
        </details>

        {/* Thresholds */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-base font-medium text-slate-700 dark:text-slate-300">Colors as it gets close</label>
            {!isSystem && editColors && (
              <button onClick={addThreshold}
                className="hit-44 flex items-center gap-1 text-base text-blue-600 dark:text-blue-400 hover:underline focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm">
                <Plus className="w-4 h-4" />Add a color
              </button>
            )}
          </div>
          {/* A new rule starts with the usual colors: show them as a key, with the editor one click away (Q1c) */}
          {!editColors ? (
            <div className="space-y-2" data-testid="rule-colors-key">
              <RuleColorKey rule={{ name: 'this rule', thresholds }} compact />
              <SecondaryButton onClick={() => setEditColors(true)}>Change colors…</SecondaryButton>
            </div>
          ) : (
          <>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-2">
              Click a color step to change it.
            </p>

            {thresholds.length === 0 && <p className="text-sm text-slate-500 dark:text-slate-400 py-2">No colors yet. Add one to say how many days before the date the cell changes color.</p>}

            <div className="space-y-2">
              {thresholds.map((t, i) => {
                const absValue = Math.abs(t.daysBefore)
                const direction: 'before' | 'after' = t.daysBefore >= 0 ? 'before' : 'after'
                const isOpen = expandedThreshold === i
                const { className: colorClass, style: colorStyle } = resolveAlertColor(t.bgClass)

                return (
                  <div key={i} className="rounded-lg border border-slate-200 dark:border-slate-600 overflow-hidden">
                    {/* Summary row — click to expand/collapse color picker */}
                    <div
                      className={`flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors ${
                        isOpen ? 'bg-slate-100 dark:bg-slate-700' : 'hover:bg-slate-50 dark:hover:bg-slate-700/50'
                      }`}
                      onClick={() => setExpandedThreshold(isOpen ? null : i)}
                    >
                      {/* Color preview swatch — a real button, so keyboard users can change the color (D-27) */}
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-label={`Change color for ${t.label || 'this step'}`}
                        disabled={isSystem}
                        onClick={e => { e.stopPropagation(); setExpandedThreshold(isOpen ? null : i) }}
                        className={`hit-44 w-6 h-6 rounded-sm flex-shrink-0 border border-slate-300 dark:border-slate-500 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 ${colorClass}`}
                        style={colorStyle}
                      />

                      {/* Timing, then the step's name; the name drops to its own line when the row is narrow */}
                      <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
                        {!isSystem ? (
                          <>
                            {/* Room for three digits beside the spinner arrows: "60" was cut to "6(" */}
                            <input
                              type="number" min={0}
                              className="input w-[9ch] min-w-[9ch] flex-shrink-0 px-2 text-center py-0.5 text-base"
                              style={{ minHeight: 44 }}
                              aria-label={`Number of days for ${t.label || 'this step'}`}
                              value={absValue}
                              onChange={e => { e.stopPropagation(); setThresholdDays(i, parseInt(e.target.value, 10) || 0, direction) }}
                              onClick={e => e.stopPropagation()}
                              disabled={isSystem}
                            />
                            {/* .input is full width: as a flex item it took the name box's room too */}
                            <select
                              className="input w-auto flex-shrink-0 py-0.5 text-base"
                              style={{ minHeight: 44 }}
                              aria-label={`Before or past the deadline, for ${t.label || 'this step'}`}
                              value={direction}
                              onChange={e => { e.stopPropagation(); setThresholdDays(i, absValue, e.target.value as 'before' | 'after') }}
                              onClick={e => e.stopPropagation()}
                              disabled={isSystem}
                            >
                              <option value="before">days before deadline</option>
                              <option value="after">days past deadline</option>
                            </select>
                          </>
                        ) : (
                          <span className="text-sm text-slate-600 dark:text-slate-300">
                            {absValue} {direction === 'before' ? 'days before' : 'days past'} deadline
                          </span>
                        )}
                        {/* The step's name: the color key, the shape's tooltip and screen readers say it */}
                        <input
                          type="text"
                          className="input flex-1 basis-40 min-w-[10rem] py-0.5 text-base"
                          style={{ minHeight: 44 }}
                          value={t.label}
                          onChange={e => { e.stopPropagation(); updateThreshold(i, { label: e.target.value }) }}
                          onClick={e => e.stopPropagation()}
                          disabled={isSystem}
                          aria-label="Name for this color step"
                          title="A name for this color step, like “Due soon”. It shows in the color key and is read out by screen readers."
                          placeholder="Name, like “Due soon”"
                        />
                      </div>

                      {!isSystem && (
                        <button
                          onClick={e => { e.stopPropagation(); removeThreshold(i) }}
                          aria-label="Remove this color step"
                          title="Remove this color step"
                          className="hit-44 p-1 text-slate-500 dark:text-slate-400 hover:text-red-500 rounded-sm flex-shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Expanded color picker */}
                    {isOpen && !isSystem && (
                      <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800">
                        <ColorPicker
                          value={t.bgClass}
                          onChange={v => updateThreshold(i, { bgClass: v })}
                          disabled={isSystem}
                        />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
          )}
        </div>

        <RulePreview key={ruleList.gridId ?? 0} rule={preview} rows={rows} columns={columns} columnId={ownColumnId} />

        {error && (
          <div role="alert" className="p-3 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded-lg text-sm">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  )
}
