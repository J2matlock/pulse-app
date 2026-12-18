/**
 * handleFileOpen: a .pulse path the operating system handed Pulse counts as the
 * person's choice; one the window sends (a drop) must pass assertSafePath alone.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: {
    getPath: (name: string) => (name === 'temp' ? '/tmp' : name === 'userData' ? '/home/testuser/.config/Pulse' : name === 'home' ? '/home/testuser' : `/home/testuser/${name}`),
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}))
vi.mock('../src/main/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('../src/main/database', () => ({ getPortableDataDir: () => '/home/testuser/.config/Pulse' }))
vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs')
  return { ...actual, existsSync: () => true, realpathSync: (p: string) => p }
})

import { extractPulseFileFromArgv, handleFileOpen, getPendingImport, clearPendingImport } from '../src/main/file-association'
import { assertSafePath, clearUserChosenPaths } from '../src/main/ipc/ipc-utils'

const ELSEWHERE = '/srv/elsewhere/setup.pulse'

describe('opening a template from the desktop', () => {
  it('accepts local paths and encoded file URLs and skips flags', () => {
    const path = process.platform === 'win32' ? 'C:\\My Files\\100%.pulse' : '/My Files/100%.pulse'
    const uri = process.platform === 'win32' ? 'file:///C:/My%20Files/100%25.pulse' : 'file:///My%20Files/100%25.pulse'
    expect(extractPulseFileFromArgv(['pulse', path])).toBe(path)
    expect(extractPulseFileFromArgv(['pulse', uri, '--flag=x.pulse'])).toBe(path)
  })

  it('skips remote URLs and malformed file URLs', () => {
    for (const arg of ['file://server/share/a.pulse', 'file:////server/a.pulse', 'https://host/a.pulse', 'file:///bad%2.pulse']) {
      expect(extractPulseFileFromArgv(['pulse', arg])).toBeNull()
    }
  })
})

describe.skipIf(process.platform === 'win32')('handleFileOpen', () => {
  beforeEach(() => { clearUserChosenPaths(); clearPendingImport() })

  it('a dropped path outside the allowed folders is refused, and is not remembered as chosen', () => {
    expect(handleFileOpen(ELSEWHERE, undefined, { fromOs: false })).toBe(false)
    expect(getPendingImport()).toBeNull()
    expect(() => assertSafePath(ELSEWHERE)).toThrow()
  })

  it('a dropped path in the home folder is staged', () => {
    expect(handleFileOpen('/home/testuser/Downloads/setup.pulse', undefined, { fromOs: false })).toBe(true)
    expect(getPendingImport()).toBe('/home/testuser/Downloads/setup.pulse')
  })

  it('a file the operating system opened is the person\'s choice, wherever it is (system folders still refused)', () => {
    expect(handleFileOpen(ELSEWHERE)).toBe(true)
    expect(getPendingImport()).toBe(ELSEWHERE)
    clearPendingImport()
    expect(handleFileOpen('/etc/setup.pulse')).toBe(false)
  })
})
