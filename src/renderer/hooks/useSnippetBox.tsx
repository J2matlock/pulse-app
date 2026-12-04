/**
 * The "/" snippet menu for any plain text box: a saved note being edited, a
 * contact's history entry, a form's text answers, the letter editor. The new-note
 * box and the scratch pad keep their own (they handle several boxes and rich text).
 *
 * Snippets are read when the box first takes focus, so a list of boxes (every
 * note on a record page) costs nothing until one is used. With the Snippets
 * feature off, "/" is just a slash.
 */
import React, { useEffect, useId, useRef, useState } from 'react'
import type { Snippet } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'
import { detectTrigger, expandVariables, toLetterPlaceholders } from '../utils/snippetExpander'
import { SnippetMenu, caretRectInTextarea, handleSnippetMenuKey, menuFor, snippetStatusText, type CaretRect, type SnippetMenuState } from '../components/profile/SnippetMenu'
import { useFeature } from './useFeature'
import { useSettingsStore } from '../stores/settingsStore'

type Box = HTMLTextAreaElement | HTMLInputElement

export interface SnippetBox {
  /** Spread on the text box; its own onChange/onKeyDown go through `onChange` and `onKeyDown` below */
  boxProps: {
    onFocus: (e: React.FocusEvent<Box>) => void
    onBlur: () => void
    'aria-autocomplete'?: 'list'
    'aria-controls'?: string
    'aria-activedescendant'?: string
  }
  /** Call from the box's onChange after setting the value */
  onChange: (e: React.ChangeEvent<Box>) => void
  /** Call first in the box's onKeyDown; true when the key was the menu's (then do nothing else with it) */
  onKeyDown: (e: React.KeyboardEvent<Box>) => boolean
  /** The menu and its status line, to render next to the box */
  menu: React.ReactNode
}

export function useSnippetBox({ value, setValue, name, letterTemplate = false }: {
  value: string
  setValue: (v: string) => void
  /** Fills {name} in a snippet; left as typed when there's no record */
  name?: string | null
  /** A letter template: {today}, {now} and {name} become the letter's placeholders, filled in when each letter is made */
  letterTemplate?: boolean
}): SnippetBox {
  const snippetsOn = useFeature('snippets')
  const dateFormat = useSettingsStore(s => s.dateFormat)
  const clockFormat = useSettingsStore(s => s.clockFormat)
  const [snippets, setSnippets] = useState<Snippet[] | null>(null)
  const [menu, setMenu] = useState<SnippetMenuState | null>(null)
  const [caret, setCaret] = useState<CaretRect | null>(null)
  const [selected, setSelected] = useState(0)
  const menuRef = useRef(menu)
  const selectedRef = useRef(selected)
  const boxRef = useRef<Box | null>(null)
  const loading = useRef(false)
  const id = useId()
  useEffect(() => { menuRef.current = menu }, [menu])
  useEffect(() => { selectedRef.current = selected }, [selected])
  useEffect(() => { setSelected(0) }, [menu?.items.length])

  function load(): void {
    if (!snippetsOn || snippets !== null || loading.current) return
    loading.current = true
    void safeInvoke(IPC.SNIPPET_GET_ALL).then(res => { setSnippets(res.ok && Array.isArray(res.data) ? res.data : []) })
  }

  function close(): void { setMenu(null) }

  function apply(snippet: Snippet): void {
    const el = boxRef.current
    if (!el) return
    const cursor = el.selectionStart ?? value.length
    const before = value.slice(0, cursor)
    const match = detectTrigger(before)
    if (!match) return
    const expanded = letterTemplate ? toLetterPlaceholders(snippet.expansion) : expandVariables(snippet.expansion, name ?? undefined, { dateFormat, clockFormat })
    setValue(before.slice(0, -match.trigger.length) + expanded + value.slice(cursor))
    close()
    const at = before.length - match.trigger.length + expanded.length
    requestAnimationFrame(() => { el.setSelectionRange(at, at); el.focus() })
  }

  const open = !!menu && menu.items.length > 0
  return {
    boxProps: {
      onFocus: e => { boxRef.current = e.currentTarget; load() },
      onBlur: close,
      ...(snippetsOn ? { 'aria-autocomplete': 'list' as const } : {}),
      ...(open ? { 'aria-controls': id, 'aria-activedescendant': `${id}-opt-${Math.min(selected, menu.items.length - 1)}` } : {}),
    },
    onChange: e => {
      const el = e.currentTarget
      boxRef.current = el
      if (!snippetsOn) return
      if (snippets === null) { load(); return }
      const cursor = el.selectionStart ?? el.value.length
      const match = detectTrigger(el.value.slice(0, cursor))
      const next = match ? menuFor(snippets, match.query, menuRef.current) : null
      setMenu(next)
      if (next) setCaret(caretRectInTextarea(el as HTMLTextAreaElement, cursor))
    },
    onKeyDown: e => {
      const mine = handleSnippetMenuKey(e, menuRef.current, selectedRef.current, { select: setSelected, pick: apply, close })
      // Inside a dialog, Esc and Enter close the menu or insert, not the dialog or the edit
      if (mine) e.stopPropagation()
      return mine
    },
    menu: (
      <>
        <span role="status" className="sr-only">{snippetStatusText(menu)}</span>
        {menu && <SnippetMenu id={id} menu={menu} selected={selected} caret={caret} onPick={apply} onClose={close} />}
      </>
    ),
  }
}
