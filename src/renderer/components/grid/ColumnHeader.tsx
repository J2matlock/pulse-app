import { WorkedOutDialog } from './WorkedOutDialog'
import { actsAs, isWorkedOutType } from '../../../shared/workedOut'
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { useMenuKeys } from '../../hooks/useMenuKeys'
import { useLayer } from '../ui/layerStack'
import { createPortal } from 'react-dom'
import { ChevronUp, ChevronDown, ChevronsUpDown, MoreHorizontal, Trash2, Edit2, EyeOff, GripVertical, Bell, Activity, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Pin, PinOff, Clock, IdCard, Settings2, Shapes, AlertTriangle, Calculator, Kanban, Link2, List } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGridStore } from '../../stores/gridStore'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { refuseInEverydayMode } from '../help/everydayModeHelp'
import { useFeature } from '../../hooks/useFeature'
import { useAlertStore } from '../../stores/alertStore'
import type { Column, ParsedAlertRule } from '../../../shared/types'
import { takesDeadlineRule, canNameRecords } from '../../../shared/types'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { AlertRuleEditor } from '../alerts/AlertRuleEditor'
import { splitRulesByFit } from '../alerts/ruleFit'
import { ruleSummary } from '../../../shared/ruleSummary'
import { pulseEvents } from '../../events'
import { engineRuleFrom, needsDeadlineColumn } from '../../../shared/deadlineEngine'
import toast from 'react-hot-toast'
import { ColumnRuleDialog } from './ColumnRulePicker'
import { ColorKeyPopover } from './ColorKeyPopover'
import { ColumnSettingsDialog } from './ColumnSettingsDialog'
import { CellConditionalFormatPanel } from './CellConditionalFormatPanel'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { Tooltip } from '../shared/Tooltip'
import { useVocab } from '../../hooks/useVocab'
import { useLinkStore } from '../../stores/linkStore'
import { LinkSetupDialog } from '../links/LinkSetupDialog'
import { StageSettingsDialog } from '../stages/StageSettingsDialog'
import { EditOptionsDialog } from './EditOptionsDialog'
import { ChangeTypeDialog } from './ChangeTypeDialog'
import { CHANGEABLE_TYPES } from '../../../shared/columnTypes'
import { dateOnlyOn } from './dateOnly'
import { useHeaderStop } from './headerStops'

interface Props {
  column: Column
  dragHandleProps?: React.HTMLAttributes<HTMLButtonElement>
}

/** A click on the name sorts after this long, unless it turns into a double-click (rename) */
const SORT_CLICK_DELAY = 250

export function ColumnHeader({ column, dragHandleProps }: Props): React.ReactElement {
  const { sortConfig, columns: allColumns, frozenColumnCount } = useGridStore(useShallow(s => ({
    sortConfig: s.sortConfig,
    columns: s.columns,
    frozenColumnCount: s.frozenColumnCount,
  })))
  const { setSortConfig, updateColumn, deleteColumn, setNameColumn, toggleColumnVisibility, setFrozenColumnCount, reorderColumns } = useGridStore(useShallow(s => ({
    reorderColumns: s.reorderColumns,
    setSortConfig: s.setSortConfig,
    updateColumn: s.updateColumn,
    deleteColumn: s.deleteColumn,
    setNameColumn: s.setNameColumn,
    toggleColumnVisibility: s.toggleColumnVisibility,
    setFrozenColumnCount: s.setFrozenColumnCount,
  })))
  const alertRules = useAlertStore(s => s.rules)
  const everydayMode = useEverydayMode()
  const stagesOn = useFeature('stages')
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameName, setRenameName] = useState(column.name)
  const [showMenu, setShowMenu] = useState(false)
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [showRuleDialog, setShowRuleDialog] = useState(false)
  const [alertEditorState, setAlertEditorState] = useState<{ open: boolean; rule?: ParsedAlertRule }>({ open: false })
  const [showLinkSettings, setShowLinkSettings] = useState(false)
  const [showStageSettings, setShowStageSettings] = useState(false)
  const { t } = useVocab()
  const [showDeleteColConfirm, setShowDeleteColConfirm] = useState(false)
  const [showColumnSettings, setShowColumnSettings] = useState(false)
  const [showChangeType, setShowChangeType] = useState(false)
  // What uses this column (rules, forms, views…), listed before a delete
  const [dependents, setDependents] = useState<string[]>([])
  // How many records hold a value in it, said in the Trash question (R3)
  const [valueCount, setValueCount] = useState(0)
  const [showEditOptions, setShowEditOptions] = useState(false)
  const [showColFormat, setShowColFormat] = useState(false)
  // A summary or calculation: how it's worked out, and whether its recipe is broken
  const [showWorkedOut, setShowWorkedOut] = useState(false)
  const workedOut = isWorkedOutType(column.column_type)
  const workedOutInfo = useGridStore(s => s.workedOutInfo[column.id])
  // A rule fits a date column, and a summary that shows a date ("covered through")
  const ruleFits = takesDeadlineRule(column.column_type) && (column.column_type !== 'summary' || actsAs(column) === 'date')
  const renameRef = useRef<HTMLInputElement>(null)
  const sortClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (sortClickTimer.current) clearTimeout(sortClickTimer.current) }, [])

  // Current alert rule for this column (date columns only)
  const colConfig = (() => { try { return JSON.parse(column.config || '{}') } catch { return {} } })()
  const linkType = useLinkStore(s => column.column_type === 'link' ? s.types.find(lt => lt.id === (colConfig as { link_type_id?: number }).link_type_id) : undefined)
  const currentAlertRuleId: number | null = colConfig.alert_rule_id ?? null
  const currentAlertRule = alertRules.find(r => r.id === currentAlertRuleId)
  // Only rules that can work on this list's columns are offered (D-10); the current one always is
  const hiddenColumns = useGridStore(s => s.hiddenColumns)
  const { fits: fittingRules, others: otherListRules } = splitRulesByFit(alertRules, new Set([...allColumns, ...hiddenColumns].map(c => c.id)))
  if (currentAlertRule && !fittingRules.includes(currentAlertRule)) {
    fittingRules.push(currentAlertRule)
    otherListRules.splice(otherListRules.indexOf(currentAlertRule), 1)
  }

  // Freeze/pin column state
  const colIndex = allColumns.findIndex(c => c.id === column.id)
  const menuRef = useRef<HTMLDivElement>(null)
  // While the name is being typed the menu stays open under it without taking focus;
  // once the name is saved (Tab, Down arrow) focus moves into the menu (UX pass Q3)
  const onMenuKeyDown = useMenuKeys(menuRef, showMenu && !isRenaming, () => setShowMenu(false), { layered: false })

  // Move left / right among the shown columns, so columns can be reordered without dragging (G-32)
  const shownColumns = allColumns.filter(c => c.is_visible !== 0)
  const shownIndex = shownColumns.findIndex(c => c.id === column.id)
  function moveColumn(by: -1 | 1) {
    setShowMenu(false)
    const neighbour = shownColumns[shownIndex + by]
    if (!neighbour) return
    const ids = allColumns.map(c => c.id)
    const to = ids.indexOf(neighbour.id)
    ids.splice(ids.indexOf(column.id), 1)
    ids.splice(to, 0, column.id)
    void reorderColumns(ids)
  }
  const isColumnFrozen = colIndex >= 0 && colIndex < frozenColumnCount

  async function handleToggleLogChanges() {
    const newConfig = JSON.stringify({ ...colConfig, log_changes: !colConfig.log_changes })
    await updateColumn(column.id, { config: newConfig })
    setShowMenu(false)
  }

  async function handleSetAlertRule(ruleId: number | null) {
    const newConfig = JSON.stringify({ ...colConfig, alert_rule_id: ruleId ?? undefined })
    // A rule that reads the done date, not a due date, needs a Deadline column (Decision E1)
    const rule = ruleId != null ? useAlertStore.getState().rules.find(r => r.id === ruleId) : undefined
    if (rule && column.column_type === 'date' && needsDeadlineColumn(engineRuleFrom(rule))) {
      // The person chose this rule, so no "Change column type?" question; say so once it's saved
      if (await updateColumn(column.id, { config: newConfig, column_type: 'deadline' }, { skipConfirm: true })) {
        toast(`"${column.name}" is now a Deadline column: it shows when it's due, and when it was done.`, { duration: 8000 })
      }
    } else {
      await updateColumn(column.id, { config: newConfig })
    }
    setShowRuleDialog(false)
    setShowMenu(false)
  }

  // "Show only the date" off: the words ("due Oct 25 · in 11 days") need room, so the
  // column is fitted to them once they're saved; otherwise they'd be cut off (B-05)
  async function handleToggleDateOnly() {
    const showWords = dateOnlyOn(colConfig)
    const saved = await updateColumn(column.id, { config: JSON.stringify({ ...colConfig, date_only: showWords ? false : undefined }) })
    if (saved && showWords) pulseEvents.emit('column:resize', { columnId: column.id, change: 'fit' })
  }

  async function handleSetDoneChecklist(templateId: number | null) {
    await updateColumn(column.id, { config: JSON.stringify({ ...colConfig, done_checklist_id: templateId ?? undefined }) })
  }

  const currentSort = sortConfig.find(s => s.columnId === column.id)
  const sortPriority = sortConfig.length > 1 ? sortConfig.findIndex(s => s.columnId === column.id) + 1 : null

  function handleSortClick(e: React.MouseEvent) {
    if (isRenaming) return
    const isMulti = e.shiftKey

    if (isMulti) {
      const existing = sortConfig.find(s => s.columnId === column.id)
      let newConfig = [...sortConfig]
      if (!existing) {
        newConfig.push({ columnId: column.id, direction: 'asc', priority: newConfig.length + 1 })
      } else if (existing.direction === 'asc') {
        newConfig = newConfig.map(s => s.columnId === column.id ? { ...s, direction: 'desc' } : s)
      } else {
        newConfig = newConfig.filter(s => s.columnId !== column.id)
      }
      setSortConfig(newConfig)
    } else {
      if (!currentSort) {
        setSortConfig([{ columnId: column.id, direction: 'asc', priority: 1 }])
      } else if (currentSort.direction === 'asc') {
        setSortConfig([{ columnId: column.id, direction: 'desc', priority: 1 }])
      } else {
        setSortConfig([])
      }
    }
  }

  // Saving can be asked for twice (Enter, then the box's blur as it goes): only once counts
  const renamingRef = useRef(false)

  /** The name and the column's menu under the header, together (UX pass Q3) */
  function startRename() {
    renamingRef.current = true
    setRenameName(column.name)
    setIsRenaming(true)
    const rect = rootRef.current?.getBoundingClientRect()
    if (rect) setMenuPos({ x: rect.left, y: rect.bottom })
    setShowMenu(true)
  }

  /** Save the typed name. False when it can't be saved yet (another column has it): the box stays open */
  async function commitRename(): Promise<boolean> {
    if (!renamingRef.current) return true
    const name = renameName.trim()
    if (name && name !== column.name) {
      // Another column already called this (hidden ones too): keep editing (B-14)
      const taken = [...allColumns, ...hiddenColumns].find(c => c.id !== column.id && c.name.trim().toLowerCase() === name.toLowerCase())
      if (taken) {
        toast.error(`There's already a column called "${taken.name}". Give this one a different name.`)
        renameRef.current?.focus()
        return false
      }
      renamingRef.current = false
      setIsRenaming(false)
      await updateColumn(column.id, { name })
      return true
    }
    renamingRef.current = false
    setIsRenaming(false)
    return true
  }

  function cancelRename() {
    renamingRef.current = false
    setRenameName(column.name)
    setIsRenaming(false)
    setShowMenu(false)
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (await commitRename()) setShowMenu(false)
  }

  async function handleDelete() {
    setShowMenu(false)
    const key = `col_${column.id}` as const
    const withValues = useGridStore.getState().rows.filter(r => String(r[key] ?? '').trim() !== '').length
    const res = await safeInvoke(IPC.COLUMN_DEPENDENTS, column.id)
    // Empty and nothing else uses it: straight to the Trash, with the Undo toast (Q4). When it holds
    // values (one arrow press too many lost 50 dates, persona study R3), or rules, forms or views use
    // it, the dialog says what's at stake (or asks anyway when that can't be told)
    if (res.ok && res.data.length === 0 && withValues === 0) { await deleteColumn(column.id); return }
    setValueCount(withValues)
    setDependents(res.ok ? res.data : [])
    setShowDeleteColConfirm(true)
  }

  async function handleHide() {
    await toggleColumnVisibility(column.id, false)
    setShowMenu(false)
  }

  function handleOpenEditOptions() {
    setShowMenu(false)
    setShowEditOptions(true)
  }

  // A "Choose a deadline rule" cell opens this column's rule dialog (G-20)
  const rootRef = useRef<HTMLDivElement>(null)
  // On the layer stack while open (backdrop and menu both take its z-index); the name's box keeps its own Escape
  const { z: menuZ } = useLayer(menuRef, showMenu, () => setShowMenu(false), rootRef)
  // From a cell or its menu: the same setup the header's menu hides in Everyday mode
  useEffect(() => pulseEvents.on('column:choose-rule', ({ columnId }) => {
    if (columnId === column.id && !refuseInEverydayMode()) setShowRuleDialog(true)
  }), [column.id])
  useEffect(() => pulseEvents.on('column:worked-out', ({ columnId }) => {
    if (columnId === column.id && !refuseInEverydayMode()) setShowWorkedOut(true)
  }), [column.id])

  // The menu is taller than the room below a header near the bottom of the window, so the
  // last items ("Delete column") ended up behind a scrollbar. Move it up until it all fits.
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!showMenu || !el) return
    // While renaming, the menu stays under the name's box (never over it) and scrolls instead
    if (isRenaming) return
    const room = window.innerHeight - 16
    const height = el.scrollHeight + 2
    const top = el.getBoundingClientRect().top
    if (top + height <= window.innerHeight - 8 && top >= 8) return
    el.style.bottom = 'auto'
    el.style.top = `${Math.max(8, window.innerHeight - 8 - height)}px`
    el.style.maxHeight = `${room}px`
  })

  // A click outside the name and the menu while renaming: the box's blur saves, this closes the menu
  useEffect(() => {
    if (!isRenaming || !showMenu) return
    function onDown(e: MouseEvent) {
      const target = e.target as Node | null
      if (!target || menuRef.current?.contains(target) || rootRef.current?.contains(target)) return
      setShowMenu(false)
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [isRenaming, showMenu])

  function handleContextMenu(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    setMenuPos({ x: e.clientX, y: e.clientY })
    setShowMenu(true)
  }

  // The header row is one Tab stop; this name button is the column's (persona study, Mark)
  const stop = useHeaderStop(`col-${column.id}`)
  const hasClock = takesDeadlineRule(column.column_type) && !!currentAlertRule
  const hintId = `col-keys-${column.id}`

  /** The column's menu under the header, with focus in it: ↓, Alt+↓, Shift+F10 or the Menu key */
  function openMenuFromKeys() {
    const rect = rootRef.current?.getBoundingClientRect()
    if (rect) setMenuPos({ x: rect.left, y: rect.bottom })
    setShowMenu(true)
  }

  function handleNameKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      openMenuFromKeys()
    } else if (e.key === ' ' && hasClock) {
      // Space on a deadline column: the colour key, the clock's job (Enter still sorts)
      e.preventDefault()
      rootRef.current?.querySelector<HTMLButtonElement>('[data-header-clock] button')?.click()
    }
  }

  return (
    <div ref={rootRef} data-column-id={column.id} data-column-type={column.column_type} className="flex items-center h-full px-1 gap-0.5 relative group" onContextMenu={handleContextMenu}>
      {/* Drag handle: drawn on hover only, but its room is always kept, so nothing moves under
          the pointer when it appears (persona study, Bobby opened ⋯ instead of the clock) */}
      {dragHandleProps && !everydayMode && (
        <button
          {...dragHandleProps}
          className="hit-44 invisible group-hover:visible inline-flex flex-shrink-0 p-0.5 rounded-sm text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-300
                     cursor-grab active:cursor-grabbing touch-none"
          tabIndex={-1}
          aria-label="Drag to reorder column"
          data-testid="drag-handle"
          onPointerDown={e => { dragHandleProps.onPointerDown?.(e); e.stopPropagation() }}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>
      )}

      {isRenaming ? (
        <form onSubmit={handleRenameSubmit} className="flex-1">
          <input
            ref={renameRef}
            autoFocus
            type="text"
            aria-label="Column name"
            className="w-full bg-transparent border-b border-blue-500 text-base font-semibold"
            value={renameName}
            onChange={e => setRenameName(e.target.value)}
            onFocus={e => e.currentTarget.select()}
            onBlur={e => {
              if (e.relatedTarget === null && !document.hasFocus()) return
              void commitRename()
            }}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelRename(); return }
              // Tab and the Down arrow save the name and move into the menu below it
              if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'ArrowDown') { e.preventDefault(); void commitRename() }
            }}
          />
        </form>
      ) : (
        <Tooltip content={everydayMode ? (column.description?.trim() ? `${column.description.trim()} · Click to sort` : 'Click to sort') : (column.description?.trim() ? `${column.description.trim()} · Click to sort · Double-click to rename` : 'Click to sort · Double-click to rename')} placement="bottom" delay={600}>
          <button
            className="hit-44 flex-1 text-left text-base font-semibold text-slate-700 dark:text-slate-200 truncate min-w-0 px-1"
            tabIndex={stop.tabIndex}
            data-header-stop={stop['data-header-stop']}
            onFocus={stop.onFocus}
            aria-describedby={hintId}
            onKeyDown={handleNameKeyDown}
            onClick={e => {
              // Wait a moment, so a double-click renames instead of sorting twice
              const shift = e.shiftKey
              if (sortClickTimer.current) clearTimeout(sortClickTimer.current)
              sortClickTimer.current = setTimeout(() => { sortClickTimer.current = null; handleSortClick({ shiftKey: shift } as React.MouseEvent) }, SORT_CLICK_DELAY)
            }}
            onDoubleClick={() => {
              if (everydayMode) return
              if (sortClickTimer.current) { clearTimeout(sortClickTimer.current); sortClickTimer.current = null }
              startRename()
            }}
          >
            {column.name}
          </button>
        </Tooltip>
      )}
      <span id={hintId} className="sr-only">
        {column.description?.trim() ? `${column.description.trim()}${/[.!?]$/.test(column.description.trim()) ? '' : '.'} ` : ''}
        {hasClock
          ? 'Enter sorts. Down arrow opens the column menu. Space shows what the colors mean.'
          : 'Enter sorts. Down arrow opens the column menu.'}
      </span>

      {/* A summary or calculation that can't be worked out: say why (its cells show nothing) */}
      {workedOut && workedOutInfo?.problem && (
        <Tooltip content={workedOutInfo.problem} placement="bottom">
          <span className="inline-flex flex-shrink-0" data-testid="worked-out-problem">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span className="sr-only">{workedOutInfo.problem}</span>
          </span>
        </Tooltip>
      )}

      {/* "Keep a history of changes" is on */}
      {colConfig.log_changes && (
        <span title="Keeps a history of changes"><Activity className="w-3 h-3 text-green-500 dark:text-green-400 flex-shrink-0 opacity-70" /></span>
      )}

      {/* Deadline rule badge: a clock that opens the rule's color key, with what the rule does in the tooltip (D-15, B-04).
          A 32 px box (it was 17 × 13), out of the Tab order: Space on the name opens it */}
      {hasClock && currentAlertRule && (
        <span data-header-clock="" className="contents">
          <ColorKeyPopover
            rules={[currentAlertRule]}
            label={`Deadline rule: ${currentAlertRule.name} · ${ruleSummary(currentAlertRule, id => allColumns.find(c => c.id === id)?.name)}. What do the colors mean?`}
            buttonClassName="hit-44 flex-shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-sm bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-800"
            tabIndex={-1}
          >
            <Clock className="w-4 h-4" />
          </ColorKeyPopover>
        </span>
      )}

      {/* Sort indicator */}
      {currentSort ? (
        <div className="flex items-center flex-shrink-0">
          {currentSort.direction === 'asc'
            ? <ChevronUp className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            : <ChevronDown className="w-4 h-4 text-blue-600 dark:text-blue-400" />}
          {sortPriority && sortPriority > 0 && (
            <span className="text-sm text-blue-600 dark:text-blue-400 font-bold">{sortPriority}</span>
          )}
        </div>
      ) : (
        // Unsorted: the hint is drawn on hover only, in room that's always kept
        <span className="invisible group-hover:visible inline-flex flex-shrink-0" data-testid="sort-hint">
          <ChevronsUpDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
        </span>
      )}

      {/* Column menu: out of the Tab order (↓ or Shift+F10 on the name opens it) */}
      <div className="relative flex-shrink-0">
        <button
          tabIndex={-1}
          aria-haspopup="menu"
          className="hit-44 p-1 rounded-sm text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 opacity-60 group-hover:opacity-100 focus:opacity-100 transition-opacity"
          onClick={e => {
            e.stopPropagation()
            const rect = e.currentTarget.getBoundingClientRect()
            setMenuPos({ x: rect.left, y: rect.bottom })
            setShowMenu(v => !v)
          }}
          title="Column options"
          aria-label="Column options"
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>

        {showMenu && createPortal(
            <>
              {/* Click-away backdrop; not while renaming, so the name's box can still be clicked into */}
              {!isRenaming && <div className="fixed inset-0 z-[9998]" style={{ zIndex: menuZ }} data-dialog-backdrop="" onClick={() => setShowMenu(false)} />}
              <div
                ref={menuRef}
                data-guide-layer="menu"
                aria-label="Column options"
                onKeyDown={onMenuKeyDown}
                className="fixed w-64 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg py-1 z-[9999] overflow-y-auto"
                style={{
                  zIndex: menuZ !== undefined ? menuZ + 1 : undefined,
                  ...((() => {
                    const rawY = menuPos?.y ?? 0
                    const rawX = menuPos?.x ?? 0
                    const menuW = 270 // w-64 ≈ 256px + border/shadow
                    const menuH = 400 // estimated max height
                    const clampedX = Math.min(rawX, window.innerWidth - menuW)
                    if (!isRenaming && rawY + menuH > window.innerHeight - 8) {
                      // Flip upward: anchor bottom to click point
                      return { bottom: Math.max(8, window.innerHeight - rawY), left: Math.max(8, clampedX), maxHeight: rawY - 8 }
                    }
                    return { top: rawY, left: Math.max(8, clampedX), maxHeight: window.innerHeight - rawY - 8 }
                  })()),
                }}
              >
              {/* Sort ascending/descending buttons */}
              <button
                className={`hit-44 flex items-center gap-2 w-full px-3 py-2 text-base hover:bg-slate-100 dark:hover:bg-slate-700 ${
                  currentSort?.direction === 'asc' ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-slate-700 dark:text-slate-300'
                }`}
                onClick={() => { setSortConfig([{ columnId: column.id, direction: 'asc', priority: 1 }]); setShowMenu(false) }}
              >
                <ArrowUp className="w-4 h-4" />
                Sort ascending
              </button>
              <button
                className={`hit-44 flex items-center gap-2 w-full px-3 py-2 text-base hover:bg-slate-100 dark:hover:bg-slate-700 ${
                  currentSort?.direction === 'desc' ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-slate-700 dark:text-slate-300'
                }`}
                onClick={() => { setSortConfig([{ columnId: column.id, direction: 'desc', priority: 1 }]); setShowMenu(false) }}
              >
                <ArrowDown className="w-4 h-4" />
                Sort descending
              </button>
              <hr className="my-1 border-slate-200 dark:border-slate-700" />
              {!everydayMode && (
                <>
                  <button
                    className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                    onClick={startRename}
                  >
                    <Edit2 className="w-4 h-4" />
                    Rename
                  </button>
                  {CHANGEABLE_TYPES.has(column.column_type) && (
                    <button
                      className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                      onClick={() => { setShowMenu(false); setShowChangeType(true) }}
                    >
                      <Shapes className="w-4 h-4" />
                      Change what it holds (Text, Date…)
                    </button>
                  )}
                  <button
                    className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                    onClick={handleHide}
                  >
                    <EyeOff className="w-4 h-4" />
                    Hide column
                  </button>
                  {shownIndex > 0 && (
                    <button className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700" onClick={() => moveColumn(-1)}>
                      <ArrowLeft className="w-4 h-4" />
                      Move left
                    </button>
                  )}
                  {shownIndex >= 0 && shownIndex < shownColumns.length - 1 && (
                    <button className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700" onClick={() => moveColumn(1)}>
                      <ArrowRight className="w-4 h-4" />
                      Move right
                    </button>
                  )}
                </>
              )}
              {/* Width without dragging (AUDIT-150): the menu stays open, so it can be pressed again. Worded, not −/+ (B-28) */}
              <div className="px-3 py-1 text-base text-slate-700 dark:text-slate-300" role="group" aria-label="Column width" data-allow-repeat="">
                <span className="block text-sm text-slate-600 dark:text-slate-300" aria-hidden="true">Column width</span>
                <div className="flex items-center gap-1">
                  <button type="button" className="hit-44 min-h-11 px-2 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-700"
                    aria-label="Narrower" title="Make the column narrower"
                    onClick={() => pulseEvents.emit('column:resize', { columnId: column.id, change: 'narrower' })}>Narrower</button>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <button type="button" className="hit-44 min-h-11 px-2 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-700"
                    aria-label="Fit to content" title="Fit the column to what it holds"
                    onClick={() => pulseEvents.emit('column:resize', { columnId: column.id, change: 'fit' })}>Fit</button>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <button type="button" className="hit-44 min-h-11 px-2 rounded-sm hover:bg-slate-100 dark:hover:bg-slate-700"
                    aria-label="Wider" title="Make the column wider"
                    onClick={() => pulseEvents.emit('column:resize', { columnId: column.id, change: 'wider' })}>Wider</button>
                </div>
              </div>
              <button
                className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 text-left"
                title={isColumnFrozen ? 'Let these columns scroll with the rest again' : 'Keep this column and the ones before it in view while the rest scroll sideways'}
                onClick={() => {
                  if (isColumnFrozen) {
                    // Unpin: set frozen count to this column's index (exclude it)
                    setFrozenColumnCount(colIndex)
                  } else {
                    // Pin: set frozen count to include this column
                    setFrozenColumnCount(colIndex + 1)
                  }
                  setShowMenu(false)
                }}
              >
                {isColumnFrozen ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                {isColumnFrozen ? 'Unfreeze these columns' : 'Freeze columns up to here'}
              </button>
              {!everydayMode && (
                <>
                  {column.is_name_column !== 1 && canNameRecords(column.column_type) && (
                    <button
                      className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 text-left"
                      onClick={() => { setShowMenu(false); void setNameColumn(column.id) }}
                      title={`Show this column as each ${t('record')}'s name everywhere`}
                    >
                      <IdCard className="w-4 h-4" />
                      Use this as each {t('record')}'s name
                    </button>
                  )}
                  {(column.column_type === 'dropdown' || column.column_type === 'status') && (
                    <button
                      className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 text-left"
                      onClick={() => { setShowMenu(false); setShowEditOptions(true) }}
                    >
                      <List className="w-4 h-4" />
                      Edit the choices…
                    </button>
                  )}
                  {stagesOn && (column.column_type === 'dropdown' || column.column_type === 'status') && (
                    <button
                      className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 text-left"
                      onClick={() => { setShowMenu(false); setShowStageSettings(true) }}
                    >
                      <Kanban className="w-4 h-4 text-blue-500" />
                      Set up board lanes…
                    </button>
                  )}
                  {column.column_type === 'link' && linkType && (
                    <button
                      className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 text-left"
                      onClick={() => { setShowMenu(false); setShowLinkSettings(true) }}
                    >
                      <Link2 className="w-4 h-4 text-blue-500" />
                      Link settings…
                    </button>
                  )}
                  {/* Deadline rule — only for date columns; opens its own dialog (B-12). Above Column
                      settings, so one arrow press too many from it lands on a dialog, not the Trash (R3) */}
                  {workedOut && (
                    <button
                      className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                      onClick={() => { setShowMenu(false); setShowWorkedOut(true) }}
                    >
                      <Calculator className="w-4 h-4" />
                      How it's worked out…
                    </button>
                  )}
                  {ruleFits && (
                    <>
                      <hr className="my-1 border-slate-200 dark:border-slate-700" />
                      <button
                        className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                        onClick={() => { setShowMenu(false); setShowRuleDialog(true) }}
                      >
                        <Bell className="w-4 h-4 text-blue-500" />
                        <span className="flex-1 text-left whitespace-nowrap">Deadline rule…</span>
                        {currentAlertRule && (
                          <span className="text-sm text-blue-600 dark:text-blue-400 truncate max-w-28" title={currentAlertRule.name}>{currentAlertRule.name}</span>
                        )}
                      </button>
                    </>
                  )}

                  {/* Everything else lives in one dialog, so the menu stays short (G-21) */}
                  <button
                    className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                    onClick={() => { setShowMenu(false); setShowColumnSettings(true) }}
                  >
                    <Settings2 className="w-4 h-4" />
                    Column settings…
                  </button>

                  <hr className="my-1 border-slate-200 dark:border-slate-700" />
                  <button
                    className="hit-44 flex items-center gap-2 w-full px-3 py-2 text-base text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30"
                    onClick={handleDelete}
                  >
                    <Trash2 className="w-4 h-4" />
                    Move column to the Trash
                  </button>
                </>
              )}
            </div>
          </>, document.body
        )}


        {/* Column settings (G-21): required, choices, colors, changes in notes, stage, links, deadline extras */}
        {showColumnSettings && createPortal(
          <ColumnSettingsDialog
            column={column}
            colConfig={colConfig}
            hasLinkType={!!linkType}
            currentAlertRule={currentAlertRule}
            onClose={() => setShowColumnSettings(false)}
            onToggleLogChanges={() => void handleToggleLogChanges()}
            onToggleRequired={() => { void updateColumn(column.id, { config: JSON.stringify({ ...colConfig, required: colConfig.required ? undefined : true }) }); setShowMenu(false) }}
            onToggleDateOnly={() => void handleToggleDateOnly()}
            onOpenColorRules={() => { setShowColFormat(true); setShowMenu(false) }}
            onOpenEditOptions={handleOpenEditOptions}
            onOpenStageSettings={() => { setShowMenu(false); setShowStageSettings(true) }}
            onOpenLinkSettings={() => { setShowMenu(false); setShowLinkSettings(true) }}
            onNoteUpdatesChange={types => void updateColumn(column.id, { config: JSON.stringify({ ...colConfig, note_updates: types.length ? types : undefined }) })}
            onDoneChecklistChange={id => void handleSetDoneChecklist(id)}
            onSaveColumn={updates => updateColumn(column.id, updates)}
          />, document.body
        )}

        {showChangeType && <ChangeTypeDialog column={column} onClose={() => setShowChangeType(false)} />}

        {showWorkedOut && createPortal(
          <WorkedOutDialog column={column} allColumns={[...allColumns, ...hiddenColumns]} onClose={() => setShowWorkedOut(false)} />, document.body
        )}

        {/* Deadline rule dialog (B-12): the current rule with its colors, the others, new, or none */}
        {showRuleDialog && createPortal(
          <ColumnRuleDialog
            column={column}
            allColumns={[...allColumns, ...hiddenColumns]}
            currentAlertRule={currentAlertRule}
            fittingRules={fittingRules}
            otherListRules={otherListRules}
            onSetRule={ruleId => void handleSetAlertRule(ruleId)}
            onNewRule={() => { setShowRuleDialog(false); setAlertEditorState({ open: true, rule: undefined }) }}
            onEditRule={rule => { setShowRuleDialog(false); setAlertEditorState({ open: true, rule }) }}
            onClose={() => setShowRuleDialog(false)}
          />, document.body
        )}

        {/* Alert rule editor modal: new or edit right from this column */}
        {alertEditorState.open && (
          <AlertRuleEditor
            rule={alertEditorState.rule}
            columnId={column.id}
            onClose={async (createdRuleId?: number) => {
              setAlertEditorState({ open: false })
              // A new rule made from this column, or a copy of a shared one just for it: this column uses it
              if (createdRuleId) {
                await handleSetAlertRule(createdRuleId)
              }
            }}
          />
        )}

        {/* Edit options for dropdown/status columns: a real dialog, so nothing clips it (G-36) */}
        {showEditOptions && (
          <EditOptionsDialog
            column={column}
            onClose={() => setShowEditOptions(false)}
            onSaved={async updated => {
              const gridId = useGridStore.getState().activeGridId
              if (gridId) await useGridStore.getState().loadGrid(gridId)
              if (updated > 0) toast.success(`Changed ${updated} ${t('record', { count: updated })}`)
            }}
          />
        )}

        {showLinkSettings && linkType && <LinkSetupDialog mode="edit" type={linkType} onClose={() => setShowLinkSettings(false)} />}
        {showStageSettings && <StageSettingsDialog column={column} onClose={() => setShowStageSettings(false)} />}

        {/* Move-to-Trash confirmation */}
        <ConfirmDialog
          open={showDeleteColConfirm}
          title={`Move the column "${column.name}" to the Trash?`}
          message={`The column and its values go to the Trash. You can undo this, or restore it from the Trash page for 30 days.`}
          confirmLabel="Move to the Trash"
          onConfirm={async () => {
            setShowDeleteColConfirm(false)
            await deleteColumn(column.id)
          }}
          onCancel={() => setShowDeleteColConfirm(false)}
        >
          {valueCount > 0 && (
            <p className="mb-3 text-base text-slate-700 dark:text-slate-200" data-testid="column-value-count">
              {valueCount} {t('record', { count: valueCount })} {valueCount === 1 ? 'has' : 'have'} a value in this column. They come back if you restore it from the Trash within 30 days.
            </p>
          )}
          {dependents.length > 0 && (
            <div className="mb-3 rounded-lg border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3" data-testid="column-dependents">
              <p className="text-base font-medium text-amber-900 dark:text-amber-200">These use this column and will stop working as they do now:</p>
              <ul className="mt-1 list-disc pl-5 text-base text-amber-900 dark:text-amber-200">
                {dependents.slice(0, 8).map(d => <li key={d}>{d}</li>)}
                {dependents.length > 8 && <li>and {dependents.length - 8} more</li>}
              </ul>
            </div>
          )}
        </ConfirmDialog>

        {/* Column-level conditional format panel */}
        {showColFormat && (
          <CellConditionalFormatPanel
            columnId={column.id}
            mode="column"
            onClose={() => setShowColFormat(false)}
          />
        )}
      </div>
    </div>
  )
}
