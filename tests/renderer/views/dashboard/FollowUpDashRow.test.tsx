// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import toast from 'react-hot-toast'
import { FollowUpDashRow } from '../../../../src/renderer/views/dashboard/FollowUpDashRow'
import { setWords } from '../../vocabFixture'

const invoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

it('keeps an unsaved follow-up open and allows a retry, even without a record name', async () => {
  setWords({ record: { one: 'vehicle', many: 'vehicles', article: 'a' } })
  const followUp = {
    id: 4, row_id: 9, grid_id: 1, grid_name: 'Fleet', client_name: null,
    content: 'Check tire pressure', follow_up_date: '2026-10-20',
  }
  const onComplete = vi.fn()
  invoke.mockResolvedValueOnce({ ok: false, error: 'Could not save' })
    .mockResolvedValueOnce({ ok: true, data: { sysLogId: null } })
  render(<MemoryRouter><FollowUpDashRow followUp={followUp} daysUntil={-3} onComplete={onComplete} /></MemoryRouter>)
  expect(screen.getByRole('button', { name: 'Unnamed vehicle' })).toBeTruthy()
  const complete = screen.getByRole('button', { name: 'Mark follow-up complete' })
  expect(complete.textContent).toBe('Complete')
  expect(complete.getAttribute('aria-description')).toContain(followUp.content)
  await act(async () => { fireEvent.click(complete) })
  expect(toast.error).toHaveBeenCalledWith("We couldn't complete the follow-up — try again")
  expect(onComplete).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(complete) })
  expect(onComplete).toHaveBeenCalledWith(4)
})
