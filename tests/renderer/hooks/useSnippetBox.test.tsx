// @vitest-environment jsdom
/** The "/" snippet menu in any plain text box: an edited note, a contact's history, form answers, the letter editor. */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React, { useState } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mockInvoke = vi.fn()
Object.defineProperty(window, 'api', { value: { invoke: mockInvoke, on: vi.fn(() => () => {}) }, writable: true })

import { useSnippetBox } from '../../../src/renderer/hooks/useSnippetBox'
import { useWorkspaceStore } from '../../../src/renderer/stores/workspaceStore'

function Box({ name, onEscape }: { name?: string; onEscape?: () => void }): React.ReactElement {
  const [value, setValue] = useState('')
  const snippet = useSnippetBox({ value, setValue, name })
  return (
    <div onKeyDown={e => { if (e.key === 'Escape') onEscape?.() }}>
      <textarea aria-label="Text" value={value} {...snippet.boxProps}
        onChange={e => { setValue(e.target.value); snippet.onChange(e) }}
        onKeyDown={e => { snippet.onKeyDown(e) }} />
      {snippet.menu}
    </div>
  )
}

const type = (el: HTMLTextAreaElement, value: string) => fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } })

beforeEach(() => {
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((channel: string) => Promise.resolve(channel === 'snippet:get-all'
    ? { ok: true, data: [{ id: 1, trigger_text: 'fu', expansion: 'Call {name} to follow up', category: null }] }
    : { ok: true, data: null }))
  useWorkspaceStore.setState(s => ({ features: { ...s.features, snippets: true } }))
})

describe('useSnippetBox', () => {
  it('reads snippets only once the box is used, and inserts one with Tab, filling in the name', async () => {
    render(<Box name="Ana" />)
    expect(mockInvoke).not.toHaveBeenCalled()
    const box = screen.getByLabelText('Text') as HTMLTextAreaElement
    fireEvent.focus(box)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('snippet:get-all'))
    type(box, 'Next: /fu')
    expect(await screen.findByTestId('snippet-menu')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Tab' })
    await waitFor(() => expect(box.value).toBe('Next: Call Ana to follow up'))
    expect(screen.queryByTestId('snippet-menu')).toBeNull()
  })

  it('Esc closes the menu without reaching the dialog or editor around it', async () => {
    const onEscape = vi.fn()
    render(<Box onEscape={onEscape} />)
    const box = screen.getByLabelText('Text') as HTMLTextAreaElement
    fireEvent.focus(box)
    await waitFor(() => expect(mockInvoke).toHaveBeenCalled())
    type(box, '/f')
    await screen.findByTestId('snippet-menu')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByTestId('snippet-menu')).toBeNull()
    expect(onEscape).not.toHaveBeenCalled()
    // With the menu closed, Esc is the box's again
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
  })

  it('with Snippets switched off, "/" is just a slash and nothing is read', async () => {
    useWorkspaceStore.setState(s => ({ features: { ...s.features, snippets: false } }))
    render(<Box />)
    const box = screen.getByLabelText('Text') as HTMLTextAreaElement
    fireEvent.focus(box)
    type(box, '/fu')
    expect(screen.queryByTestId('snippet-menu')).toBeNull()
    expect(mockInvoke).not.toHaveBeenCalled()
  })
})
