/** Cloud-sync folders corrupt live SQLite databases (and copy client data off the computer). */
const CLOUD_SYNC_FOLDERS = ['OneDrive', 'Dropbox', 'Google Drive', 'iCloud', 'Box Sync', 'pCloud']

/** The cloud service whose folder contains `path`, or null. */
export function detectCloudSyncService(path: string): string | null {
  const lower = path.toLowerCase()
  return CLOUD_SYNC_FOLDERS.find(name => lower.includes(name.toLowerCase())) ?? null
}

/**
 * Portable Windows PULSE.exe keeps PulseData next to the exe. If someone runs
 * PULSE.exe straight out of Downloads or a Windows Temp / zip-extract folder,
 * cleanup tools or moving PULSE.exe alone can strand or delete their records.
 * Restricted to Windows drive paths containing \PulseData so Linux /tmp test
 * directories never trigger false warnings.
 */
export function detectUnsafeWindowsFolder(path: string): 'Downloads' | 'Temp' | null {
  if (!/^[a-zA-Z]:[\\/]/.test(path) || !/[\\/]PulseData(?:[\\/]|$)/i.test(path)) return null
  if (/[\\/]Downloads(?:[\\/][^\\/]+)?[\\/]PulseData(?:[\\/]|$)/i.test(path)) return 'Downloads'
  if (/(?:[\\/]AppData[\\/]Local[\\/]Temp|[\\/]Windows[\\/]Temp|[\\/]INetCache)[\\/].*[\\/]PulseData(?:[\\/]|$)/i.test(path)) return 'Temp'
  return null
}
