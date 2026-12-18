import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { randomUUID } from 'node:crypto'
import { clearUserChosenPaths } from '../src/main/ipc/ipc-utils'
import { atomicWriteFileAsync, atomicWriteFileSync } from '../src/main/export-files'

vi.mock('node:crypto', async importOriginal => {
  const original = await importOriginal<typeof import('node:crypto')>()
  return { ...original, randomUUID: vi.fn(original.randomUUID) }
})
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('../src/main/logger', () => ({ logger: { warn: vi.fn() } }))

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-export-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

for (const writer of [atomicWriteFileSync, atomicWriteFileAsync]) {
  describe(writer.name, () => {
    const write = async (dest: string) => writer(dest, 'Résumé', 'utf8')

    it('replaces a file privately and preserves an unrelated .tmp file', async () => {
      const dest = join(dir, 'list.csv')
      writeFileSync(dest, 'old')
      writeFileSync(dest + '.tmp', 'keep me')
      await write(dest)
      expect(readFileSync(dest, 'utf8')).toBe('Résumé')
      if (process.platform !== 'win32') expect(statSync(dest).mode & 0o777).toBe(0o600)
      expect(readFileSync(dest + '.tmp', 'utf8')).toBe('keep me')
      expect(readdirSync(dir).sort()).toEqual(['list.csv', 'list.csv.tmp'])
    })

    it('preserves both files on a temporary name collision', async () => {
      const id = '00000000-0000-4000-8000-000000000000'
      const dest = join(dir, 'list.csv')
      const collision = join(dir, `.pulse-export-${id}.tmp`)
      writeFileSync(dest, 'old')
      writeFileSync(collision, 'keep me')
      vi.mocked(randomUUID).mockReturnValueOnce(id)
      await expect(write(dest)).rejects.toMatchObject({ code: 'EEXIST' })
      expect(readFileSync(dest, 'utf8')).toBe('old')
      expect(readFileSync(collision, 'utf8')).toBe('keep me')
    })

    it('removes the unfinished copy when the destination cannot be replaced', async () => {
      const dest = join(dir, 'folder')
      mkdirSync(dest)
      writeFileSync(dest + '.tmp', 'untouched')
      await expect(write(dest)).rejects.toThrow()
      expect(readdirSync(dir).sort()).toEqual(['folder', 'folder.tmp'])
      expect(readFileSync(dest + '.tmp', 'utf8')).toBe('untouched')
    })

    it('refuses Pulse files and backups even when called outside a dialog', async () => {
      for (const name of ['pulse.db', 'pulse.db-wal', 'pulse.db-shm', 'pulse.db-journal', 'PULSE-SECURE.json', 'pulse-prefs.json', 'pulse-auto-20260506-000000.db', 'my.pulse-backup']) {
        const dest = join(dir, name)
        writeFileSync(dest, 'original')
        await expect(write(dest)).rejects.toMatchObject({ code: 'PULSE_PATH_REFUSED' })
        expect(readFileSync(dest, 'utf8')).toBe('original')
      }
    })
  })
}

it('discards a pending export on lock or restore and leaves the destination intact', async () => {
  const dest = join(dir, 'list.csv')
  writeFileSync(dest, 'old')
  const writing = atomicWriteFileAsync(dest, 'private')
  clearUserChosenPaths()
  await expect(writing).rejects.toThrow('Pulse closed your data')
  expect(readFileSync(dest, 'utf8')).toBe('old')
  expect(readdirSync(dir)).toEqual(['list.csv'])
})
