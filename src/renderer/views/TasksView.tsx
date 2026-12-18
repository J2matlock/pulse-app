import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import toast from 'react-hot-toast'
import { ChevronDown, ChevronRight, ClipboardList, FolderPlus, RefreshCw } from 'lucide-react'
import { GroupPicker } from '../components/shared/GroupPicker'
import { useSearchParams, useNavigate } from 'react-router-dom'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { dndAccessibility } from '../utils/dndAnnouncements'
import { useShallow } from 'zustand/react/shallow'
import { EmptyState } from '../components/shared/EmptyState'
import { useTaskStore, type TaskSortMode } from '../stores/taskStore'
import { useGridStore } from '../stores/gridStore'
import { useUndoStore } from '../stores/undoStore'
import { TaskItem, CompletedTaskItem } from '../components/tasks/TaskItem'
import { TemplateManager } from '../components/profile/Checklist'
import { ChecklistGroupHeader } from '../components/shared/GroupHeader'
import { ScratchPad } from '../components/profile/ScratchPad'
import { IPC } from '../../shared/ipc-channels'
import type { CaseloadTask, TaskGroup as TaskGroupType, UrgentChecklistItem } from '../../shared/types'
import { safeInvoke, mustInvoke } from '../utils/safeInvoke'
import { rlog } from '../utils/rendererLogger'
import { friendlyError } from '../utils/friendlyError'
import { pulseEvents } from '../events'
import { tickChecklistItem } from '../utils/checklistTick'
import { resolveGroupDrop, groupAwareCollision } from './tasks/groupDrag'
import { LoadingOverlay } from '../components/shared/LoadingSpinner'

import { isOverdue, isSnoozed, PRIORITY_ORDER } from './tasks/taskHelpers'
import { TaskFormDialog, type NewTask } from './tasks/TaskFormDialog'
import { SnoozeDialog } from './tasks/SnoozeDialog'
import { TaskGroup } from './tasks/TaskGroup'
import { UrgentChecklistSection } from './tasks/UrgentChecklistSection'
import { isMod, keyOf, modHelp } from '../utils/keys'
import { useVocab } from '../hooks/useVocab'
import { PrimaryButton, SecondaryButton } from '../components/ui/Button'
import { PurposeLine } from '../components/shared/PurposeLine'
import { useFeature } from '../hooks/useFeature'
import { useToday } from '../hooks/useToday'

/** The progress bar waits for a list worth measuring (UX D-43) */
const PROGRESS_FROM = 5
/** Whether the notes pane is open; '0' when folded away (UX D-32) */
const NOTES_OPEN_KEY = 'tasks_notes_open'

export default function TasksView(): React.ReactElement {
  const checklistsOn = useFeature('checklists')
  const { t: w, f } = useVocab(null)
  const { tasks, loading, loadTasks, createTask, updateTask, deleteTask, deleteTasks, completeTask, snoozeTask, reorderTasks, sortMode, setSortMode } = useTaskStore(useShallow(s => ({
    tasks: s.tasks, loading: s.loading, loadTasks: s.loadTasks,
    createTask: s.createTask, updateTask: s.updateTask, deleteTask: s.deleteTask,
    completeTask: s.completeTask, snoozeTask: s.snoozeTask,
    reorderTasks: s.reorderTasks,
    deleteTasks: s.deleteTasks,
    sortMode: s.sortMode,
    setSortMode: s.setSortMode,
  })))
  const loadGrid = useGridStore(s => s.loadGrid)
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [showAddDialog, setShowAddDialog] = useState(false)
  const [editingTask, setEditingTask] = useState<CaseloadTask | null>(null)
  const [showCompleted, setShowCompleted] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [recentlyCheckedIds, setRecentlyCheckedIds] = useState<Set<number>>(new Set())
  const checkedTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  const [snoozeTaskId, setSnoozeTaskId] = useState<number | null>(null)
  const [urgentItems, setUrgentItems] = useState<UrgentChecklistItem[]>([])
  const [showTemplates, setShowTemplates] = useState(false)
  // The notes pane folds away and stays folded (UX D-32)
  const [notesOpen, setNotesOpenState] = useState(true)
  const addTaskRef = useRef<HTMLButtonElement>(null)
  const notesToggleRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    void safeInvoke(IPC.SETTINGS_GET, NOTES_OPEN_KEY).then(r => { if (r.ok && r.data === '0') setNotesOpenState(false) })
  }, [])
  const setNotesOpen = async (open: boolean) => {
    setNotesOpenState(open)
    await safeInvoke(IPC.SETTINGS_UPDATE, NOTES_OPEN_KEY, open ? '1' : '0')
  }
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showSpinner, setShowSpinner] = useState(false)
  const addInputRef = useRef<HTMLInputElement>(null)

  // Task groups
  const [taskGroups, setTaskGroups] = useState<TaskGroupType[]>([])
  /** The group just added here, whose name opens for typing once (bug sweep S2) */
  const [justAddedGroupId, setJustAddedGroupId] = useState<number | null>(null)
  // Its header has opened by now (child effects run first); a later remount shouldn't reopen it
  useEffect(() => { if (justAddedGroupId != null) setJustAddedGroupId(null) }, [justAddedGroupId])
  const [collapsedGroups, setCollapsedGroups] = useState<Set<number>>(new Set())
  const [groupAddTitles, setGroupAddTitles] = useState<Record<number, string>>({})
  const [pendingTemplateId, setPendingTemplateId] = useState<number | null>(null)

  // Debounce spinner to prevent flash on fast loads
  useEffect(() => {
    if (!loading) { setShowSpinner(false); return }
    const t = setTimeout(() => setShowSpinner(true), 200)
    return () => clearTimeout(t)
  }, [loading])

  // Tasks and groups move from the keyboard too: Space on a handle, arrows, Space (AUDIT-049)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const loadUrgentItems = useCallback(async () => {
    try {
      const res = await safeInvoke(IPC.CHECKLIST_GET_URGENT)
      if (res.ok) { setUrgentItems(res.data); return true }
      rlog.error('Tasks', 'CHECKLIST_GET_URGENT failed:', res.error)
    } catch (err) {
      rlog.error('Tasks', 'CHECKLIST_GET_URGENT exception:', err)
    }
    return false
  }, [])

  const loadTaskGroups = useCallback(async () => {
    const res = await safeInvoke(IPC.TASK_GROUP_GET_ALL)
    if (res.ok) {
      setTaskGroups(res.data)
      setCollapsedGroups(new Set(res.data.filter(g => g.is_collapsed === 1).map(g => g.id)))
    }
  }, [])

  const reloadAll = useCallback(async () => {
    setLoadError(null)
    // safeInvoke and the store don't throw: a failed load comes back as false,
    // and "no tasks" would be wrong then
    const failed = () => setLoadError("We couldn't load your tasks — try again")
    try {
      const [tasksOk, urgentOk] = await Promise.all([loadTasks(), loadUrgentItems(), loadTaskGroups()])
      if (tasksOk === false || (checklistsOn && !urgentOk)) failed()
    } catch {
      failed()
    }
  }, [loadTasks, loadUrgentItems, loadTaskGroups, checklistsOn])

  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  // Cleanup animation timers on unmount
  useEffect(() => {
    const timers = checkedTimersRef.current
    return () => { timers.forEach(t => clearTimeout(t)) }
  }, [])

  // Which checklist items are urgent depends on the day
  useEffect(() => pulseEvents.on('day:changed', () => { void loadUrgentItems() }), [loadUrgentItems])

  // Reload urgent items when undo/redo updates checklist state externally (cross-mount)
  useEffect(() => {
    const unsub = pulseEvents.on('urgentchecklist:changed', () => { void loadUrgentItems() })
    return unsub
  }, [loadUrgentItems])

  async function handleToggleUrgentItem(item: UrgentChecklistItem) {
    // Optimistically remove from list, then persist
    setUrgentItems(prev => prev.filter(i => i.id !== item.id))
    const done = await tickChecklistItem(item, {
      onUndo: () => setUrgentItems(prev => prev.some(i => i.id === item.id) ? prev : [...prev, item]),
      onRedo: () => setUrgentItems(prev => prev.filter(i => i.id !== item.id)),
    })
    if (!done) setUrgentItems(prev => prev.some(i => i.id === item.id) ? prev : [...prev, item])
    // A repeating one is still open and urgent at its next date: bring it back (bug sweep S2)
    else if (item.recurrence_rule) void loadUrgentItems()
  }

  // Open new task dialog when navigated here via ?action=new
  useEffect(() => {
    if (searchParams.get('action') === 'new') {
      setShowAddDialog(true)
      setSearchParams({}, { replace: true })
    }
  }, [searchParams, setSearchParams])

  // A task clicked on the calendar (?task=12) opens for editing (audit S-28)
  const taskParam = Number(searchParams.get('task'))
  useEffect(() => {
    if (!taskParam) return
    const task = tasks.find(t => t.id === taskParam)
    if (!task) return
    setEditingTask(task)
    setSearchParams({}, { replace: true })
  }, [taskParam, tasks, setSearchParams])

  // Ctrl+Shift+T — open add dialog locally when already on Tasks page
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isMod(e) && e.shiftKey && keyOf(e) === 't') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setShowAddDialog(true)
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [])

  // ── Handlers ──────────────────────────────────────────────────────────────

  async function handleSaveTask(taskData: NewTask | Partial<CaseloadTask>) {
    if (editingTask) {
      // Only what the form changed (audit S-05)
      return updateTask(editingTask.id, taskData)
    }
    return !!await createTask(taskData as NewTask)
  }

  const handleToggle = useCallback(async (id: number) => {
    const task = tasks.find(t => t.id === id)
    if (!task) return

    if (task.is_completed === 0) {
      setRecentlyCheckedIds(prev => new Set(prev).add(id))
      const timer = setTimeout(() => {
        checkedTimersRef.current.delete(timer)
        setRecentlyCheckedIds(prev => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }, 400)
      checkedTimersRef.current.add(timer)
      await completeTask(id)
    } else {
      await updateTask(id, { is_completed: 0, completed_at: null } as Partial<CaseloadTask>)
    }
  }, [tasks, completeTask, updateTask])

  const handleInlineAdd = useCallback(async (title: string) => {
    return createTask({
      grid_id: null,
      group_id: null,
      title,
      description: null,
      priority: 'normal',
      category: null,
      due_date: null,
      recurrence_rule: null,
      is_completed: 0,
      completed_at: null,
      snoozed_until: null,
      position: 0,
    })
  }, [createTask])

  // ── Task Group Handlers ─────────────────────────────────────────────────────

  const handleAddGroup = useCallback(async () => {
    // Groups only show in "My order"
    if (useTaskStore.getState().sortMode !== 'manual') setSortMode('manual')
    const res = await safeInvoke(IPC.TASK_GROUP_CREATE, 'New group')
    if (res.ok) {
      const created = res.data
      setTaskGroups(prev => [...prev, created])
      setJustAddedGroupId(created.id)
      // Redo makes the group again under a new id; undo must delete that one
      let groupId = created.id
      useUndoStore.getState().push({
        id: crypto.randomUUID(),
        description: 'Added task group',
        timestamp: Date.now(),
        category: 'structural',
        icon: 'folder-plus',
        undo: async () => {
          await mustInvoke(IPC.TASK_GROUP_DELETE, groupId)
          await loadTaskGroups()
        },
        redo: async () => {
          const again = await mustInvoke(IPC.TASK_GROUP_CREATE, created.name)
          groupId = again.data.id
          await loadTaskGroups()
        },
      })
    }
  }, [loadTaskGroups, setSortMode])

  const handleRenameGroup = useCallback(async (groupId: number, name: string) => {
    const prevGroup = taskGroups.find(g => g.id === groupId)
    const prevName = prevGroup?.name ?? ''
    const res = await safeInvoke(IPC.TASK_GROUP_UPDATE, groupId, { name })
    // A rename that didn't save leaves the name and the undo list alone (bug sweep S2)
    if (!res.ok) { toast.error("We couldn't rename the group — try again"); return }
    setTaskGroups(prev => prev.map(g => g.id === groupId ? { ...g, name } : g))
    useUndoStore.getState().push({
      id: crypto.randomUUID(),
      description: `Renamed group to "${name}"`,
      timestamp: Date.now(),
      category: 'logged',
      icon: 'edit',
      undo: async () => {
        await mustInvoke(IPC.TASK_GROUP_UPDATE, groupId, { name: prevName })
        await loadTaskGroups()
      },
      redo: async () => {
        await mustInvoke(IPC.TASK_GROUP_UPDATE, groupId, { name })
        await loadTaskGroups()
      },
    })
  }, [taskGroups, loadTaskGroups])

  const handleDeleteGroup = useCallback(async (groupId: number) => {
    const deletedGroup = taskGroups.find(g => g.id === groupId)
    const affectedTasks = tasks.filter(t => t.group_id === groupId)
    const res = await safeInvoke(IPC.TASK_GROUP_DELETE, groupId)
    if (!res.ok) { toast.error("We couldn't delete the group — try again"); return }
    setTaskGroups(prev => prev.filter(g => g.id !== groupId))
    void loadTasks() // Reload to reflect ungrouped tasks
    let currentId = groupId
    // Deleting a group (its tasks stay, ungrouped) and Clear completed don't ask first: one step with the Undo toast (Q4)
    if (deletedGroup) {
      useUndoStore.getState().pushWithToast({
        id: crypto.randomUUID(),
        description: `Deleted group "${deletedGroup.name}"`,
        timestamp: Date.now(),
        category: 'structural',
        icon: 'trash',
        undo: async () => {
          // The group comes back under a new id; redo must delete that one
          const res = await mustInvoke(IPC.TASK_GROUP_CREATE, deletedGroup.name)
          currentId = res.data.id
          for (const t of affectedTasks) {
            await mustInvoke(IPC.TASK_MOVE_TO_GROUP, t.id, currentId)
          }
          await loadTaskGroups()
          await loadTasks()
        },
        redo: async () => {
          await mustInvoke(IPC.TASK_GROUP_DELETE, currentId)
          await loadTaskGroups()
          await loadTasks()
        },
      })
    }
  }, [taskGroups, tasks, loadTasks, loadTaskGroups])

  const handleToggleGroupCollapse = useCallback(async (groupId: number) => {
    const newCollapsed = !collapsedGroups.has(groupId)
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (newCollapsed) next.add(groupId)
      else next.delete(groupId)
      return next
    })
    // Only the open/closed look; the screen keeps it for this visit either way
    const res = await safeInvoke(IPC.TASK_GROUP_UPDATE, groupId, { is_collapsed: newCollapsed ? 1 : 0 })
    if (!res.ok) rlog.warn('TasksView', 'Could not save group collapse state', res.error)
  }, [collapsedGroups])

  const hasTaskGroups = taskGroups.length > 0

  // ── Derived data ────────────────────────────────────────────────────────────

  const activeRaw = useMemo(() =>
    tasks.filter(t => t.is_completed === 0 || recentlyCheckedIds.has(t.id)),
    [tasks, recentlyCheckedIds]
  )

  // Moves on at midnight: overdue counts and snoozed tasks coming back
  const today = useToday()

  const activeManualItems = useMemo(() => {
    const nonSnoozed = activeRaw.filter(t => !isSnoozed(t, today))
    return [...nonSnoozed].sort((a, b) => a.position - b.position)
  }, [activeRaw, today])

  // Grouped items memo (only used in manual mode with groups)
  const groupedActiveTasks = useMemo(() => {
    const map = new Map<number | null, CaseloadTask[]>()
    // A task whose group is gone shows ungrouped instead of nowhere (bug sweep S2)
    const groupIds = new Set(taskGroups.map(g => g.id))
    for (const task of activeManualItems) {
      const key = task.group_id != null && groupIds.has(task.group_id) ? task.group_id : null
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(task)
    }
    return map
  }, [activeManualItems, taskGroups])

  // Sort: My order (with groups and dragging), Due date (overdue first, no date last), or Priority
  const sortedActiveItems = useMemo(() => {
    const byDue = (a: CaseloadTask, b: CaseloadTask) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999')
    const byPriority = (a: CaseloadTask, b: CaseloadTask) => (PRIORITY_ORDER[a.priority ?? 'normal'] ?? 2) - (PRIORITY_ORDER[b.priority ?? 'normal'] ?? 2)
    return [...activeManualItems].sort((a, b) => sortMode === 'priority'
      ? byPriority(a, b) || byDue(a, b) || a.position - b.position
      : byDue(a, b) || byPriority(a, b) || a.position - b.position)
  }, [activeManualItems, sortMode])

  const activeManualRef = useRef(activeManualItems)
  activeManualRef.current = activeManualItems

  const overdueTasks = useMemo(() => activeRaw.filter(t => !isSnoozed(t, today) && isOverdue(t, today)), [activeRaw, today])
  const snoozedTasks = useMemo(() => tasks.filter(t => t.is_completed !== 1 && isSnoozed(t, today)), [tasks, today])

  const completedTasks = useMemo(() =>
    tasks.filter(t => t.is_completed === 1 && !recentlyCheckedIds.has(t.id))
      .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? '')),
    [tasks, recentlyCheckedIds]
  )

  const totalActive = activeRaw.filter(t => !recentlyCheckedIds.has(t.id)).length
  // Urgent checklist items only count while the Checklists feature (and its section) is on
  const shownUrgentCount = checklistsOn ? urgentItems.length : 0
  // A group with nothing in it yet is still something to show (and add tasks to)
  const hasContent = tasks.length > 0 || shownUrgentCount > 0 || hasTaskGroups
  const totalAll = totalActive + completedTasks.length
  const progressPct = totalAll > 0 ? Math.round((completedTasks.length / totalAll) * 100) : 0
  const progressColor = progressPct === 100 ? '#22c55e' : progressPct >= 50 ? '#eab308' : '#94a3b8'

  // A screen reader hears the task's or group's name while it moves, not its id
  const dragA11y = useMemo(() => dndAccessibility(id => {
    const s = String(id)
    if (s.startsWith('group-')) {
      const g = taskGroups.find(x => `group-${x.id}` === s)
      return g ? `${g.name} group` : null
    }
    return tasks.find(t => t.id === id)?.title
  }), [tasks, taskGroups])

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    const { active, over } = event
    if (!over) return
    const currentItems = activeManualRef.current
    const drop = resolveGroupDrop(active.id, over.id, currentItems, taskGroups)
    if (!drop) return

    if (drop.kind === 'groups') {
      const byId = new Map(taskGroups.map(g => [g.id, g]))
      const before = taskGroups
      setTaskGroups(drop.order.map((id, i) => ({ ...byId.get(id)!, position: i })))
      const res = await safeInvoke(IPC.TASK_GROUP_REORDER, drop.order)
      if (!res.ok) {
        setTaskGroups(before)
        toast.error(friendlyError(res.error, "We couldn't move that group — try again"))
      }
      return
    }

    const moved = drop.moved
    if (!moved) { await reorderTasks(drop.order); return }

    // Dropped in another group: it moves there, as one undo step (bug sweep S2)
    const task = currentItems.find(t => t.id === moved.id)
    const fromGroup = task?.group_id ?? null
    const oldOrder = currentItems.map(t => t.id)
    const newOrder = drop.order
    useTaskStore.setState(state => ({ tasks: state.tasks.map(t => t.id === moved.id ? { ...t, group_id: moved.groupId } : t) }))
    const res = await safeInvoke(IPC.TASK_MOVE_TO_GROUP, moved.id, moved.groupId)
    if (!res.ok) {
      toast.error("We couldn't move that task — try again")
      await loadTasks()
      return
    }
    const reordered = await safeInvoke(IPC.TASK_REORDER, newOrder)
    await loadTasks()
    if (!reordered.ok) {
      // The move to the new group saved; only its place in the list didn't, so there's nothing to undo here
      toast.error(friendlyError(reordered.error, "We couldn't save the new order — try again"))
      return
    }
    useUndoStore.getState().push({
      id: crypto.randomUUID(),
      description: `Moved task "${task?.title ?? ''}" to another group`,
      timestamp: Date.now(),
      category: 'logged',
      icon: 'reorder',
      undo: async () => {
        await mustInvoke(IPC.TASK_MOVE_TO_GROUP, moved.id, fromGroup)
        await mustInvoke(IPC.TASK_REORDER, oldOrder)
        await loadTasks()
      },
      redo: async () => {
        await mustInvoke(IPC.TASK_MOVE_TO_GROUP, moved.id, moved.groupId)
        await mustInvoke(IPC.TASK_REORDER, newOrder)
        await loadTasks()
      },
    })
  }, [reorderTasks, taskGroups, loadTasks])

  /** createdGroupName: the template went into a group made just for it, which undo removes and redo makes again */
  const applyTaskTemplate = useCallback(async (templateId: number, groupId: number | null, createdGroupName?: string) => {
    const result = await safeInvoke(IPC.TASK_APPLY_TEMPLATE, templateId, groupId)
    if (result.ok) {
      // Redo creates new tasks (and a new group), so undo and redo track the current ids
      let createdIds = result.data.createdIds
      let targetGroupId = groupId
      await loadTasks()
      if (createdIds.length > 0) {
        useUndoStore.getState().push({
          id: crypto.randomUUID(),
          description: `Applied template (${createdIds.length} task${createdIds.length === 1 ? '' : 's'} added)`,
          timestamp: Date.now(),
          category: 'structural',
          icon: 'clipboard-list',
          undo: async () => {
            for (const id of createdIds) await mustInvoke(IPC.TASK_DELETE, id)
            if (createdGroupName !== undefined && targetGroupId != null) await mustInvoke(IPC.TASK_GROUP_DELETE, targetGroupId)
            await loadTasks()
            await loadTaskGroups()
          },
          redo: async () => {
            if (createdGroupName !== undefined) {
              const group = await mustInvoke(IPC.TASK_GROUP_CREATE, createdGroupName)
              targetGroupId = group.data.id
            }
            const again = await mustInvoke(IPC.TASK_APPLY_TEMPLATE, templateId, targetGroupId)
            createdIds = again.data.createdIds
            await loadTasks()
            await loadTaskGroups()
          },
        })
      }
    }
  }, [loadTasks, loadTaskGroups])

  const sharedHandlers = {
    onComplete: handleToggle,
    onDelete: deleteTask,
    onEdit: setEditingTask,
    onSnooze: (id: number) => setSnoozeTaskId(id),
    onUpdate: updateTask,
  }

  return (
    <div className="@container flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div data-tour="tasks-area" className="flex flex-col shrink-0 gap-1 px-3 @min-[500px]:px-6 py-3 border-b border-slate-200 dark:border-slate-700">
        <div className="flex items-center gap-3 flex-wrap">
        <ClipboardList className="w-5 h-5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
        <h1 className="text-2xl font-semibold text-slate-800 dark:text-slate-100 min-w-0">Tasks</h1>
        <span className="text-sm text-slate-500 dark:text-slate-400">
          {totalActive} active{shownUrgentCount > 0 && ` · ${shownUrgentCount} urgent`}{overdueTasks.length > 0 && ` · ${overdueTasks.length} overdue`}
        </span>

        <PrimaryButton ref={addTaskRef} size="compact" data-primary-action onClick={() => setShowAddDialog(true)} title={modHelp('Add a new task (Ctrl+Shift+T)')}>
          + Add task
        </PrimaryButton>

        {/* "Order", since "as I arranged" isn't a sort (UX D-43) */}
        <label className="flex items-center gap-1.5 text-base text-slate-600 dark:text-slate-300">
          Order:
          <select className="input" style={{ minHeight: 36 }} value={sortMode} onChange={e => setSortMode(e.target.value as TaskSortMode)}>
            <option value="manual">As I arranged</option>
            <option value="due_date">Due date</option>
            <option value="priority">Priority</option>
          </select>
        </label>

        <button
          onClick={handleAddGroup}
          title="Add a group to organize tasks"
          className="btn-compact-secondary"
        >
          <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
          Add a group
        </button>

        <SecondaryButton size="compact" onClick={() => setShowTemplates(true)} title="Add the tasks from a saved set">
          Add a set of tasks…
        </SecondaryButton>
        <SecondaryButton size="compact" className="@min-[960px]:hidden"
          onClick={() => {
            notesToggleRef.current?.focus({ preventScroll: true })
            notesToggleRef.current?.scrollIntoView({ block: 'start' })
          }}>
          Go to notes
        </SecondaryButton>
        </div>
        <PurposeLine>{f("Work that isn't about one {record}: reports, meetings, calls to make.")}</PurposeLine>
      </div>

      {/* Progress bar, once there's enough to measure (UX D-43) */}
      {!loading && totalAll >= PROGRESS_FROM && (
        <div className="shrink-0 px-6 py-2 bg-slate-50 dark:bg-slate-800/50">
          <div className="h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden max-w-3xl">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${progressPct}%`, backgroundColor: progressColor }}
            />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            {completedTasks.length} of {totalAll} completed{progressPct === 100 ? ' — all done!' : ''}
          </p>
        </div>
      )}

      {/* Content: tasks + scratch pad side by side */}
      {/* The 480px notes pane needs at least as much room left for the tasks.
          Stack both in the page scroll area when space is tight. */}
      <div className="flex flex-col flex-none @min-[960px]:flex-row @min-[960px]:flex-1 @min-[960px]:min-h-[180px] @min-[960px]:overflow-hidden">
        {/* Task list — left column */}
        <div className="min-w-0 px-3 @min-[500px]:px-6 py-4 space-y-2 @min-[960px]:flex-1 @min-[960px]:overflow-y-auto">
          {loadError && (
            <div className="flex items-center gap-3 p-4 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 mb-4" role="alert">
              <span className="text-base">{loadError}</span>
              <button onClick={() => void reloadAll()} className="hit-44 flex items-center gap-1.5 text-base underline hover:no-underline">
                <RefreshCw className="w-4 h-4" />
                Retry
              </button>
            </div>
          )}
          {loading && showSpinner && (
            <LoadingOverlay label="Loading tasks…" />
          )}

          {!loading && !loadError && !hasContent && (
            <div className="flex flex-col items-center">
              <EmptyState
                icon={<ClipboardList className="w-12 h-12" />}
                title="No tasks yet"
                description={`Tasks help you track to-dos and recurring work across your ${w('list', { many: true })}.`}
                action={{ label: 'Add your first task', onClick: () => setShowAddDialog(true) }}
              />
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-2">
                Tip: Press <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 text-sm font-mono">{modHelp('Ctrl+Shift+T')}</kbd> to quickly add a task
              </p>
            </div>
          )}

          {/* Urgent client checklist items */}
          {!loading && checklistsOn && urgentItems.length > 0 && (
            <UrgentChecklistSection
              items={urgentItems}
              onToggle={handleToggleUrgentItem}
              onNavigate={(gridId, rowId) => { void loadGrid(gridId); navigate(`/profile/${rowId}`) }}
            />
          )}

          {!loading && hasContent && (
            <>
              {sortMode !== 'manual' ? (
                /* Sorted by due date or priority: one list, no dragging (audit S-20) */
                <>
                  {hasTaskGroups && (
                    <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
                      <span>
                        Showing all tasks by {sortMode === 'due_date' ? 'due date' : 'priority'}. Switch Order back to As I arranged to see your groups and drag tasks.
                      </span>
                      <SecondaryButton size="compact" onClick={() => setSortMode('manual')}>
                        Show groups
                      </SecondaryButton>
                    </div>
                  )}
                  <DndContext sensors={sensors}>
                    <SortableContext items={sortedActiveItems.map(i => i.id)} strategy={verticalListSortingStrategy}>
                    {sortedActiveItems.map(task => (
                      <TaskItem
                        key={task.id}
                        task={task}
                        isDragDisabled={true}
                        onToggle={() => handleToggle(task.id)}
                        onUpdate={updates => updateTask(task.id, updates)}
                        onDelete={() => deleteTask(task.id)}
                        onEdit={() => setEditingTask(task)}
                        onSnooze={() => setSnoozeTaskId(task.id)}
                      />
                    ))}
                    </SortableContext>
                  </DndContext>
                </>
              ) : (
                <DndContext sensors={sensors} collisionDetection={groupAwareCollision} onDragEnd={handleDragEnd} accessibility={dragA11y}>
                  {!hasTaskGroups ? (
                    /* Flat mode (no groups) */
                    <SortableContext items={activeManualItems.map(i => i.id)} strategy={verticalListSortingStrategy}>
                      {activeManualItems.map(task => (
                        <TaskItem
                          key={task.id}
                          task={task}
                          isDragDisabled={false}
                          onToggle={() => handleToggle(task.id)}
                          onUpdate={updates => updateTask(task.id, updates)}
                          onDelete={() => deleteTask(task.id)}
                          onEdit={() => setEditingTask(task)}
                          onSnooze={() => setSnoozeTaskId(task.id)}
                        />
                      ))}
                    </SortableContext>
                  ) : (
                    /* Grouped mode */
                    <>
                      {/* Ungrouped tasks first */}
                      {(groupedActiveTasks.get(null) ?? []).length > 0 && (
                        <div className="mb-1">
                          <SortableContext items={(groupedActiveTasks.get(null) ?? []).map(i => i.id)} strategy={verticalListSortingStrategy}>
                            {(groupedActiveTasks.get(null) ?? []).map(task => (
                              <TaskItem
                                key={task.id}
                                task={task}
                                isDragDisabled={false}
                                onToggle={() => handleToggle(task.id)}
                                onUpdate={updates => updateTask(task.id, updates)}
                                onDelete={() => deleteTask(task.id)}
                                onEdit={() => setEditingTask(task)}
                                onSnooze={() => setSnoozeTaskId(task.id)}
                              />
                            ))}
                          </SortableContext>
                        </div>
                      )}

                      {/* Ungrouped add input — placed above groups */}
                      <div className="mx-2 mb-2">
                        <input
                          ref={addInputRef}
                          type="text"
                          value={newTitle}
                          onChange={e => setNewTitle(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && newTitle.trim()) {
                              const title = newTitle.trim()
                              setNewTitle('')
                              // A failed add puts the text back instead of losing it (bug sweep S2)
                              void handleInlineAdd(title).then(made => { if (!made) setNewTitle(cur => cur || title) })
                            }
                          }}
                          maxLength={500}
                          placeholder="+ Add task… (press Enter)"
                          style={{ fontSize: 15 }}
                          className="w-full px-3 py-2 text-slate-600 dark:text-slate-400
                                     placeholder-slate-500 dark:placeholder-slate-400
                                     bg-transparent focus:outline-hidden focus:ring-3 focus:ring-blue-500 rounded-sm border-0
                                     border-b border-dashed border-slate-200 dark:border-slate-700
                                     focus:border-blue-400 dark:focus:border-blue-500"
                        />
                      </div>

                      {/* Groups sorted by position */}
                      <SortableContext
                        items={[...taskGroups].sort((a, b) => a.position - b.position).map(g => `group-${g.id}`)}
                        strategy={verticalListSortingStrategy}
                      >
                      {[...taskGroups].sort((a, b) => a.position - b.position).map(group => {
                        const groupItems = groupedActiveTasks.get(group.id) ?? []
                        const allGroupTasks = tasks.filter(t => t.group_id === group.id)
                        const groupCompleted = allGroupTasks.filter(t => t.is_completed === 1).length
                        const groupTotal = allGroupTasks.length
                        const isCollapsed = collapsedGroups.has(group.id)

                        return (
                          <div key={group.id}>
                            <ChecklistGroupHeader
                              group={group}
                              totalItems={groupTotal}
                              completedItems={groupCompleted}
                              isCollapsed={isCollapsed}
                              onToggleCollapse={() => handleToggleGroupCollapse(group.id)}
                              onRename={(name) => void handleRenameGroup(group.id, name)}
                              onDelete={() => void handleDeleteGroup(group.id)}
                              isDragDisabled={false}
                              autoEdit={group.id === justAddedGroupId}
                            />

                            {!isCollapsed && (
                              <div className="ml-3 border-l-2 border-slate-200 dark:border-slate-600 pl-1">
                                <SortableContext items={groupItems.map(i => i.id)} strategy={verticalListSortingStrategy}>
                                  {groupItems.map(task => (
                                    <TaskItem
                                      key={task.id}
                                      task={task}
                                      isDragDisabled={false}
                                      onToggle={() => handleToggle(task.id)}
                                      onUpdate={updates => updateTask(task.id, updates)}
                                      onDelete={() => deleteTask(task.id)}
                                      onEdit={() => setEditingTask(task)}
                                      onSnooze={() => setSnoozeTaskId(task.id)}
                                    />
                                  ))}
                                </SortableContext>

                                {/* Per-group add input */}
                                <input
                                  type="text"
                                  value={groupAddTitles[group.id] ?? ''}
                                  onChange={e => setGroupAddTitles(prev => ({ ...prev, [group.id]: e.target.value }))}
                                  onKeyDown={e => {
                                    const val = (groupAddTitles[group.id] ?? '').trim()
                                    if (e.key === 'Enter' && val) {
                                      setGroupAddTitles(prev => ({ ...prev, [group.id]: '' }))
                                      void createTask({
                                        title: val,
                                        group_id: group.id,
                                        grid_id: null,
                                        description: null,
                                        priority: 'normal',
                                        category: null,
                                        due_date: null,
                                        recurrence_rule: null,
                                        is_completed: 0,
                                        completed_at: null,
                                        snoozed_until: null,
                                        position: 0,
                                      }).then(made => { if (!made) setGroupAddTitles(prev => ({ ...prev, [group.id]: prev[group.id] || val })) })
                                    }
                                  }}
                                  maxLength={500}
                                  placeholder="+ Add task… (press Enter)"
                                  style={{ fontSize: 15 }}
                                  spellCheck={false}
                                  className="w-full px-3 py-1.5 text-base text-slate-500 dark:text-slate-400
                                             placeholder-slate-500 dark:placeholder-slate-400
                                             bg-transparent focus:outline-hidden focus:ring-3 focus:ring-blue-500 rounded-sm border-0"
                                />
                              </div>
                            )}
                          </div>
                        )
                      })}
                      </SortableContext>
                    </>
                  )}
                </DndContext>
              )}

              {/* Snoozed section (all sort modes) */}
              {snoozedTasks.length > 0 && (
                <TaskGroup title="Snoozed" tasks={snoozedTasks} defaultOpen={false} {...sharedHandlers} />
              )}

              {/* Inline add input (flat/no-groups mode only — grouped mode has its own above the groups) */}
              {(!hasTaskGroups || sortMode !== 'manual') && (
                <div className="mx-2 mt-2">
                  <input
                    ref={addInputRef}
                    type="text"
                    value={newTitle}
                    onChange={e => setNewTitle(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && newTitle.trim()) {
                        const title = newTitle.trim()
                        setNewTitle('')
                        void handleInlineAdd(title).then(made => { if (!made) setNewTitle(cur => cur || title) })
                      }
                    }}
                    maxLength={500}
                    placeholder="+ Add task… (press Enter)"
                    style={{ fontSize: 15 }}
                    className="w-full px-3 py-2 text-slate-600 dark:text-slate-400
                               placeholder-slate-500 dark:placeholder-slate-400
                               bg-transparent focus:outline-hidden focus:ring-3 focus:ring-blue-500 rounded-sm border-0
                               border-b border-dashed border-slate-200 dark:border-slate-700
                               focus:border-blue-400 dark:focus:border-blue-500"
                  />
                </div>
              )}

              {/* Completed section */}
              {completedTasks.length > 0 && (
                <div className="border-t border-slate-100 dark:border-slate-700 mt-4 pt-2">
                  <div className="flex flex-wrap items-center">
                    <button
                      onClick={() => setShowCompleted(p => !p)}
                      className="hit-44 flex items-center gap-2 flex-1 text-left px-1 py-2
                                 text-base font-medium text-slate-500 dark:text-slate-400
                                 hover:text-slate-600 dark:hover:text-slate-300
                                 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm"
                    >
                      {showCompleted ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      Completed
                      <span className="ml-1 px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-700 text-sm">
                        {completedTasks.length}
                      </span>
                    </button>
                    <button
                      onClick={() => { void deleteTasks(completedTasks.map(t => t.id)).then(() => setShowCompleted(false)) }}
                      className="hit-44 px-2.5 py-1 rounded-sm text-base text-slate-500 dark:text-slate-400
                                 hover:text-red-500 dark:hover:text-red-400
                                 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors
                                 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-red-400"
                    >
                      Delete completed
                    </button>
                  </div>
                  {showCompleted && (
                    <div className="space-y-0.5 mt-1">
                      {completedTasks.map(task => (
                        <CompletedTaskItem
                          key={task.id}
                          task={task}
                          onUncheck={() => handleToggle(task.id)}
                          onDelete={() => deleteTask(task.id)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Notes to myself — right column; can be folded away, and stays so (UX D-32) */}
        <div className={`${notesOpen ? '@min-[960px]:w-[480px]' : ''} shrink-0 border-t @min-[960px]:border-t-0 @min-[960px]:border-l border-slate-200 dark:border-slate-700 @min-[960px]:overflow-y-auto bg-slate-50 dark:bg-slate-800/50 p-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <button type="button" ref={notesToggleRef} onClick={() => void setNotesOpen(!notesOpen)} aria-expanded={notesOpen}
              className="hit-44 flex items-center gap-2 scroll-mt-4 text-base font-medium text-slate-700 dark:text-slate-200 rounded-sm focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
              style={{ minHeight: 44 }}>
              {notesOpen ? <ChevronDown className="w-4 h-4" aria-hidden="true" /> : <ChevronRight className="w-4 h-4" aria-hidden="true" />}
              {notesOpen ? 'Hide notes' : 'Notes to myself'}
            </button>
            <SecondaryButton size="compact" className="@min-[960px]:hidden" onClick={() => addTaskRef.current?.focus()}>
              Back to tasks
            </SecondaryButton>
          </div>
          {/* Folding the notes shouldn't discard pending edits or restart a load. */}
          <div hidden={!notesOpen}>
            <ScratchPad globalScope="tasks" heading={`Notes to myself (not about ${w('record', { article: true })})`} />
          </div>
        </div>
      </div>

      {/* Add/Edit dialog */}
      {(showAddDialog || editingTask) && (
        <TaskFormDialog
          onClose={() => { setShowAddDialog(false); setEditingTask(null) }}
          onSave={handleSaveTask}
          initial={editingTask ?? undefined}
          groups={taskGroups}
        />
      )}

      {/* Snooze dialog */}
      {snoozeTaskId !== null && (
        <SnoozeDialog
          onClose={() => setSnoozeTaskId(null)}
          onSnooze={until => { snoozeTask(snoozeTaskId, until); setSnoozeTaskId(null) }}
        />
      )}

      {/* Checklist template manager */}
      {showTemplates && (
        <TemplateManager
          title="Add a set of tasks"
          footer="Adds these tasks to your list."
          onApply={(templateId) => {
            setPendingTemplateId(templateId)
            setShowTemplates(false)
          }}
          onClose={() => setShowTemplates(false)}
        />
      )}

      {/* GroupPicker for template apply */}
      {pendingTemplateId !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <GroupPicker
            groups={taskGroups}
            onSelect={(groupId) => {
              const tid = pendingTemplateId
              setPendingTemplateId(null)
              void applyTaskTemplate(tid, groupId)
            }}
            onCreateAndSelect={async (name) => {
              const res = await safeInvoke(IPC.TASK_GROUP_CREATE, name)
              if (res.ok) {
                setTaskGroups(prev => [...prev, res.data])
                const tid = pendingTemplateId
                setPendingTemplateId(null)
                void applyTaskTemplate(tid, res.data.id, res.data.name)
              }
            }}
            onCancel={() => setPendingTemplateId(null)}
          />
        </div>
      )}
    </div>
  )
}
