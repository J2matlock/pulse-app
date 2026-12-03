import { useEffect, useRef, useState } from 'react'
import { clampLeft } from '../../utils/domHelpers'
import { AnimatePresence, motion } from 'motion/react'
import { Bookmark, Trash2, Plus, X } from 'lucide-react'
import { TOOLBAR_ICON } from './gridConstants'
import { useShallow } from 'zustand/react/shallow'
import { useGridStore } from '../../stores/gridStore'
import { dropdownVariants } from '../../utils/animations'
import { useVocab } from '../../hooks/useVocab'

export function SavedViewsDropdown() {
  const { t } = useVocab()
  const { savedViews, savedFilters, activeGridId } = useGridStore(useShallow(s => ({
    savedViews: s.savedViews,
    savedFilters: s.savedFilters,
    activeGridId: s.activeGridId,
  })))
  const { saveCurrentView, applySavedView, deleteSavedView, loadSavedFilters, applySavedFilter, deleteSavedFilter } = useGridStore(useShallow(s => ({
    saveCurrentView: s.saveCurrentView,
    applySavedView: s.applySavedView,
    deleteSavedView: s.deleteSavedView,
    loadSavedFilters: s.loadSavedFilters,
    applySavedFilter: s.applySavedFilter,
    deleteSavedFilter: s.deleteSavedFilter,
  })))

  const btnRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')

  useEffect(() => {
    if (activeGridId) void loadSavedFilters()
  }, [activeGridId, loadSavedFilters])

  const totalCount = savedViews.length + savedFilters.length

  const handleApply = (id: number) => {
    applySavedView(id)
    setOpen(false)
  }

  const handleApplyFilter = (id: number) => {
    applySavedFilter(id)
    setOpen(false)
  }

  const handleDelete = (e: React.MouseEvent, id: number) => {
    e.stopPropagation()
    deleteSavedView(id)
  }

  const handleDeleteFilter = (e: React.MouseEvent, id: number) => {
    e.stopPropagation()
    void deleteSavedFilter(id)
  }

  const handleSave = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    saveCurrentView(trimmed)
    setName('')
    setSaving(false)
    setOpen(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSave()
    } else if (e.key === 'Escape') {
      setSaving(false)
      setName('')
    }
  }

  useEffect(() => {
    if (!open) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        setSaving(false)
        setName('')
        btnRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [open])

  const rect = btnRef.current?.getBoundingClientRect()

  return (
    <div>
      <button
        ref={btnRef}
        className={`btn-secondary ${open ? 'bg-slate-100 dark:bg-slate-700' : ''}`}
        style={{ minHeight: 36, padding: '0 12px', fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}
        title={`Saved views: the way the ${t('list')} looks, saved to come back to`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(prev => !prev)
          setSaving(false)
          setName('')
        }}
      >
        <Bookmark size={16} className={TOOLBAR_ICON} />
        <span>Saved views</span>
        {totalCount > 0 && (
          <span
            className="bg-slate-200 text-slate-800 dark:bg-slate-600 dark:text-slate-100 text-sm"
            style={{
              borderRadius: 9999,
              minWidth: 18,
              height: 18,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '0 5px',
              fontWeight: 600,
              lineHeight: 1,
            }}
          >
            {totalCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <>
            {/* Backdrop */}
            <div
              style={{ position: 'fixed', inset: 0, zIndex: 40 }}
              onClick={() => {
                setOpen(false)
                setSaving(false)
                setName('')
              }}
            />

            {/* Panel */}
            <motion.div
              role="dialog"
              aria-label="Saved views"
              className="bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700"
              style={{
                position: 'fixed',
                top: rect ? rect.bottom + 4 : 100,
                left: rect ? clampLeft(rect.left, 320) : 0,
                width: 320,
                borderRadius: 8,
                boxShadow: '0 20px 25px -5px rgba(0,0,0,.1), 0 8px 10px -6px rgba(0,0,0,.1)',
                zIndex: 50,
              }}
              variants={dropdownVariants}
              initial="hidden" animate="visible" exit="exit"
            >
              {/* Header */}
              <div
                className="text-gray-500 dark:text-gray-400"
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  padding: '10px 12px 6px',
                }}
              >
                Saved views
              </div>

              {/* View list */}
              {totalCount === 0 ? (
                <div
                  className="text-gray-600 dark:text-gray-300"
                  style={{ padding: '12px 12px 8px', fontSize: 15 }}
                >
                  {/* What a view holds, so it isn't mistaken for a saved filter (UX-B-19) */}
                  <p className="font-medium text-gray-500 dark:text-gray-400 mb-1">No saved views yet</p>
                  <p>Save the way the {t('list')} looks right now — filters, sort, grouping and hidden columns — and come back to it with one click.</p>
                </div>
              ) : (
                <div style={{ maxHeight: 240, overflowY: 'auto' }}>
                  {savedViews.map(view => (
                    <div
                      key={view.id}
                      className="hover:bg-gray-100 dark:hover:bg-slate-700"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        minHeight: 44,
                        padding: '0 0 0 12px',
                        fontSize: 15,
                      }}
                    >
                      {/* A real button, so the keyboard can apply a view too (Q-053) */}
                      <button
                        type="button"
                        className="text-left rounded-sm focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
                        style={{ flex: 1, minHeight: 44, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, padding: 0 }}
                        onClick={() => handleApply(view.id)}
                      >
                        {view.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete view ${view.name}`}
                        className="text-gray-500 hover:text-red-500 dark:text-gray-400 dark:hover:text-red-400 rounded-sm focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
                        style={{
                          minWidth: 44,
                          minHeight: 44,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'none',
                          border: 'none',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                        onClick={(e) => handleDelete(e, view.id)}
                        title="Delete view"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                  {savedFilters.map(sf => (
                    <div
                      key={`filter-${sf.id}`}
                      className="flex items-center pl-3 min-h-11 text-base hover:bg-gray-100 dark:hover:bg-slate-700"
                    >
                      <button
                        type="button"
                        className="flex-1 min-h-11 truncate text-left text-base rounded-lg focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
                        onClick={() => handleApplyFilter(sf.id)}
                      >
                        {sf.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete saved filter ${sf.name}`}
                        className="w-11 h-11 flex items-center justify-center flex-shrink-0 text-gray-500 hover:text-red-500 dark:text-gray-400 dark:hover:text-red-400 rounded-lg focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
                        onClick={(e) => handleDeleteFilter(e, sf.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Separator */}
              <div className="border-t border-gray-200 dark:border-slate-700" />

              {/* Save section */}
              <div style={{ padding: '8px 12px' }}>
                {!saving ? (
                  <button
                    className="text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-700"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      width: '100%',
                      minHeight: 44,
                      padding: '0 8px',
                      fontSize: 15,
                      background: 'none',
                      border: 'none',
                      borderRadius: 6,
                      cursor: 'pointer',
                    }}
                    onClick={() => setSaving(true)}
                  >
                    <Plus size={16} />
                    Save how it looks now…
                  </button>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="text"
                      className="bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-gray-100"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        height: 36,
                        padding: '0 8px',
                        fontSize: 15,
                        borderRadius: 6,
                        outline: 'none',
                      }}
                      placeholder="Name this view…"
                      aria-label="Name for this view"
                      value={name}
                      onChange={e => setName(e.target.value)}
                      onKeyDown={handleKeyDown}
                      autoFocus
                    />
                    <button
                      className="btn-secondary"
                      style={{ minHeight: 36, padding: '0 10px', fontSize: 15, flexShrink: 0 }}
                      onClick={handleSave}
                      disabled={!name.trim()}
                    >
                      Save
                    </button>
                    <button
                      className="hit-44 text-gray-500 dark:text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                      style={{
                        width: 28,
                        height: 28,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                      onClick={() => {
                        setSaving(false)
                        setName('')
                      }}
                      title="Cancel"
                      aria-label="Cancel"
                    >
                      <X size={16} />
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  )
}
