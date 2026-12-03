import React, { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { SecondaryButton } from '../ui/Button'

/** Settings → Profile fields a document asked for that are blank (main's ResolveResult.empty) */
export type EmptyProfileField = 'name' | 'title' | 'org' | 'phone' | 'email'

/** A placeholder that can't be filled in, with why (main's ResolveResult.problems: tables of linked records) */
export interface PlaceholderProblem { placeholder: string; message: string }

const FIELD_WORDS: Record<EmptyProfileField, string> = {
  name: 'name', title: 'title', org: 'organization', phone: 'phone number', email: 'email',
}

const FIELD_LABELS: Record<EmptyProfileField, string> = {
  org: 'Business or organization name',
  name: 'Your name',
  phone: 'Phone number',
  email: 'Email address',
  title: 'Title or role',
}

const FIELD_SETTING_KEYS: Record<EmptyProfileField, string> = {
  org: 'profile_org',
  name: 'profile_name',
  phone: 'profile_phone',
  email: 'profile_email',
  title: 'profile_title',
}

/** The text main leaves where a blank profile field goes (main/placeholders.ts MY_FIELDS) */
export const PROFILE_HOLES: Record<EmptyProfileField, string> = {
  name: '[your name]', title: '[your title]', org: '[your organization]', phone: '[your phone]', email: '[your email]',
}

/** The profile details just saved put into a letter's holes, so whatever else was changed in it stays */
export function fillProfileHoles(text: string, saved: Partial<Record<EmptyProfileField, string>>): string {
  let out = text
  for (const field of Object.keys(saved) as EmptyProfileField[]) {
    const value = saved[field]
    if (value) out = out.split(PROFILE_HOLES[field]).join(value)
  }
  return out
}

/** "name, title and organization" */
function listWords(fields: EmptyProfileField[]): string {
  const words = fields.map(f => FIELD_WORDS[f])
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** Open Settings → Profile, where the blanks are filled in (no router needed: dialogs render anywhere) */
function openProfileSettings(): void {
  window.location.hash = '#/settings?tab=profile'
}

/**
 * What a filled-in document couldn't say (W10 §3, C-05): placeholders that
 * matched nothing are left in the text as typed; profile fields that are blank
 * show as "[your name]" with an inline quick-fill form (when onProfileSaved is
 * provided) or a link to Settings → Profile.
 */
export function UnknownPlaceholders({ unknown, empty = [], problems = [], onProfileSaved }: {
  unknown: string[]
  empty?: EmptyProfileField[]
  problems?: PlaceholderProblem[]
  /** The details saved, by field: the caller fills them into its text (never filling it in again from scratch, which loses edits) */
  onProfileSaved?: (saved: Partial<Record<EmptyProfileField, string>>) => void
}): React.ReactElement | null {
  const [draft, setDraft] = useState<Partial<Record<EmptyProfileField, string>>>({})
  const [saving, setSaving] = useState(false)

  // Those with a reason are said with it, one line each; the rest are listed together
  const explained = new Set(problems.map(p => p.placeholder))
  const plain = unknown.filter(u => !explained.has(u))
  if (plain.length === 0 && empty.length === 0 && problems.length === 0) return null
  const line = 'flex items-start gap-2 text-base text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2'

  async function saveInlineProfile() {
    const entries = empty
      .map(f => [f, (draft[f] ?? '').trim()] as const)
      .filter(([, v]) => v.length > 0)
    if (entries.length === 0) return
    setSaving(true)
    try {
      const results = await Promise.all(entries.map(([f, v]) => safeInvoke(IPC.SETTINGS_UPDATE, FIELD_SETTING_KEYS[f], v)))
      if (results.some(r => !r.ok)) {
        toast.error("We couldn't save your details — try again.")
        return
      }
      toast.success('Saved to your profile and updated the letter.')
      onProfileSaved?.(Object.fromEntries(entries))
    } finally {
      setSaving(false)
    }
  }

  const hasDraft = empty.some(f => (draft[f] ?? '').trim().length > 0)

  return (
    <>
      {empty.length > 0 && (
        <div role="status" className="text-base text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2 space-y-2">
          <p className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-1 flex-shrink-0" aria-hidden="true" />
            <span>
              Your {listWords(empty)} {empty.length === 1 ? 'is' : 'are'} blank, so the text shows {empty.length === 1 ? 'a hole' : 'holes'} like "{PROFILE_HOLES[empty[0]!]}" —{' '}
              {onProfileSaved ? (
                'fill it in below to update this letter right away (saved for future letters too).'
              ) : (
                <>
                  <button type="button" onClick={openProfileSettings}
                    className="hit-44 underline text-amber-900 dark:text-amber-200 rounded-sm focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                    add {empty.length === 1 ? 'it' : 'them'} in Settings → Profile
                  </button>
                  {' '}so letters are signed.
                </>
              )}
            </span>
          </p>
          {onProfileSaved && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pl-6" data-testid="inline-profile-quickfill">
              {empty.map(f => (
                <label key={f} className="block">
                  <span className="block text-sm font-medium text-amber-900 dark:text-amber-200 mb-1">{FIELD_LABELS[f]}</span>
                  <input
                    type={f === 'email' ? 'email' : f === 'phone' ? 'tel' : 'text'}
                    className="input w-full bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    value={draft[f] ?? ''}
                    onChange={e => setDraft(prev => ({ ...prev, [f]: e.target.value }))}
                    placeholder={FIELD_LABELS[f]}
                  />
                </label>
              ))}
              <div className="sm:col-span-2 flex flex-wrap items-center gap-3 pt-1">
                <SecondaryButton size="compact" disabled={!hasDraft || saving} onClick={() => void saveInlineProfile()}>
                  {saving ? 'Saving…' : 'Save & fill in letter'}
                </SecondaryButton>
                <button
                  type="button"
                  onClick={openProfileSettings}
                  className="hit-44 text-sm underline text-amber-900 dark:text-amber-200 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
                >
                  add {empty.length === 1 ? 'it' : 'them'} in Settings → Profile
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {plain.length > 0 && (
        <p role="status" className={line}>
          <AlertTriangle className="w-4 h-4 mt-1 flex-shrink-0" aria-hidden="true" />
          <span>
            {plain.length === 1 ? "This placeholder wasn't recognized, so it's left as typed: " : "These placeholders weren't recognized, so they're left as typed: "}
            <span className="font-mono">{plain.join(', ')}</span>
          </span>
        </p>
      )}
      {problems.map(p => (
        <p key={p.placeholder} role="status" className={line}>
          <AlertTriangle className="w-4 h-4 mt-1 flex-shrink-0" aria-hidden="true" />
          <span>
            {"A table couldn't be filled in, so it's left as typed. "}{p.message}{' '}
            <span className="font-mono break-all">{p.placeholder}</span>
          </span>
        </p>
      ))}
    </>
  )
}
