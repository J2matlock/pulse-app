import React, { useEffect, useRef, useState } from 'react'
import { ShieldCheck, Copy, Check, Printer } from 'lucide-react'
import toast from 'react-hot-toast'
import { OPENED_FILE } from '../../../shared/help/behavior'
import { PRODUCT_NAME } from '../../../shared/constants'
import { WINDOWS_BUILD_SIGNED } from '../../../shared/buildSigning'
import { IPC } from '../../../shared/ipc-channels'
import { useVocab } from '../../hooks/useVocab'
import { copyText } from '../../hooks/useCopyFeedback'
import { safeInvoke } from '../../utils/safeInvoke'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'

/**
 * HIPAA and FERPA side by side, for an agency and a school district alike
 * (persona study #10). It says only what Pulse does technically and leaves
 * the decision to the organization; it claims no compliance or certification.
 * New wording: the owner approves changes to it.
 */
export const REGULATION_TEXT = `Health and student privacy laws
- Health and social care (HIPAA): BaringaSoft never receives, stores or sends the data Pulse holds. A software maker with no access to the data is generally not a business associate, but your privacy or compliance officer decides whether a BAA is needed.
- Schools (FERPA): student records stay on your own computers. Pulse doesn't send them to BaringaSoft or anyone else.
- Pulse has no HIPAA or FERPA certification, and using it doesn't by itself make an organization compliant. Your compliance office makes the final call.`

/** The heading Settings → Profile's organization name replaces */
const ORG_JOB_HEADING = "What stays your organization's job"

/**
 * Plain-English security summary a worker can show (or paste to) their
 * supervisor or IT before using Pulse with {record} information.
 * Keep in sync with plans/security-review/security-at-a-glance.md.
 */
/** Contains {word} tokens; show it through useVocab().f */
export const SECURITY_SUMMARY_TEXT = `${PRODUCT_NAME} — security at a glance

Pulse is {a list} tracker that stores your work on one computer. It does not send your {record:many} to BaringaSoft.

Where the data lives
- Pulse stores {record:many} in an encrypted database. Some settings are separate. The password hint is visible on the lock screen.
- No account or telemetry. A sync service such as Google Drive or OneDrive can upload files in any folder it watches. Keep the live Pulse data folder outside synced folders. You can choose a synced folder for encrypted backups.
- A computer that used Pulse 1's attached documents may still hold those old files, unencrypted; Settings > Security says so and can remove them.

How it's protected
- Encrypted at rest with AES-256 (SQLCipher 4). Keep the password and optional recovery key separate from the computer and backups.
- Password of 12+ characters; common passwords are refused. The password unlocks an encryption key (wrapped with memory-hard scrypt and AES-256-GCM) that is never stored in readable form. Repeated wrong passwords pause unlocking, and the user is told about them at the next unlock.
- Locks itself after inactivity (never longer than 2 hours) and immediately when the computer sleeps or the screen locks. Pulse tries to empty the clipboard on lock (a clipboard history tool, like Windows' Win+V, keeps its own copies).
- A printable recovery key restores access if the password is forgotten. BaringaSoft cannot reset a password or supply a lost recovery key.
- Backups Pulse makes are encrypted. On a replacement computer, use the password or recovery key from when the backup was made.
- Files attached to {record:many} are stored inside the encrypted database and backed up with it. ${OPENED_FILE}
- If "keep running in the background" is on, closing the window locks Pulse (the database closes and the key is wiped) and it waits in the system tray. While locked, Pulse uses reminder counts and appointment times held in memory. Notifications can stay in the computer's notification history.
- Pulse keeps recent cell changes and versions of edited {activity:many}. After 15 minutes an entry can be voided (hidden and kept). This history is not a complete audit log.

What it connects to
- An optional check reads version information from GitHub over HTTPS. GitHub can see the IP address. Pulse sends no workspace contents. Turn this off in Settings > About.
- Direct Google Drive backup is not in Pulse 4.0. An earlier test sign-in is forgotten at the next unlock and Pulse asks Google to cancel access.
- Pulse is free and open source under the GNU GPL v3 (GPL-3.0-only), so your IT team can read every line of what it does: github.com/J2matlock/pulse-app
${WINDOWS_BUILD_SIGNED
  ? '- Windows builds are Authenticode-signed by BARINGASOFT LLC via Azure Trusted Signing. Every release also publishes SHA-256 checksums (SHA256SUMS.txt) alongside the public source code.'
  : '- Windows builds are not signed with a paid Microsoft certificate, so SmartScreen may warn on first run. Stop and verify the source and checksum against SHA256SUMS.txt. Ask your IT team if unsure.'}

${ORG_JOB_HEADING}
- The computer: OS login, full-disk encryption (BitLocker/FileVault), screen lock.
- Where exported PDFs and CSVs, and saved copies of attached files, are kept (these are not encrypted).

${REGULATION_TEXT}

Questions: baringasoft@tuta.com`

/** "Lincoln Elementary District's job", "Lincoln Public Schools' job" */
function orgPossessive(org: string): string {
  return /s$/i.test(org) ? `${org}'` : `${org}'s`
}

/** The summary with the organization's own name in place of "your organization", when there is one */
export function securitySummaryFor(text: string, org: string | null | undefined): string {
  const name = org?.trim()
  return name ? text.replace(ORG_JOB_HEADING, `What stays ${orgPossessive(name)} job`) : text
}

/**
 * One page at 12 pt black, through a hidden iframe like the recovery card
 * (Electron blocks window.open pop-ups). Built with textContent, never HTML
 * strings, because the organization name is the person's own text.
 */
function printSummary(text: string): HTMLIFrameElement | null {
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.left = '-9999px'
  iframe.style.top = '-9999px'
  iframe.style.width = '0'
  iframe.style.height = '0'
  document.body.appendChild(iframe)
  const doc = iframe.contentDocument || iframe.contentWindow?.document
  if (!doc) { document.body.removeChild(iframe); return null }
  doc.open()
  doc.write(`<!DOCTYPE html><html><head><title></title><style>
@page { margin: 0.6in; }
body { font-family: sans-serif; font-size: 12pt; line-height: 1.3; color: #000; margin: 0; }
h1 { font-size: 15pt; margin: 0 0 8pt; }
h2 { font-size: 12pt; margin: 10pt 0 2pt; }
p { margin: 0 0 6pt; }
ul { margin: 0; padding-left: 16pt; }
li { margin: 0 0 2pt; }
</style></head><body></body></html>`)
  doc.close()
  const [title = '', ...paragraphs] = text.split('\n\n')
  doc.title = title
  const add = (tag: string, content: string, parent: HTMLElement = doc.body): HTMLElement => {
    const el = doc.createElement(tag)
    el.textContent = content
    parent.appendChild(el)
    return el
  }
  add('h1', title)
  for (const p of paragraphs) {
    const [head = '', ...lines] = p.split('\n')
    if (lines.length === 0) { add('p', head); continue }
    add('h2', head)
    const ul = add('ul', '')
    for (const l of lines) add('li', l.replace(/^- /, ''), ul)
  }
  iframe.contentWindow?.focus()
  iframe.contentWindow?.print()
  return iframe
}

export function SecuritySummaryDialog({ open, onClose }: { open: boolean; onClose: () => void }): React.ReactElement | null {
  const { f } = useVocab(null)
  const [copied, setCopied] = useState(false)
  const [org, setOrg] = useState<string | null>(null)
  const printTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => { clearTimeout(printTimerRef.current) }, [])

  // Settings → Profile's organization, so the summary names who it's for
  useEffect(() => {
    if (!open) return
    let live = true
    void safeInvoke(IPC.SETTINGS_GET, 'profile_org').then(res => {
      if (live && res.ok && typeof res.data === 'string') setOrg(res.data)
    })
    return () => { live = false }
  }, [open])

  if (!open) return null

  const text = securitySummaryFor(f(SECURITY_SUMMARY_TEXT), org)

  async function copy() {
    if (!await copyText(text)) return
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  function handlePrint() {
    const iframe = printSummary(text)
    if (!iframe) { toast.error("We couldn't print. Copy the summary instead."); return }
    clearTimeout(printTimerRef.current)
    printTimerRef.current = setTimeout(() => { if (iframe.parentNode) iframe.parentNode.removeChild(iframe) }, 5000)
  }

  const [title, ...paragraphs] = text.split('\n\n')
  // The shared Dialog: Tab stays inside, Escape closes, and focus goes back to the button that opened it
  return (
    <Dialog open onClose={onClose} title={title} size="xl"
      icon={<ShieldCheck className="w-6 h-6 text-green-600 dark:text-green-400" aria-hidden="true" />}
      footer={<>
        <span className="text-sm text-slate-600 dark:text-slate-300 mr-auto">Print it, or paste it into an email to your supervisor or IT.</span>
        <SecondaryButton onClick={handlePrint}icon={<Printer className="w-4 h-4" />}>Print</SecondaryButton>
        <PrimaryButton onClick={() => void copy()} icon={copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}>
          {copied ? 'Copied' : 'Copy for my supervisor'}
        </PrimaryButton>
      </>}>
      <div className="space-y-4 text-base text-slate-700 dark:text-slate-200">
        {paragraphs.map((p, i) => {
          const [head, ...lines] = p.split('\n')
          return lines.length > 0 ? (
            <div key={i}>
              <p className="font-semibold text-slate-900 dark:text-slate-100">{head}</p>
              <ul className="mt-1 space-y-1">{lines.map((l, j) => <li key={j}>{l}</li>)}</ul>
            </div>
          ) : <p key={i}>{head}</p>
        })}
      </div>
    </Dialog>
  )
}
