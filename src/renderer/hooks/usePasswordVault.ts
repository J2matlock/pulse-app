import { useEffect, useState } from 'react'
import { IPC } from '../../shared/ipc-channels'
import { toPlatform, type Platform } from '../utils/platformText'
import { safeInvoke } from '../utils/safeInvoke'

interface VaultStatus {
  platform: Platform | null
  available: boolean | null
}

/** Check again on each visit. A keyring can be unlocked after Pulse starts. */
export function usePasswordVault(): VaultStatus | null {
  const [status, setStatus] = useState<VaultStatus | null>(null)
  useEffect(() => {
    let active = true
    void safeInvoke(IPC.APP_GET_INFO, 'password-vault').then(result => {
      if (!active) return
      const info = result.ok ? result.data : null
      setStatus({ platform: toPlatform(info?.platform), available: info?.passwordVaultAvailable ?? null })
    })
    return () => { active = false }
  }, [])
  return status
}
