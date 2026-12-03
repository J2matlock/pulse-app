/**
 * After a rename (a column, a link's name, a list, a choice or stage, a note
 * type), main changes what named the old name and says so here
 * (IPC.RENAME_FOLLOWED, rename-follow.ts). When everything followed, a toast
 * says where; when something might mean another list's thing of the same
 * name, it's listed with "Fix them" and "Leave them", never silently left.
 * The rename's own Undo puts all of it back. Mounted once in App.tsx.
 */
import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import { FOLLOWER_WORDS, followedMessage, followedWords, leftTitle, type RenameNotice as Notice } from '../../../shared/renameFollow'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'

function isNotice(v: unknown): v is Notice {
  const n = v as Partial<Notice> | null
  return !!n && typeof n.token === 'string' && typeof n.from === 'string' && typeof n.to === 'string' && Array.isArray(n.followed) && Array.isArray(n.left)
}

export function RenameLeftDialog({ notice, onClose }: { notice: Notice; onClose: () => void }): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function fix() {
    setBusy(true)
    const res = await safeInvoke(IPC.RENAME_FIX, notice.token)
    setBusy(false)
    if (!res.ok) { setError(friendlyError(res.error, "We couldn't change them — try again")); return }
    const n = res.data.fixed
    toast.success(n > 0 ? `Changed ${n === 1 ? 'it' : `all ${n}`} to “${notice.to}”.` : 'They were changed already.')
    onClose()
  }
  return (
    <Dialog open onClose={onClose} title={leftTitle(notice)} size="lg" data-testid="rename-left-dialog"
      description={notice.followed.length
        ? `“${notice.from}” is now “${notice.to}”, and Pulse changed it in ${followedWords(notice.followed)} too. These still say “${notice.from}”:`
        : `“${notice.from}” is now “${notice.to}”. These still say “${notice.from}”:`}
      footer={<>
        <SecondaryButton onClick={onClose}>Leave them</SecondaryButton>
        <PrimaryButton disabled={busy} onClick={() => void fix()}>Fix them</PrimaryButton>
      </>}>
      <ul className="space-y-2 text-base" data-testid="rename-left-list">
        {notice.left.map(l => (
          <li key={`${l.kind}:${l.id}`} className="text-slate-800 dark:text-slate-100">
            <span className="font-medium">{FOLLOWER_WORDS[l.kind][0].replace(/^./, c => c.toUpperCase())} “{l.name}”</span>
            <span className="block text-slate-600 dark:text-slate-300">{l.why}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-base text-slate-700 dark:text-slate-200">
        “Fix them” makes them use “{notice.to}” as well. “Leave them” keeps them as they are, so they go on meaning the other one. Undo puts everything back either way.
      </p>
      {error && <p role="alert" className="mt-3 text-base text-red-600 dark:text-red-400">{error}</p>}
    </Dialog>
  )
}

export function RenameNoticeHost(): React.ReactElement | null {
  const [shown, setShown] = useState<Notice | null>(null)
  useEffect(() => window.api.on(IPC.RENAME_FOLLOWED, (n: unknown) => {
    if (!isNotice(n)) return
    if (n.left.length) setShown(n)
    else if (n.followed.length) toast.success(followedMessage(n), { id: 'rename-followed' })
  }), [])
  return shown ? <RenameLeftDialog notice={shown} onClose={() => setShown(null)} /> : null
}
