import React, { useState, useRef, useEffect } from 'react'
import { Copy, Printer } from 'lucide-react'
import toast from 'react-hot-toast'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { copyText } from '../../hooks/useCopyFeedback'
import { PRODUCT_NAME } from '../../../shared/constants'

interface RecoveryKeyDisplayModalProps {
  open: boolean
  recoveryKey: string
  onClose: () => void
}

export function RecoveryKeyDisplayModal({ open, recoveryKey, onClose }: RecoveryKeyDisplayModalProps): React.ReactElement | null {
  const [saved, setSaved] = useState(false)
  // Done was clicked before the box was ticked: say so instead of a silent, full-colour
  // button that does nothing (UX-A-05)
  const [needTick, setNeedTick] = useState(false)
  const printTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const savedRef = useRef<HTMLInputElement>(null)

  const printFrame = useRef<HTMLIFrameElement | null>(null)

  function removePrintCard() {
    clearTimeout(printTimerRef.current)
    printFrame.current?.remove()
    printFrame.current = null
  }

  // A previous key's confirmation must never count for a new key. The print
  // frame lives outside React's tree, including when a lock unmounts us.
  useEffect(() => {
    setSaved(false)
    setNeedTick(false)
    return removePrintCard
  }, [open, recoveryKey])

  async function handleCopy() {
    // copyText says so itself when the copy didn't happen
    // Short-lived: it shouldn't still be in the corner on the next screen (UX-A-31)
    if (await copyText(recoveryKey)) toast.success('Recovery key copied', { duration: 3000 })
  }

  function handleDone() {
    if (!saved) {
      setNeedTick(true)
      savedRef.current?.focus()
      return
    }
    onClose()
  }

  function handlePrint() {
    removePrintCard()
    try {
      const iframe = document.createElement('iframe')
      printFrame.current = iframe
      iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0'
      iframe.tabIndex = -1
      iframe.setAttribute('aria-hidden', 'true')
      document.body.appendChild(iframe)

      const doc = iframe.contentDocument
      const win = iframe.contentWindow
      if (!doc || !win) throw new Error('Print window unavailable')
      doc.title = `${PRODUCT_NAME} — Recovery key`
      const style = doc.createElement('style')
      style.textContent = `
        body { font: 16px system-ui, sans-serif; padding: 2rem; text-align: center; }
        h1 { font-size: 20px; }
        .key { font: 24px monospace; letter-spacing: 2px; padding: 1rem; border: 2px dashed #555; overflow-wrap: anywhere; }
      `
      doc.head.appendChild(style)
      const title = doc.createElement('h1')
      title.textContent = doc.title
      const key = doc.createElement('p')
      key.className = 'key'
      key.textContent = recoveryKey
      const advice = doc.createElement('p')
      advice.textContent = 'This key can unlock your data. Store it in a safe place away from the computer you use for Pulse.'
      doc.body.replaceChildren(title, key, advice)
      win.focus()
      win.print()
      // Electron may return while its print dialog is still opening.
      if (iframe.isConnected) printTimerRef.current = setTimeout(removePrintCard, 5000)
    } catch {
      removePrintCard()
      toast.error("We couldn't print — copy the key instead")
    }
  }

  // Not dismissible: the only way out is Done, after ticking that the key is saved
  return (
    <Dialog open={open} onClose={handleDone} dismissible={false} title="Your recovery key" size="lg"
      description="Write this down or print it. You'll need it if you forget your password."
      footer={<div className="w-full">
        <PrimaryButton onClick={handleDone} className="w-full">
          Done
        </PrimaryButton>
        {needTick && (
          <p id="recovery-key-need-tick" role="alert" className="mt-3 text-base text-red-700 dark:text-red-300">
            Tick “I have saved this recovery key somewhere safe” first.
          </p>
        )}
      </div>}>
      <div className="bg-slate-100 dark:bg-slate-700 rounded-lg p-4 mb-4 text-center select-all">
        <span className="[overflow-wrap:anywhere] font-mono text-2xl tracking-widest text-slate-900 dark:text-slate-100">
          {recoveryKey}
        </span>
      </div>

      <div className="bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 rounded-lg p-3 mb-6">
        <p className="text-amber-800 dark:text-amber-300 text-base leading-relaxed">
          This key will not be shown again. Store it somewhere safe — a lockbox, a password manager, or a printed card in a secure location.
        </p>
      </div>

      <div className="flex flex-wrap gap-3 mb-6">
        <SecondaryButton onClick={() => void handleCopy()} className="min-w-fit flex-1" icon={<Copy className="w-4 h-4" />}>
          Copy
        </SecondaryButton>
        <SecondaryButton onClick={handlePrint} className="min-w-fit flex-1" icon={<Printer className="w-4 h-4" />}>
          Print a recovery card
        </SecondaryButton>
      </div>

      <label className="hit-44 flex items-center gap-3 cursor-pointer select-none">
        <input
          ref={savedRef}
          type="checkbox"
          checked={saved}
          onChange={e => { setSaved(e.target.checked); if (e.target.checked) setNeedTick(false) }}
          aria-describedby={needTick ? 'recovery-key-need-tick' : undefined}
          className="w-5 h-5 accent-blue-600 flex-shrink-0"
        />
        <span className="text-base text-slate-700 dark:text-slate-300">
          I have saved this recovery key somewhere safe
        </span>
      </label>
    </Dialog>
  )
}
