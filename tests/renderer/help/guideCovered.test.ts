// @vitest-environment jsdom
/**
 * A guide never points at a control something else covers: a dialog or menu
 * over it means the box would sit on whatever the dialog has there. Of two
 * controls with the same name, the one that can be seen is the one it picks.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { coveringLayer, findTarget } from '../../../src/renderer/components/help/findTarget'

type Rect = { left: number; top: number; width: number; height: number }

function place(el: Element, r: Rect) {
  el.getBoundingClientRect = () => ({
    ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r,
  }) as DOMRect
}

/** The elements at a point, topmost first, worked out from the rectangles given to place() */
function hitTestFrom(order: Element[]) {
  const doc = document as Document & { elementsFromPoint?: (x: number, y: number) => Element[] }
  doc.elementsFromPoint = (x: number, y: number) => order.filter(el => {
    const r = el.getBoundingClientRect()
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom
  })
}

afterEach(() => {
  document.body.innerHTML = ''
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint
})

function pageWithDialog() {
  document.body.innerHTML = `
    <main><button id="page-new">New</button></main>
    <div role="dialog" id="dlg"><button id="dlg-field">Amount</button></div>`
  const pageNew = document.getElementById('page-new')!
  const dlg = document.getElementById('dlg')!
  const field = document.getElementById('dlg-field')!
  place(pageNew, { left: 100, top: 100, width: 80, height: 40 })
  place(dlg, { left: 50, top: 50, width: 400, height: 300 })
  place(field, { left: 90, top: 95, width: 200, height: 50 })
  return { pageNew, dlg, field }
}

describe('a covered control is not a visible one', () => {
  it('a dialog over the middle of a page button covers it', () => {
    const { pageNew, dlg, field } = pageWithDialog()
    hitTestFrom([field, dlg, pageNew])
    expect(coveringLayer(pageNew)).toBe(dlg)
  })

  it('a control inside the dialog on top is not covered by it', () => {
    const { pageNew, dlg, field } = pageWithDialog()
    hitTestFrom([field, dlg, pageNew])
    expect(coveringLayer(field)).toBeNull()
  })

  it('Pip\'s own dim and bubble never count as covering', () => {
    const { pageNew } = pageWithDialog()
    document.getElementById('dlg')!.remove()
    const dim = document.createElement('div')
    dim.setAttribute('data-help-guide', '')
    const bubble = document.createElement('div')
    bubble.setAttribute('role', 'dialog')
    bubble.setAttribute('data-help-bubble', '')
    dim.appendChild(bubble)
    document.body.appendChild(dim)
    place(dim, { left: 0, top: 0, width: 1000, height: 800 })
    place(bubble, { left: 0, top: 0, width: 1000, height: 800 })
    hitTestFrom([bubble, dim, pageNew])
    expect(coveringLayer(pageNew)).toBeNull()
  })

  it('something on the page that is not a dialog or menu does not count (a sticky header, a tooltip)', () => {
    const { pageNew } = pageWithDialog()
    document.getElementById('dlg')!.remove()
    const header = document.createElement('div')
    document.body.appendChild(header)
    place(header, { left: 0, top: 0, width: 1000, height: 200 })
    hitTestFrom([header, pageNew])
    expect(coveringLayer(pageNew)).toBeNull()
  })

  it('a menu that is open over the control covers it too', () => {
    document.body.innerHTML = '<button id="b">Export</button><div role="menu" id="m"><button role="menuitem" id="mi">Print</button></div>'
    const b = document.getElementById('b')!
    const m = document.getElementById('m')!
    const mi = document.getElementById('mi')!
    place(b, { left: 10, top: 10, width: 80, height: 40 })
    place(m, { left: 0, top: 0, width: 200, height: 200 })
    place(mi, { left: 0, top: 0, width: 200, height: 60 })
    hitTestFrom([mi, m, b])
    expect(coveringLayer(b)).toBe(m)
    expect(coveringLayer(mi)).toBeNull()
  })

  it('a control with no size, or off screen, is left to the other checks', () => {
    document.body.innerHTML = '<button id="b">New</button>'
    const b = document.getElementById('b')!
    hitTestFrom([b])
    expect(coveringLayer(b)).toBeNull()
    place(b, { left: -500, top: 10, width: 80, height: 40 })
    expect(coveringLayer(b)).toBeNull()
  })

  it('without hit testing (older jsdom) nothing counts as covered', () => {
    const { pageNew } = pageWithDialog()
    expect(coveringLayer(pageNew)).toBeNull()
  })
})

describe('which of two controls with the same name a step points at', () => {
  it('the one in the open dialog, not the one on the page behind it', () => {
    document.body.innerHTML = `
      <main><button id="page">Save</button></main>
      <div role="dialog" aria-modal="true" id="dlg"><button id="inner">Save</button></div>`
    const page = document.getElementById('page')!
    const dlg = document.getElementById('dlg')!
    const inner = document.getElementById('inner')!
    place(page, { left: 100, top: 100, width: 80, height: 40 })
    place(dlg, { left: 50, top: 50, width: 400, height: 300 })
    place(inner, { left: 300, top: 300, width: 80, height: 40 })
    hitTestFrom([inner, dlg, page])
    expect(findTarget({ label: 'Save' })).toBe(inner)
  })

  it('of two on the page, the one a popover does not cover', () => {
    document.body.innerHTML = `
      <button id="a" data-tour="new">New</button><button id="b" data-tour="new">New</button>
      <div data-guide-layer="" id="pop"></div>`
    const a = document.getElementById('a')!
    const b = document.getElementById('b')!
    const pop = document.getElementById('pop')!
    place(a, { left: 10, top: 10, width: 80, height: 40 })
    place(b, { left: 10, top: 400, width: 80, height: 40 })
    place(pop, { left: 0, top: 0, width: 300, height: 200 })
    hitTestFrom([pop, a, b])
    expect(findTarget({ tour: 'new' })).toBe(b)
    expect(findTarget({ label: 'New' })).toBe(b)
  })

  it('when every one is covered it still finds the first, and the guide decides what to say', () => {
    const { pageNew, dlg, field } = pageWithDialog()
    hitTestFrom([field, dlg, pageNew])
    expect(findTarget({ label: 'New' })).toBe(pageNew)
  })

  it('one scrolled off screen is not taken for an uncovered one: a menu\'s backdrop covers it too once scrolled to', () => {
    document.body.innerHTML = `
      <button id="a">Column options</button><button id="far">Column options</button>
      <div data-dialog-backdrop="" id="back"></div>`
    const a = document.getElementById('a')!
    const far = document.getElementById('far')!
    const back = document.getElementById('back')!
    place(a, { left: 500, top: 150, width: 24, height: 24 })
    place(far, { left: window.innerWidth + 400, top: 150, width: 24, height: 24 })
    place(back, { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight })
    hitTestFrom([back, a, far])
    expect(findTarget({ label: 'Column options' })).toBe(a)
    expect(coveringLayer(a)).toBe(back)
  })
})
