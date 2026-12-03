/**
 * Safe optional "Do this step for me" executor for Help topics, Guide steps,
 * prerequisites, and the Build it yourself launchpad. Every action mutates
 * only standard workspace structures via existing stores/IPC and refreshes
 * helpStore.loadRuntime() so checklists and prerequisites update immediately.
 */
import { FEATURES, isOn, type FeatureKey } from '../../../shared/features'
import { IPC } from '../../../shared/ipc-channels'
import { stageColumnOf } from '../../../shared/stages'
import { takesDeadlineRule, type Column } from '../../../shared/types'
import { fillVocab } from '../../../shared/vocab'
import type { GuideNeed, GuideQuickAction, QuickActionKind } from '../../../shared/help/types'
import { pulseEvents, queueGridAction } from '../../events'
import { setupHidden } from '../../stores/everydayModeStore'
import { useGridStore } from '../../stores/gridStore'
import { useHelpStore } from '../../stores/helpStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { safeInvoke } from '../../utils/safeInvoke'
import { vocabNow, wordNow } from '../../utils/vocab'
import { EVERYDAY_MODE_HELP_TEXT } from './everydayModeHelp'

export interface QuickActionResult {
  ok: boolean
  message: string
}

/**
 * Quick actions that open a modal dialog (z-[200]) or full-screen builder/editor.
 * When run while HelpWindow (z-[1000]) is open, HelpWindow auto-minimizes so the
 * newly opened builder is completely unobstructed.
 */
export const OPENS_BUILDER_ACTIONS: ReadonlySet<QuickActionKind> = new Set<QuickActionKind>([
  'open-link-setup',
  'open-deadline-rule',
  'open-new-form',
  'open-new-checklist',
  'open-new-letter',
  'open-new-report',
])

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

const EVERYDAY_REFUSAL: QuickActionResult = { ok: false, message: EVERYDAY_MODE_HELP_TEXT }

const STARTER_STAGE_OPTIONS = [
  { value: 'New', color: '#3b82f6' },
  { value: 'Waiting', color: '#eab308' },
  { value: 'Done', color: '#22c55e', done: true },
]

const STARTER_DROPDOWN_OPTIONS = ['Option 1', 'Option 2', 'Option 3']

function pickFreeListName(preferred?: string): string {
  const existing = new Set(useGridStore.getState().grids.map(g => g.name.trim().toLowerCase()))
  const custom = preferred?.trim()
  if (custom) {
    if (!existing.has(custom.toLowerCase())) return custom
    for (let n = 2; n < 100; n++) {
      const candidate = `${custom} ${n}`
      if (!existing.has(candidate.toLowerCase())) return candidate
    }
  }
  // The workspace's own word ("My caseload"), never another trade's ("Customers")
  const base = `My ${wordNow('list')}`
  if (!existing.has(base.toLowerCase())) return base
  for (let n = 2; n < 100; n++) {
    const candidate = `${base} ${n}`
    if (!existing.has(candidate.toLowerCase())) return candidate
  }
  return `${base} ${Date.now()}`
}

function noListMessage(): string {
  return `Could not open or make ${wordNow('list', { article: true })} first.`
}

function pickFreeColumnName(bases: readonly string[]): string {
  const gs = useGridStore.getState()
  const existing = new Set(
    gs.columns.concat(gs.hiddenColumns).map(c => c.name.trim().toLowerCase()),
  )
  for (const base of bases) {
    if (!existing.has(base.toLowerCase())) return base
  }
  const root = bases[0] ?? 'Column'
  for (let n = 2; n < 100; n++) {
    const candidate = `${root} ${n}`
    if (!existing.has(candidate.toLowerCase())) return candidate
  }
  return `${root} ${Date.now()}`
}

function hasRule(col: Column): boolean {
  try { return typeof (JSON.parse(col.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id === 'number' } catch { return false }
}

async function ensureFeature(key: FeatureKey): Promise<void> {
  const ws = useWorkspaceStore.getState()
  if (isOn(ws.features, key)) return
  await ws.update({ features: { [key]: true } })
}

async function ensureActiveGrid(): Promise<number | null> {
  const gs = useGridStore.getState()
  if (gs.activeGridId != null) {
    if (gs.loadedGridId !== gs.activeGridId) {
      await gs.loadGrid(gs.activeGridId)
    }
    return gs.activeGridId
  }
  if (gs.grids.length > 0) {
    const firstId = gs.grids[0]!.id
    await gs.loadGrid(firstId)
    return firstId
  }
  // Making a list is setup, which Everyday mode leaves alone
  if (setupHidden()) return null
  const name = pickFreeListName()
  const newId = await gs.createGrid(name)
  if (newId == null) return null
  await useGridStore.getState().loadGrid(newId)
  return newId
}

async function ensureStarterRecord(): Promise<{ ok: true; rowId: number } | { ok: false; message: string }> {
  const gridId = await ensureActiveGrid()
  if (gridId == null) {
    return { ok: false, message: noListMessage() }
  }
  const existing = useGridStore.getState().rows[0]
  if (existing) return { ok: true, rowId: existing.row_id }

  const gs = useGridStore.getState()
  if (typeof gs.addRow === 'function') {
    await gs.addRow()
  }
  let rowId = useGridStore.getState().lastAddedRowId ?? useGridStore.getState().rows[0]?.row_id ?? null
  if (rowId == null) {
    const created = await safeInvoke<number>(IPC.ROW_CREATE, gridId)
    if (!created.ok || typeof created.data !== 'number') {
      return { ok: false, message: `Could not add ${wordNow('record', { article: true })} right now.` }
    }
    rowId = created.data
    await useGridStore.getState().loadGrid(gridId)
  }
  // The name column, wherever it sits; a plain text column only when there is none
  const cols = useGridStore.getState().columns
  const nameCol = cols.find(c => c.is_name_column === 1 && c.column_type === 'text') ?? cols.find(c => c.column_type === 'text')
  if (nameCol) {
    const cur = useGridStore.getState().rows.find(r => r.row_id === rowId)?.[`col_${nameCol.id}`]
    if (cur == null || String(cur).trim() === '') {
      const updateCell = useGridStore.getState().updateCell
      if (typeof updateCell === 'function') {
        await updateCell(rowId, nameCol.id, 'Example')
      } else {
        await safeInvoke(IPC.CELL_UPDATE, rowId, nameCol.id, 'Example')
      }
    }
  }
  return { ok: true, rowId }
}

async function addStarterStageColumn(): Promise<QuickActionResult> {
  await ensureFeature('stages')
  const gridId = await ensureActiveGrid()
  if (gridId == null) return { ok: false, message: noListMessage() }

  const gs = useGridStore.getState()
  const existing = stageColumnOf(gs.columns.concat(gs.hiddenColumns))
  if (existing) {
    return { ok: true, message: `"${existing.name}" is already set up as your stage column.` }
  }

  const colName = pickFreeColumnName(['Status', 'Stage'])
  const config = JSON.stringify({
    options: STARTER_STAGE_OPTIONS.map(o => ({ label: o.value, color: o.color })),
  })
  const colId = await gs.addColumn(colName, 'status', config)
  if (colId == null) {
    return { ok: false, message: 'Could not add the Status column.' }
  }

  const saveRes = await safeInvoke(IPC.STAGE_CONFIG_SAVE, colId, { options: STARTER_STAGE_OPTIONS })
  if (!saveRes.ok) {
    return { ok: false, message: saveRes.error || 'Could not save the board stage settings.' }
  }

  await useGridStore.getState().loadGrid(gridId)
  return { ok: true, message: `Added the "${colName}" stage column (New, Waiting, Done).` }
}

/** Maps a missing guide prerequisite to a safe one-click quick action, when one makes sense. */
export function quickActionForNeed(need: GuideNeed): GuideQuickAction | null {
  switch (need) {
    case 'list':
      return { kind: 'create-starter-list', summary: 'Create a starter {list} for you right now.' }
    case 'secondList':
      return { kind: 'create-starter-list', summary: 'Create a second {list} so you have two {list:many} to link.' }
    case 'dateColumn':
      return { kind: 'add-date-column', summary: 'Add a "Due date" date column to your open {list}.' }
    case 'board':
      return { kind: 'add-stage-column', summary: 'Turn on Stages and board and add a starter Status column.' }
    case 'link':
      return { kind: 'open-link-setup', summary: 'Turn on Linked lists and open Link setup.' }
    case 'form':
      return { kind: 'open-new-form', summary: 'Turn on Forms and open the new form builder.' }
    case 'letter':
      return { kind: 'open-new-letter', summary: 'Turn on Letters and open the new letter editor.' }
    case 'rule':
      return { kind: 'open-deadline-rule', summary: 'Open the deadline rule editor for a date column.' }
    case 'record':
      return { kind: 'add-starter-record', summary: 'Add a starter entry to your open {list}.' }
    case 'recordPage':
      return { kind: 'open-first-record', summary: 'Add a starter entry if needed and open its page.' }
  }
}

/** Runs an optional quick action safely and refreshes help runtime state. */
export async function runQuickAction(
  action: GuideQuickAction,
  opts?: { listName?: string },
): Promise<QuickActionResult> {
  try {
    let result: QuickActionResult
    if (setupHidden() && changesSetup(action.kind)) return EVERYDAY_REFUSAL

    switch (action.kind) {
      case 'create-starter-list': {
        const name = pickFreeListName(opts?.listName)
        const id = await useGridStore.getState().createGrid(name)
        if (id == null) {
          result = { ok: false, message: `Could not make the ${wordNow('list')} right now.` }
          break
        }
        await useGridStore.getState().loadGrid(id)
        window.location.hash = '#/grid'
        result = { ok: true, message: `Created "${name}" and opened it.` }
        break
      }

      case 'add-dropdown-column': {
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        const name = pickFreeColumnName(['Category', 'Choice'])
        const config = JSON.stringify({ options: STARTER_DROPDOWN_OPTIONS })
        const colId = await useGridStore.getState().addColumn(name, 'dropdown', config)
        if (colId == null) {
          result = { ok: false, message: 'Could not add the dropdown column.' }
          break
        }
        window.location.hash = '#/grid'
        result = { ok: true, message: `Added the "${name}" dropdown column (Option 1, Option 2, Option 3).` }
        break
      }

      case 'add-stage-column': {
        const res = await addStarterStageColumn()
        if (res.ok) window.location.hash = '#/grid'
        result = res
        break
      }

      case 'switch-board-view': {
        // Only an existing board in Everyday mode: turning Stages on or adding a stage column is setup
        if (setupHidden()) {
          const gs = useGridStore.getState()
          if (!isOn(useWorkspaceStore.getState().features, 'stages') || gs.grids.length === 0) {
            result = EVERYDAY_REFUSAL
            break
          }
        }
        await ensureFeature('stages')
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        const gs = useGridStore.getState()
        if (!stageColumnOf(gs.columns.concat(gs.hiddenColumns))) {
          if (setupHidden()) {
            result = EVERYDAY_REFUSAL
            break
          }
          const added = await addStarterStageColumn()
          if (!added.ok) {
            result = added
            break
          }
        }
        useGridStore.getState().setViewMode('board')
        window.location.hash = '#/grid'
        result = { ok: true, message: 'Switched to Board view.' }
        break
      }

      case 'add-date-column': {
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        const name = pickFreeColumnName(['Due date'])
        const colId = await useGridStore.getState().addColumn(name, 'date')
        if (colId == null) {
          result = { ok: false, message: 'Could not add the date column.' }
          break
        }
        window.location.hash = '#/grid'
        result = { ok: true, message: `Added the "${name}" date column.` }
        break
      }

      case 'add-amount-column': {
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        const name = pickFreeColumnName(['Amount'])
        const colId = await useGridStore.getState().addColumn(name, 'currency')
        if (colId == null) {
          result = { ok: false, message: 'Could not add the money column.' }
          break
        }
        window.location.hash = '#/grid'
        result = { ok: true, message: `Added the "${name}" money column.` }
        break
      }

      case 'add-starter-record': {
        const ensured = await ensureStarterRecord()
        if (!ensured.ok) {
          result = ensured
          break
        }
        window.location.hash = '#/grid'
        result = { ok: true, message: `Added ${wordNow('record', { article: true })} to your ${wordNow('list')}.` }
        break
      }

      case 'open-first-record': {
        const ensured = await ensureStarterRecord()
        if (!ensured.ok) {
          result = ensured
          break
        }
        window.location.hash = `#/profile/${ensured.rowId}`
        result = { ok: true, message: `Opened the ${wordNow('record')}'s page.` }
        break
      }

      case 'open-link-setup': {
        await ensureFeature('links')
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        queueGridAction({ kind: 'link-setup' })
        window.location.hash = '#/grid'
        pulseEvents.emit('grid:open-link-setup')
        result = { ok: true, message: `Opened link setup for your open ${wordNow('list')}.` }
        break
      }

      case 'open-deadline-rule': {
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        const gs = useGridStore.getState()
        // A shown date column without a rule first; one that has a rule opens on that rule, never a blank one over it
        const dates = gs.columns.concat(gs.hiddenColumns).filter(c => takesDeadlineRule(c.column_type))
        const existingDate = dates.find(c => c.is_visible !== 0 && !hasRule(c))
          ?? dates.find(c => !hasRule(c))
          ?? dates.find(c => c.is_visible !== 0)
          ?? dates[0]
        let columnId = existingDate?.id ?? null
        if (columnId == null) {
          const name = pickFreeColumnName(['Due date'])
          columnId = await gs.addColumn(name, 'date')
        }
        if (columnId == null) {
          result = { ok: false, message: 'Could not create a date column for the rule.' }
          break
        }
        queueGridAction({ kind: 'rule-editor', columnId })
        window.location.hash = '#/grid'
        pulseEvents.emit('grid:open-rule-editor', { columnId })
        result = { ok: true, message: existingDate && hasRule(existingDate)
          ? `Opened the deadline rule "${existingDate.name}" already uses.`
          : 'Opened the deadline rule editor.' }
        break
      }

      case 'open-new-form': {
        await ensureFeature('forms')
        const gridId = await ensureActiveGrid()
        if (gridId == null) {
          result = { ok: false, message: noListMessage() }
          break
        }
        window.location.hash = '#/grid'
        pulseEvents.emit('grid:open-forms', { newForm: true })
        result = { ok: true, message: 'Opened the new form builder.' }
        break
      }

      case 'open-new-checklist': {
        await ensureFeature('checklists')
        window.location.hash = '#/templates?new=checklist'
        result = { ok: true, message: 'Opened the new checklist template editor.' }
        break
      }

      case 'open-new-letter': {
        await ensureFeature('letters')
        window.location.hash = '#/letter-templates?new=1'
        result = { ok: true, message: 'Opened the new letter template editor.' }
        break
      }

      case 'open-new-report': {
        window.location.hash = '#/reports?new=1'
        result = { ok: true, message: 'Opened the new report builder.' }
        break
      }

      case 'enable-feature': {
        const key = action.feature ?? action.featureKey
        if (!key) {
          result = { ok: false, message: 'No feature was specified.' }
          break
        }
        await ensureFeature(key)
        const def = FEATURES.find(x => x.key === key)
        const label = def ? fillVocab(def.label, vocabNow(null)) : null
        result = { ok: true, message: label ? `Turned on ${label}.` : 'Turned that feature on.' }
        break
      }
    }

    if (result.ok && OPENS_BUILDER_ACTIONS.has(action.kind) && useHelpStore.getState().open) {
      useHelpStore.getState().minimize()
    }

    await useHelpStore.getState().loadRuntime()
    return result
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error && err.message ? err.message : 'Something went wrong running that step.',
    }
  }
}
