// @vitest-environment jsdom
/** "What this column is for" and "Start new … with" in a column's settings: saved on leaving, typed to the column. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import type { Column } from '../../src/shared/types'
import { ColumnAboutFields } from '../../src/renderer/components/grid/ColumnAboutFields'
import { setWords } from './vocabFixture'

const base = { id: 3, grid_id: 1, name: 'Status', width: 150, position: 1, is_visible: 1, is_name_column: 0, is_identifier: 0, is_required: 0, default_value: null, description: null, config: '', conditional_format: '[]', created_at: '' }
const column = (over: Partial<Column>): Column => ({ ...base, column_type: 'text', ...over } as unknown as Column)

beforeEach(() => setWords())

describe('column description and starting value', () => {
  it('saves the description when you leave the box', () => {
    const onSave = vi.fn(async () => true)
    render(<ColumnAboutFields column={column({})} onSave={onSave} />)
    const box = screen.getByLabelText('What this column is for')
    fireEvent.change(box, { target: { value: 'Who to call first' } })
    fireEvent.blur(box)
    expect(onSave).toHaveBeenCalledWith({ description: 'Who to call first' })
  })

  it('offers a status column its choices, and a date "the day it\'s added"', () => {
    const onSave = vi.fn(async () => true)
    const { unmount } = render(<ColumnAboutFields column={column({ column_type: 'status', config: JSON.stringify({ options: [{ label: 'Vacant' }, { label: 'Rented' }] }) })} onSave={onSave} />)
    const pick = screen.getByLabelText(/^Start new .* with$/) as HTMLSelectElement
    expect([...pick.options].map(o => o.text)).toEqual(['Nothing (leave it blank)', 'Vacant', 'Rented'])
    fireEvent.change(pick, { target: { value: 'Vacant' } })
    expect(onSave).toHaveBeenCalledWith({ default_value: 'Vacant' })
    unmount()
    render(<ColumnAboutFields column={column({ column_type: 'date' })} onSave={onSave} />)
    fireEvent.change(screen.getByLabelText(/^Start new .* with$/), { target: { value: 'today' } })
    expect(onSave).toHaveBeenLastCalledWith({ default_value: 'today' })
  })

  it('says why a number can\'t be saved, and offers nothing for a calculated column', () => {
    const onSave = vi.fn(async () => true)
    const { unmount } = render(<ColumnAboutFields column={column({ column_type: 'number', name: 'Rent' })} onSave={onSave} />)
    const box = screen.getByLabelText(/^Start new .* with$/)
    fireEvent.change(box, { target: { value: 'lots' } })
    fireEvent.blur(box)
    expect(screen.getByRole('alert').textContent).toBe('“lots” isn\'t a number.')
    expect(onSave).not.toHaveBeenCalled()
    unmount()
    render(<ColumnAboutFields column={column({ column_type: 'formula' })} onSave={onSave} />)
    expect(screen.queryByLabelText(/^Start new .* with$/)).toBeNull()
    expect(screen.getByLabelText('What this column is for')).toBeTruthy()
  })
})
