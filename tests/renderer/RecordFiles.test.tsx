// @vitest-environment jsdom
/** Profile Files (W09 §7): list with thumbnails, add, drop, rename, delete with undo; files on notes. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const file = (id: number, name: string, mime: string, extra: Record<string, unknown> = {}) => ({ id, row_id: 4, case_log_id: null, file_name: name, mime_type: mime, size_bytes: 245_760, sha256: 'x', description: null, created_at: '2026-10-01 10:00:00', deleted_at: null, ...extra })
const defaultInvoke = async (channel: string, ..._args: unknown[]) => {
  if (channel === 'attachments:list') return { ok: true, data: [file(1, 'court-order.pdf', 'application/pdf'), file(2, 'damage.png', 'image/png', { case_log_id: 9 })] }
  if (channel === 'attachments:preview') return { ok: true, data: { dataUrl: 'data:image/png;base64,AAAA' } }
  if (channel === 'attachments:add' || channel === 'attachments:add-paths') return { ok: true, data: { added: [file(3, 'new.pdf', 'application/pdf')], duplicates: [] } }
  return { ok: true, data: null }
}
const invoke = vi.fn(defaultInvoke)
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {}, pathForFile: (f: File) => `/home/me/${f.name}` }, writable: true, configurable: true })

import { RecordFiles } from '../../src/renderer/components/profile/RecordFiles'
import { NoteFiles } from '../../src/renderer/components/profile/NoteFiles'
import { useUndoStore } from '../../src/renderer/stores/undoStore'
import { setWords } from './vocabFixture'

beforeEach(() => { setWords(); invoke.mockClear(); useUndoStore.getState().clear() })

describe('profile files', () => {
  it('lists files with sizes, a thumbnail for pictures, and which came with a note', async () => {
    render(<RecordFiles rowId={4} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(screen.getByText('court-order.pdf')).toBeTruthy()
    expect(screen.getAllByText(/240 KB · Oct 1, 2026/)).toHaveLength(2)
    expect(screen.getByText(/with a/)).toBeTruthy()
    expect(document.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
  })

  it('adds files from the dialog or by dropping them', async () => {
    render(<RecordFiles rowId={4} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Add files/ })) })
    expect(invoke).toHaveBeenCalledWith('attachments:add', 4, {})
    const zone = screen.getByText(/Drop files here/).closest('div')!.parentElement!
    await act(async () => { fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'scan.pdf')], types: ['Files'] } }) })
    expect(invoke).toHaveBeenCalledWith('attachments:add-paths', 4, ['/home/me/scan.pdf'], {})
  })

  it('renames and removes with undo', async () => {
    render(<RecordFiles rowId={4} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    fireEvent.click(screen.getByRole('button', { name: 'Rename or describe court-order.pdf' }))
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Signed' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(invoke).toHaveBeenCalledWith('attachments:describe', 1, { fileName: 'court-order.pdf', description: 'Signed' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove court-order.pdf' })) })
    expect(invoke).toHaveBeenCalledWith('attachments:delete', 1)
    await act(async () => { await useUndoStore.getState().undo() })
    expect(invoke).toHaveBeenCalledWith('attachments:restore', 1)
  })
})

describe('thumbnails of many pictures', () => {
  it('are fetched only once on screen, and two at a time, so other requests aren\'t held up', async () => {
    const watchers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { watchers.push(cb) } observe() {} disconnect() {} })
    const pending: Array<() => void> = []
    let inFlight = 0
    let most = 0
    const photos = Array.from({ length: 6 }, (_, i) => file(10 + i, `photo-${i}.jpg`, 'image/jpeg'))
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'attachments:list') return { ok: true, data: photos }
      if (channel === 'attachments:preview') {
        inFlight++; most = Math.max(most, inFlight)
        await new Promise<void>(r => pending.push(r))
        inFlight--
        return { ok: true, data: { dataUrl: 'data:image/jpeg;base64,AAAA' } }
      }
      return { ok: true, data: null }
    })
    try {
      render(<RecordFiles rowId={4} />)
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(watchers).toHaveLength(6)
      // A closed section, or pictures scrolled out of sight: nothing fetched
      expect(invoke).not.toHaveBeenCalledWith('attachments:preview', expect.anything())
      await act(async () => { for (const w of watchers) w([{ isIntersecting: true }]) })
      for (let i = 0; i < 6; i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 0)) })
        pending.shift()?.()
      }
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(invoke.mock.calls.filter(c => c[0] === 'attachments:preview')).toHaveLength(6)
      expect(most).toBe(2)
      expect(document.querySelectorAll('img')).toHaveLength(6)
    } finally {
      vi.unstubAllGlobals()
      invoke.mockReset()
      invoke.mockImplementation(defaultInvoke)
    }
  })
})

describe('dropping files', () => {
  it('more than 50 at once says so, instead of a general error', async () => {
    const toast = (await import('react-hot-toast')).default as unknown as { error: ReturnType<typeof vi.fn> }
    toast.error.mockClear()
    render(<RecordFiles rowId={4} />)
    const zone = screen.getByText(/Drop files here/).closest('div')!.parentElement!
    const many = Array.from({ length: 51 }, (_, i) => new File(['x'], `scan-${i}.pdf`))
    await act(async () => { fireEvent.drop(zone, { dataTransfer: { files: many, types: ['Files'] } }) })
    expect(invoke).not.toHaveBeenCalledWith('attachments:add-paths', expect.anything(), expect.anything(), expect.anything())
    expect(toast.error).toHaveBeenCalledWith('Add up to 50 files at a time.')
  })
})

describe('the keyboard in Files', () => {
  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

  it('renaming starts in the name box; Enter saves, Escape cancels, and the keyboard goes back to the file', async () => {
    render(<RecordFiles rowId={4} />)
    await settle()
    const rename = screen.getByRole('button', { name: 'Rename or describe court-order.pdf' })
    fireEvent.click(rename)
    const name = screen.getByLabelText('File name')
    expect(document.activeElement).toBe(name)
    fireEvent.change(name, { target: { value: 'Court order' } })
    fireEvent.keyDown(name, { key: 'Escape' })
    await settle()
    expect(screen.queryByLabelText('File name')).toBeNull()
    expect(invoke).not.toHaveBeenCalledWith('attachments:describe', expect.anything(), expect.anything())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename or describe court-order.pdf' }))

    fireEvent.click(screen.getByRole('button', { name: 'Rename or describe court-order.pdf' }))
    fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'Court order' } })
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('File name'), { key: 'Enter' }) })
    await settle()
    expect(invoke).toHaveBeenCalledWith('attachments:describe', 1, { fileName: 'Court order', description: '' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename or describe court-order.pdf' }))
  })

  it('a rename that fails says why', async () => {
    const toast = (await import('react-hot-toast')).default as unknown as { error: ReturnType<typeof vi.fn> }
    toast.error.mockClear()
    render(<RecordFiles rowId={4} />)
    await settle()
    invoke.mockImplementationOnce(async () => ({ ok: false, error: 'That file is no longer available.' }) as never)
    fireEvent.click(screen.getByRole('button', { name: 'Rename or describe court-order.pdf' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(toast.error).toHaveBeenCalledWith('That file is no longer available.')
  })

  it('after removing a file the keyboard goes to the next one, not to the top of the page', async () => {
    render(<RecordFiles rowId={4} />)
    await settle()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove court-order.pdf' })) })
    await settle()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^damage\.png/ }))
  })
})

describe('files on a note', () => {
  it('lists them and attaches more to that note', async () => {
    render(<NoteFiles rowId={4} noteId={9} files={[file(2, 'damage.png', 'image/png', { case_log_id: 9 }) as never]} canAttach />)
    // 32 px tall to sit in a line of text, with the 44 px click area around it
    expect(screen.getByRole('button', { name: /damage.png \(240 KB\)/ }).className).toMatch(/\bhit-44\b/)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Attach a file to this /  })) })
    expect(invoke).toHaveBeenCalledWith('attachments:add', 4, { caseLogId: 9 })
  })
})
