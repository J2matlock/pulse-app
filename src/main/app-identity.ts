/**
 * app-identity.ts — pins the app's internal identity. Imported FIRST by
 * index.ts, so it runs before any module can read paths or the key store.
 *
 * Electron derives the data folder and the OS key-store (Keychain/libsecret)
 * entry from the app name. If the product is renamed (or package.json's name
 * changes), existing users would otherwise get a new, empty data folder and a
 * key store that can't decrypt their wrapped database key. Windows portable
 * data lives next to the exe (data-dir.ts) and isn't affected either way.
 */
import { app } from 'electron'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { INTERNAL_APP_NAME, PRODUCT_NAME } from '../shared/constants'

export function pinAppIdentity(): void {
  app.setName(INTERNAL_APP_NAME)
  if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
    app.setAppUserModelId('com.baringasoft.pulse')
  }
  // The data path is fixed at startup from the original name, so set it
  // explicitly too. Respect an explicit --user-data-dir (tests, debugging).
  if (!app.commandLine.hasSwitch('user-data-dir')) {
    app.setPath('userData', join(app.getPath('appData'), INTERNAL_APP_NAME))
  }
}

/** Register Windows Start Menu / toast notification identity for packaged builds. */
export function ensureWindowsToastIdentity(): void {
  if (!app.isPackaged || process.platform !== 'win32') return
  const key = 'HKCU\\Software\\Classes\\AppUserModelId\\com.baringasoft.pulse'
  const iconUri = join(process.resourcesPath, 'icon.png')
  try {
    execFileSync('reg', ['add', key, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', PRODUCT_NAME, '/f'], { windowsHide: true, stdio: 'ignore' })
    execFileSync('reg', ['add', key, '/v', 'IconUri', '/t', 'REG_SZ', '/d', iconUri, '/f'], { windowsHide: true, stdio: 'ignore' })
  } catch {
    // Best-effort registry write for Windows toast notifications
  }
}

pinAppIdentity()
