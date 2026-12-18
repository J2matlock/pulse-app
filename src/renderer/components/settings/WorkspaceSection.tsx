import React, { useState } from 'react'
import toast from 'react-hot-toast'
import { Share2, FolderOpen, EyeOff, Eye } from 'lucide-react'
import { Toggle } from '../ui/Toggle'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { useEverydayModeStore } from '../../stores/everydayModeStore'
import { FeaturesSection } from './FeaturesSection'
import { ApplyStarterDialog } from '../starters/ApplyStarterDialog'
import { useTemplateFile } from '../starters/openTemplateFile'
import { useVocab } from '../../hooks/useVocab'
import { WordsEditor } from './WordsEditor'
import { MoreSettings } from './MoreSettings'
import { friendlyError } from '../../utils/friendlyError'
import { useMadeFor, useTemplateSources, describeSource } from '../starters/useMadeFor'

/**
 * Settings → Workspace (W01 §6): words, feature switches, adding lists from
 * a template file, and saving your own setup as one.
 */
export function WorkspaceSection(): React.ReactElement {
  const { t } = useVocab(null)
  const templateFile = useTemplateFile()
  const madeFor = useMadeFor()
  const sources = useTemplateSources()
  const [busy, setBusy] = useState(false)
  const everydayMode = useEverydayModeStore(s => s.everydayMode)
  const setEverydayMode = useEverydayModeStore(s => s.setEverydayMode)

  async function toggleEverydayMode() {
    const next = !everydayMode
    const ok = await setEverydayMode(next)
    if (!ok) {
      toast.error("Couldn't save Everyday mode. Try again.")
      return
    }
    toast.success(next
      ? "Everyday mode is on — setup tools are hidden so they aren't changed by accident."
      : 'Everyday mode is off — setup tools are showing again.')
  }

  async function exportSetup() {
    setBusy(true)
    try {
      const r = await safeInvoke(IPC.WORKSPACE_EXPORT_TEMPLATE)
      if (!r.ok) toast.error(friendlyError(r.error))
      else if (r.data) {
        toast.success(`Saved your setup without your ${t('record', { many: true })} or ${t('activity', { many: true })}. Anyone with the file can read the setup. Check it before sharing.`)
        // What a template file has no place for, so nobody is surprised on the other computer
        if (r.data.leftOut.length) toast(`Not in the file:\n${r.data.leftOut.join('\n')}`, { duration: 15000 })
      }
    } finally { setBusy(false) }
  }

  return (
    <div className="space-y-8">
      <section
        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-4 space-y-2"
        aria-labelledby="everyday-mode-heading"
        data-testid="everyday-mode-section"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 flex-1 min-w-[16rem]">
            <h2 id="everyday-mode-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              {everydayMode ? <EyeOff className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" /> : <Eye className="w-5 h-5 text-slate-500" aria-hidden="true" />}
              Everyday mode (hide setup tools)
            </h2>
            <p className="text-base text-slate-600 dark:text-slate-300">
              Hides the tools that change your setup (columns, {t('list', { many: true })}, rules, forms, templates, words and features) so day-to-day work of entering {t('record', { many: true })}, filling in forms and printing letters doesn&apos;t change it by accident.
            </p>
            <p className="text-base text-slate-600 dark:text-slate-300">
              It isn&apos;t a lock: anyone using Pulse can switch it off again.
            </p>
          </div>
          <Toggle
            checked={everydayMode}
            onChange={() => void toggleEverydayMode()}
            labelId="everyday-mode-heading"
            data-testid="everyday-mode-toggle"
          />
        </div>
      </section>
      {everydayMode && (
        <p className="text-base text-slate-700 dark:text-slate-200" data-testid="workspace-everyday-hidden">
          Words, features and template files are hidden while Everyday mode is on.
        </p>
      )}
      {/* Setup, hidden in Everyday mode; sharing a copy of it below changes nothing */}
      {!everydayMode && (<>
      <WordsEditor />
      <div className="pt-6 border-t border-slate-200 dark:border-slate-700">
        <FeaturesSection />
      </div>
      <section className="space-y-2 pt-6 border-t border-slate-200 dark:border-slate-700" aria-labelledby="add-from-file">
        <h2 id="add-from-file" className="text-xl font-semibold text-slate-800 dark:text-slate-100">Add {t('list', { many: true })} from a template file</h2>
        <p className="text-base text-slate-600 dark:text-slate-300">
          Open a .pulse file to preview its {t('list', { many: true })}, columns and deadline rules. Check the words, features, “Made for” name and license terms. They can affect the whole workspace.
        </p>
        {madeFor && <p className="text-base text-slate-700 dark:text-slate-200" data-testid="workspace-made-for">This setup was made for {madeFor}</p>}
        {sources.map(src => <p key={src.id} className="text-base text-slate-700 dark:text-slate-200" data-testid="workspace-template-version">{describeSource(src)}</p>)}
        <p className="text-base text-slate-600 dark:text-slate-300">
          Got a newer version of your template? Choose "Update this setup…" to review the changes. Your entries stay in place. Updated rules can change calculated deadlines.
        </p>
        <button type="button" className="btn-secondary inline-flex items-center gap-2" disabled={templateFile.busy} onClick={() => void templateFile.open()}>
          <FolderOpen className="w-4 h-4" aria-hidden="true" />
          Open a template file…
        </button>
      </section>
      </>)}
      {/* Team leads share a setup; most people never do (Q1c) */}
      <div className="pt-6 border-t border-slate-200 dark:border-slate-700">
        <MoreSettings changed={false} data-testid="workspace-more">
          <section className="space-y-2" aria-labelledby="share-setup">
            <h2 id="share-setup" className="text-xl font-semibold text-slate-800 dark:text-slate-100">Share my whole setup</h2>
            <p className="text-base text-slate-600 dark:text-slate-300">
              Save your {t('list', { many: true })}, columns, choices, deadline rules, checklists, forms, letters, saved reports, help notes and words as a template file a coworker can open.
              It leaves out your {t('record', { many: true })} and {t('activity', { many: true })}. Anyone with the file can read the setup, including any “Made for” name and license terms. Check letters, help notes and dropdown choices for private details before sharing.
              {madeFor && ` It still says it was made for ${madeFor}.`}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary inline-flex items-center gap-2" disabled={busy} onClick={() => void exportSetup()}>
                <Share2 className="w-4 h-4" aria-hidden="true" />
                Save my setup as a template file…
              </button>
            </div>
          </section>
        </MoreSettings>
      </div>
      {templateFile.opened && !everydayMode && <ApplyStarterDialog mode="add" initial={templateFile.opened} onClose={templateFile.close} />}
    </div>
  )
}
