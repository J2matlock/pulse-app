/**
 * "Link to another list" (W04 §7.1): pick the other list, name both sides,
 * say how many each can have (including 1-to-many from either list), preview
 * both tables live, optionally add a count rollup on the "one" side, and save.
 */
import React, { useEffect, useState } from 'react'
import { ArrowLeftRight, Link2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { Cardinality, LinkType } from '../../../shared/links'
import { safeInvoke } from '../../utils/safeInvoke'
import { Dialog } from '../ui/Dialog'
import { DangerButton, PrimaryButton, SecondaryButton } from '../ui/Button'
import { useVocab, useVocabByList } from '../../hooks/useVocab'
import { useGridStore } from '../../stores/gridStore'
import { useLinkStore } from '../../stores/linkStore'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { friendlyError } from '../../utils/friendlyError'
import { ExplainOptions } from '../help/ExplainOptions'

const label = 'block text-base font-semibold text-slate-800 dark:text-slate-100 mb-1'
const NEW_LIST_TARGET = -1

type UiCardinality = Cardinality | 'one_to_many'

type Props =
  | { mode: 'create'; gridId: number; initialForwardName?: string; onClose: () => void }
  | { mode: 'edit'; type: LinkType; onClose: () => void }

async function afterChange(): Promise<void> {
  await useLinkStore.getState().load()
  const gridId = useGridStore.getState().activeGridId
  if (gridId) await useGridStore.getState().loadGrid(gridId)
}

export function LinkSetupDialog(props: Props): React.ReactElement {
  const grids = useGridStore(s => s.grids)
  const { t } = useVocab(null)
  const wordsFor = useVocabByList()
  const editing = props.mode === 'edit' ? props.type : null
  const initialForward = props.mode === 'create' ? props.initialForwardName?.trim() ?? '' : ''
  const thisGridId = editing ? editing.from_grid_id : (props as { gridId: number }).gridId
  const otherGridId = grids.find(g => g.id !== thisGridId)?.id ?? null
  const [targetId, setTargetId] = useState<number | null>(editing?.to_grid_id ?? otherGridId ?? NEW_LIST_TARGET)
  const [newListName, setNewListName] = useState('')
  const creatingNewList = !editing && targetId === NEW_LIST_TARGET
  const [forward, setForward] = useState(editing?.label_forward ?? initialForward)
  const [backward, setBackward] = useState(editing?.label_backward ?? '')
  const [touched, setTouched] = useState({ forward: !!editing || initialForward.length > 0, backward: !!editing })
  const [cardinality, setCardinality] = useState<UiCardinality>(editing?.cardinality ?? 'many_to_one')
  const [showOnOther, setShowOnOther] = useState(true)
  const [logChanges, setLogChanges] = useState(true)
  const [addRollupCount, setAddRollupCount] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null)

  const thisWords = wordsFor(thisGridId)
  const targetWords = wordsFor(creatingNewList ? null : targetId)
  const thisName = grids.find(g => g.id === thisGridId)?.name ?? editing?.from_grid_name ?? ''
  const targetName = creatingNewList
    ? (newListName.trim() || `New ${t('list')}`)
    : (grids.find(g => g.id === targetId)?.name ?? editing?.to_grid_name ?? '')

  // Suggested names follow the chosen list and direction until someone types their own
  const suggestForward = creatingNewList && newListName.trim()
    ? newListName.trim()
    : cardinality === 'one_to_many'
      ? targetWords('record', { many: true, cap: true })
      : targetWords('record', { cap: true })
  const suggestBackward = cardinality === 'one_to_many'
    ? thisWords('record', { cap: true })
    : thisWords('record', { many: true, cap: true })
  useEffect(() => {
    if (!touched.forward) setForward(suggestForward)
    if (!touched.backward) setBackward(suggestBackward)
  }, [suggestForward, suggestBackward, touched])

  const one = thisWords('record'), many = thisWords('record', { many: true })
  const tOne = targetWords('record'), tMany = targetWords('record', { many: true })
  const choices: Array<{ value: UiCardinality; text: string; hint: string }> = [
    {
      value: 'many_to_one',
      text: `Each ${one} has one ${tOne}; ${targetWords('record', { article: true })} can have several ${many}`,
      hint: `Best when each ${one} belongs to a single ${tOne}`,
    },
    ...(!editing ? [{
      value: 'one_to_many' as const,
      text: `One ${one} has several ${tMany}; each ${tOne} belongs to one ${one}`,
      hint: `Best when one ${one} owns or tracks multiple ${tMany}`,
    }] : []),
    {
      value: 'many_to_many',
      text: `Each ${one} can have several ${tMany}, and each ${tOne} several ${many}`,
      hint: 'Either side can link to several on the other side',
    },
    {
      value: 'one_to_one',
      text: `Each ${one} has one ${tOne}, and each ${tOne} one ${one}`,
      hint: 'One-to-one pair',
    },
  ]

  const thisBadge = cardinality === 'many_to_one' || cardinality === 'one_to_one' ? `Picks 1 ${tOne}` : `Links several ${tMany}`
  const targetBadge = cardinality === 'one_to_many' || cardinality === 'one_to_one' ? `Picks 1 ${one}` : `Links several ${many}`
  const parentSideName = cardinality === 'one_to_many' ? thisName : cardinality === 'many_to_one' ? targetName : null
  const childCountLabel = cardinality === 'one_to_many'
    ? `${targetWords('record', { many: true, cap: true })} count`
    : `${thisWords('record', { many: true, cap: true })} count`

  async function save() {
    if (!targetId || !forward.trim() || !backward.trim()) return
    if (creatingNewList && !newListName.trim()) return
    setSaving(true)
    try {
      let resolvedTargetId = targetId
      if (creatingNewList) {
        const created = await safeInvoke(IPC.GRID_CREATE, newListName.trim())
        if (!created.ok) { toast.error(friendlyError(created.error)); return }
        resolvedTargetId = created.data
        await useGridStore.getState().loadGridList()
        setTargetId(created.data)
      }
      const reversed = !editing && cardinality === 'one_to_many'
      const savedCardinality: Cardinality = reversed ? 'many_to_one' : (cardinality as Cardinality)
      const input = reversed
        ? { from_grid_id: resolvedTargetId, to_grid_id: thisGridId, label_forward: backward, label_backward: forward, cardinality: savedCardinality }
        : { from_grid_id: thisGridId, to_grid_id: resolvedTargetId, label_forward: forward, label_backward: backward, cardinality: savedCardinality }

      const res = editing
        ? await safeInvoke(IPC.LINK_TYPE_SAVE, { ...input, id: editing.id, to_grid_id: editing.to_grid_id })
        : await safeInvoke(IPC.LINK_SETUP, input, { showOnOther: reversed ? true : showOnOther, logChanges })
      if (!res.ok) { toast.error(friendlyError(res.error)); return }

      // A new link answers with { type, columnIds }: the count column counts that link type
      if (!editing && addRollupCount && (cardinality === 'many_to_one' || cardinality === 'one_to_many') && 'type' in res.data) {
        const parentGridId = reversed ? thisGridId : resolvedTargetId
        const summaryConfig = JSON.stringify({
          summary: { link_type_id: res.data.type.id, direction: 'backward', show: 'count' },
        })
        const col = await safeInvoke(IPC.COLUMN_CREATE, parentGridId, childCountLabel, 'summary', summaryConfig)
        // The link is already made, so the dialog still closes; saying so keeps a second Save from adding it twice
        if (!col.ok) toast.error(`The link is set up, but we couldn't add the “${childCountLabel}” column. ${friendlyError(col.error)}`)
      }

      await afterChange()
      props.onClose()
    } finally { setSaving(false) }
  }

  async function askDelete() {
    if (!editing) return
    const res = await safeInvoke(IPC.LINK_TYPE_COUNT, editing.id)
    setConfirmDelete(res.ok ? res.data : 0)
  }

  async function remove() {
    if (!editing) return
    const res = await safeInvoke(IPC.LINK_TYPE_DELETE, editing.id)
    setConfirmDelete(null)
    if (!res.ok) { toast.error(friendlyError(res.error)); return }
    await afterChange()
    props.onClose()
  }

  return (
    <>
    <Dialog open onClose={props.onClose} size="lg" title={editing ? 'Link settings' : `Link to another ${t('list')}`}
      icon={<Link2 className="w-5 h-5 mt-3 text-slate-700 dark:text-slate-200" aria-hidden="true" />}
      footer={<>
        {editing && <DangerButton className="mr-auto" onClick={() => void askDelete()}>Remove this link…</DangerButton>}
        <SecondaryButton onClick={props.onClose}>Cancel</SecondaryButton>
        <PrimaryButton disabled={saving || !targetId || (creatingNewList && !newListName.trim()) || !forward.trim() || !backward.trim()} onClick={() => void save()}>
          {editing ? 'Save' : 'Add link'}
        </PrimaryButton>
      </>}>
      <ExplainOptions topic="link-setup" className="mb-3" />
      <div className="space-y-4">
        {editing ? (
          <p className="text-base text-slate-600 dark:text-slate-300">Between {editing.from_grid_name} and {editing.to_grid_name}.</p>
        ) : (
          <div className="space-y-2">
            <label className="block">
              <span className={label}>Link {thisName} to</span>
              <select className="input w-full" value={targetId ?? ''} onChange={e => setTargetId(Number(e.target.value) || null)}>
                {grids.map(g => <option key={g.id} value={g.id}>{g.id === thisGridId ? `${g.name} (this ${t('list')})` : g.name}</option>)}
                <option value={NEW_LIST_TARGET}>+ Make a new {t('list')} to link…</option>
              </select>
            </label>
            {creatingNewList && (
              <label className="block">
                <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                  New {t('list')} name
                </span>
                <input
                  type="text"
                  className="input w-full"
                  maxLength={60}
                  placeholder="e.g. Payments, Visits, or Equipment"
                  value={newListName}
                  onChange={e => setNewListName(e.target.value)}
                  autoFocus
                />
              </label>
            )}
          </div>
        )}

        {/* Live two-table preview so users can see exactly what columns appear on each list */}
        {targetId && (
          <div
            data-testid="link-visual-preview"
            className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 p-3"
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300 mb-2">
              Preview — columns that will connect
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2">
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2">
                <p className="text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 truncate">{thisName}</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                  Column: {forward.trim() || '…'}
                </p>
                <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200">
                  {thisBadge}
                </span>
              </div>
              <ArrowLeftRight className="w-4 h-4 text-blue-500 mx-auto hidden sm:block" aria-hidden="true" />
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2">
                <p className="text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 truncate">{targetName}</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                  Column: {backward.trim() || '…'}
                </p>
                <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                  {targetBadge}
                </span>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block">
            <span className={label}>Name on {thisName}</span>
            <input className="input w-full" maxLength={60} value={forward} onChange={e => { setForward(e.target.value); setTouched(x => ({ ...x, forward: true })) }} />
          </label>
          <label className="block">
            <span className={label}>Name on {targetName}</span>
            <input className="input w-full" maxLength={60} value={backward} onChange={e => { setBackward(e.target.value); setTouched(x => ({ ...x, backward: true })) }} />
          </label>
        </div>

        <fieldset className="space-y-2">
          <legend className={label}>How many can each have?</legend>
          {choices.map(c => (
            <div
              key={c.value}
              className={`rounded-lg border px-3 py-2 transition-colors ${
                cardinality === c.value
                  ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-slate-100'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50'
              }`}
            >
              <label className="flex items-start gap-2 text-base cursor-pointer" style={{ minHeight: 36 }}>
                <input type="radio" name="link-cardinality" className="mt-1 w-5 h-5 flex-shrink-0" checked={cardinality === c.value} onChange={() => setCardinality(c.value)} />
                <span>{c.text}</span>
              </label>
              <p className="text-xs text-slate-500 dark:text-slate-400 pl-8 mt-0.5">{c.hint}</p>
            </div>
          ))}
        </fieldset>

        {!editing && (
          <div>
            <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
              <input type="checkbox" className="w-5 h-5" checked={showOnOther} onChange={e => setShowOnOther(e.target.checked)} />
              Also show it as a column on {targetName}
            </label>
            {parentSideName && (
              <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                <input type="checkbox" className="w-5 h-5" checked={addRollupCount} onChange={e => setAddRollupCount(e.target.checked)} />
                Also add a count column (“{childCountLabel}”) on {parentSideName}
              </label>
            )}
            <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
              <input type="checkbox" className="w-5 h-5" checked={logChanges} onChange={e => setLogChanges(e.target.checked)} />
              Write {t('activity', { article: true })} on both when links change
            </label>
          </div>
        )}
      </div>
    </Dialog>

      {editing && (
        <ConfirmDialog open={confirmDelete !== null} destructive title="Remove this link?"
          message={`This removes ${confirmDelete ?? 0} link${confirmDelete === 1 ? '' : 's'} between ${editing.from_grid_name} and ${editing.to_grid_name}, and the columns that show them. The audit trail keeps the history.`}
          confirmLabel="Remove link" onConfirm={() => void remove()} onCancel={() => setConfirmDelete(null)} />
      )}
    </>
  )
}
