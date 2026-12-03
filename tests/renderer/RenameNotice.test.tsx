// @vitest-environment jsdom
/** After a rename: a toast when everything followed; when something may mean another list's thing, a list with "Fix them". */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: toast }))

let push: ((n: unknown) => void) | null = null
const invoke = vi.fn(async (channel: string) => channel === 'rename:fix' ? { ok: true, data: { fixed: 1 } } : { ok: true, data: null })
Object.defineProperty(window, 'api', {
  value: { invoke, on: (_c: string, cb: (n: unknown) => void) => { push = cb; return () => { push = null } } },
  writable: true, configurable: true,
})

import { RenameNoticeHost } from '../../src/renderer/components/shared/RenameNotice'

beforeEach(() => { invoke.mockClear(); toast.success.mockClear() })

describe('rename notice', () => {
  it('says where the new name is used when nothing was left', () => {
    render(<RenameNoticeHost />)
    act(() => push!({ token: 't', thing: 'column', from: 'Paid through', to: 'Rent due date', followed: [{ kind: 'letter', count: 3 }, { kind: 'report', count: 1 }], left: [] }))
    expect(toast.success).toHaveBeenCalledWith('“Rent due date” is now used in 3 letters and 1 report too.', expect.anything())
    expect(screen.queryByTestId('rename-left-dialog')).toBeNull()
  })

  it('lists what was left, and "Fix them" changes it', async () => {
    render(<RenameNoticeHost />)
    act(() => push!({ token: 'tok', thing: 'column', from: 'Paid through', to: 'Rent due date', followed: [{ kind: 'letter', count: 2 }],
      left: [{ kind: 'letter', id: 4, name: 'Old style', why: 'It could also be about “Leases”, which has its own “Paid through”.' }] }))
    expect(screen.getByText('1 letter may still mean “Paid through”')).toBeTruthy()
    expect(screen.getByTestId('rename-left-list').textContent).toContain('Letter “Old style”')
    fireEvent.click(screen.getByText('Fix them'))
    await waitFor(() => expect(screen.queryByTestId('rename-left-dialog')).toBeNull())
    expect(invoke).toHaveBeenCalledWith('rename:fix', 'tok')
    expect(toast.success).toHaveBeenCalledWith('Changed it to “Rent due date”.')
  })

  it('"Leave them" closes without changing anything', () => {
    render(<RenameNoticeHost />)
    act(() => push!({ token: 'tok', thing: 'choice', from: 'Rent', to: 'Monthly rent', followed: [], left: [{ kind: 'report', id: 1, name: 'Due', why: 'x' }] }))
    fireEvent.click(screen.getByText('Leave them'))
    expect(screen.queryByTestId('rename-left-dialog')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })
})
