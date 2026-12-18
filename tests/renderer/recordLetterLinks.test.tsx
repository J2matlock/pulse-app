// @vitest-environment jsdom
/** Letters follow links: a book's letter made from a borrower's page is filled in from the book. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: () => () => {}, setZoomFactor: vi.fn(), copyToClipboard: vi.fn() },
  writable: true, configurable: true,
})
vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('../../src/renderer/utils/printLetter', () => ({ printLetterText: vi.fn() }))

import { RecordLetterDialog } from '../../src/renderer/components/profile/RecordLetterDialog'
import { printLetterText } from '../../src/renderer/utils/printLetter'
import toast from 'react-hot-toast'
import { setWords } from './vocabFixture'
import { HUMAN_SERVICES_VOCAB } from '../../src/shared/vocab'
import type { LetterTemplateFit, LetterLinkTarget } from '../../src/shared/letterFit'

const MEMBERS = 1
const BOOKS = 2
const tpl = (id: number, name: string, is_system = 0) => ({ id, name, description: '', content: '', is_system, created_at: '', updated_at: '' })
const book = (id: number, name: string, is_active: 0 | 1 = 1): LetterLinkTarget => ({ row_id: id, grid_id: BOOKS, display_name: name, is_active })

let fits: LetterTemplateFit[]
let notes: unknown[][]

function open(): void {
  render(<RecordLetterDialog rowId={10} gridId={MEMBERS} clientName="Ada Fernwood" onClose={vi.fn()} />)
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const picker = () => screen.getByLabelText('Template') as HTMLSelectElement
const which = () => screen.getByLabelText('Which book is it about?') as HTMLSelectElement
const without = () => screen.getByRole('checkbox', { name: 'Make it without a book' }) as HTMLInputElement

beforeEach(() => {
  setWords(HUMAN_SERVICES_VOCAB, { [BOOKS]: { record: { one: 'book', many: 'books', article: 'a' }, list: { one: 'list', many: 'lists', article: 'a' } },
    9: { record: { one: 'vendor', many: 'vendors', article: 'a' }, list: { one: 'list', many: 'lists', article: 'a' } } })
  mockInvoke.mockReset()
  notes = []
  fits = [
    { template: tpl(1, 'Overdue notice'), fit: 'linked', list_id: BOOKS, list_name: 'Books', records: [book(50, 'Atlas')] },
    { template: tpl(2, 'Return checklist'), fit: 'linked', list_id: BOOKS, list_name: 'Books', records: [book(50, 'Atlas'), book(51, 'Birds'), book(52, 'Clouds', 0)] },
    { template: tpl(3, 'Welcome letter', 1), fit: 'here' },
    { template: tpl(4, 'Invoice reminder'), fit: 'other', list_id: 9, list_name: 'Vendors' },
    { template: tpl(5, 'Broken'), fit: 'other', list_id: null, list_name: null },
  ]
  mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
    if (channel === 'letter-template:for-record') return Promise.resolve({ ok: true, data: fits })
    if (channel === 'letter-template:generate') return Promise.resolve({ ok: true, data: { text: `Letter ${args.slice(1).join('/')}`, unknown: [] } })
    if (channel === 'letter-template:export-pdf') return Promise.resolve({ ok: true, data: '/home/me/letter.pdf' })
    if (channel === 'case-log:create') { notes.push(args); return Promise.resolve({ ok: true, data: 1 }) }
    return Promise.resolve({ ok: true, data: null })
  })
})

describe('letter picker on a borrower\'s page', () => {
  it('asks for this record and list, and groups the letters in plain words', async () => {
    open(); await settle()
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:for-record', 10, MEMBERS)
    const groups = Array.from(picker().querySelectorAll('optgroup')).map(g => [g.label, Array.from(g.querySelectorAll('option')).map(o => o.textContent)])
    expect(groups).toEqual([
      ['Letters for this client', ['Welcome letter (built-in)']],
      ['Made for something linked to this client', ['Overdue notice — for book Atlas', 'Return checklist — for one of 3 books']],
      ['Written for another caseload', ['Invoice reminder — written for Vendors', 'Broken']],
    ])
  })

  it('leaves out groups with nothing in them', async () => {
    fits = fits.filter(f => f.fit === 'linked')
    open(); await settle()
    expect(Array.from(picker().querySelectorAll('optgroup')).map(g => g.label)).toEqual(['Made for something linked to this client'])
  })

  it('opens on the first letter that fits here, else the first through a link, else the first', async () => {
    open(); await settle()
    expect(picker().value).toBe('3')
  })

  it('opens on the first through-a-link letter when none fit here', async () => {
    fits = fits.filter(f => f.fit !== 'here')
    open(); await settle()
    expect(picker().value).toBe('1')
  })

  it('opens on the first letter when every one is for another list', async () => {
    fits = fits.filter(f => f.fit === 'other')
    open(); await settle()
    expect(picker().value).toBe('4')
  })
})

describe('a letter made through a link', () => {
  it('with one linked record says what will happen, and fills it in from that record', async () => {
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '1' } })
    expect(screen.getByText('This letter is written for books, so it is filled in from Atlas.')).toBeTruthy()
    // Only linked records are offered. This record is never a choice: asked who the letter is
    // "for", people picked the borrower and got a letter with every book placeholder left as typed.
    expect(within(which()).getAllByRole('option').map(o => o.textContent)).toEqual(['Atlas'])
    expect(which().value).toBe('50')
    expect(without().checked).toBe(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 1, 50, BOOKS)
    // The letter is still this record's; the window says where the details came from
    expect(screen.getByRole('heading', { name: "Letter for Ada Fernwood" })).toBeTruthy()
    expect(screen.getByText('Filled in from book Atlas.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /instead$/ })).toBeNull()
  })

  it('with several asks which one, and does not make a letter until one is chosen', async () => {
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '2' } })
    expect(which().required).toBe(true)
    expect(within(which()).getAllByRole('option').map(o => o.textContent)).toEqual(['Choose one…', 'Atlas', 'Birds', 'Clouds (archived)'])
    const make = screen.getByRole('button', { name: 'Fill in letter' }) as HTMLButtonElement
    expect(make.disabled).toBe(true)
    fireEvent.click(make)
    expect(mockInvoke.mock.calls.some(c => c[0] === 'letter-template:generate')).toBe(false)
    fireEvent.change(which(), { target: { value: '51' } })
    expect((screen.getByRole('button', { name: 'Fill in letter' }) as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 2, 51, BOOKS)
  })

  it('a chosen record belongs to that letter: another letter through a link asks again', async () => {
    fits.push({ template: tpl(6, 'Fine receipt'), fit: 'linked', list_id: BOOKS, list_name: 'Books', records: [book(50, 'Atlas'), book(51, 'Birds')] })
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '2' } })
    fireEvent.change(which(), { target: { value: '51' } })
    fireEvent.change(picker(), { target: { value: '6' } })
    expect(which().value).toBe('')
    expect((screen.getByRole('button', { name: 'Fill in letter' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('can be made without the linked record: it says what that means, and offers the way back', async () => {
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel === 'letter-template:for-record') return Promise.resolve({ ok: true, data: fits })
      if (channel === 'letter-template:generate') return Promise.resolve({ ok: true, data: { text: `Loan for {{field:Due back}} ${args.slice(1).join('/')}`, unknown: ['{{field:Due back}}'] } })
      if (channel === 'letter-template:export-pdf') return Promise.resolve({ ok: true, data: '/home/me/letter.pdf' })
      if (channel === 'case-log:create') { notes.push(args); return Promise.resolve({ ok: true, data: 1 }) }
      return Promise.resolve({ ok: true, data: null })
    })
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '1' } })
    fireEvent.click(without())
    expect(screen.queryByText(/so it is filled in from/)).toBeNull()
    expect(screen.getByText('What this letter takes from a book will be left as placeholders for you to fill in by hand.')).toBeTruthy()
    expect(which().disabled).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 1, 10, MEMBERS)
    expect(screen.getByRole('heading', { name: "Letter for Ada Fernwood" })).toBeTruthy()
    expect(screen.queryByText(/^Filled in from/)).toBeNull()
    // The warning says which placeholders this record can't fill in
    expect(screen.getByText(/aren't recognized|weren't recognized|weren.t recognized|left as typed/i)).toBeTruthy()
    const save = screen.getByRole('button', { name: /Save as PDF/ }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(notes).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Select next part' }))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(document.activeElement).toBe(box)
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('{{field:Due back}}')
    fireEvent.click(screen.getByLabelText(/Keep these parts as written/))
    expect(save.disabled).toBe(false)
    fireEvent.change(box, { target: { value: 'Due {{field:Due back}}' } })
    expect(save.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText(/Keep these parts as written/))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save as PDF/ })) })
    expect(notes).toEqual([[10, 'Letter: Overdue notice', 'system', null]])
    // One click goes back to the linked book
    fireEvent.click(screen.getByRole('button', { name: 'Fill it in from a book instead' }))
    expect(without().checked).toBe(false)
    expect(which().value).toBe('50')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 1, 50, BOOKS)
    expect(screen.getByText('Filled in from book Atlas.')).toBeTruthy()
  })

  it('with several linked records it can be made without one too, and unticking asks which again', async () => {
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '2' } })
    fireEvent.click(without())
    fireEvent.click(without())
    expect(which().value).toBe('')
    expect((screen.getByRole('button', { name: 'Fill in letter' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(without())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 2, 10, MEMBERS)
  })

  it('notes the letter on the record it is about and on the record whose page it was made from', async () => {
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '1' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save as PDF/ })) })
    expect(notes).toEqual([
      [50, 'Letter: Overdue notice', 'system', null],
      [10, 'Letter: Overdue notice', 'system', null],
    ])
    // Once only, however many times it is saved
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save as PDF/ })) })
    expect(notes).toHaveLength(2)
  })
})

describe('letters that fit here, and letters for another list', () => {
  it('only notes a successful copy, leaving a refused copy ready for manual copying', async () => {
    open(); await settle()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    const clipboard = vi.mocked(window.api.copyToClipboard)
    clipboard.mockResolvedValueOnce({ ok: false, error: 'Copy failed.' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
    expect(notes).toEqual([])
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(box.value)
    clipboard.mockResolvedValueOnce({ ok: true, data: true })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
    expect(clipboard).toHaveBeenLastCalledWith(box.value)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
    expect(notes).toEqual([[10, 'Letter: Welcome letter', 'system', null]])
  })

  it('never notes a print request or a cancelled PDF save as a completed letter', async () => {
    open(); await settle()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    const print = screen.getByRole('button', { name: /Print…/ })
    vi.mocked(printLetterText).mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.click(print)
    expect(toast.error).toHaveBeenCalledWith("We couldn't open the print dialog. Try saving as a PDF.")
    fireEvent.click(print)
    expect(printLetterText).toHaveBeenCalledTimes(2)
    const save = screen.getByRole('button', { name: /Save as PDF/ })
    mockInvoke.mockResolvedValueOnce({ ok: true, data: null })
    await act(async () => { fireEvent.click(save) })
    expect(notes).toEqual([])
    await act(async () => { fireEvent.click(save) })
    expect(notes).toEqual([[10, 'Letter: Welcome letter', 'system', null]])
  })

  it('keeps a wide table aligned while the letter stays editable, then restores the normal picker width', async () => {
    open(); await settle()
    const line = 'Reading'.padEnd(112) + 'Amount'
    const table = {
      text: line + '\n' + 'Meter reading'.padEnd(112) + '$55.00',
      head: ['Reading', 'Amount'], body: [['Meter reading', '$55.00']],
      align: ['left', 'right'], empty: false, lines: [], totals: null,
    }
    const text = 'Dear Ada,\n' + table.text
    mockInvoke.mockResolvedValueOnce({ ok: true, data: { text, tables: [table], unknown: [] } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(box.value).toBe(text)
    expect(box.classList.contains('font-mono')).toBe(true)
    expect(box.style.minWidth).toContain(`${line.length}ch`)
    expect(box.parentElement!.classList.contains('overflow-x-auto')).toBe(true)
    const dialog = screen.getByRole('dialog')
    expect(dialog.style.maxWidth).toContain('82rem')
    const edited = text.replace('Dear Ada,', 'Hello Ada,')
    fireEvent.change(box, { target: { value: edited } })
    expect(screen.queryByText(/Edited tables/)).toBeNull()
    fireEvent.change(box, { target: { value: edited + '1' } })
    const note = screen.getByText(/Edited tables/)
    expect(box.getAttribute('aria-describedby')).toBe(note.id)
    fireEvent.change(box, { target: { value: edited } })
    expect(screen.queryByText(/Edited tables/)).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save as PDF/ })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:export-pdf', { text: edited, tables: [table] })
    fireEvent.click(screen.getByRole('button', { name: 'Change template' }))
    expect(dialog.style.maxWidth).toBe('')
  })

  it('a letter that fits here is made for this record and noted once, on it', async () => {
    open(); await settle()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 3, 10, MEMBERS)
    expect(screen.getByRole('heading', { name: "Letter for Ada Fernwood" })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save as PDF/ })) })
    expect(notes).toEqual([[10, 'Letter: Welcome letter', 'system', null]])
  })

  it('a letter written for a list this record has no link into says so before and after filling it in', async () => {
    mockInvoke.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel === 'letter-template:for-record') return Promise.resolve({ ok: true, data: fits })
      if (channel === 'letter-template:generate') return Promise.resolve({ ok: true, data: { text: `Loan for {{field:Due back}} ${args.slice(1).join('/')}`, unknown: ['{{field:Due back}}'] } })
      return Promise.resolve({ ok: true, data: null })
    })
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '4' } })
    expect(screen.queryByText(/so it is filled in from/)).toBeNull()
    expect(screen.queryByLabelText(/^Which/)).toBeNull()
    const why = "This letter is written for vendors, and Ada Fernwood isn't linked to one. What it takes from a vendor will be left as placeholders."
    expect(screen.getByText(why)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fill in letter' })) })
    expect(mockInvoke).toHaveBeenCalledWith('letter-template:generate', 4, 10, MEMBERS)
    expect(screen.getByText(why)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /instead$/ })).toBeNull()
    expect(screen.getByText(/aren't recognized|weren't recognized|weren.t recognized|left as typed/i)).toBeTruthy()
  })

  it('a letter that fits no list says its placeholders match nothing', async () => {
    open(); await settle()
    fireEvent.change(picker(), { target: { value: '5' } })
    expect(screen.getByText("This letter has placeholders that don't match anything here, so they will be left as typed.")).toBeTruthy()
  })

  it('a letter that fits here has no warning and no choice', async () => {
    open(); await settle()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('says so when there are no letters at all', async () => {
    fits = []
    open(); await settle()
    expect(screen.getByText(/no letter templates yet/)).toBeTruthy()
  })
})
