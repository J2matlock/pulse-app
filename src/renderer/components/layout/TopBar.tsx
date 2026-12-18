import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Search, Clock, ChevronDown, RotateCcw, RotateCw, HelpCircle } from 'lucide-react'
import { useNavigate, useLocation, useParams } from 'react-router-dom'
import { dropdownVariants } from '../../utils/animations'
import { DEBOUNCE_SEARCH, DEBOUNCE_ANNOUNCE } from '../../../shared/constants'
import { useShallow } from 'zustand/react/shallow'
import { useGridStore } from '../../stores/gridStore'
import { useProfileStore } from '../../stores/profileStore'
import { useUndoStore } from '../../stores/undoStore'
import { Breadcrumb } from '../profile/Breadcrumb'
import { Tooltip } from '../shared/Tooltip'
import { UndoHistoryPanel } from '../shared/UndoHistoryPanel'
import { isMod, keyOf, modHelp } from '../../utils/keys'
import { useVocab } from '../../hooks/useVocab'
import { useShownCount } from '../../hooks/useShownCount'
import { useMenuKeys } from '../../hooks/useMenuKeys'
import { useHelpStore } from '../../stores/helpStore'
import { notePage } from '../../utils/navHistory'
import { pulseEvents } from '../../events'

/** A page's own name for the top bar (pages that aren't one list) */
export function pageTitle(pathname: string, t: (key: 'contactDirectory', opts?: { cap?: boolean }) => string): string | null {
  const first = pathname.split('/')[1] ?? ''
  const names: Record<string, string> = {
    dashboard: 'Dashboard', calendar: 'Calendar', reports: 'Reports', tasks: 'Tasks', settings: 'Settings',
    help: 'Help', trash: 'Trash', snippets: 'Snippets', templates: 'Templates', 'letter-templates': 'Letters',
    contacts: t('contactDirectory', { cap: true }),
  }
  return names[first] ?? null
}

export function TopBar(): React.ReactElement {
  const { t } = useVocab()
  // Recent profiles can come from any list, so they use the workspace's words
  const { t: tw } = useVocab(null)
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams<{ rowId?: string }>()

  const isProfileView = location.pathname.startsWith('/profile/')
  const isGridView = location.pathname === '/grid' || location.pathname === '/' || location.pathname.startsWith('/grid/')
  const rowId = params.rowId ? parseInt(params.rowId, 10) : null

  const { searchQuery, grids, activeGridId, columns } = useGridStore(useShallow(s => ({
    searchQuery: s.searchQuery, grids: s.grids, activeGridId: s.activeGridId, columns: s.columns,
  })))
  // Only subscribe to the single profile row while on a profile page so grid cell edits never re-render TopBar
  const profileRow = useGridStore(s => (isProfileView && rowId != null ? s.rows.find(r => r.row_id === rowId) : undefined))
  // Debounced result count for aria-live announcement (avoids spamming screen readers)
  const [announcedCount, setAnnouncedCount] = useState<number | null>(null)
  const { shown: shownCount } = useShownCount()
  useEffect(() => {
    if (!searchQuery) { setAnnouncedCount(null); return }
    const id = setTimeout(() => setAnnouncedCount(shownCount), DEBOUNCE_ANNOUNCE)
    return () => clearTimeout(id)
  }, [searchQuery, shownCount])
  const { setSearchQuery } = useGridStore(useShallow(s => ({
    setSearchQuery: s.setSearchQuery,
  })))
  const { recentProfiles } = useProfileStore(useShallow(s => ({
    recentProfiles: s.recentProfiles,
  })))
  const { undoStack, redoStack, undo, redo } = useUndoStore(useShallow(s => ({
    undoStack: s.undoStack, redoStack: s.redoStack, undo: s.undo, redo: s.redo,
  })))
  const searchRef = useRef<HTMLInputElement>(null)
  const [inputValue, setInputValue] = useState(searchQuery)
  const [showRecent, setShowRecent] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const recentMenuRef = useRef<HTMLDivElement>(null)
  const historyAnchorRef = useRef<HTMLDivElement>(null)
  // Both pop-ups take focus, close on Escape and give focus back to their button (AUDIT-044)
  const recentListRef = useRef<HTMLDivElement>(null)
  const historyPanelRef = useRef<HTMLDivElement>(null)
  const closeRecent = useCallback(() => setShowRecent(false), [])
  const closeHistory = useCallback(() => setShowHistory(false), [])
  const recentKeys = useMenuKeys(recentListRef, showRecent, closeRecent)
  const historyKeys = useMenuKeys(historyPanelRef, showHistory, closeHistory, { kind: 'panel' })

  const activeGrid = useMemo(() => grids.find(g => g.id === activeGridId), [grids, activeGridId])

  // Each list keeps its own search (G-03): show that list's when another one opens
  useEffect(() => { setInputValue(searchQuery) }, [activeGridId]) // eslint-disable-line react-hooks/exhaustive-deps -- only on a list switch; typing updates the box itself
  // The search changed somewhere else ("Show all" after adding, clearing filters): show it here too,
  // or the next keystroke brings the old search back (R7)
  const sentSearch = useRef(searchQuery)
  useEffect(() => {
    if (searchQuery !== sentSearch.current) { sentSearch.current = searchQuery; setInputValue(searchQuery) }
  }, [searchQuery])
  // Remember each page, so a record's Back can say where it goes (audit 3.18)
  useEffect(() => { notePage(location.pathname) }, [location.pathname])

  // Debounce search: 150ms after last keystroke
  useEffect(() => {
    const id = setTimeout(() => {
      if (inputValue !== searchQuery) { sentSearch.current = inputValue; setSearchQuery(inputValue) }
    }, DEBOUNCE_SEARCH)
    return () => clearTimeout(id)
  }, [inputValue]) // eslint-disable-line react-hooks/exhaustive-deps -- debounce pattern: setSearchQuery is stable, only re-run on inputValue change

  // Ctrl+F focuses search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Screens without a search box: Ctrl+F opens the palette, which searches everything (audit N-30)
      if (isMod(e) && !e.shiftKey && keyOf(e) === 'f' && !isGridView && !isProfileView) {
        e.preventDefault()
        pulseEvents.emit('palette:open')
        return
      }
      if (isMod(e) && !e.shiftKey && keyOf(e) === 'f' && !isProfileView) {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isProfileView, isGridView])

  // Close recent profiles dropdown on outside click
  useEffect(() => {
    if (!showRecent) return
    function handler(e: MouseEvent) {
      if (recentMenuRef.current && !recentMenuRef.current.contains(e.target as Node)) {
        setShowRecent(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showRecent])

  // Profile breadcrumb data — look up in current grid
  const clientName = useMemo(() => {
    const nameCol = columns.find(c => c.is_name_column === 1)
    if (profileRow && nameCol) {
      return (profileRow[`col_${nameCol.id}` as keyof typeof profileRow] as string | null) ?? `Unknown ${t('record')}`
    }
    return '' // not in the list yet (still loading, archived, not found): no name rather than "Unknown" (C-22)
  }, [columns, profileRow, t])

  const canUndo = undoStack.length > 0
  const canRedo = redoStack.length > 0
  const lastAction = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null
  // The number of steps is said here and in the history panel, not as a bare digit on the button (UX-D-48)
  const undoSteps = undoStack.length > 1 ? ` — ${undoStack.length} changes to undo` : ''
  const undoHelp = modHelp(lastAction ? `Undo: ${lastAction.description} (Ctrl+Z)${undoSteps}` : 'Nothing to undo (Ctrl+Z)')

  return (
    <header
      className="flex items-center flex-wrap gap-x-4 gap-y-1 px-4 @max-[680px]/work:flex-nowrap @max-[680px]/work:gap-x-2 @max-[680px]/work:px-2 @max-[680px]/work:[&>nav]:hidden border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-shrink-0"
      style={{ minHeight: 48 }}
    >
      {isProfileView ? (
        /* Profile view: show breadcrumb */
        <Breadcrumb
          gridName={activeGrid?.name ?? t('list', { cap: true })}
          clientName={clientName}
          onGridClick={() => navigate('/grid')}
        />
      ) : (
        /* The list's name on the list; elsewhere, the page's own name (never a hidden "current list") */
        (isGridView ? activeGrid?.name : pageTitle(location.pathname, t)) && (
          <span className="text-slate-600 dark:text-slate-400 text-base font-medium truncate min-w-0 hidden sm:block @max-[680px]/work:!hidden">
            {isGridView ? activeGrid?.name : pageTitle(location.pathname, t)}
          </span>
        )
      )}

      {/* Search bar — inline filter on grid view; quick global search trigger everywhere else */}
      {isGridView ? (
        <div data-tour="search" className="flex-1 min-w-0 max-w-sm relative" role="search">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-slate-400 pointer-events-none" />
          <input
            ref={searchRef}
            type="search"
            aria-label={`Search ${t('record', { many: true })}`}
            className="w-full pl-9 pr-14 @max-[680px]/work:pr-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-600
                       bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100
                       text-base placeholder-slate-500
                       focus:outline-hidden focus:ring-3 focus:ring-blue-500 focus:border-blue-500"
            placeholder={`Search ${t('record', { many: true })}…`}
            value={inputValue}
            onChange={e => setInputValue(e.target.value)}
            title={modHelp(`Search ${t('record', { many: true })} (Ctrl+F)`)}
          />
          {/* Screen reader announcement for search result count */}
          <div aria-live="polite" aria-atomic="true" className="sr-only">
            {announcedCount !== null ? `${announcedCount} result${announcedCount !== 1 ? 's' : ''} found` : ''}
          </div>
          <kbd className="@max-[680px]/work:hidden absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-600 pointer-events-none">
            {modHelp('Ctrl+F')}
          </kbd>
        </div>
      ) : (
        <Tooltip content={modHelp(`Search every ${t('list')} by name, address, phone or number (Ctrl+K)`)} placement="bottom">
          <button
            type="button"
            onClick={() => pulseEvents.emit('palette:open')}
            data-testid="topbar-global-search"
            data-tour="search-all"
            aria-label={`Search all ${t('list', { many: true })}`}
            className="hit-44 flex items-center gap-2 px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-600
                       bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100
                       hover:border-slate-300 dark:hover:border-slate-500 text-sm transition-colors min-w-0 max-w-xs w-full sm:w-auto @max-[680px]/work:flex-1 @max-[380px]/work:px-2
                       focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          >
            <Search className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
            <span className="truncate">Search all {t('list', { many: true })}…</span>
            <kbd className="@max-[680px]/work:hidden ml-auto text-xs bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-600">
              {modHelp('Ctrl+K')}
            </kbd>
          </button>
        </Tooltip>
      )}

      <div className="flex items-center gap-2 @max-[380px]/work:gap-1 ml-auto">
        {/* Undo / Redo controls */}
        <div className="flex items-center relative" data-tour="undo-redo" ref={historyAnchorRef as React.RefObject<HTMLDivElement>}>
          {/* Undo button */}
          <Tooltip content={undoHelp} placement="bottom">
            <button
              onClick={() => void undo()}
              data-allow-repeat=""
              disabled={!canUndo}
              aria-label={undoHelp}
              className="hit-44 h-8 inline-flex items-center justify-center gap-1 px-2 rounded-l-md
                         text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-100
                         hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors
                         disabled:opacity-40 disabled:cursor-not-allowed
                         focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500
                         border border-r-0 border-slate-200 dark:border-slate-700"
            >
              <motion.div whileTap={{ scale: 0.85 }} transition={{ duration: 0.1 }}>
                <RotateCcw className="w-4 h-4" />
              </motion.div>
              <span className="text-sm hidden sm:inline @max-[680px]/work:!hidden">Undo</span>
            </button>
          </Tooltip>
          {/* History dropdown trigger */}
          <Tooltip content="Undo history" placement="bottom">
            <button
              onClick={() => setShowHistory(v => !v)}
              aria-label="Undo history"
              aria-haspopup="dialog"
              aria-expanded={showHistory}
              className={`hit-44 h-8 inline-flex items-center justify-center px-1 rounded-r-md transition-colors
                         border border-slate-200 dark:border-slate-700
                         focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500
                         ${showHistory
                           ? 'bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-100'
                           : 'text-slate-600 dark:text-slate-300 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                         }`}
            >
              <ChevronDown className={`w-3 h-3 transition-transform ${showHistory ? 'rotate-180' : ''}`} />
            </button>
          </Tooltip>
          {/* Redo button (separate) */}
          <Tooltip content={modHelp('Redo (Ctrl+Y)')} placement="bottom">
            <button
              onClick={() => void redo()}
              data-allow-repeat=""
              disabled={!canRedo}
              aria-label={modHelp('Redo (Ctrl+Y)')}
              className="hit-44 h-8 inline-flex items-center justify-center px-2 rounded-md ml-1
                         text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-100
                         hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors
                         disabled:opacity-40 disabled:cursor-not-allowed
                         focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500
                         border border-slate-200 dark:border-slate-700"
            >
              <motion.div whileTap={{ scale: 0.85 }} transition={{ duration: 0.1 }}>
                <RotateCw className="w-4 h-4" />
              </motion.div>
            </button>
          </Tooltip>

          {/* History panel */}
          <AnimatePresence>
            {showHistory && (
              <motion.div ref={historyPanelRef} onKeyDown={historyKeys} variants={dropdownVariants} initial="hidden" animate="visible" exit="exit">
                <UndoHistoryPanel
                  anchorRef={historyAnchorRef as React.RefObject<HTMLElement>}
                  onClose={closeHistory}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Recent profiles dropdown */}
        {recentProfiles.length > 0 && (
          <div className="relative" ref={recentMenuRef}>
            <Tooltip content={`Recently viewed ${tw('record', { many: true })}`} placement="bottom">
              <button
                onClick={() => {
                  // Records trashed elsewhere (another list, the Trash page) leave the menu (Q-048)
                  if (!showRecent) void useProfileStore.getState().pruneRecentProfiles()
                  setShowRecent(v => !v)
                }}
                className="hit-44 flex items-center gap-1 px-2 py-1.5 rounded-md text-slate-500
                           hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200
                           hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors
                           focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
                aria-label={`Recently viewed ${tw('record', { many: true })}`}
                aria-haspopup="menu"
                aria-expanded={showRecent}
              >
                <Clock className="w-4 h-4" />
                {/* Said in words: a clock alone doesn't say "recent" (UX-D-18) */}
                <span className="text-base hidden sm:inline @max-[680px]/work:!hidden">Recent</span>
                <ChevronDown className="w-3 h-3" />
              </button>
            </Tooltip>

            <AnimatePresence>
              {showRecent && (
                <>
                  <div className="fixed inset-0 z-40" data-dialog-backdrop="" onClick={() => setShowRecent(false)} />
                  <motion.div
                    ref={recentListRef}
                    onKeyDown={recentKeys}
                    role="menu"
                    aria-label={`Recent ${tw('record', { many: true })}`}
                    className="absolute right-0 top-full mt-1 w-64 bg-white dark:bg-slate-800
                                border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg z-50 py-1
                                max-h-[calc(100vh-5rem)] overflow-y-auto"
                    variants={dropdownVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                  >
                    <div aria-hidden="true" className="px-3 py-1.5 text-sm font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                      Recent {tw('record', { many: true, cap: true })}
                    </div>
                    {recentProfiles.map(p => (
                      <button
                        key={p.rowId}
                        role="menuitem"
                        onClick={() => {
                          setShowRecent(false)
                          navigate(`/profile/${p.rowId}?gridId=${p.gridId}`)
                        }}
                        className="hit-44 w-full text-left px-3 py-2 text-base text-slate-700 dark:text-slate-300
                                   hover:bg-slate-50 dark:hover:bg-slate-700 flex flex-col gap-0.5
                                   focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-blue-500 focus-visible:bg-slate-50 dark:focus-visible:bg-slate-700"
                      >
                        <span className="truncate font-medium">{p.name}</span>
                        <span className="text-sm text-slate-500 dark:text-slate-400 truncate">{p.gridName}</span>
                      </button>
                    ))}
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* The help box: "How do I…?" in your own words, answered for the page you're on (F1 too).
            Labelled in words, and no "Press ? for shortcuts" beside it: two question marks read as
            one thing (UX-D-17, E-33) */}
        <button type="button" onClick={() => useHelpStore.getState().ask()} data-help-button=""
          className="hit-44 inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-base text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
          aria-label="Help: ask how to do something (F1)">
          <HelpCircle className="w-4 h-4" aria-hidden="true" />
          <span className="@max-[380px]/work:hidden">Help</span>
        </button>
      </div>
    </header>
  )
}
