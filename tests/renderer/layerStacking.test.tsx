// @vitest-environment jsdom
/**
 * Things that float over the app, opened on top of one another: whatever
 * opened last is drawn on top, Escape closes only the topmost (in reverse
 * order, one at a time, wherever focus is), a thing underneath never takes the
 * key or the click meant for the one above, each one's own close button works
 * while others are open, and the help window and the "Show me" guide stay
 * above all of it without stopping what they describe from closing.
 *
 * The owner's report (2026-11-27): help text and menus opened behind ones
 * above them, and the topmost couldn't be closed until the one in the middle
 * was. The cause: fixed z-index numbers per kind (a menu at 9999 over the help
 * window at 350; dialogs at 50, 150 and 200 that could open over or under one
 * another), and dialogs with their own Escape listeners that didn't know what
 * was above them. src/renderer/components/ui/layerStack.ts is the one stack now.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React, { useState } from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
Object.defineProperty(window, 'api', { value: { invoke: vi.fn(async () => ({ ok: true, data: [] })), on: () => () => {} }, writable: true, configurable: true })

import { Dialog } from '../../src/renderer/components/ui/Dialog'
import { MenuButton } from '../../src/renderer/components/ui/RowMenu'
import { ExplainOptions } from '../../src/renderer/components/help/ExplainOptions'
import { HelpHost } from '../../src/renderer/components/help/HelpHost'
import { ScreenHint, HINT_SETTLE_MS } from '../../src/renderer/components/onboarding/ScreenHint'
import { SampleDataBanner } from '../../src/renderer/components/shared/SampleDataBanner'
import { useHelpStore } from '../../src/renderer/stores/helpStore'
import { useHintStore } from '../../src/renderer/stores/hintStore'
import { useGridStore } from '../../src/renderer/stores/gridStore'
import { openLayerCount, LAYER_MAX } from '../../src/renderer/components/ui/layerStack'
import { LAYER } from '../../src/renderer/components/ui/layers'
import { setWords, setFeatures } from './vocabFixture'

const esc = (on: EventTarget = document.activeElement ?? document.body) => act(() => { fireEvent.keyDown(on, { key: 'Escape' }) })
const settle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const dialogNamed = (name: string) => screen.queryByRole('dialog', { name })
const zOf = (el: Element | null | undefined): number => Number((el as HTMLElement | null)?.style.zIndex || 0)
/** The outermost fixed element a dialog panel sits in (where its z-index is) */
const shellOf = (name: string) => dialogNamed(name)!.parentElement!

/** A dialog that can open another dialog and has a menu, like Column settings */
function Stack({ withHelp = false }: { withHelp?: boolean }) {
  const [a, setA] = useState(true)
  const [b, setB] = useState(false)
  const items = [{ label: 'Rename', onSelect: () => {} }, { label: 'Hide', onSelect: () => {} }]
  return (
    <MemoryRouter>
      <Dialog open={a} onClose={() => setA(false)} title="First">
        {withHelp && <ExplainOptions topic="col-settings" />}
        <MenuButton label="First menu" items={items} />
        <button type="button" onClick={() => setB(true)}>Open second</button>
        <Dialog open={b} onClose={() => setB(false)} title="Second">
          <MenuButton label="Second menu" items={items} />
        </Dialog>
      </Dialog>
      <HelpHost />
    </MemoryRouter>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  setWords()
  setFeatures()
  useHelpStore.setState({ open: false, minimized: false, topicId: null, section: null, query: '', guide: null, tip: null, rect: null })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('layers opened on top of one another', () => {
  it('a dialog, a second dialog from it, and a menu in that: drawn in that order, Escape closes them in reverse, one at a time', async () => {
    render(<Stack />)
    fireEvent.click(screen.getByRole('button', { name: 'Open second' }))
    await settle()
    fireEvent.click(within(dialogNamed('Second')!).getByRole('button', { name: /Second menu/ }))
    await settle()
    const menu = screen.getByRole('menu')
    expect(openLayerCount()).toBe(3)
    expect(zOf(shellOf('Second'))).toBeGreaterThan(zOf(shellOf('First')))
    expect(zOf(menu)).toBeGreaterThan(zOf(shellOf('Second')))

    // Focus inside the menu
    esc(menu)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(dialogNamed('Second')).not.toBeNull()
    // Focus left on the page (body): still only the top one closes
    ;(document.activeElement as HTMLElement | null)?.blur()
    esc(document.body)
    expect(dialogNamed('Second')).toBeNull()
    expect(dialogNamed('First')).not.toBeNull()
    esc(document.body)
    expect(dialogNamed('First')).toBeNull()
    expect(openLayerCount()).toBe(0)
  })

  it('Escape pressed with focus in a dialog underneath closes the one on top, not the one focus is in', async () => {
    render(<Stack />)
    const opener = screen.getByRole('button', { name: 'Open second' })
    fireEvent.click(opener)
    await settle()
    opener.focus()
    esc(opener)
    expect(dialogNamed('Second')).toBeNull()
    expect(dialogNamed('First')).not.toBeNull()
  })

  it("each one's own close button works while the others are open", async () => {
    render(<Stack />)
    fireEvent.click(screen.getByRole('button', { name: 'Open second' }))
    await settle()
    fireEvent.click(within(dialogNamed('Second')!).getByRole('button', { name: /Second menu/ }))
    await settle()
    // The second dialog's X, with its menu still open: only the second goes (its menu with it)
    fireEvent.click(within(dialogNamed('Second')!).getByRole('button', { name: 'Close' }))
    expect(dialogNamed('Second')).toBeNull()
    expect(dialogNamed('First')).not.toBeNull()
    fireEvent.click(within(dialogNamed('First')!).getByRole('button', { name: 'Close' }))
    expect(dialogNamed('First')).toBeNull()
  })

  it('a click on the backdrop while a menu is open above the dialog closes only the menu', async () => {
    render(<Stack />)
    fireEvent.click(screen.getByRole('button', { name: /First menu/ }))
    await settle()
    expect(screen.getByRole('menu')).toBeTruthy()
    const backdrop = shellOf('First').querySelector('[data-dialog-backdrop]')!
    act(() => { fireEvent.pointerDown(backdrop); fireEvent.mouseDown(backdrop) })
    act(() => { fireEvent.click(backdrop) })
    await settle()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(dialogNamed('First')).not.toBeNull()
  })

  it('a dialog, then "Explain these options" from it, then a menu in the dialog: the help window is above all; Escape closes the menu, then the dialog, and the help window stays', async () => {
    render(<Stack withHelp />)
    fireEvent.click(screen.getByRole('button', { name: 'Explain these options' }))
    await settle()
    const help = dialogNamed('How do I…?')!
    expect(help).not.toBeNull()
    fireEvent.click(within(dialogNamed('First')!).getByRole('button', { name: /First menu/ }))
    await settle()
    const menu = screen.getByRole('menu')
    // The help window's own layer is above every stacked one
    expect(help.className).toContain(LAYER.help)
    expect(zOf(menu)).toBeLessThanOrEqual(LAYER_MAX)
    expect(Number(LAYER.help.match(/\d+/)![0])).toBeGreaterThan(LAYER_MAX)

    esc(menu)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(dialogNamed('First')).not.toBeNull()
    expect(dialogNamed('How do I…?')).not.toBeNull()
    esc(dialogNamed('First')!)
    expect(dialogNamed('First')).toBeNull()
    expect(dialogNamed('How do I…?')).not.toBeNull()
  })

  it('Escape inside the help window closes only the help window, never the dialog under it; its close button works with the dialog and a menu open', async () => {
    render(<Stack withHelp />)
    fireEvent.click(screen.getByRole('button', { name: 'Explain these options' }))
    await settle()
    // Escape from inside the help window
    esc(within(dialogNamed('How do I…?')!).getAllByRole('button')[0]!)
    expect(dialogNamed('How do I…?')).toBeNull()
    expect(dialogNamed('First')).not.toBeNull()

    // Again, then a menu in the dialog, then the help window's own close button
    fireEvent.click(screen.getByRole('button', { name: 'Explain these options' }))
    await settle()
    fireEvent.click(within(dialogNamed('First')!).getByRole('button', { name: /First menu/ }))
    await settle()
    fireEvent.click(within(dialogNamed('How do I…?')!).getByRole('button', { name: /^Close/ }))
    expect(dialogNamed('How do I…?')).toBeNull()
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(dialogNamed('First')).not.toBeNull()
  })

  it('a dialog opened over the help window: Escape in the dialog closes the dialog only, and the help window can still be closed while it is open', async () => {
    function OverHelp() {
      const [open, setOpen] = useState(false)
      return (
        <MemoryRouter>
          <button type="button" onClick={() => setOpen(true)}>Open a dialog</button>
          <Dialog open={open} onClose={() => setOpen(false)} title="Later"><input aria-label="Name" /></Dialog>
          <HelpHost />
        </MemoryRouter>
      )
    }
    render(<OverHelp />)
    act(() => useHelpStore.getState().ask())
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Open a dialog' }))
    await settle()
    esc(screen.getByLabelText('Name'))
    expect(dialogNamed('Later')).toBeNull()
    expect(dialogNamed('How do I…?')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open a dialog' }))
    await settle()
    fireEvent.click(within(dialogNamed('How do I…?')!).getByRole('button', { name: /^Close/ }))
    expect(dialogNamed('How do I…?')).toBeNull()
    expect(dialogNamed('Later')).not.toBeNull()
  })

  it('a hint bubble, then a dialog: the hint gives way, Escape closes the dialog (the hint never takes it), and a hint shown alone still closes with Escape', async () => {
    useHintStore.setState({ seen: new Set() })
    const target = document.createElement('button')
    target.setAttribute('data-tour', 'dashboard-tabs')
    document.body.appendChild(target)
    function HintThenDialog() {
      const [open, setOpen] = useState(false)
      return (
        <MemoryRouter initialEntries={['/dashboard']}>
          <button type="button" onClick={() => setOpen(true)}>Open a dialog</button>
          <ScreenHint blocked={false} />
          <Dialog open={open} onClose={() => setOpen(false)} title="Over the hint"><p>Body</p></Dialog>
        </MemoryRouter>
      )
    }
    const view = render(<HintThenDialog />)
    await settle(HINT_SETTLE_MS)
    expect(screen.queryByTestId('screen-hint')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open a dialog' }))
    await settle(600)
    expect(screen.queryByTestId('screen-hint')).toBeNull()
    esc(document.body)
    expect(dialogNamed('Over the hint')).toBeNull()
    view.unmount()
    target.remove()

    // On its own, the hint answers Escape
    useHintStore.setState({ seen: new Set() })
    const again = document.createElement('button')
    again.setAttribute('data-tour', 'dashboard-tabs')
    document.body.appendChild(again)
    render(<MemoryRouter initialEntries={['/dashboard']}><ScreenHint blocked={false} /></MemoryRouter>)
    await settle(HINT_SETTLE_MS)
    expect(screen.queryByTestId('screen-hint')).not.toBeNull()
    esc(document.body)
    await settle(50)
    expect(screen.queryByTestId('screen-hint')).toBeNull()
    again.remove()
  })

  it('a dialog with its own Escape handling (the sample-data question) under a ui dialog: only the top one closes', async () => {
    const answer = vi.fn(async () => {})
    useGridStore.setState({ sampleKeepPrompt: 7, answerSampleRow: answer } as never)
    function ShellThenDialog() {
      const [open, setOpen] = useState(false)
      return (
        <MemoryRouter>
          <SampleDataBanner />
          <button type="button" onClick={() => setOpen(true)}>Open over it</button>
          <Dialog open={open} onClose={() => setOpen(false)} title="On top"><p>Body</p></Dialog>
        </MemoryRouter>
      )
    }
    render(<ShellThenDialog />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Open over it' }))
    await settle()
    expect(zOf(shellOf('On top'))).toBeGreaterThan(zOf(screen.getByRole('dialog', { name: /Keep this as a real/ }).parentElement))
    esc(document.body)
    expect(dialogNamed('On top')).toBeNull()
    expect(answer).not.toHaveBeenCalled()
    esc(document.body)
    expect(answer).toHaveBeenCalledWith(7, 'later')
  })
})
