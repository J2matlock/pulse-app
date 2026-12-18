// @vitest-environment jsdom
/**
 * TemplateManagerView smoke tests — heading, two sections, buttons.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// ── Global mocks ─────────────────────────────────────────────────────────────

const mockInvoke = vi.fn()
const mockOn = vi.fn().mockReturnValue(vi.fn())
Object.defineProperty(window, 'api', {
  value: { invoke: mockInvoke, on: mockOn, copyToClipboard: vi.fn() },
  writable: true,
})

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))

vi.mock('lucide-react', async () => (await import('../lucideMock')).lucideMock)

vi.mock('../../../src/renderer/utils/safeInvoke', () => ({
  safeInvoke: vi.fn().mockResolvedValue({ ok: true, data: [] }),
}))

vi.mock('../../../src/renderer/utils/rendererLogger', () => ({
  rlog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('../../../src/shared/constants', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../src/shared/constants')),
  DEBOUNCE_SEARCH: 0, SPINNER_DELAY: 0,
}))

// Records what each dialog asked the trap for, so Escape can be pressed through it
const focusTrapCalls = vi.hoisted(() => [] as Array<[unknown, boolean, { onEscape?: () => void } | undefined]>)
vi.mock('../../../src/renderer/hooks/useFocusTrap', () => ({
  useFocusTrap: (ref: unknown, active: boolean, options?: { onEscape?: () => void }) => { focusTrapCalls.push([ref, active, options]) },
}))

// ── Mock child components ─────────────────────────────────────────────────────

vi.mock('../../../src/renderer/components/shared/LoadingSpinner', () => ({
  LoadingOverlay: () => <div data-testid="loading-spinner" />,
  LoadingSpinner: () => <div data-testid="loading-spinner" />,
}))
vi.mock('../../../src/renderer/components/shared/EmptyState', () => ({
  EmptyState: ({ title, description }: { title: string; description?: string }) => (
    <div data-testid="empty-state">
      <span>{title}</span>
      {description && <span>{description}</span>}
    </div>
  ),
}))
vi.mock('../../../src/renderer/components/profile/ChecklistTemplateEditor', () => ({
  ChecklistTemplateEditor: () => null,
}))
vi.mock('../../../src/renderer/components/shared/ImportPreviewModal', () => ({
  ImportPreviewModal: () => null,
}))
vi.mock('../../../src/renderer/views/template-manager/SetupTemplateCard', () => ({
  SetupTemplateCard: () => <div data-testid="setup-template-card" />,
}))
vi.mock('../../../src/renderer/views/template-manager/ChecklistTemplateRow', () => ({
  ChecklistTemplateRow: () => <div data-testid="checklist-template-row" />,
}))

// ── Import (after mocks) ─────────────────────────────────────────────────────

import TemplateManagerView from '../../../src/renderer/views/TemplateManagerView'
import { safeInvoke } from '../../../src/renderer/utils/safeInvoke'
import { IPC } from '../../../src/shared/ipc-channels'
import { useEverydayModeStore } from '../../../src/renderer/stores/everydayModeStore'
import { useGridStore } from '../../../src/renderer/stores/gridStore'
import { fireEvent } from '@testing-library/react'
import { setWords } from '../vocabFixture'

async function flushEffects() {
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
}

// ── Tests ─────────────────────────────────────────────────────────────────────

beforeEach(() => { setWords() })

describe('TemplateManagerView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue({ ok: true, data: [] })
  })

  it('in Everyday mode shows only the Everyday mode notice: nothing here can be made, changed or deleted', async () => {
    useEverydayModeStore.setState({ everydayMode: true })
    try {
      render(<MemoryRouter initialEntries={['/templates?new=checklist']}><TemplateManagerView /></MemoryRouter>)
      await flushEffects()
      expect(screen.getByTestId('help-everyday-mode-banner')).toBeTruthy()
      expect(screen.queryByText('New checklist template')).toBeNull()
      expect(screen.queryByTitle(/as a layout file/)).toBeNull()
    } finally {
      useEverydayModeStore.setState({ everydayMode: false })
    }
  })

  it('keeps both parts of a list name containing a slash in the suggested file name', async () => {
    useGridStore.setState({ grids: [{ id: 1, name: 'Intake/Waitlist', is_active: 1 }], activeGridId: 1 } as never)
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    fireEvent.click(screen.getByTitle(/as a layout file/))
    await flushEffects()
    expect(safeInvoke).toHaveBeenCalledWith(IPC.APP_SHOW_SAVE_DIALOG, expect.objectContaining({ defaultPath: 'IntakeWaitlist.pulse' }))
  })

  it('sees a list made while the page is open, and the picker starts on the open list', async () => {
    useGridStore.setState({ grids: [], activeGridId: null } as never)
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    // e.g. applying a template as a new list updates the grid store
    act(() => { useGridStore.setState({ grids: [{ id: 1, name: 'Intake', is_active: 1 }, { id: 2, name: 'Waitlist', is_active: 1 }], activeGridId: 2 } as never) })
    fireEvent.click(screen.getByTitle(/as a layout file/))
    expect(screen.queryByText(/no .* to save yet/i)).toBeNull()
    expect((screen.getByLabelText(/Which/) as HTMLSelectElement).value).toBe('2')
  })

  it('"Save as template" picker is a named modal dialog that Escape closes (Q-100, Q-101)', async () => {
    useGridStore.setState({ grids: [{ id: 1, name: 'Intake', is_active: 1 }, { id: 2, name: 'Waitlist', is_active: 1 }], activeGridId: 1 } as never)
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    fireEvent.click(screen.getByTitle(/as a layout file/))
    const dialog = screen.getByRole('dialog', { name: /Save .* as Template/ })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const [, active, options] = focusTrapCalls.at(-1)!
    expect(active).toBe(true)
    act(() => { options?.onEscape?.() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders without crashing', async () => {
    const { container } = render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    expect(container.innerHTML.length).toBeGreaterThan(0)
  })

  it('renders the Templates heading', async () => {
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    expect(screen.getByText('Templates')).toBeDefined()
  })

  it('renders the Caseload layouts section heading (E-28)', async () => {
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    expect(screen.getByRole('heading', { name: 'Caseload layouts' })).toBeDefined()
  })

  it('renders the Checklists section heading (E-28)', async () => {
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    expect(screen.getByRole('heading', { name: 'Checklists' })).toBeDefined()
  })

  it('renders import and export buttons', async () => {
    render(<MemoryRouter><TemplateManagerView /></MemoryRouter>)
    await flushEffects()
    expect(screen.getByLabelText('Open a layout file')).toBeDefined()
    expect(screen.getByLabelText(/^Save this \w+'s layout$/)).toBeDefined()
  })
})
