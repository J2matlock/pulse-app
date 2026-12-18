/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })
vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)

import { GuidedBlankStart } from '../../../../src/renderer/views/setup/GuidedBlankStart'
import { IPC } from '../../../../src/shared/ipc-channels'
import { setWords } from '../../vocabFixture'

const onFinished = vi.fn().mockResolvedValue(undefined)
const ws = { vocab: {}, features: {}, gridVocab: {} }

beforeEach(() => {
  setWords({}, {}, {})
  onFinished.mockClear()
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string, setup?: { columns?: Array<{ name: string }> }) => {
    if (channel === IPC.ONBOARDING_SETUP_GRID) {
      const colIdByName = Object.fromEntries((setup?.columns ?? []).map((c, i) => [c.name.toLowerCase(), 100 + i]))
      return Promise.resolve({ ok: true, data: { gridId: 5, colIdByName } })
    }
    if (channel === IPC.WORKSPACE_UPDATE || channel === IPC.GRID_SETTINGS_UPDATE) return Promise.resolve({ ok: true, data: ws })
    return Promise.resolve({ ok: true, data: 1 })
  })
})

const next = (name: RegExp | string = /Continue/) => fireEvent.click(screen.getByRole('button', { name }))


describe('GuidedBlankStart', () => {
  it('walks through all six questions and saves what was chosen', async () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    // 1. Name, from a suggestion
    fireEvent.click(screen.getByRole('button', { name: 'Vehicles' }))
    next()
    // 2. Things: the column suggestions change to match
    fireEvent.click(screen.getByRole('radio', { name: /Things/ }))
    next()
    // 3. Words are guessed from the name
    expect((screen.getByLabelText('One') as HTMLInputElement).value).toBe('vehicle')
    expect((screen.getByLabelText('More than one') as HTMLInputElement).value).toBe('vehicles')
    next()
    // 4. Details: drop Location, add one of our own
    expect((screen.getByRole('checkbox', { name: /Name/ }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Location' }))
    fireEvent.click(screen.getByRole('button', { name: /Add a column/ }))
    fireEvent.change(screen.getByLabelText('Column name'), { target: { value: 'Plate' } })
    next(/Create list/)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_SETUP_GRID, expect.objectContaining({ gridName: 'Vehicles' })))
    const setup = mockInvoke.mock.calls.find(c => c[0] === IPC.ONBOARDING_SETUP_GRID)![1]
    expect(setup.columns.map((c: { name: string }) => c.name)).toEqual(['Name', 'ID or serial', 'Status', 'Last service', 'Plate'])
    expect(setup.columns[0].isNameCol).toBe(true)
    expect(JSON.parse(setup.columns[2].config).options).toEqual(['In use', 'In storage', 'Out of service'])

    // 5. The one date column gets a reminder
    await screen.findByText(/Do any of these dates repeat/)
    fireEvent.change(screen.getByLabelText('Last service'), { target: { value: 'every' } })
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '6' } })
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'months' } })
    next()
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ONBOARDING_DATE_RULES, expect.anything(), expect.anything())

    // 6. Quick questions
    await screen.findByText('A few quick questions')
    fireEvent.click(screen.getByRole('checkbox', { name: /claim mileage/ }))
    next(/Finish/)
    await waitFor(() => expect(onFinished).toHaveBeenCalled())
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_DATE_RULES, 5, [{ columnId: 103, repeat: 'every', n: 6, unit: 'months' }])
    const term = { one: 'vehicle', many: 'vehicles', article: 'a' }
    expect(mockInvoke).toHaveBeenCalledWith(IPC.GRID_SETTINGS_UPDATE, 5, { record_kind: 'thing', vocab: { record: term } })
    expect(mockInvoke).toHaveBeenCalledWith(IPC.WORKSPACE_UPDATE, { vocab: { record: term }, features: { checklists: true, tasks: true, timeTracking: false, mileage: true } })
  })

  it('clicking straight through makes a usable list with the kind\'s words, saved as soon as the list exists (UX-A-19)', async () => {
    const onProgress = vi.fn()
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} onProgress={onProgress} />)
    expect(screen.getByText('Pick one or type your own:')).toBeTruthy()
    next(); next()
    // No name typed, People chosen: "person / people", not "record"
    expect((screen.getByLabelText('One') as HTMLInputElement).value).toBe('person')
    expect((screen.getByLabelText('More than one') as HTMLInputElement).value).toBe('people')
    next()
    fireEvent.click(screen.getByRole('button', { name: 'Just the name column' }))
    await screen.findByText('A few quick questions')
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_SETUP_GRID, { gridName: 'My list', columns: [{ name: 'Name', type: 'text', isNameCol: true }] })
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ONBOARDING_DATE_RULES, expect.anything(), expect.anything())
    // The words are kept before the last questions, in case setup is interrupted
    const term = { one: 'person', many: 'people', article: 'a' }
    expect(mockInvoke).toHaveBeenCalledWith(IPC.WORKSPACE_UPDATE, { vocab: { record: term } })
    expect(onProgress).toHaveBeenCalledWith({ gridId: 5, name: 'My list', kind: 'person', one: 'person', many: 'people' })
    next(/Finish/)
    await waitFor(() => expect(onFinished).toHaveBeenCalled())
  })

  it('a list name that says nothing about its rows ("My caseload") falls back to the kind\'s words', () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    fireEvent.change(screen.getByLabelText('List name'), { target: { value: 'My caseload' } })
    next()
    fireEvent.click(screen.getByRole('radio', { name: /Things/ }))
    next()
    expect((screen.getByLabelText('One') as HTMLInputElement).value).toBe('item')
    expect((screen.getByLabelText('More than one') as HTMLInputElement).value).toBe('items')
  })

  it('the date step says why there is no Back (UX-A-20)', async () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    fireEvent.click(screen.getByRole('button', { name: 'Vehicles' }))
    next()
    fireEvent.click(screen.getByRole('radio', { name: /Things/ }))
    next(); next()
    next(/Create list/)
    await screen.findByText(/Do any of these dates repeat/)
    expect(screen.queryByRole('button', { name: /Back/ })).toBeNull()
    expect(screen.getByText(/Your list is made/)).toBeTruthy()
  })

  it('"Continue" keeps what is on screen: the typed name and the ticked details (audit F-20)', async () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    fireEvent.change(screen.getByLabelText('List name'), { target: { value: 'Beekeepers' } })
    next(); next(); next()
    next(/Create list/)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith(IPC.ONBOARDING_SETUP_GRID, expect.objectContaining({ gridName: 'Beekeepers' })))
    const setup = mockInvoke.mock.calls.find(c => c[0] === IPC.ONBOARDING_SETUP_GRID)![1]
    expect(setup.columns.map((c: { name: string }) => c.name)).toEqual(['Name', 'Phone', 'Email', 'Status'])
  })

  it('guessed words follow a renamed list; typed words stay (audit F-21)', () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    fireEvent.click(screen.getByRole('button', { name: 'Vehicles' }))
    next(); next()
    expect((screen.getByLabelText('One') as HTMLInputElement).value).toBe('vehicle')
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    fireEvent.change(screen.getByLabelText('List name'), { target: { value: 'Beekeepers' } })
    next(); next()
    expect((screen.getByLabelText('One') as HTMLInputElement).value).toBe('beekeeper')
    fireEvent.change(screen.getByLabelText('One'), { target: { value: 'volunteer' } })
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    fireEvent.change(screen.getByLabelText('List name'), { target: { value: 'Hives' } })
    next(); next()
    expect((screen.getByLabelText('One') as HTMLInputElement).value).toBe('volunteer')
  })

  it('resumes after an interruption at the date question, with the list already made', async () => {
    mockInvoke.mockImplementation((channel: string) => channel === IPC.GRID_GET
      ? Promise.resolve({ ok: true, data: { columns: [{ id: 41, name: 'Lease ends', column_type: 'date' }], hiddenColumns: [] } })
      : Promise.resolve({ ok: true, data: ws }))
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} resume={{ gridId: 9, name: 'Beekeepers', kind: 'person', one: 'beekeeper', many: 'beekeepers' }} />)
    await screen.findByText(/Do any of these dates repeat/)
    expect(screen.getByLabelText('Lease ends')).toBeTruthy()
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ONBOARDING_SETUP_GRID, expect.anything())
  })

  it('asks about a duplicate instead of silently dropping a custom column', async () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    next(); next(); next()
    next(/Add a column/)
    const name = screen.getByLabelText('Column name')
    expect(document.activeElement).toBe(name)
    fireEvent.change(name, { target: { value: ' Phone ' } })
    fireEvent.change(screen.getByLabelText('Kind of column'), { target: { value: 'date' } })
    next(/Create list/)
    expect(screen.getByRole('alert').textContent).toContain('already a column')
    expect(document.activeElement).toBe(name)
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ONBOARDING_SETUP_GRID, expect.anything())
    fireEvent.change(name, { target: { value: 'Phone review' } })
    next(/Create list/)
    expect(await screen.findByLabelText('Phone review')).toBeTruthy()
  })

  it('Back lets someone change their mind about a reminder', async () => {
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} />)
    next(); next(); next()
    fireEvent.click(screen.getByLabelText('Due date'))
    next(/Create list/)
    expect((await screen.findByRole('combobox', { name: 'Due date' }) as HTMLSelectElement).value).toBe('due')
    next()
    fireEvent.click(screen.getByRole('checkbox', { name: /claim mileage/ }))
    next(/Back/)
    expect((screen.getByLabelText('Due date') as HTMLSelectElement).value).toBe('due')
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: 'no' } })
    next()
    expect((screen.getByRole('checkbox', { name: /claim mileage/ }) as HTMLInputElement).checked).toBe(true)
    next(/Finish/)
    await waitFor(() => expect(onFinished).toHaveBeenCalled())
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ONBOARDING_DATE_RULES, expect.anything(), expect.anything())
  })

  it('keeps the created list after a failed workspace update and retries from Finish', async () => {
    const base = mockInvoke.getMockImplementation()!
    let fail = true
    mockInvoke.mockImplementation((ch: string, ...args: unknown[]) =>
      fail && ch === IPC.WORKSPACE_UPDATE ? Promise.resolve({ ok: false, error: 'Failed' }) : base(ch, ...args))
    const progress = vi.fn()
    render(<GuidedBlankStart onBack={vi.fn()} onFinished={onFinished} onProgress={progress} />)
    next(); next(); next(); next(/Create list/)
    expect((await screen.findByRole('alert')).textContent).toMatch(/list is ready/)
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ gridId: 5 }))
    fail = false
    next(/Finish/)
    await waitFor(() => expect(onFinished).toHaveBeenCalled())
    expect(mockInvoke.mock.calls.filter(([ch]) => ch === IPC.ONBOARDING_SETUP_GRID)).toHaveLength(1)
  })

  it('goes back through the steps before the list exists', () => {
    const onBack = vi.fn()
    render(<GuidedBlankStart onBack={onBack} onFinished={onFinished} />)
    next()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'What does it hold?' }))
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(screen.getByText("What's your first list called?")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(onBack).toHaveBeenCalled()
  })
})
