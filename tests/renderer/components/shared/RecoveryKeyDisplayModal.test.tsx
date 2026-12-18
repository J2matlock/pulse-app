// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { RecoveryKeyDisplayModal } from '../../../../src/renderer/components/shared/RecoveryKeyDisplayModal'

vi.mock('lucide-react', async () => (await import('../../lucideMock')).lucideMock)
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }))

describe('recovery card', () => {
  it('removes the secret from the document on reprint, when the modal closes and when the app locks', () => {
    const append = document.body.appendChild.bind(document.body)
    const spy = vi.spyOn(document.body, 'appendChild').mockImplementation(node => {
      const child = append(node)
      if (child instanceof HTMLIFrameElement && child.contentWindow) {
        child.contentWindow.focus = vi.fn()
        child.contentWindow.print = vi.fn()
      }
      return child
    })
    try {
      const modal = (open: boolean) => <RecoveryKeyDisplayModal open={open} recoveryKey="PRIVATE-KEY" onClose={() => {}} />
      const { unmount, rerender } = render(modal(true))
      const print = () => fireEvent.click(screen.getByRole('button', { name: /print a recovery card/i }))
      print()
      const first = document.querySelector('iframe')!
      expect(first.contentDocument?.body.textContent).toContain('PRIVATE-KEY')
      print()
      expect(first.isConnected).toBe(false)
      expect(document.querySelectorAll('iframe')).toHaveLength(1)
      rerender(modal(false))
      expect(document.querySelector('iframe')).toBeNull()
      rerender(modal(true))
      print()
      unmount()
      expect(document.querySelector('iframe')).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('requires a fresh confirmation for a replacement key', () => {
    const done = vi.fn()
    const modal = (key: string) => <RecoveryKeyDisplayModal open recoveryKey={key} onClose={done} />
    const { rerender } = render(modal('KEY-ONE'))
    fireEvent.click(screen.getByRole('checkbox'))
    rerender(modal('KEY-TWO'))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(done).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('checkbox'))
  })
})
