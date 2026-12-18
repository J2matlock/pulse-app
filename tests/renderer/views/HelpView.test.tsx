// @vitest-environment jsdom
/**
 * The Help page is the help box at full size (6e): ask in your own words,
 * answers right after the box, "Build it yourself" paths, every topic by area
 * with switched-off features apart, and the tour played by the guide.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, act, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
const mockInvoke = vi.fn(async () => ({ ok: true, data: [] }))
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: () => () => {} }, writable: true, configurable: true })

import HelpView from '../../../src/renderer/views/HelpView'
import { HelpHost } from '../../../src/renderer/components/help/HelpHost'
import { IPC } from '../../../src/shared/ipc-channels'
import { EMPTY_SETUP } from '../../../src/shared/help/setup'
import { useHelpStore } from '../../../src/renderer/stores/helpStore'
import { useWorkspaceStore } from '../../../src/renderer/stores/workspaceStore'
import { setWords, EXISTING_FEATURES } from '../vocabFixture'

const update = vi.fn(async () => {})

function renderHelp() {
  return render(<MemoryRouter initialEntries={['/help']}><HelpView /></MemoryRouter>)
}

beforeEach(() => {
  setWords()
  mockInvoke.mockReset()
  mockInvoke.mockResolvedValue({ ok: true, data: [] })
  useWorkspaceStore.setState({ features: { ...EXISTING_FEATURES, links: false, mileage: false }, update } as never)
  useHelpStore.setState({
    open: false,
    minimized: false,
    topicId: null,
    noteDraft: null,
    query: '',
    guide: null,
    tip: null,
    tips: [],
    setup: EMPTY_SETUP,
    runtimeTopics: [],
  })
})

describe('the Help page', () => {
  it('announces each result count or miss only once with F1 open, even with Pip hidden', async () => {
    render(<MemoryRouter><HelpView /><HelpHost /></MemoryRouter>)
    await act(async () => useHelpStore.getState().ask())
    const win = screen.getByRole('dialog', { name: 'How do I…?' })
    const ask = within(win).getByLabelText('What do you want to do?')
    const announcements = () => Array.from(document.querySelectorAll('[aria-live="polite"], [role="status"]'))
      .filter(el => /I found|Nothing matches|couldn't match/.test(el.textContent ?? ''))
    fireEvent.change(ask, { target: { value: 'add a client' } })
    expect(announcements()).toHaveLength(1)
    expect(announcements()[0]?.textContent).toContain('I found')
    fireEvent.change(ask, { target: { value: 'zzqzzqqqz' } })
    expect(announcements()).toHaveLength(1)
    expect(announcements()[0]?.textContent).toContain('Nothing matches')
    fireEvent.click(within(win).getByRole('button', { name: 'Hide companion' }))
    fireEvent.change(ask, { target: { value: 'add a client' } })
    expect(announcements()).toHaveLength(1)
    expect(announcements()[0]?.textContent).toContain('I found')
    fireEvent.click(within(win).getByRole('button', { name: 'Show companion' }))
    // A guide keeps the F1 window open in the store but takes it off screen.
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }))
    expect(win.isConnected).toBe(false)
    fireEvent.change(screen.getByLabelText('What do you want to do?'), { target: { value: 'zzqzzqqqz' } })
    expect(announcements()).toHaveLength(1)
    expect(announcements()[0]?.textContent).toContain('Nothing matches')
  })

  it('opens on the question box, with the paths and every area below', () => {
    renderHelp()
    expect(screen.getByRole('heading', { name: 'Help Center' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('What do you want to do?'))
    expect(screen.getByRole('heading', { name: 'Build it yourself' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Deadlines and reminders' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Columns' })).toBeTruthy()
  })

  it('answers come right after the box, best first, and Down arrow reaches them', () => {
    renderHelp()
    const box = screen.getByLabelText('What do you want to do?')
    fireEvent.change(box, { target: { value: 'change my pasword' } })
    const answers = screen.getByRole('list', { name: 'Answers, best first' })
    const first = within(answers).getAllByRole('button')[0]!
    expect(first.textContent).toContain('Change your password')
    // Nothing else comes between the box and the answers when tabbing
    const order = Array.from(document.querySelectorAll<HTMLElement>('input, button')).filter(el => el.tabIndex >= 0)
    expect(order.indexOf(first)).toBe(order.indexOf(box) + 1)
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
    fireEvent.click(first)
    expect(useHelpStore.getState().topicId).toBe('sec-password')
  })

  it('a search for a switched-off feature offers it first (Q1b)', () => {
    renderHelp()
    fireEvent.change(screen.getByLabelText('What do you want to do?'), { target: { value: 'mileage' } })
    const offer = screen.getByRole('status')
    expect(offer.textContent).toContain('Turn on Mileage on case notes')
  })

  it('topics for switched-off features sit apart, and still open', () => {
    renderHelp()
    const more = screen.getByRole('heading', { name: 'More features you can turn on' }).parentElement!
    fireEvent.click(within(more).getByRole('button', { name: 'Link two caseloads' }))
    expect(useHelpStore.getState().topicId).toBe('link-setup')
  })

  it('the tour starts at once, played by the guide: no "Are you sure?" (UX pass Q4/Q7)', () => {
    renderHelp()
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Take the tour' })) })
    expect(useHelpStore.getState().guide?.title).toBe('The tour of Pulse')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a path\'s steps open their topics in order', () => {
    renderHelp()
    const path = screen.getByRole('heading', { name: /Your first caseload/ }).parentElement!
    const steps = within(path).getAllByRole('button')
    expect(steps.length).toBeGreaterThan(5)
    fireEvent.click(steps[0]!)
    expect(useHelpStore.getState().topicId).toBe('list-new')
  })

  it('surfaces This setup and template tips (first-day first, with Show me) above Build it yourself when a setup is loaded', async () => {
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === IPC.HELP_SETUP_SUMMARY) {
        return {
          ok: true,
          data: {
            lists: [
              {
                name: 'Units',
                kind: 'thing',
                one: 'unit',
                many: 'units',
                description: null,
                columns: ['Unit', 'Paid through'],
                stage: null,
                rules: [{ column: 'Paid through', rule: 'Monthly rent', summary: 'Every month' }],
                forms: [{ name: 'Take a payment', also: ['Updates Paid through'] }],
              },
              {
                name: 'Renters',
                kind: 'person',
                one: 'renter',
                many: 'renters',
                description: null,
                columns: ['Name'],
                stage: null,
                rules: [],
                forms: [],
              },
            ],
            reports: [],
            checklists: [],
            letters: [],
          },
        }
      }
      if (channel === IPC.TEMPLATE_TIPS_LIST) {
        return {
          ok: true,
          data: [
            {
              id: 2,
              title: 'Month-end close',
              when: 'each-month',
              body: 'Run the monthly summary.',
              steps: [],
            },
            {
              id: 1,
              title: 'Start here: your first hour',
              when: 'first-day',
              body: 'Explore the sample units first.',
              steps: [{ do: 'Click Units.', why: 'Main list.', next: 'Opens.', target: { list: 'Units' } }],
            },
          ],
        }
      }
      return { ok: true, data: [] }
    })

    renderHelp()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })

    const region = screen.getByRole('region', { name: 'This setup' })
    const buildHeading = screen.getByRole('heading', { name: 'Build it yourself' })
    expect(region.compareDocumentPosition(buildHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const text = region.textContent ?? ''
    expect(text.indexOf('Tips from your template')).toBeGreaterThan(-1)
    expect(text.indexOf('Deadline rules')).toBeGreaterThan(-1)
    expect(text.indexOf('Tips from your template')).toBeLessThan(text.indexOf('Deadline rules'))

    expect(text.indexOf('Start here: your first hour')).toBeGreaterThan(-1)
    expect(text.indexOf('On the first day')).toBeGreaterThan(-1)
    expect(text.indexOf('Month-end close')).toBeGreaterThan(-1)
    expect(text.indexOf('Each month')).toBeGreaterThan(-1)
    expect(text.indexOf('Start here: your first hour')).toBeLessThan(text.indexOf('Month-end close'))

    const showMeBtn = within(region).getByRole('button', { name: 'Show me: Start here: your first hour' })
    fireEvent.click(showMeBtn)
    expect(useHelpStore.getState().guide?.title).toBe('Start here: your first hour')
    expect(screen.queryByTestId('diy-goal-picker')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all setup steps and goals' }))
    expect(screen.getByTestId('diy-goal-picker')).toBeTruthy()
  })

  it('keeps the form and output steps available after the first rule and second list', async () => {
    window.localStorage.removeItem('pulse-launchpad-skipped')
    const list = {
      name: 'Jobs', kind: 'job', one: 'job', many: 'jobs', description: null, columns: ['Name', 'Due', 'Status'],
      stage: { column: 'Status', stages: [] }, rules: [{ column: 'Due', rule: 'Due', summary: 'Due' }], forms: [],
    }
    mockInvoke.mockImplementation(async (channel: string) => channel === IPC.HELP_SETUP_SUMMARY
      ? { ok: true, data: { ...EMPTY_SETUP, lists: [list, { ...list, name: 'Payments', links: ['Jobs'] }] } }
      : { ok: true, data: [] })
    renderHelp()
    await screen.findByText(/Step 6 of 7/)
    const pad = screen.getByTestId('diy-launchpad')
    fireEvent.click(within(pad).getByRole('button', { name: /skip it/ }))
    expect(pad.textContent).toContain('Step 7 of 7')
    fireEvent.click(within(pad).getByRole('button', { name: /skip it/ }))
    expect(pad.textContent).toContain('All 7 starter steps are done or skipped')
    expect(within(pad).queryByRole('button', { name: 'Show me' })).toBeNull()
    fireEvent.click(within(pad).getByRole('button', { name: /Show skipped steps again/ }))
  })

  it('lets a launchpad step be skipped, so a setup without a board still reaches its first deadline rule', async () => {
    window.localStorage.removeItem('pulse-launchpad-skipped')
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === IPC.HELP_SETUP_SUMMARY) {
        return {
          ok: true,
          data: {
            lists: [{ name: 'Members', kind: 'person', one: 'member', many: 'members', description: null, columns: ['Name', 'Joined'], stage: null, rules: [], forms: [] }],
            reports: [], checklists: [], letters: [],
          },
        }
      }
      return { ok: true, data: [] }
    })
    renderHelp()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })

    const pad = screen.getByTestId('diy-launchpad')
    expect(pad.textContent).toContain('Step 3 of 7')
    fireEvent.click(within(pad).getByRole('button', { name: 'I don\'t need this, skip it' }))
    expect(pad.textContent).toContain('Step 4 of 7: Add your first deadline rule')
    expect(window.localStorage.getItem('pulse-launchpad-skipped')).toBe('["stages"]')

    fireEvent.click(within(pad).getByRole('button', { name: 'Show skipped steps again' }))
    expect(pad.textContent).toContain('Step 3 of 7')

    // Goals beyond the four starting ones
    const goals = screen.getByTestId('diy-goal-picker')
    for (const name of ['Work out totals and numbers', 'Keep a checklist of steps', 'Use your own words', 'Choose what the dashboard shows']) {
      expect(within(goals).getByText(name)).toBeTruthy()
    }
  })
})
