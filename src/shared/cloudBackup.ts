/**
 * Shared types for opt-in direct Cloud Backup (Google Drive OAuth 2.0 PKCE)
 * and local synced cloud-folder detection. Only client-side AES-256 encrypted
 * `.pulse-backup` archives ever leave the computer.
 */

export type CloudBackupProvider = 'none' | 'google_drive'

export interface DetectedSyncFolder {
  /** Human-friendly service name: "Google Drive", "OneDrive", "Dropbox" */
  service: string
  /** Resolved folder path on disk */
  path: string
}

export interface CloudBackupStatus {
  provider: CloudBackupProvider
  /** Google Drive account/folder label when connected */
  accountLabel: string | null
  /** Whether a Google OAuth desktop Client ID is configured */
  googleClientConfigured: boolean
  /** An app key (client id/secret) typed into Pulse is still stored here, even with backup off */
  appKeySaved: boolean
  /** Automatic daily upload while Pulse is open */
  autoDaily: boolean
  lastUploadISO: string | null
  lastUploadBytes: number | null
  lastError: string | null
}

export interface ConnectGoogleInput {
  /** Optional Google Cloud Desktop OAuth Client ID (falls back to PULSE_GOOGLE_CLIENT_ID) */
  clientId?: string
  /** Optional Google Cloud Desktop OAuth Client Secret (falls back to PULSE_GOOGLE_CLIENT_SECRET) */
  clientSecret?: string
  /** Whether to upload the first encrypted backup immediately (default true) */
  uploadNow?: boolean
}

export interface DisconnectInput {
  /** Also remove the Google app key and secret typed into Pulse */
  forgetAppKey?: boolean
}

export interface CloudDisconnectResult {
  status: CloudBackupStatus
  /** Google confirmed Pulse's access is cancelled (false: offline, so it lasts until the person removes it in their Google Account) */
  accessRevoked: boolean
}

export interface DownloadRestoreInput {
  provider?: 'google_drive'
  googleClientId?: string
  googleClientSecret?: string
}
