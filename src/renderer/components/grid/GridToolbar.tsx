import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import React, { useCallback, useState, useRef, useEffect, useMemo } from 'react'
import { edgeAwareRefCallback } from '../../utils/domHelpers'
import { AnimatePresence, motion } from 'motion/react'
import { Plus, Columns, Eye, EyeOff, Upload, ChevronDown, ChevronRight, Archive, Gauge, Settings2, ClipboardPen, FileBarChart, Tags, Replace, Table2, Kanban } from 'lucide-react'
import { ListSettingsDialog } from './ListSettingsDialog'
import { TOOLBAR_ICON } from './gridConstants'
import { ContactRequirementsDialog } from '../contact-req/ContactRequirementsDialog'
import { useShallow } from 'zustand/react/shallow'
import { useGridStore } from '../../stores/gridStore'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { refuseInEverydayMode } from '../help/everydayModeHelp'
import { Tooltip } from '../shared/Tooltip'
import { ImportWizard } from './ImportWizard'
import { SupervisorReportDialog } from './SupervisorReportDialog'
import { ComplianceSummaryDialog } from '../reports/ComplianceSummaryDialog'
import { MissingInfoDialog } from '../reports/MissingInfoDialog'
import { AuditReportDialog } from '../shared/AuditReportDialog'
import { TotalsDialog } from '../reports/TotalsDialog'
import { FilterControls } from './FilterBar'
import { GroupingBar } from './GroupingBar'
import { AcuityConfigPanel } from './AcuityConfigPanel'
import { SavedViewsDropdown } from './SavedViewsDropdown'
import { ColumnSelectDialog } from '../shared/ColumnSelectDialog'
import { dropdownVariants } from '../../utils/animations'
import { useMenuKeys } from '../../hooks/useMenuKeys'
import { useVocab } from '../../hooks/useVocab'
import { useFeature } from '../../hooks/useFeature'
import { LinkSetupDialog } from '../links/LinkSetupDialog'
import { BatchDocumentsDialog } from '../documents/BatchDocumentsDialog'
import { BookkeeperExportDialog } from '../bookkeeper/BookkeeperExportDialog'
import { tableKindOf } from '../../../shared/letterTable'
import { useFormStore } from '../../stores/formStore'
import { pulseEvents, consumePendingGridAction } from '../../events'
import type { Form } from '../../../shared/forms'
import { stageConfigOf, stageConfigSchema, columnOptionLabels, MAX_STAGES } from '../../../shared/stages'
import { AddColumnForm, useAddColumnDraft } from './AddColumnPanel'
import { useGridExport } from '../../hooks/useGridExport'
import { AlertRuleEditor } from '../alerts/AlertRuleEditor'
import { useAlertStore } from '../../stores/alertStore'
import { engineRuleFrom, needsDeadlineColumn } from '../../../shared/deadlineEngine'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { safeInvoke } from '../../utils/safeInvoke'
import { IPC } from '../../../shared/ipc-channels'

/** A toolbar pop-up's ref (kept in view at the window's edge) and its keyboard model (AUDIT-044) */
function useToolbarPopup(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement | null>(null)
  const setRef = useCallback((el: HTMLDivElement | null) => {
    ref.current = el
    edgeAwareRefCallback(el)
  }, [])
  const onKeyDown = useMenuKeys(ref, open, close)
  return { ref: setRef, onKeyDown }
}

/**
 * How much of the toolbar fits on one row (UX-B-08, UX-B-09). Every button keeps its
 * name at every width; what doesn't fit moves into the More menu instead of wrapping
 * onto a second row and costing the list 44px:
 * - wide: everything on the row, the list settings button with its name;
 * - mid (a 1366 laptop): Show, Reports and the list settings go under More;
 * - narrow (that laptop at 125% scaling, or a 1100px window): Add column goes under More too.
 * - compact (a small window at high zoom): put view choices behind one disclosure.
 */
export type ToolbarTier = 'wide' | 'mid' | 'narrow' | 'compact'
export function toolbarTierFor(width: number): ToolbarTier {
  if (width > 0 && width < 700) return 'compact'
  return width >= 1400 ? 'wide' : width >= 960 ? 'mid' : 'narrow'
}

function useToolbarTier(ref: React.RefObject<HTMLDivElement | null>): ToolbarTier {
  const [tier, setTier] = useState<ToolbarTier>('wide')
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => setTier(toolbarTierFor(el.clientWidth))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return tier
}

/** Isolated component — subscribes to rows independently so GridToolbar doesn't re-render on cell edits. */
function AcuityPointsBadge(): React.ReactElement | null {
  const { rows, acuityLevels } = useGridStore(useShallow(s => ({
    rows: s.rows, acuityLevels: s.acuityLevels,
  })))
  const levelMap = new Map(acuityLevels.map(l => [l.id, l.points]))
  const total = rows.reduce((sum, r) => sum + (levelMap.get(r.acuity_level_id as number) ?? 0), 0)
  if (total <= 0) return null
  return (
    <span className="ml-0.5 bg-purple-200 dark:bg-purple-800 text-purple-800 dark:text-purple-200 text-sm font-medium px-1.5 py-0.5 rounded-full">
      {total} pts
    </span>
  )
}

const EMPTY_FORMS: Form[] = []

const MENU_ITEM = 'flex items-center gap-2 w-full px-4 py-2.5 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 text-left'
const MENU_HEADING = 'px-4 pt-2 pb-1 text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400'
const TOOLBAR_BTN: React.CSSProperties = { minHeight: 36, padding: '0 12px', fontSize: 15 }

/** The deadline rule a column of the open list uses, shown or hidden */
function columnRuleId(columnId: number): number | null {
  const gs = useGridStore.getState()
  const col = gs.columns.concat(gs.hiddenColumns).find(c => c.id === columnId)
  try {
    const id = (JSON.parse(col?.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id
    return typeof id === 'number' ? id : null
  } catch { return null }
}

export function GridToolbar(): React.ReactElement {
  const { t } = useVocab()
  const navigate = useNavigate()
  const { columns, hiddenColumns, activeGridId, showArchived, acuityEnabled: acuityFlag } = useGridStore(useShallow(s => ({
    columns: s.columns, hiddenColumns: s.hiddenColumns, activeGridId: s.activeGridId,
    showArchived: s.showArchived, acuityEnabled: s.acuityEnabled,
  })))
  // A list's own setting, shown only while the feature is switched on
  const priorityOn = useFeature('priority')
  const showSummaryReport = useFeature('summaryReport')
  const timeOn = useFeature('timeTracking')
  const mileageOn = useFeature('mileage')
  const measuresOn = useFeature('measures')
  const requirementsOn = useFeature('requirements')
  const acuityEnabled = acuityFlag && priorityOn
  const activeGridName = useGridStore(s => s.grids.find(g => g.id === s.activeGridId)?.name)
  const { addRow, toggleColumnVisibility, setShowArchived } = useGridStore(useShallow(s => ({
    addRow: s.addRow, toggleColumnVisibility: s.toggleColumnVisibility, setShowArchived: s.setShowArchived,
  })))
  const [showAddColumn, setShowAddColumn] = useState(false)
  const [showListSettings, setShowListSettings] = useState(false)
  const [showRequirements, setShowRequirements] = useState(false)
  const [showManageColumns, setShowManageColumns] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const [showViewMenu, setShowViewMenu] = useState(false)
  const [showReportsMenu, setShowReportsMenu] = useState(false)
  const [showImportWizard, setShowImportWizard] = useState(false)
  /** A list "New list → A spreadsheet" made just for the wizard: closed without importing, it goes again */
  const freshImportList = useRef<{ gridId: number; undone: boolean } | null>(null)
  const [showSupervisorReport, setShowSupervisorReport] = useState(false)
  const [report, setReport] = useState<'compliance' | 'missing' | 'audit' | 'time' | null>(null)
  const closeReport = useCallback(() => setReport(null), [])
  const [showAcuityPanel, setShowAcuityPanel] = useState(false)
  // The full rule editor for one column ("More options…", a help quick action). A column that
  // already has a rule opens on that rule, so saving never swaps it for another unseen
  const [ruleEditorFor, setRuleEditorFor] = useState<{ columnId: number; ruleId: number | null } | null>(null)
  const openRuleEditor = useCallback((columnId: number) => setRuleEditorFor({ columnId, ruleId: columnRuleId(columnId) }), [])
  const alertRules = useAlertStore(s => s.rules)
  const ruleEditorRule = ruleEditorFor?.ruleId != null ? alertRules.find(r => r.id === ruleEditorFor.ruleId) : undefined
  const updateColumn = useGridStore(s => s.updateColumn)
  const addColumn = useGridStore(s => s.addColumn)
  const [showBoardSetup, setShowBoardSetup] = useState(false)
  const [boardBusy, setBoardBusy] = useState(false)
  const rowCount = useGridStore(s => s.rows.length)
  const linksOn = useFeature('links')
  const lettersOn = useFeature('letters')
  const formsOn = useFeature('forms')
  const filesOn = useFeature('attachments')
  const everydayMode = useEverydayMode()
  const [showFormMenu, setShowFormMenu] = useState(false)
  const formMenu = useToolbarPopup(showFormMenu, useCallback(() => setShowFormMenu(false), []))
  const viewMenu = useToolbarPopup(showViewMenu, useCallback(() => setShowViewMenu(false), []))
  const reportsMenu = useToolbarPopup(showReportsMenu, useCallback(() => setShowReportsMenu(false), []))
  const moreMenu = useToolbarPopup(showMoreMenu, useCallback(() => setShowMoreMenu(false), []))
  const manageColumnsMenu = useToolbarPopup(showManageColumns, useCallback(() => setShowManageColumns(false), []))
  const listForms = useFormStore(s => (activeGridId != null ? s.byGrid[activeGridId] : undefined)) ?? EMPTY_FORMS
  useEffect(() => { if (formsOn && activeGridId != null) void useFormStore.getState().load(activeGridId) }, [formsOn, activeGridId])
  // "Bring in a spreadsheet" from the empty list or NewListDialog
  useEffect(() => pulseEvents.on('grid:open-import', () => {
    const pending = consumePendingGridAction()
    if (refuseInEverydayMode()) return
    if (pending?.kind === 'open-import' && pending.fresh) freshImportList.current = { gridId: pending.gridId, undone: false }
    setShowImportWizard(true)
  }), [])
  // "Add column" from a list with no columns, and the "+" after the last column header (UX-B-03)
  useEffect(() => pulseEvents.on('grid:add-column', () => { if (!refuseInEverydayMode()) setShowAddColumn(true) }), [])
  // Help quick actions & NewListDialog spreadsheet start: open Link setup, rule editor, or ImportWizard
  useEffect(() => {
    const pending = consumePendingGridAction(activeGridId)
    // Everyday mode hides setup: whatever asked for it hears so, with the way to switch it off
    if (pending && refuseInEverydayMode()) { /* nothing opens */ }
    else if (pending?.kind === 'link-setup') setLinkSetup(true)
    else if (pending?.kind === 'rule-editor') openRuleEditor(pending.columnId)
    else if (pending?.kind === 'open-import') {
      if (pending.fresh) freshImportList.current = { gridId: pending.gridId, undone: false }
      setShowImportWizard(true)
    }
    const offLink = pulseEvents.on('grid:open-link-setup', () => {
      consumePendingGridAction()
      if (!refuseInEverydayMode()) setLinkSetup(true)
    })
    const offRule = pulseEvents.on('grid:open-rule-editor', ({ columnId }) => {
      consumePendingGridAction()
      if (!refuseInEverydayMode()) openRuleEditor(columnId)
    })
    return () => { offLink(); offRule() }
  }, [activeGridId, openRuleEditor])
  const [batchDocs, setBatchDocs] = useState(false)
  // A list with a date and a number or money column can make a file for the bookkeeper
  const [bookkeeper, setBookkeeper] = useState(false)
  const holdsMoney = useGridStore(s => {
    const all = s.columns.concat(s.hiddenColumns)
    const kinds = all.map(c => tableKindOf(c))
    return kinds.includes('date') && kinds.some(k => k === 'money' || k === 'number')
  })
  const selectedIds = useGridStore(s => s.selectedRowIds)
  const stagesOn = useFeature('stages')
  const viewMode = useGridStore(s => s.viewMode)
  const setViewMode = useGridStore(s => s.setViewMode)
  const showTagsColumn = useGridStore(s => s.showTagsColumn)
  const setShowTagsColumn = useGridStore(s => s.setShowTagsColumn)
  const hasStage = useGridStore(s => s.columns.concat(s.hiddenColumns).some(c => stageConfigOf(c) !== null))
  const gridCount = useGridStore(s => s.grids.length)
  const [linkSetup, setLinkSetup] = useState(false)
  const [linkInitialName, setLinkInitialName] = useState<string | undefined>(undefined)
  const {
    exportColumnSelect, setExportColumnSelect, scopeCounts, pdfRowCount,
    handleExportCsvStart, handleExportPdfStart, handleExportWithColumns,
  } = useGridExport({ activeGridId, closeMenu: () => setShowMoreMenu(false) })
  const addColumnDraft = useAddColumnDraft({
    open: showAddColumn, rowCount, onAdded: () => setShowAddColumn(false), onMoreOptions: openRuleEditor,
  })

  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const tier = useToolbarTier(toolbarRef)
  // What moves under More when the row is too short for it
  const foldShowReports = tier !== 'wide'
  const compact = tier === 'compact'
  const foldAddColumn = tier === 'narrow' || compact
  const viewsId = React.useId()
  const [viewsOpen, setViewsOpen] = useState(false)
  const filtered = useGridStore(s => s.showStarredOnly || s.activeFilters.length > 0)

  const allColumns = useMemo(() => [...columns, ...hiddenColumns].sort((a, b) => a.position - b.position), [columns, hiddenColumns])

  const closeAllMenus = () => { setShowMoreMenu(false); setShowViewMenu(false); setShowReportsMenu(false); setShowAddColumn(false); setShowManageColumns(false) }
  const showChanged = showArchived

  // Each choice becomes a lane, so a column with more choices than a board can hold isn't offered as a button
  const stageCandidates = useMemo(
    () => allColumns.filter(c => c.column_type === 'status' || c.column_type === 'dropdown')
      .map(c => ({ col: c, tooMany: columnOptionLabels(c).length > MAX_STAGES })),
    [allColumns],
  )

  async function promoteColumnToBoard(col: typeof allColumns[number]) {
    setBoardBusy(true)
    try {
      let cfg: Record<string, unknown> = {}
      try { cfg = JSON.parse(col.config || '{}') as Record<string, unknown> } catch { /* fresh */ }
      const rawOpts = Array.isArray(cfg.options) ? cfg.options : []
      const labels = rawOpts
        .map(o => (typeof o === 'string' ? o : (o as { label?: string })?.label ?? ''))
        .map(s => s.trim())
        .filter(Boolean)
      const stageLabels = labels.length > 0 ? labels : ['To do', 'In progress', 'Done']
      const stageOptions = stageLabels.map((value, i, arr) => ({
        value,
        ...(i === arr.length - 1 && /done|closed|complete|resolved|paid|archive/i.test(value) ? { done: true } : {}),
      }))
      // Saved only when the Board can read it; otherwise the column would hold a stage nothing shows
      if (!stageConfigSchema.safeParse({ options: stageOptions }).success) {
        toast.error(`“${col.name}” can't be your board's lanes: a board can have up to ${MAX_STAGES} lanes, each name up to 200 characters.`)
        return
      }
      const nextCfg = {
        ...cfg,
        ...(labels.length === 0 ? { options: col.column_type === 'status' ? stageLabels.map((label, i) => ({ label, color: ['#3b82f6', '#f59e0b', '#22c55e'][i % 3] })) : stageLabels } : {}),
        stage: { options: stageOptions },
      }
      const ok = await updateColumn(col.id, { config: JSON.stringify(nextCfg) }, { skipConfirm: true })
      if (ok) {
        setShowBoardSetup(false)
        setViewMode('board')
      }
    } finally {
      setBoardBusy(false)
    }
  }

  /**
   * The list made for an import that didn't happen. Left empty, it's removed for good rather than
   * left behind as an empty list (or piling up in the Trash); after an undone import its records
   * wait in the Trash, so the list goes there with them. As first-run setup does (SpreadsheetStart).
   */
  async function discardFreshList(gridId: number, undone: boolean) {
    const del = await safeInvoke(IPC.GRID_DELETE, gridId)
    if (!del.ok) return
    if (!undone) await safeInvoke(IPC.GRID_PURGE, gridId)
    const store = useGridStore.getState()
    if (store.activeGridId === gridId) useGridStore.setState({ activeGridId: null, columns: [], rows: [] })
    await store.loadGridList()
  }

  async function createStarterBoardColumn() {
    setBoardBusy(true)
    try {
      const defaults = [
        { label: 'To do', color: '#3b82f6' },
        { label: 'In progress', color: '#f59e0b' },
        { label: 'Done', color: '#22c55e' },
      ]
      const cfg = JSON.stringify({
        options: defaults,
        stage: {
          options: [
            { value: 'To do' },
            { value: 'In progress' },
            { value: 'Done', done: true },
          ],
        },
      })
      const existingNames = new Set(allColumns.map(c => c.name.trim().toLowerCase()))
      const colName = existingNames.has('stage') ? 'Board stage' : 'Stage'
      const colId = await addColumn(colName, 'status', cfg)
      if (colId !== null) {
        setShowBoardSetup(false)
        setViewMode('board')
      }
    } finally {
      setBoardBusy(false)
    }
  }

  // ── The Show menu (F-03: strictly controls what is shown or hidden; Table | Board stays on the toolbar tabs) ──
  const showMenuPanel = showViewMenu && (
    <>
      <div className="fixed inset-0 z-40" data-dialog-backdrop="" onClick={() => setShowViewMenu(false)} />
      <div role="menu" aria-label="Show" ref={viewMenu.ref} onKeyDown={viewMenu.onKeyDown} className="absolute left-0 top-full mt-1 w-72 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg py-1 z-50">
        {viewMode !== 'board' && (
          <button role="menuitemcheckbox" aria-checked={showTagsColumn} className={MENU_ITEM}
            style={{ minHeight: 44 }}
            onClick={() => { setShowTagsColumn(!showTagsColumn); setShowViewMenu(false) }}>
            <Tags className="w-4 h-4" />
            <span className="flex-1">Show the Tags column</span>
            {showTagsColumn && <span aria-hidden="true">✓</span>}
          </button>
        )}
        <button role="menuitemcheckbox" aria-checked={showArchived} className={MENU_ITEM}
            style={{ minHeight: 44 }}
          onClick={() => { setShowArchived(!showArchived); setShowViewMenu(false) }}>
          <Archive className="w-4 h-4" />
          <span className="flex-1">Show archived {t('record', { many: true })}</span>
          {showArchived && <span aria-hidden="true">✓</span>}
        </button>
        {/* The levels and their points are setup: Everyday mode hides them, like List settings */}
        {priorityOn && !everydayMode && (
          <button role="menuitem" className={MENU_ITEM}
            style={{ minHeight: 44 }}
            onClick={() => { setShowViewMenu(false); setShowAcuityPanel(true) }}>
            <Gauge className="w-4 h-4" />
            <span className="flex-1">{acuityEnabled ? `${t('priority', { many: true, cap: true })}…` : `Turn on ${t('priority', { many: true })}…`}</span>
            {acuityEnabled && <AcuityPointsBadge />}
          </button>
        )}
      </div>
    </>
  )

  // ── The Reports menu ──
  const reportsMenuPanel = (
    <AnimatePresence>
      {showReportsMenu && (
        <>
          <div className="fixed inset-0 z-40" data-dialog-backdrop="" onClick={() => setShowReportsMenu(false)} />
          <motion.div
            role="menu"
            aria-label="Reports"
            ref={reportsMenu.ref}
            onKeyDown={reportsMenu.onKeyDown}
            className="absolute left-0 top-full mt-1 w-72 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg py-1 z-50"
            variants={dropdownVariants}
            initial="hidden" animate="visible" exit="exit"
          >
            <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
              onClick={() => { setShowReportsMenu(false); navigate('/reports?new=1') }}>
              Build a report…
            </button>
            {showSummaryReport && (
              <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                onClick={() => { setShowReportsMenu(false); setShowSupervisorReport(true) }}>
                Report for my supervisor…
              </button>
            )}
            {requirementsOn && (
              <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                onClick={() => { setShowReportsMenu(false); setReport('compliance') }}>
                Monthly summary…
              </button>
            )}
            <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
              onClick={() => { setShowReportsMenu(false); setReport('missing') }}>
              Missing information…
            </button>
            <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
              onClick={() => { setShowReportsMenu(false); setReport('audit') }}>
              Change history (PDF)…
            </button>
            {(timeOn || mileageOn || measuresOn) && (
              <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                onClick={() => { setShowReportsMenu(false); setReport('time') }}>
                Totals…
              </button>
            )}
            <div className="my-1 border-t border-slate-100 dark:border-slate-700" />
            <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
              onClick={() => { setShowReportsMenu(false); navigate('/reports') }}>
              All reports
            </button>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )

  const listSettingsLabel = `${t('list', { cap: true })} settings`

  return (
    <div ref={toolbarRef} data-bliss-toolbar="" className="@container flex items-center flex-wrap gap-2 px-4 @max-[700px]/work:px-2 py-2 border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-shrink-0">
      {/* Up front: Add, the filters, Saved views and Group; then Show, Reports, Add column and More (G-22).
          Every button keeps its name; on a shorter row Show, Reports and the settings fold into More (UX-B-08, UX-B-09) */}
      {/* Add row */}
      <Tooltip content={`Add a new ${t('record')}`} placement="bottom">
        <button
          data-tour="add-client"
          onClick={addRow}
          className="btn-primary flex items-center gap-2"
          style={TOOLBAR_BTN}
          title={`Add a new ${t('record')}`}
          aria-label={`Add ${t('record')}`}
        >
          <Plus className="w-4 h-4" />
          Add {t('record', { cap: true })}
        </button>
      </Tooltip>

      {/* Add with a form (W08) */}
      {formsOn && listForms.length > 0 && activeGridId != null && (
        <div className="relative">
          <button type="button" className="btn-secondary flex items-center gap-2" style={TOOLBAR_BTN}
            aria-expanded={showFormMenu} aria-haspopup="menu" onClick={() => setShowFormMenu(v => !v)}>
            <ClipboardPen className="w-4 h-4" />Use a form
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </button>
          {showFormMenu && (
            <>
              <div className="fixed inset-0 z-40" data-dialog-backdrop="" onClick={() => setShowFormMenu(false)} />
              <div role="menu" aria-label="Use a form" ref={formMenu.ref} onKeyDown={formMenu.onKeyDown} className="absolute left-0 top-full mt-1 w-64 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg py-1 z-50">
                {listForms.map(f => (
                  <button key={f.id} role="menuitem" type="button" data-help-form={f.name} data-help-grid={activeGridId} className="w-full text-left px-4 text-base text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700" style={{ minHeight: 44 }}
                    onClick={() => { setShowFormMenu(false); pulseEvents.emit('form:fill', { formId: f.id, gridId: activeGridId }) }}>
                    {f.name}
                  </button>
                ))}
                {!everydayMode && (
                  <>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-700" />
                    <button role="menuitem" type="button" className="w-full min-h-11 text-left px-4 flex items-center gap-2 text-base text-blue-700 dark:text-blue-300 hover:bg-slate-50 dark:hover:bg-slate-700"
                      onClick={() => { setShowFormMenu(false); pulseEvents.emit('grid:open-forms', {}) }}>
                      <Settings2 className="w-4 h-4" aria-hidden="true" />
                      Manage forms…
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Keep these controls mounted through a resize. Pip can point at
          this disclosure before guiding someone to the folded control. */}
      {compact && (
        <SecondaryButton size="compact" aria-expanded={viewsOpen} aria-controls={viewsId}
          onClick={() => setViewsOpen(open => !open)}>
          Views &amp; filters{filtered ? ' (on)' : ''}
          <ChevronDown className={`w-4 h-4 ${viewsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
        </SecondaryButton>
      )}
      <div id={viewsId} hidden={compact && !viewsOpen} className={compact && !viewsOpen ? undefined : 'contents'}
        onFocusCapture={() => { if (!compact) setViewsOpen(true) }}>
        {/* Top-level Table | Board switch: the one place to switch views (offers 1-click board setup if none yet) */}
        {stagesOn && (hasStage || (!everydayMode && allColumns.length > 0)) && (
          <div
            role="group"
            aria-label="View mode"
            data-testid="toolbar-view-switch"
            className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-100/80 dark:bg-slate-800 p-0.5"
          >
            <button
              type="button"
              aria-pressed={!hasStage || viewMode === 'table'}
              onClick={() => setViewMode('table')}
              className={`hit-44 inline-flex min-h-8 items-center gap-1 px-3 rounded-lg text-sm font-medium transition-colors ${
                !hasStage || viewMode === 'table'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Table2 className="w-4 h-4" aria-hidden="true" />
              Table
            </button>
            <button
              type="button"
              aria-pressed={hasStage && viewMode === 'board'}
              onClick={() => {
                if (hasStage) setViewMode('board')
                else setShowBoardSetup(true)
              }}
              className={`hit-44 inline-flex min-h-8 items-center gap-1 px-3 rounded-lg text-sm font-medium transition-colors ${
                hasStage && viewMode === 'board'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Kanban className="w-4 h-4" aria-hidden="true" />
              Board
            </button>
          </div>
        )}

        {/* Filter rows */}
        <FilterControls />

        {/* Saved views */}
        <SavedViewsDropdown />

        {/* Group rows: the table only; the board groups by stage (G-33) */}
        {viewMode !== 'board' && <GroupingBar />}
      </div>

      {/* Show: table or board, tags, archived, priority */}
      {!foldShowReports && (
        <div className="relative" data-tour="archived-toggle">
          <button
            onClick={() => { closeAllMenus(); setShowViewMenu(!showViewMenu) }}
            aria-label={showChanged ? 'Show options (some turned on)' : 'Show'} title="Show"
            className="btn-secondary flex items-center gap-2"
            style={TOOLBAR_BTN}
            aria-expanded={showViewMenu}
            aria-haspopup="menu"
          >
            <Eye className={`w-4 h-4 ${TOOLBAR_ICON}`} />
            <span>Show</span>
            {showChanged && <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />}
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </button>
          {showMenuPanel}
        </div>
      )}
      {showAcuityPanel && <AcuityConfigPanel onClose={() => setShowAcuityPanel(false)} />}

      {/* Reports */}
      {!foldShowReports && (
        <div className="relative">
          <button
            onClick={() => { closeAllMenus(); setShowReportsMenu(!showReportsMenu) }}
            aria-label="Reports" title="Reports"
            className="btn-secondary flex items-center gap-2"
            style={TOOLBAR_BTN}
            aria-expanded={showReportsMenu}
            aria-haspopup="menu"
          >
            <FileBarChart className={`w-4 h-4 ${TOOLBAR_ICON}`} />
            <span>Reports</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </button>
          {reportsMenuPanel}
        </div>
      )}

      {/* Add column and More share a positioning container so panels anchor cleanly without inflating Add column's highlight box */}
      <div className="relative flex items-center gap-2">
        {!foldAddColumn && !everydayMode && (
          <Tooltip content="Add a column to this list" placement="bottom">
            <button
              type="button"
              data-tour="add-column"
              onClick={() => { closeAllMenus(); setShowAddColumn(!showAddColumn) }}
              className="btn-secondary flex items-center gap-2"
              style={TOOLBAR_BTN}
              aria-expanded={showAddColumn}
              aria-haspopup="dialog"
            >
              <Plus className={`w-4 h-4 ${TOOLBAR_ICON}`} />
              Add column
            </button>
          </Tooltip>
        )}
        <div data-tour="import-btn">
          <button
            data-tour="export-btn"
            onClick={() => { closeAllMenus(); setShowMoreMenu(!showMoreMenu) }}
            className="btn-secondary flex items-center gap-2"
            style={TOOLBAR_BTN}
            aria-expanded={showMoreMenu}
            aria-haspopup="menu"
          >
            More
            {showChanged && foldShowReports && <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />}
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </button>
        </div>
        <AnimatePresence>
          {showMoreMenu && (
            <>
              <div className="fixed inset-0 z-40" data-dialog-backdrop="" onClick={() => setShowMoreMenu(false)} />
              <motion.div
                role="menu"
                aria-label="More"
                ref={moreMenu.ref}
                onKeyDown={moreMenu.onKeyDown}
                className="absolute left-0 top-full mt-1 w-80 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg py-1 z-50"
                variants={dropdownVariants}
                initial="hidden" animate="visible" exit="exit"
              >
                {foldShowReports && (<>
                  {/* Folded in from the row: each opens its own menu here */}
                  <button role="menuitem" aria-haspopup="menu" className={MENU_ITEM} style={{ minHeight: 44 }}
                    onClick={() => { setShowMoreMenu(false); setShowViewMenu(true) }}>
                    <Eye className="w-4 h-4" /><span className="flex-1">Show</span>
                    {showChanged && <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />}
                    <ChevronRight className="w-4 h-4 opacity-60" />
                  </button>
                  <button role="menuitem" aria-haspopup="menu" className={MENU_ITEM} style={{ minHeight: 44 }}
                    onClick={() => { setShowMoreMenu(false); setShowReportsMenu(true) }}>
                    <FileBarChart className="w-4 h-4" /><span className="flex-1">Reports</span>
                    <ChevronRight className="w-4 h-4 opacity-60" />
                  </button>
                  <div className="my-1 border-t border-slate-100 dark:border-slate-700" />
                </>)}
                {!everydayMode && (
                  <>
                    <p className={MENU_HEADING} aria-hidden="true">Columns</p>
                    {foldAddColumn && (
                      <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                        onClick={() => { setShowMoreMenu(false); setShowAddColumn(true) }}>
                        <Plus className="w-4 h-4" />Add a column…
                      </button>
                    )}
                    <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                      onClick={() => { setShowMoreMenu(false); setShowManageColumns(true) }}>
                      <Columns className="w-4 h-4" /><span className="flex-1 whitespace-nowrap">Show or hide columns…</span>
                      {hiddenColumns.length > 0 && <span className="text-sm text-slate-500 dark:text-slate-400 whitespace-nowrap">{hiddenColumns.length} hidden</span>}
                    </button>
                    <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                      onClick={() => { setShowMoreMenu(false); pulseEvents.emit('open-find-replace') }}>
                      <Replace className="w-4 h-4" />Find and replace…
                    </button>
                    {formsOn && (
                      <button role="menuitem" className={`${MENU_ITEM} min-h-11`}
                        onClick={() => { setShowMoreMenu(false); pulseEvents.emit('grid:open-forms', {}) }}>
                        <ClipboardPen className="w-4 h-4" />Forms…
                      </button>
                    )}
                    <div className="my-1 border-t border-slate-100 dark:border-slate-700" />
                  </>
                )}
                <p className={MENU_HEADING} aria-hidden="true">Bring in and send out</p>
                {!everydayMode && (
                  <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                    onClick={() => { setShowMoreMenu(false); setShowImportWizard(true) }}>
                    <Upload className="w-4 h-4" />Import from CSV or Excel…
                  </button>
                )}
                <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }} onClick={handleExportCsvStart}>
                  Save as CSV…
                </button>
                <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }} onClick={handleExportPdfStart}>
                  Save as PDF…
                </button>
                {lettersOn && (
                  <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                    onClick={() => { setShowMoreMenu(false); setBatchDocs(true) }}>
                    Letters and labels…
                  </button>
                )}
                {holdsMoney && (
                  <button role="menuitem" className={`${MENU_ITEM} min-h-[44px]`}
                    onClick={() => { setShowMoreMenu(false); setBookkeeper(true) }}>
                    Export for your bookkeeper…
                  </button>
                )}
                {foldShowReports && !everydayMode && (<>
                  <div className="my-1 border-t border-slate-100 dark:border-slate-700" />
                  <button role="menuitem" className={MENU_ITEM} style={{ minHeight: 44 }}
                    onClick={() => { setShowMoreMenu(false); setShowListSettings(true) }}>
                    <Settings2 className="w-4 h-4" />{listSettingsLabel}…
                  </button>
                </>)}
              </motion.div>
            </>
          )}
        </AnimatePresence>
        {foldShowReports && showMenuPanel}
        {foldShowReports && reportsMenuPanel}
        {/* A centred dialog (its own, portalled), not a pop-up hanging off a button: the toolbar
            button, the More menu and the "+" after the last header all open it, and nothing shifts (UX-B-03) */}
        {showAddColumn && (
          <AddColumnForm
            draft={addColumnDraft}
            allColumns={allColumns}
            rowCount={rowCount}
            gridCount={gridCount}
            linksOn={linksOn}
            filesOn={filesOn}
            onLinkColumn={() => {
              const typed = addColumnDraft.newColName.trim()
              setLinkInitialName(typed || undefined)
              setShowAddColumn(false)
              setLinkSetup(true)
            }}
            onCancel={() => setShowAddColumn(false)}
          />
        )}
        <AnimatePresence>
          {showManageColumns && (
            <>
              <div className="fixed inset-0 z-40" data-dialog-backdrop="" onClick={() => setShowManageColumns(false)} />
              <motion.div
                ref={manageColumnsMenu.ref}
                onKeyDown={manageColumnsMenu.onKeyDown}
                role="menu"
                aria-label="Show or hide columns"
                className="absolute left-0 top-full mt-1 w-64 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg py-2 z-50"
                variants={dropdownVariants}
                initial="hidden" animate="visible" exit="exit"
              >
                <p className="px-3 pb-2 text-sm font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide" aria-hidden="true">
                  All columns
                </p>
                <div className="max-h-72 overflow-y-auto">
                  {allColumns.map(col => {
                    const isVisible = col.is_visible !== 0
                    return (
                      <button
                        key={col.id}
                        role="menuitemcheckbox"
                        aria-checked={isVisible}
                        className="hit-44 flex items-center gap-3 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 text-left"
                        onClick={() => toggleColumnVisibility(col.id, !isVisible)}
                      >
                        {isVisible
                          ? <Eye className="w-4 h-4 text-blue-500 flex-shrink-0" />
                          : <EyeOff className="w-4 h-4 text-slate-500 dark:text-slate-400 flex-shrink-0" />}
                        <span className={isVisible ? '' : 'text-slate-500 dark:text-slate-400 line-through'}>
                          {col.name}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>

      {ruleEditorFor !== null && (
        <AlertRuleEditor columnId={ruleEditorFor.columnId} rule={ruleEditorRule} onClose={async createdRuleId => {
          const colId = ruleEditorFor.columnId
          const openedOn = ruleEditorRule?.id ?? null
          setRuleEditorFor(null)
          if (!createdRuleId) return
          // A hidden column too: its own settings (required, date only, notes …) are kept
          const gs = useGridStore.getState()
          const col = gs.columns.concat(gs.hiddenColumns).find(c => c.id === colId)
          if (!col) return
          let cfg: Record<string, unknown> = {}
          try { cfg = JSON.parse(col.config || '{}') as Record<string, unknown> } catch { /* start fresh */ }
          // The column has a rule the editor wasn't showing: keep it and say so, never swap it unseen
          const current = columnRuleId(colId)
          if (current !== null && current !== openedOn) {
            toast(`Saved the new rule. "${col.name}" keeps the rule it has; choose the new one from the column's menu to switch.`, { duration: 8000 })
            return
          }
          const rule = useAlertStore.getState().rules.find(r => r.id === createdRuleId)
          // A rule that reads the done date needs a Deadline column (Decision E1)
          const toDeadline = col.column_type === 'date' && !!rule && needsDeadlineColumn(engineRuleFrom(rule))
          await updateColumn(colId, { config: JSON.stringify({ ...cfg, alert_rule_id: createdRuleId }), ...(toDeadline ? { column_type: 'deadline' } : {}) }, { skipConfirm: true })
        }} />
      )}

      <div className="flex-1" />

      {/* The list's settings, with its name while there's room (UX-B-08) */}
      {!foldShowReports && !everydayMode && (
        <Tooltip content={`${listSettingsLabel}: name, words, how names show`} placement="bottom">
          <button
            type="button"
            onClick={() => setShowListSettings(true)}
            className="btn-secondary flex items-center gap-2"
            style={TOOLBAR_BTN}
            aria-label={listSettingsLabel}
          >
            <Settings2 className="w-4 h-4" />
            {listSettingsLabel}
          </button>
        </Tooltip>
      )}
      {showListSettings && activeGridId != null && (
        <ListSettingsDialog gridId={activeGridId} onClose={() => setShowListSettings(false)}
          onOpenRequirements={() => { setShowListSettings(false); setShowRequirements(true) }} />
      )}
      {showRequirements && activeGridId != null && (
        <ContactRequirementsDialog gridId={activeGridId} gridName={activeGridName ?? ''} onClose={() => setShowRequirements(false)} />
      )}

      {report === 'compliance' && activeGridId != null && <ComplianceSummaryDialog gridId={activeGridId} gridName={activeGridName} onClose={closeReport} />}
      {report === 'missing' && activeGridId != null && <MissingInfoDialog gridId={activeGridId} onClose={closeReport} />}
      {report === 'time' && activeGridId != null && <TotalsDialog gridId={activeGridId} onClose={closeReport} />}
      {report === 'audit' && activeGridId != null && <AuditReportDialog gridId={activeGridId} label={activeGridName ?? `This ${t('list')}`} onClose={closeReport} />}

      {/* Supervisor Report dialog */}
      {showSupervisorReport && activeGridId != null && (
        <SupervisorReportDialog
          gridId={activeGridId}
          columns={allColumns}
          onClose={() => setShowSupervisorReport(false)}
        />
      )}

      {/* Import wizard overlay */}
      {showImportWizard && activeGridId != null && (
        <ImportWizard
          open={showImportWizard}
          gridId={activeGridId}
          onClose={() => {
            setShowImportWizard(false)
            const fresh = freshImportList.current
            freshImportList.current = null
            if (fresh && fresh.gridId === activeGridId) void discardFreshList(fresh.gridId, fresh.undone)
          }}
          onImported={(result) => {
            // An undone import leaves the new list as empty as before; anything else keeps it
            const fresh = freshImportList.current
            if (fresh && result.undone) fresh.undone = true
            else freshImportList.current = null
            setShowImportWizard(false)
            // Reload grid after import
            useGridStore.getState().loadGrid(activeGridId)
          }}
        />
      )}

      {/* Column select dialog for exports */}
      <ColumnSelectDialog
        open={exportColumnSelect != null}
        columns={allColumns.map(c => ({ id: c.id, name: c.name, hidden: c.is_visible === 0 }))}
        rowScope={scopeCounts}
        onConfirm={handleExportWithColumns}
        onCancel={() => setExportColumnSelect(null)}
        title={exportColumnSelect === 'csv' ? 'Choose columns for the CSV' : 'Choose columns for the PDF'}
        pdfPreview={exportColumnSelect === 'pdf' ? { rowCount: pdfRowCount, orientation: 'landscape' } : undefined}
      />

      {linkSetup && activeGridId != null && (
        <LinkSetupDialog
          mode="create"
          gridId={activeGridId}
          initialForwardName={linkInitialName}
          onClose={() => { setLinkSetup(false); setLinkInitialName(undefined) }}
        />
      )}
      {bookkeeper && activeGridId != null && <BookkeeperExportDialog gridId={activeGridId} onClose={() => setBookkeeper(false)} />}
      {batchDocs && activeGridId != null && <BatchDocumentsDialog gridId={activeGridId} rowIds={selectedIds.size ? [...selectedIds] : undefined} onClose={() => setBatchDocs(false)} />}
      <Dialog
        open={showBoardSetup}
        onClose={() => setShowBoardSetup(false)}
        size="md"
        title="Set up your board"
        description={`A board groups your ${t('record', { many: true })} into lanes you can drag between (like To do, In progress, and Done).`}
        footer={
          <>
            <SecondaryButton onClick={() => setShowBoardSetup(false)}>Cancel</SecondaryButton>
            <PrimaryButton busy={boardBusy} onClick={() => void createStarterBoardColumn()}>
              Add a Stage column
            </PrimaryButton>
          </>
        }
      >
        <div className="space-y-4">
          {stageCandidates.length > 0 && (
            <div className="space-y-2">
              <p className="text-base font-medium text-slate-700 dark:text-slate-200">
                Or use an existing column for your lanes:
              </p>
              <div className="flex flex-wrap gap-2">
                {stageCandidates.filter(c => !c.tooMany).map(({ col }) => (
                  <SecondaryButton
                    key={col.id}
                    busy={boardBusy}
                    onClick={() => void promoteColumnToBoard(col)}
                  >
                    Use “{col.name}”
                  </SecondaryButton>
                ))}
              </div>
              {stageCandidates.filter(c => c.tooMany).map(({ col }) => (
                <p key={col.id} className="text-sm text-slate-600 dark:text-slate-300">
                  “{col.name}” has {columnOptionLabels(col).length} choices, more than the {MAX_STAGES} lanes a board can have.
                </p>
              ))}
            </div>
          )}
          <p className="text-sm text-slate-600 dark:text-slate-300">
            You can rename, reorder, or add lanes anytime from the board's settings button.
          </p>
        </div>
      </Dialog>
    </div>
  )
}
