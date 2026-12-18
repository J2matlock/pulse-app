import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { publishNewBackup } from '../src/main/backup-publication'

// Model the capabilities of a removable drive. The files and exclusive
// reservations are real, including when a second writer takes a name.
const drive = vi.hoisted(() => ({ noLinks: false, renameFails: false, concurrent: false }))
vi.mock('../src/main/ipc/ipc-utils', () => ({ logNonFatal: vi.fn() }))
vi.mock('fs', async importOriginal => {
  const fs = await importOriginal<typeof import('fs')>()
  return {
    ...fs,
    linkSync(from: string, to: string) {
      if (drive.noLinks) throw Object.assign(new Error('No hard links on this drive'), { code: 'ENOTSUP' })
      fs.linkSync(from, to)
    },
    renameSync(from: string, to: string) {
      if (drive.concurrent) fs.writeFileSync(to, 'other backup')
      if (drive.renameFails) throw new Error('Drive unavailable')
      fs.renameSync(from, to)
    },
  }
})

describe('a backup ending supplied by Pulse rather than picked in the save dialog', () => {
  let dir: string, ready: string, dest: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pulse-save-'))
    ready = join(dir, 'archive.tmp')
    dest = join(dir, 'archive.pulse-backup')
    writeFileSync(ready, 'finished backup')
    drive.noLinks = drive.renameFails = drive.concurrent = false
  })
  afterEach(() => rmSync(dir, { force: true, recursive: true }))

  it.each([false, true])('publishes the finished bytes once (drive without hard links %s)', noLinks => {
    drive.noLinks = noLinks
    publishNewBackup(ready, dest)
    expect(readFileSync(dest, 'utf8')).toBe('finished backup')
    expect(readdirSync(dir)).toEqual(['archive.pulse-backup'])
    writeFileSync(ready, 'another backup')
    expect(() => publishNewBackup(ready, dest)).toThrow(expect.objectContaining({ code: 'PULSE_BACKUP_EXISTS' }))
    expect(readFileSync(dest, 'utf8')).toBe('finished backup')
    expect(readFileSync(ready, 'utf8')).toBe('another backup')
  })

  it.each([true, false])('a failed rename releases only an empty reservation (other writer %s)', concurrent => {
    drive.noLinks = drive.renameFails = true
    drive.concurrent = concurrent
    expect(() => publishNewBackup(ready, dest)).toThrow('Drive unavailable')
    if (concurrent) expect(readFileSync(dest, 'utf8')).toBe('other backup')
    else expect(existsSync(dest)).toBe(false)
    expect(readFileSync(ready, 'utf8')).toBe('finished backup')
  })
})
