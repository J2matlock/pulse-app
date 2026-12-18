import React, { useRef, useEffect, useState, useId } from 'react'
import toast from 'react-hot-toast'
import type { Column } from '../../../shared/types'
import type { ColumnType } from '../../../shared/columnTraits'
import { numberInputOk, parseNumberCell } from '../../../shared/numbers'
import type { NavDirection } from '../../hooks/useGridCellNavigation'
import { DateField, DATE_FIELD_TEXT } from '../ui/DateField'

export type { NavDirection }

interface Props {
  column: Column
  value: string | null
  onSave: (value: string | null, navDirection?: NavDirection) => void
  onCancel: () => void
  /**
   * Escape threw away typing that differs from the stored value. The caller
   * makes it an Undo step that puts the typing back (persona study D5).
   */
  onDiscard?: (typed: string) => void
  /** Shown in an empty text editor, e.g. on a record just added (UX-B-39) */
  placeholder?: string
  /** First character typed directly onto a focused cell, so Excel-style typing never loses key #1 */
  initialChar?: string
}

/** The kinds whose typing Escape can put back. A date's old value is never lost, so it has nothing to put back */
const DISCARDABLE: ReadonlySet<ColumnType> = new Set<ColumnType>(['text', 'notes', 'address', 'phone', 'email', 'url', 'number', 'currency'])

const NUMBER_HINT = 'Enter a complete number, like 12.50 or 1,200.50.'

/** Native number inputs reject formatted amounts. Keep the digits, including trailing zeros. */
function numberEditText(text: string): string {
  return text.replace(/[$,\s]/g, '').replace(/^\+/, '').replace(/\.(?=[eE]|$)/, '')
}

const BASE_STYLE: React.CSSProperties = {
  width: '100%',
  height: '100%',
  border: 'none',
  outline: '3px solid #2563EB',
  outlineOffset: '-3px',
  padding: '0 12px',
  fontSize: '15px',
  fontFamily: 'inherit',
  boxSizing: 'border-box'
}

// Colors come from classes so an open editor follows dark mode, native date and select pickers included
const EDITOR_CLASS = 'bg-white text-slate-800 dark:bg-slate-800 dark:text-slate-100'
// A date needs its room for the digits and the calendar button in a narrow cell
const DATE_STYLE: React.CSSProperties = { ...BASE_STYLE, padding: '0 4px 0 8px' }
const CHECKBOX_STYLE: React.CSSProperties = { ...BASE_STYLE, display: 'flex', alignItems: 'center', padding: '0 12px' }
const SELECT_STYLE: React.CSSProperties = { ...BASE_STYLE, cursor: 'pointer' }
const TEXTAREA_NOTES_STYLE: React.CSSProperties = { ...BASE_STYLE, resize: 'none', padding: '8px 12px', height: 88 }
const TEXTAREA_ADDRESS_STYLE: React.CSSProperties = { ...BASE_STYLE, resize: 'none', padding: '8px 12px', height: 72 }

/**
 * CellEditor renders the appropriate editor for each Phase 1 column type:
 * text, date, number, checkbox, dropdown
 *
 * Text/number: saves on Enter, Tab, or blur (click outside). Typing is uninterrupted.
 * Checkbox/date/dropdown: saves immediately on change.
 */
export function CellEditor({ column, value, onSave, onCancel, onDiscard, placeholder, initialChar }: Props): React.ReactElement {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(null)
  const kind = column.column_type
  const numeric = kind === 'number' || kind === 'currency'
  // Keep ambiguous old imports visible exactly as entered until corrected.
  const legacy = numeric && !!value && !numberInputOk(value)
  const original = numeric && !legacy ? numberEditText(value ?? '') : (value ?? '')
  const [localValue, setLocalValue] = useState(initialChar ?? original)
  const savedRef = useRef(false)
  const [numberError, setNumberError] = useState(false)
  const partialRef = useRef(false)
  const hintId = useId()

  function warnNumber(message: string) {
    setNumberError(true)
    toast.error(message, { id: hintId, ariaProps: { role: 'alert', 'aria-live': 'assertive' } })
  }

  function resumeNumber(badInput: boolean) {
    partialRef.current = badInput
    if (numberError) {
      toast.dismiss(hintId)
      setNumberError(false)
    }
  }

  const guardedSave = (val: string | null, navDirection?: NavDirection) => {
    if (savedRef.current) return
    if (numeric) {
      // Chromium reads both a deliberate clear and unfinished typing ("1e", "-")
      // as an empty string. Only the former can erase a stored amount.
      const el = inputRef.current
      const partial = partialRef.current || (el instanceof HTMLInputElement && el.validity.badInput)
      const unchanged = (val ?? '') === original
      if (partial || numberError || (!unchanged && val !== null && !numberInputOk(val))) {
        if (navDirection) warnNumber(NUMBER_HINT)
        else {
          savedRef.current = true
          warnNumber("That number wasn't saved. " + NUMBER_HINT)
          onCancel()
        }
        return
      }
      if (unchanged && legacy) {
        savedRef.current = true
        onCancel()
        return
      }
      if (unchanged) val = value
      else if (val !== null) val = numberEditText(val)
    }
    savedRef.current = true
    onSave(val, navDirection)
  }

  // Focus once, when the editor opens, for the column it opened on
  const openedTypeRef = useRef(column.column_type)
  const seededRef = useRef(initialChar !== undefined)
  useEffect(() => {
    const el = inputRef.current
    const openedType = openedTypeRef.current
    if (el) {
      el.focus()
      if (openedType === 'dropdown' || openedType === 'status') {
        try {
          if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement) el.showPicker()
        } catch { /* showPicker may throw if no user gesture */ }
      } else if (el instanceof HTMLTextAreaElement || (seededRef.current && el instanceof HTMLInputElement)) {
        // Place caret at the end when editing a long note or when seeded by the user's first typed character
        const end = el.value.length
        try { el.setSelectionRange(end, end) } catch { /* number inputs don't support setSelectionRange */ }
      } else if (el instanceof HTMLInputElement) {
        el.select()
      }
    }
  }, [])

  // Screen readers hear the column's name and how to finish, not just "edit text" (AUDIT-043)
  const hint = kind === 'checkbox' ? 'Space ticks or unticks. Escape goes back.'
    : kind === 'dropdown' || kind === 'status' ? 'Pick one to save. Escape cancels.'
    : kind === 'notes' || kind === 'address' ? 'Tab saves. Escape cancels, and you can put it back. Enter starts a new line.'
    : kind === 'date' ? 'Enter saves. Escape cancels.'
    : 'Enter saves. Escape cancels, and you can put it back.'
  const a11y = { 'aria-label': column.name, 'aria-describedby': hintId }

  /** Escape: nothing is saved, and typing that differs from what's stored can be put back */
  function cancelEdit() {
    if (savedRef.current) return
    savedRef.current = true
    if (onDiscard && DISCARDABLE.has(kind) && localValue.trim() !== '' && localValue !== original && (!numeric || numberInputOk(localValue))) onDiscard(localValue)
    onCancel()
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation()
      cancelEdit()
    } else if (e.key === 'Enter' && !e.shiftKey) {
      if (numeric) e.preventDefault()
      e.stopPropagation()
      guardedSave(localValue === '' ? null : localValue, 'next-row')
    } else if (e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      guardedSave(localValue === '' ? null : localValue, e.shiftKey ? 'prev-col' : 'next-col')
    }
  }

  return (
    <>
      {renderEditor()}
      <span id={hintId} className="sr-only">{numberError && NUMBER_HINT + ' '}{hint}</span>
    </>
  )

  function renderEditor(): React.ReactElement {
    switch (column.column_type) {
      case 'checkbox': {
        const checked = localValue === 'true' || localValue === '1'
        return (
          <div className={EDITOR_CLASS} style={CHECKBOX_STYLE}>
            <input
              {...a11y}
              type="checkbox"
              checked={checked}
              className="w-5 h-5 cursor-pointer accent-blue-600"
              onChange={e => {
                const newVal = e.target.checked ? 'true' : 'false'
                setLocalValue(newVal)
                guardedSave(newVal)
              }}
            />
          </div>
        )
      }

      case 'date':
        // Saved only on Enter, Tab or leaving the cell, never mid-typing (the segments would reset).
        // A half-typed or impossible date is refused there and the stored one stays (persona study D1)
        return (
          <DateField
            {...a11y}
            size="cell"
            autoFocus
            className={EDITOR_CLASS}
            style={DATE_STYLE}
            value={value}
            onCommit={(v, how) => guardedSave(v, how === 'enter' ? 'next-row' : how === 'tab' ? 'next-col' : how === 'shift-tab' ? 'prev-col' : undefined)}
            onInvalid={(_message, how) => {
              // Enter and Tab keep the editor open with the message; clicking away can't, so it says so
              if (how !== 'blur' || savedRef.current) return
              savedRef.current = true
              toast.error(DATE_FIELD_TEXT.notSaved)
              onCancel()
            }}
            onCancel={onCancel}
          />
        )

      case 'number':
      case 'currency': {
        // The grid can open directly on a typed minus or decimal point. Assigning
        // either as the value of a number input silently drops that first key.
        const text = initialChar === undefined ? legacy : parseNumberCell(initialChar) === null
        return (
          <input
            {...a11y}
            aria-invalid={numberError || undefined}
            ref={inputRef as React.RefObject<HTMLInputElement>}
            type={text ? 'text' : 'number'}
            inputMode={text ? 'decimal' : undefined}
            step={kind === 'currency' ? '0.01' : undefined}
            className={EDITOR_CLASS}
            style={BASE_STYLE}
            value={localValue}
            onInput={e => {
              // Clearing an incomplete number fires input even when the exposed
              // value stays '' and React has no change to report.
              resumeNumber(e.currentTarget.validity.badInput)
            }}
            onChange={e => {
              resumeNumber(e.currentTarget.validity.badInput)
              setLocalValue(e.target.value)
            }}
            onPaste={e => {
              const raw = e.clipboardData.getData('text/plain')
              if (!numberInputOk(raw)) {
                e.preventDefault()
                warnNumber("That number couldn't be pasted. " + NUMBER_HINT)
                return
              }
              const plain = numberEditText(raw)
              if (raw === plain) return
              e.preventDefault()
              resumeNumber(false)
              setLocalValue(plain)
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => guardedSave(localValue === '' ? null : localValue)}
          />
        )
      }

      case 'dropdown': {
        let options: string[] = []
        try {
          const config = JSON.parse(column.config || '{}')
          options = config.options ?? []
        } catch {
          options = []
        }
        return (
          <select
            {...a11y}
            ref={inputRef as React.RefObject<HTMLSelectElement>}
            className={EDITOR_CLASS}
            style={SELECT_STYLE}
            value={localValue}
            onChange={e => {
              setLocalValue(e.target.value)
              guardedSave(e.target.value || null)
            }}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.stopPropagation(); onCancel() }
            }}
            onBlur={() => guardedSave(localValue || null)}
          >
            <option value="">— Select —</option>
            {options.map((opt: string) => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
        )
      }

      case 'phone':
      case 'email':
      case 'url':
        return (
          <input
            {...a11y}
            ref={inputRef as React.RefObject<HTMLInputElement>}
            type={column.column_type === 'email' ? 'email' : column.column_type === 'url' ? 'url' : 'tel'}
            className={EDITOR_CLASS}
            style={BASE_STYLE}
            value={localValue}
            onChange={e => setLocalValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => guardedSave(localValue === '' ? null : localValue)}
          />
        )

      case 'notes':
      case 'address':
        return (
          <textarea
            {...a11y}
            ref={inputRef as React.RefObject<HTMLTextAreaElement>}
            className={EDITOR_CLASS}
            style={column.column_type === 'address' ? TEXTAREA_ADDRESS_STYLE : TEXTAREA_NOTES_STYLE}
            value={localValue}
            onChange={e => setLocalValue(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.stopPropagation(); cancelEdit() }
              else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); guardedSave(localValue === '' ? null : localValue, e.shiftKey ? 'prev-col' : 'next-col') }
              // Allow Enter for newlines in textarea
            }}
            onBlur={() => guardedSave(localValue === '' ? null : localValue)}
          />
        )

      case 'status': {
        let options: Array<{ label: string; color: string }> = []
        try {
          const config = JSON.parse(column.config || '{}')
          options = config.options ?? []
        } catch {
          options = []
        }
        return (
          <select
            {...a11y}
            ref={inputRef as React.RefObject<HTMLSelectElement>}
            className={EDITOR_CLASS}
            style={SELECT_STYLE}
            value={localValue}
            onChange={e => {
              setLocalValue(e.target.value)
              guardedSave(e.target.value || null)
            }}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }}
            onBlur={() => guardedSave(localValue || null)}
          >
            <option value="">— Select —</option>
            {options.map((opt) => (
              <option key={opt.label} value={opt.label}>{opt.label}</option>
            ))}
          </select>
        )
      }

      case 'tag': {
        // Tag editing: comma-separated text; stored as JSON array
        let defaultTagDisplay = localValue
        try {
          const parsed = JSON.parse(localValue)
          if (Array.isArray(parsed)) defaultTagDisplay = parsed.join(', ')
        } catch { /* use raw */ }
        return (
          <input
            {...a11y}
            ref={inputRef as React.RefObject<HTMLInputElement>}
            type="text"
            className={EDITOR_CLASS}
            style={BASE_STYLE}
            defaultValue={defaultTagDisplay}
            placeholder="tag1, tag2, tag3"
            onKeyDown={e => {
              if (e.key === 'Escape') { e.stopPropagation(); onCancel() }
              else if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation()
                const v = (inputRef.current as HTMLInputElement).value
                const tags = v.split(',').map(t => t.trim()).filter(Boolean)
                guardedSave(tags.length > 0 ? JSON.stringify(tags) : null, 'next-row')
              } else if (e.key === 'Tab') {
                e.preventDefault(); e.stopPropagation()
                const v = (inputRef.current as HTMLInputElement).value
                const tags = v.split(',').map(t => t.trim()).filter(Boolean)
                guardedSave(tags.length > 0 ? JSON.stringify(tags) : null, e.shiftKey ? 'prev-col' : 'next-col')
              }
            }}
            onBlur={e => {
              const tags = e.target.value.split(',').map(t => t.trim()).filter(Boolean)
              guardedSave(tags.length > 0 ? JSON.stringify(tags) : null)
            }}
          />
        )
      }

      // text (default)
      default:
        return (
          <input
            {...a11y}
            ref={inputRef as React.RefObject<HTMLInputElement>}
            type="text"
            className={EDITOR_CLASS}
            style={BASE_STYLE}
            value={localValue}
            placeholder={placeholder}
            onChange={e => setLocalValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => guardedSave(localValue === '' ? null : localValue)}
          />
        )
    }
  }
}
