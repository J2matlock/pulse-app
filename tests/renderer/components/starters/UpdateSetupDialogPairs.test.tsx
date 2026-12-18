// @vitest-environment jsdom
/**
 * "Update this setup…" (6c-2): what in the file found nothing here by name is
 * shown with "This is the same as…" and the item here it could be. Pulse's
 * guess is only shown; nothing is paired until a yes, the plan is read again
 * with each pairing, and the update is sent with them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('../../../../src/renderer/utils/reloadAfterApply', () => ({ reloadAfterApply: async () => {} }))

import { UpdateSetupDialog } from '../../../../src/renderer/components/starters/UpdateSetupDialog'
import { setWords } from '../../vocabFixture'
import type { UpdatePlan } from '../../../../src/shared/starters/update'

const PAIR = 'column:units/paid through'
function planFor(pairs: Record<string, number> | undefined): UpdatePlan {
  const paired = pairs?.[PAIR] === 12
  return {
    templateId: 'hillside-lockers', templateName: 'Hillside lockers', fromVersion: null, toVersion: 2, byName: true, changes: [], nothingToDo: false,
    groups: [{ listKey: 'units', listName: 'Units', matchedByName: true, items: [paired
      ? { id: PAIR, kind: 'column', name: 'Paid through', action: 'kept', canTake: true, byName: true, hereName: 'Rent Due Date', detail: 'This may be yours, so it is kept.' }
      : { id: PAIR, kind: 'column', name: 'Paid through', action: 'add', detail: 'A new column.' }] }],
    pairs: [{
      item: PAIR, kind: 'column', name: 'Paid through', listName: 'Units',
      candidates: [{ id: 12, name: 'Rent Due Date' }, { id: 13, name: 'Moved in' }],
      suggested: { id: 12, why: ['the same kind of column', 'the deadline rule "Rent due" is on it', 'it is in the same place'] },
      ...(paired ? { chosen: 12 } : {}),
    }],
  }
}

const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'starter:update-plan') return { ok: true, data: planFor(args[2] as Record<string, number> | undefined) }
  if (channel === 'starter:update-apply') return { ok: true, data: { backupPath: '/b/backup.pulse', undoToken: 't', added: 1, changed: 1, copies: 0, warnings: [] } }
  return { ok: true, data: null }
})
Object.defineProperty(window, 'api', { value: { invoke, on: () => () => {} }, writable: true, configurable: true })

async function settle() { await act(async () => { await Promise.resolve(); await new Promise(r => setTimeout(r, 0)) }) }

beforeEach(() => { setWords(); invoke.mockClear() })

describe('the pairing in "Update this setup"', () => {
  it('shows what found no match with "This is the same as…" and a guess; pairs only on a yes, re-reads the plan, and sends the pairing', async () => {
    render(<UpdateSetupDialog source={{ fileToken: 'x' }} templateName="Hillside lockers" onClose={() => {}} />)
    await settle()
    const section = screen.getByTestId('update-pairs')
    expect(within(section).getByText('Column “Paid through” in Units')).toBeTruthy()
    const select = within(section).getByLabelText('This is the same as…') as HTMLSelectElement
    // Never paired by itself: the guess is shown, the choice is still "add it as new"
    expect(select.value).toBe('')
    expect(within(section).getByTestId('update-pair-guess').textContent).toContain('Pulse thinks it may be “Rent Due Date”: the same kind of column, the deadline rule "Rent due" is on it, it is in the same place.')
    expect(screen.getByText('Will be added')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the matches/ }))
    fireEvent.click(within(section).getByRole('button', { name: 'Yes, it\'s “Rent Due Date”' }))
    await settle()
    expect(invoke.mock.calls.filter(c => c[0] === 'starter:update-plan').at(-1)![3]).toEqual({ [PAIR]: 12 })
    expect(select.value).toBe('12')
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(section).queryByTestId('update-pair-guess')).toBeNull()
    expect(within(section).getByTestId('update-pair-done').textContent).toContain('Rules, forms, letters and reports from the template that use “Paid through” will use “Rent Due Date”.')
    expect(screen.getByText(/Column “Paid through” \(yours: “Rent Due Date”\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch'))

    // Changing the mind: back to new, then the other one by hand
    fireEvent.change(select, { target: { value: '' } })
    await settle()
    expect(invoke.mock.calls.filter(c => c[0] === 'starter:update-plan').at(-1)![3]).toEqual({})
    fireEvent.change(select, { target: { value: '12' } })
    await settle()
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')

    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the matches/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    await settle()
    const apply = invoke.mock.calls.find(c => c[0] === 'starter:update-apply')!
    expect(apply[2]).toMatchObject({ take: [], pairs: { [PAIR]: 12 } })
    expect(screen.getByTestId('update-done')).toBeTruthy()
  })
})
