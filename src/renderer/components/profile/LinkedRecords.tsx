/**
 * Profile "Linked" section (W04 §7.3): one block per link this record's list
 * has, both directions, with each linked record's key details and any of its
 * deadlines that are overdue or coming up.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Link2, Plus, X, ClipboardPen, ChevronDown, ChevronRight } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { RowLinks, LinkedRecord } from '../../../shared/links'
import type { DeadlineResult } from '../../../shared/deadlineEngine'
import { formatDue } from '../../../shared/deadlineEngine'
import { cellText } from '../../../shared/cellText'
import { safeInvoke } from '../../utils/safeInvoke'
import { unlinkRecords, createAndLink } from '../../utils/linkActions'
import { LinkPicker } from '../links/LinkPicker'
import { useGridStore } from '../../stores/gridStore'
import { useFormStore } from '../../stores/formStore'
import { useFeature } from '../../hooks/useFeature'
import { pulseEvents } from '../../events'
import type { FormFrom } from '../../utils/formPreset'
import type { Form } from '../../../shared/forms'
import type { MoreMenuItem } from './ProfileMoreMenu'
import { SecondaryButton } from '../ui/Button'
import { MenuButton } from '../ui/RowMenu'

const NO_FORMS: Form[] = []

/** A linked record's deadline worth mentioning, as DEADLINES_GET returns it */
type Rollup = DeadlineResult & { row_id: number; column_name: string }

const SOON = 7

function rollupText(d: Rollup): string {
  const n = d.daysUntil ?? 0
  if (n < 0) return `${d.column_name} overdue ${-n} day${n === -1 ? '' : 's'}`
  if (n === 0) return `${d.column_name} due today`
  return `${d.column_name} due in ${n} day${n === 1 ? '' : 's'}`
}

/** As the cell shows it: tags as "a, b", money as $85.00, dates short */
function detailText(d: { value: string; type: string }): string {
  return d.type === 'date' && /^\d{4}-\d{2}-\d{2}/.test(d.value) ? formatDue(d.value.slice(0, 10)) : cellText(d.type, d.value)
}

/** A block longer than this shows this many, with "Show all N" */
export const LINKED_SHOWN = 5

type BlockOrder = 'newest' | 'az'
interface BlockPrefs { collapsed?: boolean; order?: BlockOrder }

/** How a block was left (closed, its order), kept per link on this computer like the page's other sections */
function readBlockPrefs(key: string): BlockPrefs {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`pulse-linked-${key}`) ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    const o = parsed as { collapsed?: unknown; order?: unknown }
    return { collapsed: o.collapsed === true, order: o.order === 'az' || o.order === 'newest' ? o.order : undefined }
  } catch {
    return {}
  }
}

function writeBlockPrefs(key: string, prefs: BlockPrefs): void {
  try {
    localStorage.setItem(`pulse-linked-${key}`, JSON.stringify(prefs))
  } catch {
    // Storage full or switched off: the choice just isn't remembered
  }
}

/**
 * A long block in the order it is shown: anything late or due soon first (it
 * must not hide behind "Show all"), then the most recently added (a higher
 * id) or the names in order. A short block keeps the order main sent (A to Z).
 */
function orderedRecords(records: LinkedRecord[], order: BlockOrder, needsAttention: (r: LinkedRecord) => boolean): LinkedRecord[] {
  if (records.length <= LINKED_SHOWN) return records
  const byOrder = order === 'newest' ? [...records].sort((a, b) => b.row_id - a.row_id) : records
  return [...byOrder.filter(needsAttention), ...byOrder.filter(r => !needsAttention(r))]
}

export function LinkedRecords({ rowId, name, onCount, onFormItems }: {
  rowId: number
  /** This record's name as the page shows it */
  name: string
  onCount?: (n: number) => void
  onFormItems?: (items: MoreMenuItem[]) => void
}): React.ReactElement | null {
  const navigate = useNavigate()
  const [links, setLinks] = useState<RowLinks[] | null>(null)
  const [rollups, setRollups] = useState<Rollup[]>([])
  const [picking, setPicking] = useState<string | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  // Closed blocks and each block's order, read once per block and kept as they change
  const [prefs, setPrefs] = useState<Record<string, BlockPrefs>>({})
  // Blocks opened in full with "Show all N": for this visit to the page only
  const [showingAll, setShowingAll] = useState<ReadonlySet<string>>(new Set())
  const formsOn = useFeature('forms')
  const formsByGrid = useFormStore(s => s.byGrid)

  const load = useCallback(async () => {
    const res = await safeInvoke(IPC.RECORD_LINKS_GET, rowId)
    if (!res.ok) return
    setLinks(res.data)
    const ids = [...new Set(res.data.flatMap(l => l.records.map(r => r.row_id)))]
    if (ids.length === 0) { setRollups([]); return }
    const dl = await safeInvoke(IPC.DEADLINES_GET, { rowIds: ids.slice(0, 5000) })
    if (dl.ok) setRollups(dl.data.filter(d => d.daysUntil !== null && d.daysUntil <= SOON && d.state !== 'paused' && d.state !== 'done'))
  }, [rowId])

  useEffect(() => { void load() }, [load])
  const linkCount = links?.reduce((n, l) => n + l.records.length, 0) ?? null
  useEffect(() => { if (linkCount !== null) onCount?.(linkCount) }, [linkCount, onCount])
  useEffect(() => window.api.on(IPC.RECORD_LINKS_CHANGED, (ids: unknown) => {
    if (Array.isArray(ids)) void load()
  }), [load])

  // A form saved from here (or undone) can add, link or change records: read the blocks again
  // and the "New" row it was started from has done its job
  useEffect(() => pulseEvents.on('form:saved', () => { setAdding(null); void load() }), [load])
  // The other lists' forms, for "Or use a form" under New
  useEffect(() => {
    if (!formsOn || !links) return
    for (const gridId of new Set(links.map(l => l.other_grid_id))) {
      if (useFormStore.getState().byGrid[gridId] === undefined) void useFormStore.getState().load(gridId)
    }
  }, [formsOn, links])

  const rollupsByRow = useMemo(() => {
    const m = new Map<number, Rollup[]>()
    for (const d of rollups) m.set(d.row_id, [...(m.get(d.row_id) ?? []), d])
    for (const list of m.values()) list.sort((a, b) => (a.daysUntil ?? 0) - (b.daysUntil ?? 0))
    return m
  }, [rollups])

  /** A form for a new record on the other list, with the links back to this record (and its others) filled in */
  const startForm = useCallback((block: RowLinks, form: Form) => {
    if (!links) return
    // The page's own name: the open list's rows aren't loaded when the page was reached from the dashboard or a link
    const from: FormFrom = {
      rowId, name: name || '(unnamed)', typeId: block.type.id, direction: block.direction,
      links: links.map(l => ({ typeId: l.type.id, direction: l.direction, otherGridId: l.other_grid_id, records: l.records.filter(r => r.is_active).map(r => ({ rowId: r.row_id, name: r.display_name })) })),
    }
    pulseEvents.emit('form:fill', { formId: form.id, gridId: block.other_grid_id, from })
  }, [links, name, rowId])

  // Report available linked child forms up to ProfileHeader so 1-step forms are visible at the top of the page
  useEffect(() => {
    if (!onFormItems) return
    if (!formsOn || !links) { onFormItems([]); return }
    const items: MoreMenuItem[] = []
    for (const block of links) {
      for (const form of formsByGrid[block.other_grid_id] ?? NO_FORMS) {
        items.push({
          label: form.name,
          description: `Add new in ${block.other_grid_name} (linked to this)`,
          onSelect: () => startForm(block, form),
        })
      }
    }
    onFormItems(items)
  }, [onFormItems, formsOn, links, formsByGrid, startForm])

  if (!links || links.length === 0) return null

  const open = (r: LinkedRecord) => navigate(`/profile/${r.row_id}?gridId=${r.grid_id}`)
  const prefsFor = (key: string): BlockPrefs => prefs[key] ?? readBlockPrefs(key)
  const changePrefs = (key: string, change: BlockPrefs) => {
    const next = { ...prefsFor(key), ...change }
    writeBlockPrefs(key, next)
    setPrefs(p => ({ ...p, [key]: next }))
  }
  const needsAttention = (r: LinkedRecord) => (rollupsByRow.get(r.row_id)?.length ?? 0) > 0

  return (
    <div className="space-y-4">
      {links.map(block => {
        const key = `${block.type.id}:${block.direction}`
        const blockForms = formsOn ? (formsByGrid[block.other_grid_id] ?? NO_FORMS) : NO_FORMS
        const blockPrefs = prefsFor(key)
        // Linking or adding from a closed block opens it for now, so what was asked for can be seen
        const collapsed = blockPrefs.collapsed === true && picking !== key && adding !== key
        const order: BlockOrder = blockPrefs.order ?? 'newest'
        const long = block.records.length > LINKED_SHOWN
        const ordered = orderedRecords(block.records, order, needsAttention)
        const all = showingAll.has(key)
        const shown = long && !all ? ordered.slice(0, LINKED_SHOWN) : ordered
        const attention = block.records.filter(needsAttention).length
        const listId = `linked-${key.replace(':', '-')}`
        return (
          <section key={key} aria-label={block.label} className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100">
                <button type="button" aria-expanded={!collapsed} aria-controls={listId}
                  onClick={() => changePrefs(key, { collapsed: !collapsed })}
                  className="hit-44 inline-flex items-center gap-1.5 rounded-lg px-1 text-left hover:bg-slate-100 dark:hover:bg-slate-700 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                  {collapsed ? <ChevronRight className="w-4 h-4 text-slate-500" aria-hidden="true" /> : <ChevronDown className="w-4 h-4 text-slate-500" aria-hidden="true" />}
                  <Link2 className="w-4 h-4 text-slate-500" aria-hidden="true" />{block.label} ({block.records.length})
                </button>
              </h3>
              <span className="text-sm text-slate-500 dark:text-slate-400">from {block.other_grid_name}</span>
              {/* A closed block still says when something inside is late or coming up */}
              {collapsed && attention > 0 && (
                <span className="text-sm font-medium text-amber-700 dark:text-amber-400">{attention} with something due or late</span>
              )}
              <div className="ml-auto flex flex-wrap gap-1">
                {blockForms.length > 0 && adding !== key && (
                  <MenuButton
                    size="compact"
                    label="Use form"
                    menuLabel={`Forms for ${block.other_grid_name}`}
                    icon={<ClipboardPen className="w-4 h-4" aria-hidden="true" />}
                    align="end"
                    items={blockForms.map(f => ({
                      label: f.name,
                      onSelect: () => { setPicking(null); startForm(block, f) },
                    }))}
                  />
                )}
                <button type="button" className="btn-compact-secondary" onClick={() => { setPicking(picking === key ? null : key); setAdding(null) }}>
                  <Plus className="w-4 h-4" />{block.single && block.records.length ? 'Change' : 'Link'}
                </button>
                <button type="button" className="btn-compact-secondary" onClick={() => { setAdding(adding === key ? null : key); setPicking(null); setNewName('') }}>
                  <Plus className="w-4 h-4" />New
                </button>
              </div>
            </div>

            {picking === key && (
              <LinkPicker type={block.type} direction={block.direction} rowId={rowId}
                chips={block.records.map(r => ({ rowId: r.row_id, name: r.display_name }))} onClose={() => setPicking(null)} />
            )}

            {adding === key && (
              <div className="space-y-2">
              <form className="flex flex-wrap gap-2" onSubmit={e => {
                e.preventDefault()
                if (!newName.trim()) return
                void createAndLink(block.type.id, block.direction, rowId, newName).then(id => {
                  if (id === null) return
                  setAdding(null); setNewName('')
                  // A link within one list: the new record belongs to the open list too
                  const grid = useGridStore.getState()
                  if (block.other_grid_id === grid.activeGridId) void grid.loadGrid(block.other_grid_id)
                })
              }}>
                <input className="input flex-1 min-w-[12rem]" autoFocus aria-label={`New in ${block.other_grid_name}: name`} value={newName}
                  onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setAdding(null) }}
                  placeholder={`Name for the new one in ${block.other_grid_name}`} />
                <button type="submit" className="btn-primary" disabled={!newName.trim()}>Add and link</button>
                <button type="button" className="btn-secondary" onClick={() => setAdding(null)}>Cancel</button>
              </form>
              {formsOn && (formsByGrid[block.other_grid_id] ?? NO_FORMS).length > 0 && (
                <div role="group" aria-label={`Use a form for a new one in ${block.other_grid_name}`} className="flex flex-wrap items-center gap-2">
                  <span className="text-base text-slate-600 dark:text-slate-300">Or use a form:</span>
                  {(formsByGrid[block.other_grid_id] ?? NO_FORMS).map(f => (
                    <SecondaryButton key={f.id} data-help-form={f.name} data-help-grid={block.other_grid_id} size="compact" onClick={() => startForm(block, f)}>{f.name}</SecondaryButton>
                  ))}
                </div>
              )}
              </div>
            )}

            {collapsed ? null : block.records.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">None linked yet. Use the buttons above to link one or add a new one.</p>
            ) : (
              <>
              <ul id={listId} className="divide-y divide-slate-100 dark:divide-slate-700 rounded-lg border border-slate-200 dark:border-slate-700">
                {shown.map(r => (
                  <li key={r.row_id} className="flex items-start gap-2 px-3 py-2" style={{ minHeight: 44 }}>
                    <div className="flex-1 min-w-0">
                      <button type="button" onClick={() => open(r)}
                        className={`text-left text-base font-medium hover:underline focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm ${r.is_active ? 'text-blue-700 dark:text-blue-300' : 'text-slate-500 dark:text-slate-400 italic'}`}>
                        {r.display_name || '(unnamed)'}{!r.is_active && ' (archived)'}
                      </button>
                      {r.details && (
                        <p className="text-sm text-slate-600 dark:text-slate-300 truncate">
                          {r.details.map(d => `${d.label}: ${detailText(d)}`).join(' · ')}
                        </p>
                      )}
                      {(rollupsByRow.get(r.row_id) ?? []).map(d => (
                        <p key={`${d.row_id}-${d.column_name}`} className={`text-sm font-medium ${(d.daysUntil ?? 0) < 0 ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}`}>
                          {rollupText(d)}
                        </p>
                      ))}
                    </div>
                    <button type="button" aria-label={`Unlink ${r.display_name}`}
                      onClick={() => void unlinkRecords(block.type.id, block.direction, rowId, r.row_id, r.display_name)}
                      className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                      <X className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
              {long && (
                <div className="flex flex-wrap items-center gap-2">
                  <SecondaryButton size="compact" onClick={() => setShowingAll(prev => {
                    const next = new Set(prev)
                    if (all) next.delete(key); else next.add(key)
                    return next
                  })}>
                    {all ? `Show only ${LINKED_SHOWN}` : `Show all ${block.records.length}`}
                  </SecondaryButton>
                  <SecondaryButton size="compact" title="Change the order" onClick={() => changePrefs(key, { order: order === 'newest' ? 'az' : 'newest' })}>
                    {order === 'newest' ? 'Order: newest first' : 'Order: A to Z'}
                  </SecondaryButton>
                  {!all && <span className="text-sm text-slate-500 dark:text-slate-400">Showing {LINKED_SHOWN} of {block.records.length}</span>}
                </div>
              )}
              </>
            )}
          </section>
        )
      })}
    </div>
  )
}
