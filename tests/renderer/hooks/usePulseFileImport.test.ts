/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// Mock window.api
const mockInvoke = vi.fn().mockResolvedValue({ ok: false })
const mockOn = vi.fn().mockReturnValue(() => {})
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: mockOn },
  writable: true,
  configurable: true,
})

vi.mock('../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: (...args: unknown[]) => mockInvoke(...args),
}))

import { usePulseFileImport } from '../../../src/renderer/hooks/usePulseFileImport'
import { IPC } from '../../../src/shared/ipc-channels'

describe('usePulseFileImport', () => {
  beforeEach(() => {
    mockInvoke.mockReset().mockResolvedValue({ ok: false })
    mockOn.mockReset().mockReturnValue(() => {})
  })

  it('starts with null pendingPulseFile and empty grids', () => {
    const { result } = renderHook(() => usePulseFileImport('locked'))
    expect(result.current.pendingPulseFile).toBeNull()
    expect(result.current.pulseFileGrids).toEqual([])
  })

  it('does not check pending import while locked', () => {
    renderHook(() => usePulseFileImport('locked'))
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it('checks pending import when unlocked and ready', async () => {
    mockInvoke.mockResolvedValue({ ok: false })
    renderHook(() => usePulseFileImport('ready'))
    await act(async () => {})
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_GET_PENDING)
  })

  it('does not check pending import during onboarding', async () => {
    renderHook(() => usePulseFileImport('onboarding'))
    await act(async () => {})
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it('loads grids and sets pendingPulseFile when pending file exists', async () => {
    const pendingFile = { name: 'test.pulse', path: '/tmp/test.pulse' }
    const grids = [{ id: 1, name: 'Grid 1' }]
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: pendingFile })
      .mockResolvedValueOnce({ ok: true, data: grids })

    const { result } = renderHook(() => usePulseFileImport('ready'))
    await act(async () => {})

    expect(result.current.pendingPulseFile).toEqual(pendingFile)
    expect(result.current.pulseFileGrids).toEqual(grids)
  })

  it('sends a workspace template to the example dialog instead of the single-list import', async () => {
    const workspace = { source: { fileToken: 'abc' }, summary: { id: 'my-setup', name: 'Shared setup' } }
    mockInvoke.mockResolvedValueOnce({ ok: true, data: { requestId: 'workspace', filePath: '', preview: null, workspace } })
    const { result } = renderHook(() => usePulseFileImport('ready'))
    await act(async () => {})
    expect(result.current.pendingWorkspaceFile).toEqual(workspace)
    expect(result.current.pendingPulseFile).toBeNull()
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.GRID_GET_ALL)
    await act(async () => { await result.current.clearImport() })
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_CLEAR_PENDING, 'workspace')
  })

  it('clearImport resets state and calls clear IPC', async () => {
    const pendingFile = { requestId: 'single', filePath: '/tmp/test.pulse', preview: {} }
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: pendingFile })
      .mockResolvedValueOnce({ ok: true, data: [] })

    const { result } = renderHook(() => usePulseFileImport('ready'))
    await act(async () => {})
    expect(result.current.pendingPulseFile).not.toBeNull()

    mockInvoke.mockResolvedValue({ ok: true })
    await act(async () => { await result.current.clearImport() })
    expect(result.current.pendingPulseFile).toBeNull()
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_CLEAR_PENDING, 'single')
  })

  it('registers listener for FILE_ASSOC_PENDING_ARRIVED when unlocked', () => {
    renderHook(() => usePulseFileImport('ready'))
    expect(mockOn).toHaveBeenCalledWith(IPC.FILE_ASSOC_PENDING_ARRIVED, expect.any(Function))
  })

  it('ignores a slow single-list preview superseded by a workspace and drops the preview at lock', async () => {
    let finish!: (data: unknown) => void
    const grids = new Promise(resolve => { finish = resolve })
    const workspace = { source: { fileToken: 'later' }, summary: { name: 'Newer' } }
    mockInvoke.mockResolvedValueOnce({ ok: true, data: { name: 'old.pulse' } })
      .mockReturnValueOnce(grids).mockResolvedValueOnce({ ok: true, data: { workspace } })
    const { result, rerender } = renderHook((locked: boolean) => usePulseFileImport(locked ? 'locked' : 'ready'), { initialProps: false })
    await act(async () => {})
    expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_GET_ALL)
    await act(async () => { mockOn.mock.calls[0]![1]() })
    await act(async () => { finish({ ok: true, data: [{ id: 1, name: 'Private' }] }) })
    expect(result.current.pendingWorkspaceFile).toEqual(workspace)
    expect(result.current.pendingPulseFile).toBeNull()
    expect(result.current.pulseFileGrids).toEqual([])
    rerender(true)
    expect(result.current.pendingWorkspaceFile).toBeNull()
  })

  it('queues the latest file while a workspace review is open and forgets the queue on lock', async () => {
    const opened = (fileToken: string) => ({ ok: true, data: { requestId: 'open-' + fileToken, workspace: { source: { fileToken }, summary: { name: fileToken } } } })
    mockInvoke.mockResolvedValueOnce(opened('first')).mockResolvedValueOnce(opened('second')).mockResolvedValueOnce(opened('fresh'))
    const { result, rerender } = renderHook((locked: boolean) => usePulseFileImport(locked ? 'locked' : 'ready'), { initialProps: false })
    await act(async () => {})
    await act(async () => { mockOn.mock.calls[0]![1]() })
    expect(result.current.pendingWorkspaceFile?.source.fileToken).toBe('first')
    expect(mockInvoke).toHaveBeenCalledTimes(1)
    await act(async () => { await result.current.clearImport() })
    expect(result.current.pendingWorkspaceFile?.source.fileToken).toBe('second')
    expect(mockInvoke.mock.calls.some(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toBe(false)
    await act(async () => { mockOn.mock.calls[0]![1]() })
    const staleClose = result.current.clearImport
    rerender(true)
    expect(result.current.pendingWorkspaceFile).toBeNull()
    await act(async () => { rerender(false) })
    expect(result.current.pendingWorkspaceFile?.source.fileToken).toBe('fresh')
    await act(async () => { await staleClose() })
    expect(result.current.pendingWorkspaceFile?.source.fileToken).toBe('fresh')
    expect(mockInvoke.mock.calls.some(c => c[0] === IPC.FILE_ASSOC_CLEAR_PENDING)).toBe(false)
    await act(async () => { await result.current.clearImport() })
    expect(mockInvoke).toHaveBeenLastCalledWith(IPC.FILE_ASSOC_CLEAR_PENDING, 'open-fresh')
  })

  it('clearing an import invalidates a pending read', async () => {
    let finish!: (data: unknown) => void
    mockInvoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const { result } = renderHook(() => usePulseFileImport('ready'))
    await act(async () => { await result.current.clearImport() })
    await act(async () => { finish({ ok: true, data: { workspace: { source: { fileToken: 'stale' } } } }) })
    expect(result.current.pendingWorkspaceFile).toBeNull()
    expect(result.current.pendingPulseFile).toBeNull()
  })

  it('does not register listener when locked', () => {
    renderHook(() => usePulseFileImport('locked'))
    expect(mockOn).not.toHaveBeenCalled()
  })

  it('cleans up listener on unmount', () => {
    const unsub = vi.fn()
    mockOn.mockReturnValue(unsub)
    const { unmount } = renderHook(() => usePulseFileImport('ready'))
    unmount()
    expect(unsub).toHaveBeenCalled()
  })

  it('stages a dropped .pulse file via FILE_ASSOC_OPEN_DROPPED anywhere in the app', async () => {
    ;(window as unknown as { api: { pathForFile: (f: File) => string } }).api.pathForFile = (f: File) => `/tmp/${f.name}`
    mockInvoke.mockResolvedValue({ ok: true, data: { staged: true, dbOpen: false } })

    renderHook(() => usePulseFileImport('needs-setup'))
    const dropped = new File(['{}'], 'campground.pulse', { type: 'application/json' })
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', { value: { files: [dropped] } })
    window.dispatchEvent(dropEvent)

    await act(async () => {})
    expect(mockInvoke).toHaveBeenCalledWith(IPC.FILE_ASSOC_OPEN_DROPPED, '/tmp/campground.pulse')
  })
})
