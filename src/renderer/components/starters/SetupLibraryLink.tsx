import React, { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { SETUP_LIBRARY_URL } from '../../../shared/help/catalog'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { SecondaryButton } from '../ui/Button'

/** Viewing a help answer or opening setup never launches the browser. */
export function SetupLibraryLink({ page }: { page?: string }): React.ReactElement {
  const [failed, setFailed] = useState(false)
  const address = page ?? SETUP_LIBRARY_URL
  async function openPage(): Promise<void> {
    const result = await safeInvoke(IPC.APP_OPEN_EXTERNAL, address)
    setFailed(!result.ok)
  }
  return (
    <div className="space-y-2">
      <SecondaryButton size="compact" icon={<ExternalLink className="w-4 h-4" />}
        title="Opens baringasoft.com in your browser" onClick={() => void openPage()}>
        {page ? 'View free setup online' : 'Browse free setups online'}
      </SecondaryButton>
      {failed && (
        <p role="alert" className="text-base text-red-700 dark:text-red-300">
          Pulse couldn’t open your browser. Copy this address into it instead.{' '}
          <span className="select-text break-all">{address}</span>
        </p>
      )}
    </div>
  )
}
