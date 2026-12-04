/**
 * Whether this build offers direct Google Drive backup (Pulse signing in to
 * Google Drive itself and uploading the encrypted backup there).
 *
 * False for Pulse 4.0: no Google OAuth client ID ships with the app, so the only
 * way to use it was to register your own Google Cloud project, which almost
 * nobody can do, and so it couldn't be exercised or supported. The supported way
 * to keep a copy in the cloud is a synced folder: Pulse writes its encrypted
 * backup into a folder that Google Drive, OneDrive or Dropbox already syncs, and
 * that app uploads it.
 *
 * While false, no sign-in UI shows, the daily upload never runs, the direct-Drive
 * IPC handlers refuse, and a connection an earlier build stored is forgotten at
 * the next unlock (src/main/cloud-backup.ts). The code stays so it can return.
 *
 * To bring it back: put a published Google OAuth desktop client ID in
 * BUILT_IN_GOOGLE_CLIENT_ID, set this to true, and update the help, the security
 * summary and README/PRIVACY/TERMS/SECURITY.md. tests/release-hygiene.test.ts fails
 * while this is true and no client ID ships.
 */
export const DIRECT_DRIVE_BACKUP: boolean = false

/** The Google OAuth desktop client ID a build ships with (none in 4.0) */
export const BUILT_IN_GOOGLE_CLIENT_ID: string = ''

/** What every direct-Drive request answers while it is switched off */
export const DIRECT_DRIVE_OFF_MESSAGE = "This version of Pulse doesn't sign in to Google Drive. To keep a copy in the cloud, choose a folder that Google Drive, OneDrive or Dropbox keeps in sync, under \"A second place for backups\" in Settings > Backup."
