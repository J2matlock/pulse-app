/**
 * Finds the real control a guide step points at, on whatever screen and in
 * whatever workspace words the person has. A label target matches a
 * control's visible text or accessible name, with the step's {word} tokens
 * already filled in; the first one on screen wins.
 */
import type { GuideNeed, GuideTarget, HelpPlace, NamedTarget } from '../../../shared/help/types'
import { useEffect, useState } from 'react'
import { useGridStore } from '../../stores/gridStore'
import { useFormStore } from '../../stores/formStore'
import { useHelpStore } from '../../stores/helpStore'
import { useEverydayModeStore } from '../../stores/everydayModeStore'
import { stageColumnOf, stageConfigOf } from '../../../shared/stages'
import { isWorkedOutType } from '../../../shared/workedOut'
import { takesDeadlineRule } from '../../../shared/types'

/** Interactive controls take priority over passive labels/headings */
const CONTROL_NAMED = [
  'button', 'a[href]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
  '[role="tab"]', '[role="option"]', '[role="checkbox"]', '[role="switch"]', '[role="button"]',
  'summary', 'input', 'select', 'textarea', '[role="columnheader"]',
].join(', ')

const OTHER_NAMED = ['label', 'legend', 'h1', 'h2', 'h3', 'h4', '[aria-label]'].join(', ')

const IS_JSDOM = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)

/** Lower case, one space, no trailing "…" or ":" so "Add a column…" and "Add a column" meet */
export function normLabel(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[…:]+$/, '').replace(/\.\.\.$/, '').trim().toLowerCase()
}

/** On screen: laid out, not hidden, not inside a closed <details>, and not part of the help box itself */
export function isShown(el: Element, closedContainer?: boolean | Element): boolean {
  if (el.closest('[data-help-layer]')) return false
  if (el.closest('[aria-hidden="true"], [inert]')) return false
  const hiddenAncestor = el.closest('[hidden]')
  if (hiddenAncestor && hiddenAncestor !== closedContainer) return false
  const closedDetails = el.closest('details:not([open])')
  if (closedDetails && el.closest('summary')?.parentElement !== closedDetails && closedDetails !== closedContainer && closedContainer !== true) return false
  if (!IS_JSDOM && !closedContainer) {
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const cs = window.getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.opacity === '0') return false
    }
    const r = el.getBoundingClientRect()
    // Ignore unrendered 0x0 and sr-only 1x1 visually hidden elements
    if (r.width <= 1 && r.height <= 1) return false
  }
  return el.isConnected
}

function namesOf(el: Element, closedContainer?: boolean | Element): string[] {
  const names: Array<string | null | undefined> = [
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
    el.getAttribute('title'),
    el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent : null,
  ]
  const labelledBy = el.getAttribute('aria-labelledby')
  if (labelledBy && typeof document !== 'undefined') {
    const joined = labelledBy.trim().split(/\s+/)
      .map(id => document.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ')
    if (joined) names.push(joined)
  }
  const usesOwnText = el.matches('button, a[href], summary, label, legend, h1, h2, h3, h4, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="option"], [role="button"], [role="columnheader"]')
  // In real Chromium/Electron, el.innerText returns "" inside display:none / closed containers, so use textContent there
  const bodyText = usesOwnText
    ? (el instanceof HTMLElement
        ? (closedContainer ? el.textContent : (el.innerText || el.textContent))
        : el.textContent)
    : null
  if (bodyText) {
    names.push(bodyText)
    const firstLine = bodyText.split(/\r?\n/).map(s => s.trim()).find(Boolean)
    if (firstLine && firstLine !== bodyText.trim()) names.push(firstLine)
  }
  // A <label> wrapping a <select> has no space before <option> text in textContent ("Before each eventNo reminder…")
  if (el instanceof HTMLLabelElement) {
    const directLabelText = Array.from(el.childNodes)
      .filter(n => n.nodeType === Node.TEXT_NODE || (n instanceof HTMLElement && n.tagName !== 'SELECT' && n.tagName !== 'INPUT' && n.tagName !== 'TEXTAREA'))
      .map(n => n.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ')
    if (directLabelText) names.push(directLabelText)
    if (el.control) names.push(el.control.getAttribute('aria-label'))
  }
  return names.filter((n): n is string => !!n && !!n.trim())
}

function wordPrefixMatch(candidate: string, want: string): boolean {
  return candidate === want
    || candidate.startsWith(`${want} `)
    || candidate.startsWith(`${want}:`)
    || candidate.startsWith(`${want}(`)
    || candidate.startsWith(`${want},`)
}

function wantVariants(label: string, fill: (text: string) => string = t => t): string[] {
  const want = normLabel(label)
  if (!want) return []
  if (want === 'add column') return ['add column', 'add a column']

  const stageWord = normLabel(fill('{stage}'))
  const stageLabels = new Set(['use as the stage', 'stage settings', 'use as the status', 'status settings'])
  if (stageWord) {
    stageLabels.add(`use as the ${stageWord}`)
    stageLabels.add(`${stageWord} settings`)
  }
  if (stageLabels.has(want)) {
    const out = [want]
    if (stageWord) out.push(`use as the ${stageWord}`, `${stageWord} settings`)
    out.push('use as the stage', 'stage settings', 'use as the status', 'status settings')
    return [...new Set(out)]
  }

  const apptEvent = normLabel(fill('Before each {appointment} or event'))
  if (want === 'before each event' || want === apptEvent || want === 'before each appointment or event') {
    return [...new Set([want, 'before each event', apptEvent, 'before each appointment or event'])]
  }

  if (want === 'make a recovery key' || want === 'make a new recovery key' || want === 'regenerate') {
    return [...new Set([want, 'make a recovery key', 'make a new recovery key', 'regenerate'])]
  }

  return [want]
}

export interface ResolveContext {
  nextTarget?: GuideTarget
  laterTargets?: readonly GuideTarget[]
  topicNeeds?: readonly GuideNeed[]
}

export interface ResolveResult {
  el: HTMLElement | null
  hint?: string
}

/** FormBuilder uses the linked list's word (alsoWord); fall back to the section's data-testid summary */
function formBuilderFallback(label: string, root: ParentNode, fill: (text: string) => string, closedContainer?: boolean | Element): HTMLElement | null {
  const filled = normLabel(fill(label))
  const raw = normLabel(label)
  let selector: string | null = null
  if (raw.startsWith('also update a linked ') || filled.startsWith('also update a linked ')) selector = '[data-testid="form-also"] > summary'
  else if (raw.startsWith('also update this ') || filled.startsWith('also update this ')) selector = '[data-testid="form-also-self"] > summary'
  else if (raw.startsWith('also move a linked ') || filled.startsWith('also move a linked ')) selector = '[data-testid="form-move"] > summary'
  else if (raw.startsWith('also move this ') || filled.startsWith('also move this ')) selector = '[data-testid="form-move-self"] > summary'
  else if (raw.startsWith('also empty columns on a linked ') || filled.startsWith('also empty columns on a linked ')) selector = '[data-testid="form-clear"] > summary'
  else if (raw.startsWith('also empty columns on this ') || filled.startsWith('also empty columns on this ')) selector = '[data-testid="form-clear-self"] > summary'
  else if (raw.startsWith('start this from a linked ') || filled.startsWith('start this from a linked ')) selector = '[data-testid="form-start"] > summary'
  if (!selector) return null
  return first(root.querySelectorAll(selector), closedContainer)
}

function isFormsDialog(el: ParentNode): boolean {
  return 'querySelector' in el && (!!el.querySelector('#forms-title') || !!el.querySelector('ul[aria-label="Forms"]'))
}

/** Column IDs and types to prefer when resolving "Column options" for an upcoming step */
function preferredColumnHints(ctx: ResolveContext | undefined, fill: (text: string) => string): { columnIds: number[]; types: string[] } {
  const columnIds: number[] = []
  const types: string[] = []
  if (!ctx) return { columnIds, types }

  const upcoming = [ctx.nextTarget, ...(ctx.laterTargets ?? [])].filter((t): t is GuideTarget => !!t)
  const labels = upcoming.flatMap(t => ('label' in t ? [normLabel(fill(t.label)), normLabel(t.label)] : []))
  const hasLabel = (...candidates: string[]) => candidates.some(c => labels.includes(normLabel(c)))

  const cols = useGridStore.getState().columns
  const stageCol = stageColumnOf(cols)

  if (hasLabel('Deadline rule…', 'New rule…', 'Remove from this column')) {
    if (hasLabel('Remove from this column')) {
      for (const c of cols) {
        if (!takesDeadlineRule(c.column_type)) continue
        try {
          if (typeof (JSON.parse(c.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id === 'number') {
            columnIds.push(c.id)
          }
        } catch { /* ignore */ }
      }
    }
    types.push('date', 'deadline', 'summary')
  }
  if (hasLabel("How it's worked out…", 'And also where', 'And also a second date', 'Between two dates of this one')) {
    for (const c of cols) {
      if (isWorkedOutType(c.column_type)) columnIds.push(c.id)
    }
    types.push('summary', 'formula')
  }
  if (hasLabel('Link settings…')) {
    types.push('link')
  }
  if (hasLabel('Stage settings…', 'Use as the stage…', 'Use as the status…', fill('Use as the {stage}…'), fill('{Stage} settings…'), 'When moved here…', 'Add a move')) {
    if (stageCol) columnIds.push(stageCol.id)
    types.push('status', 'dropdown')
  }
  if (hasLabel('Edit the choices…')) {
    types.push('dropdown', 'status')
  }

  const needs = new Set(ctx.topicNeeds ?? [])
  if (types.length === 0) {
    if (needs.has('rule') || needs.has('dateColumn')) types.push('date', 'deadline', 'summary')
    else if (needs.has('link')) types.push('link')
    else if (needs.has('board')) {
      if (stageCol) columnIds.push(stageCol.id)
      types.push('status', 'dropdown')
    }
  }

  return { columnIds: [...new Set(columnIds)], types: [...new Set(types)] }
}

function findColumnOptionsWithContext(root: ParentNode, fill: (text: string) => string, ctx?: ResolveContext): HTMLElement | null {
  const { columnIds, types } = preferredColumnHints(ctx, fill)
  for (const id of columnIds) {
    for (const hdr of Array.from(root.querySelectorAll(`[data-column-id="${id}"]`))) {
      const btn = byName('Column options', hdr, undefined, undefined, fill)
      if (btn) return btn
    }
  }
  for (const colType of types) {
    for (const hdr of Array.from(root.querySelectorAll(`[data-column-type="${cssEscape(colType)}"]`))) {
      const btn = byName('Column options', hdr, undefined, undefined, fill)
      if (btn) return btn
    }
  }
  return null
}

function findLabelInScope(rawLabel: string, scope: ParentNode, fill: (text: string) => string, ctx?: ResolveContext): HTMLElement | null {
  const filled = fill(rawLabel)
  if (normLabel(filled) === 'column options') {
    const typed = findColumnOptionsWithContext(scope, fill, ctx)
    if (typed) return typed
  }
  const direct = byName(filled, scope, undefined, undefined, fill)
  if (direct) return direct
  const fb = formBuilderFallback(rawLabel, scope, fill)
  if (fb) return fb
  if (normLabel(filled) === 'edit' && isFormsDialog(scope)) {
    return byName('New form', scope, undefined, undefined, fill)
  }
  return null
}

/** The element a step points at, or null when it isn't on screen */
export function findTarget(target: GuideTarget, fill: (text: string) => string = t => t, root: ParentNode = document, ctx?: ResolveContext): HTMLElement | null {
  if ('tour' in target) return first(root.querySelectorAll(`[data-tour="${cssEscape(target.tour)}"]`))
  if ('css' in target) {
    try { return first(root.querySelectorAll(target.css)) } catch { return null }
  }
  if ('label' in target) {
    // A dialog or menu that is open is where the step is: look there first
    const open = root === document ? openLayers() : []
    for (const layer of open) {
      const el = findLabelInScope(target.label, layer, fill, ctx)
      if (el) return el
    }
    return findLabelInScope(target.label, root, fill, ctx)
  }
  return findNamed(target, root)
}

/**
 * Finds the target if visible, or falls back cleanly to a folded toolbar "More" button
 * or a closed <details> ("More settings") / CollapsibleSection that contains it.
 */
export function resolveGuideTarget(target: GuideTarget, fill: (text: string) => string = t => t, root: ParentNode = document, ctx?: ResolveContext): ResolveResult {
  const direct = findTarget(target, fill, root, ctx)
  if (direct) return { el: direct }

  // 1. Folded GridToolbar buttons move inside the "More" menu on mid/narrow windows
  const foldedLabel = foldedToolbarLabel(target, fill)
  if (foldedLabel) {
    const moreMenu = first(root.querySelectorAll('[role="menu"][aria-label="More"]'))
    if (moreMenu) {
      const inMenu = byName(foldedLabel, moreMenu, undefined, undefined, fill)
      if (inMenu) return { el: inMenu }
    }
    const moreBtn = findTarget({ tour: 'export-btn' }, fill, root, ctx)
    if (moreBtn) {
      return {
        el: moreBtn,
        hint: 'At this window width, this is inside "More" — click "More" first, then pick it from the menu.',
      }
    }
  }

  // 2. Closed <details> (e.g. "More settings"): point at its <summary> until opened
  const detailsList = Array.from(root.querySelectorAll('details:not([open])'))
  for (const details of detailsList) {
    if (details.closest('[data-help-layer], [aria-hidden="true"], [inert]')) continue
    const inside = findInsideClosed(target, details, fill)
    if (!inside) continue
    const summary = Array.from(details.children).find(
      (c): c is HTMLElement => c.tagName === 'SUMMARY' && c instanceof HTMLElement && isShown(c),
    )
    if (summary) {
      const title = summary.textContent?.replace(/\s+/g, ' ').trim() || 'More settings'
      return {
        el: summary,
        hint: `Open "${title}" first — what you need is folded inside it.`,
      }
    }
  }

  // 3. Collapsed CollapsibleSection (<button aria-expanded="false"> + <div hidden>): point at the section button
  const hiddenContainers = Array.from(root.querySelectorAll('[hidden]'))
  for (const container of hiddenContainers) {
    if (container.closest('[data-help-layer], [aria-hidden="true"], [inert]')) continue
    const prev = container.previousElementSibling
    const toggleBtn = prev instanceof HTMLElement && prev.tagName === 'BUTTON' && prev.getAttribute('aria-expanded') === 'false'
      ? prev
      : container.parentElement?.querySelector(':scope > button[aria-expanded="false"]')
    if (!(toggleBtn instanceof HTMLElement) || !isShown(toggleBtn)) continue
    const inside = findInsideClosed(target, container, fill)
    if (!inside) continue
    const title = toggleBtn.textContent?.replace(/\s+/g, ' ').trim() || 'this section'
    return {
      el: toggleBtn,
      hint: `Open "${title}" first — what you need is folded inside it.`,
    }
  }

  return { el: null }
}

function findInsideClosed(target: GuideTarget, container: Element, fill: (text: string) => string): HTMLElement | null {
  if ('tour' in target) return first(container.querySelectorAll(`[data-tour="${cssEscape(target.tour)}"]`), container)
  if ('css' in target) {
    try { return first(container.querySelectorAll(target.css), container) } catch { return null }
  }
  if ('label' in target) {
    return byName(fill(target.label), container, undefined, container, fill)
      ?? formBuilderFallback(target.label, container, fill, container)
  }
  return findNamed(target, container, container)
}

function foldedToolbarLabel(target: GuideTarget, fill: (text: string) => string): string | null {
  const everyday = useEverydayModeStore.getState().everydayMode
  if ('tour' in target) {
    if (target.tour === 'archived-toggle') return 'Show'
    if (target.tour === 'add-column' && !everyday) return 'Add a column'
    return null
  }
  if ('label' in target) {
    const want = normLabel(fill(target.label))
    if (want === 'show') return 'Show'
    if (want === 'reports') return 'Reports'
    if ((want === 'add column' || want === 'add a column') && !everyday) return 'Add a column'
    if (want === 'export for your bookkeeper' || want === 'export for your bookkeeper…') return 'Export for your bookkeeper…'
    const listSettings = fill('{List} settings')
    if (want === normLabel(listSettings) && !everyday) return listSettings
  }
  return null
}

/** Pip's own layers: the help window, the guide's dim and bubble */
const HELP_LAYERS = '[data-help-layer], [data-help-guide], [data-help-bubble], [data-help-window]'

/** What a dialog, menu or popover is, for "is it covered by one?" */
const COVERING_LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-guide-layer], [data-dialog-backdrop]'

/**
 * The open dialog, menu or popover drawn over the middle of an element it isn't part of, or null
 * when the element can be seen there. A covered control can't be clicked, so a guide mustn't point
 * at it: the box over it would sit on whatever the dialog has in that place.
 */
export function coveringLayer(el: Element): Element | null {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) return null
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  // Off screen or under a scroller's edge: scrolling it into view deals with that
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null
  const top = document.elementsFromPoint(x, y).find(e => !e.closest(HELP_LAYERS))
  if (!top || top === el || el.contains(top) || top.contains(el)) return null
  const layer = top.closest(COVERING_LAYERS)
  if (!layer || layer.contains(el)) return null
  return layer
}

/** On screen, with nothing over its middle: a control that can be seen and clicked as it is */
function seenUncovered(el: Element): boolean {
  const r = el.getBoundingClientRect()
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false
  return !coveringLayer(el)
}

/**
 * The first element that matches, unless a dialog or menu covers it and another match is on
 * screen and not covered: then that one. One off screen doesn't count, because it can't be
 * known not to be covered until it is scrolled to, and the backdrop of a menu usually covers
 * every other control as well. Only a covered first match costs a second look.
 */
function uncoveredFirst<T extends Element>(list: T[], matches: (el: T) => boolean = () => true): T | undefined {
  const firstMatch = list.find(matches)
  if (!firstMatch || !coveringLayer(firstMatch)) return firstMatch
  return list.find(el => el !== firstMatch && matches(el) && seenUncovered(el)) ?? firstMatch
}

/** Open dialogs and menus (not the help box's own), the top one first */
function openLayers(): Element[] {
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [data-guide-layer]'))
    .filter(el => !el.closest('[data-help-layer]') && isShown(el))
    .reverse()
}

/** Open modal dialogs (not menus or the help box's own), the top one first */
function openModalDialogs(): Element[] {
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
    .filter(el => !el.closest('[data-help-layer]') && isShown(el))
    .reverse()
}

/** A control named this: exact controls first, exact labels/headings, then word-boundary prefixes */
function byName(label: string, root: ParentNode = document, within?: string, closedContainer?: boolean | Element, fill?: (text: string) => string): HTMLElement | null {
  const wants = wantVariants(label, fill)
  if (wants.length === 0) return null

  const groups = within ? [within] : [CONTROL_NAMED, OTHER_NAMED]
  const lists = groups.map(sel =>
    Array.from(root.querySelectorAll(sel)).filter(el => isShown(el, closedContainer)),
  )

  // The same name can be on the page and in a dialog over it: the one that can be seen wins
  for (const list of lists) {
    const exact = uncoveredFirst(list, el => {
      const names = namesOf(el, closedContainer).map(normLabel)
      return wants.some(w => names.includes(w))
    })
    if (exact) return controlOf(exact, closedContainer)
  }

  for (const list of lists) {
    const prefix = uncoveredFirst(list, el => {
      const names = namesOf(el, closedContainer).map(normLabel)
      return wants.some(w => names.some(n => wordPrefixMatch(n, w)))
    })
    if (prefix) return controlOf(prefix, closedContainer)
  }

  return null
}

/** The open workspace's list called this (case does not matter), if there is one */
export function gridNamed(name: string): { id: number; name: string } | undefined {
  const want = name.trim().toLowerCase()
  return useGridStore.getState().grids.find(g => g.name.trim().toLowerCase() === want)
}

/**
 * A thing in the workspace by name, on the screen as it is now. The guide
 * opens the list first (prepareNamed); this only looks.
 */
export function findNamed(target: NamedTarget, root: ParentNode = document, closedContainer?: boolean | Element): HTMLElement | null {
  if ('report' in target) return byName(target.report, root, 'h2, h3, h4, button, a[href], [role="button"]', closedContainer)
  if (target.column !== undefined) {
    if (root === document && !closedContainer) {
      for (const dlg of openModalDialogs()) {
        const inDlg = byName(target.column, dlg)
        if (inDlg) return inDlg
      }
    }
    return byName(target.column, root, '[role="columnheader"]', closedContainer)
  }
  if (target.stage !== undefined) {
    const want = target.stage.trim().toLowerCase()
    const lane = Array.from(root.querySelectorAll('section[role="listitem"]')).find(el => isShown(el, closedContainer) && (el.getAttribute('aria-label') ?? '').trim().toLowerCase() === want)
    return lane instanceof HTMLElement ? lane : null
  }
  if (target.form !== undefined) {
    const menuItem = byName(target.form, root, '[role="menuitem"]', closedContainer)
    if (menuItem) return menuItem
    const onProfile = typeof window !== 'undefined' && window.location.hash.startsWith('#/profile/')
    if (onProfile || closedContainer) {
      const formBtn = byName(target.form, root, 'button, [role="button"]', closedContainer)
      if (formBtn && !formBtn.closest('[data-tour="sidebar"]')) return formBtn
      const wantFrom = `from ${target.list.trim().toLowerCase()}`
      for (const sec of Array.from(root.querySelectorAll('section'))) {
        const matchesList = Array.from(sec.querySelectorAll('span')).some(sp => sp.textContent?.trim().toLowerCase() === wantFrom)
        if (!matchesList) continue
        const newBtn = byName('New', sec, 'button', closedContainer)
        if (newBtn) return newBtn
      }
      return null
    }
    return byName('Use a form', root, undefined, closedContainer)
  }
  if (target.firstRecord) return first(root.querySelectorAll('[data-tour="profile-icon"]'), closedContainer)
  const sidebar = root.querySelector('[data-tour="sidebar"]') ?? root
  return byName(target.list, sidebar, 'a[href], button', closedContainer)
}

/** What a named target needs first, said plainly when it can't be had; null when it's there */
export function namedProblem(target: NamedTarget): string | null {
  if ('report' in target) return null
  const grid = gridNamed(target.list)
  if (!grid) return `There's no list called "${target.list}" in this setup any more.`
  const s = useGridStore.getState()
  if (s.activeGridId !== grid.id || s.isLoading) return null
  if (target.column !== undefined) {
    if (typeof document !== 'undefined' && openModalDialogs().some(dlg => byName(target.column!, dlg) !== null)) return null
    if (!s.columns.some(c => c.name.trim().toLowerCase() === target.column!.trim().toLowerCase())) {
      return `${grid.name} has no column called "${target.column}" any more.`
    }
  }
  if (target.firstRecord && s.rows.length === 0) return `${grid.name} has nothing in it yet.`
  return null
}

/** Opens the list a named target is on (navigation only), so the target can be found */
export function prepareNamed(target: NamedTarget): void {
  if ('report' in target) {
    if (!window.location.hash.startsWith('#/reports')) window.location.hash = '#/reports'
    return
  }
  // On a record page with { list, form }, stay on #/profile/ rather than yanking back to #/grid
  if (target.form !== undefined && typeof window !== 'undefined' && window.location.hash.startsWith('#/profile/')) {
    return
  }
  // If a modal dialog already has the named column, stay in the dialog rather than navigating away
  if (target.column !== undefined && typeof document !== 'undefined' && openModalDialogs().some(dlg => byName(target.column!, dlg) !== null)) {
    return
  }
  // Bare { list }: from #/profile/, navigate back to #/grid for that list; elsewhere the sidebar shows every list
  if (target.column === undefined && target.form === undefined && target.stage === undefined && !target.firstRecord) {
    if (typeof window !== 'undefined' && window.location.hash.startsWith('#/profile/')) {
      const grid = gridNamed(target.list)
      if (grid && useGridStore.getState().activeGridId !== grid.id) {
        void Promise.resolve(useGridStore.getState().loadGrid(grid.id))
      }
      window.location.hash = '#/grid'
    }
    return
  }
  const grid = gridNamed(target.list)
  if (!grid) return
  const desiredViewMode = target.stage !== undefined
    ? 'board'
    : (target.column !== undefined || target.firstRecord)
      ? 'table'
      : null
  const store = useGridStore.getState()
  if (store.activeGridId !== grid.id) {
    void Promise.resolve(store.loadGrid(grid.id)).then(() => {
      if (desiredViewMode && useGridStore.getState().activeGridId === grid.id && useGridStore.getState().viewMode !== desiredViewMode) {
        useGridStore.getState().setViewMode(desiredViewMode)
      }
    })
  } else if (desiredViewMode && store.viewMode !== desiredViewMode) {
    store.setViewMode(desiredViewMode)
  }
  const path = window.location.hash.split('?')[0] ?? ''
  if (path !== '#/grid' && !path.startsWith('#/grid/')) window.location.hash = '#/grid'
}

export type GridFeatureNeed =
  | GuideNeed
  | 'stage'
  | 'calc'
  | 'summary'
  | 'dropdown'

/** Pick the workspace list that best satisfies the topic/step needs (and has rows when needed) */
export function bestGridForTopic(
  needs: readonly GridFeatureNeed[],
  letterForList?: string | null,
): { id: number; name: string } | undefined {
  const gs = useGridStore.getState()
  const grids = gs.grids ?? []
  if (grids.length === 0) return undefined

  const setup = useHelpStore.getState().setup
  const needSet = new Set<string>(needs)
  const needsBoard = needSet.has('board') || needSet.has('stage')
  const needsForm = needSet.has('form')
  const needsRule = needSet.has('rule')
  const needsDate = needSet.has('dateColumn') || needsRule
  const needsLink = needSet.has('link')
  const needsCalc = needSet.has('calc')
  const needsSummary = needSet.has('summary')
  const needsDropdown = needSet.has('dropdown')
  const needsRows = needSet.has('record') || needSet.has('recordPage')
  const needsLetter = needSet.has('letter') || !!letterForList

  const letterTargets = new Set<string>()
  if (letterForList) letterTargets.add(letterForList.trim().toLowerCase())
  if (needsLetter) {
    for (const lt of setup.letters) {
      if (lt.forList) letterTargets.add(lt.forList.trim().toLowerCase())
    }
  }

  const formsByGrid = useFormStore.getState().byGrid ?? {}

  const scoreOf = (g: { id: number; name: string }) => {
    const key = g.name.trim().toLowerCase()
    const sl = setup.lists.find(l => l.name.trim().toLowerCase() === key)
    const isActive = gs.activeGridId === g.id
    const liveCols = isActive ? [...(gs.columns ?? []), ...(gs.hiddenColumns ?? [])] : []
    const rowCount = gs.rows?.length ?? 0

    const hasRows = isActive && (gs.loadedGridId === g.id || rowCount > 0)
      ? rowCount > 0
      : sl?.records !== undefined
        ? sl.records > 0
        : false

    const hasBoard = (isActive && liveCols.some(c => !!stageConfigOf(c))) || !!sl?.stage
    const hasForm = (formsByGrid[g.id]?.length ?? 0) > 0 || (sl?.forms.length ?? 0) > 0
    const hasRule = (sl?.rules.length ?? 0) > 0 || (isActive && liveCols.some(c => {
      try { return typeof (JSON.parse(c.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id === 'number' } catch { return false }
    }))
    const hasDate = hasRule || (sl?.dates?.length ?? 0) > 0 || (isActive && liveCols.some(c => c.column_type === 'date' || c.column_type === 'deadline'))
    const hasLink = (sl?.links?.length ?? 0) > 0 || (isActive && liveCols.some(c => c.column_type === 'link'))
    const hasCalc = isActive && liveCols.some(c => c.column_type === 'formula')
    const hasSummary = isActive && liveCols.some(c => c.column_type === 'summary')
    const hasDropdown = (isActive && liveCols.some(c => c.column_type === 'dropdown' || c.column_type === 'status')) || !!sl?.stage
    const hasLetter = letterTargets.size > 0 && letterTargets.has(key)

    let matched = 0
    const check = (wanted: boolean, ok: boolean) => { if (wanted && ok) matched++ }
    check(needsBoard, hasBoard)
    check(needsForm, hasForm)
    check(needsRule, hasRule)
    check(needsDate && !needsRule, hasDate)
    check(needsLink, hasLink)
    check(needsCalc, hasCalc)
    check(needsSummary, hasSummary)
    check(needsDropdown, hasDropdown)
    check(needsLetter && letterTargets.size > 0, hasLetter)
    check(needsRows, hasRows)

    return { matched, hasRows, isActive }
  }

  let best = grids[0]!
  let bestScore = scoreOf(best)
  for (let i = 1; i < grids.length; i++) {
    const g = grids[i]!
    const s = scoreOf(g)
    if (s.matched > bestScore.matched) {
      best = g; bestScore = s
    } else if (s.matched === bestScore.matched) {
      if (s.hasRows && !bestScore.hasRows) {
        best = g; bestScore = s
      } else if (s.hasRows === bestScore.hasRows && s.isActive && !bestScore.isActive) {
        best = g; bestScore = s
      }
    }
  }
  return best
}

/** Load preferredGridId if rows are empty, wait briefly for rows, and navigate to its first record's page */
export async function ensureFirstRecordOpen(preferredGridId?: number, isCancelled?: () => boolean): Promise<boolean> {
  if (typeof window !== 'undefined' && window.location.hash.startsWith('#/profile/')) return true
  const gs = useGridStore.getState()
  const targetGridId = preferredGridId ?? gs.activeGridId ?? gs.grids?.[0]?.id ?? null

  if (targetGridId != null && (gs.activeGridId !== targetGridId || (gs.rows.length === 0 && !gs.isLoading && gs.loadedGridId !== targetGridId))) {
    try { await Promise.resolve(gs.loadGrid(targetGridId)) } catch { /* ignore */ }
  }
  if (isCancelled?.()) return false

  if (useGridStore.getState().isLoading && useGridStore.getState().rows.length === 0) {
    await new Promise<void>(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        unsub()
        resolve()
      }
      const unsub = useGridStore.subscribe(state => {
        if (!state.isLoading || state.rows.length > 0 || isCancelled?.()) finish()
      })
      const timer = setTimeout(finish, 2000)
      const cur = useGridStore.getState()
      if (!cur.isLoading || cur.rows.length > 0 || isCancelled?.()) finish()
    })
  }
  if (isCancelled?.()) return false

  const firstRow = useGridStore.getState().rows[0]
  if (!firstRow) return false
  if (typeof window !== 'undefined' && !window.location.hash.startsWith('#/profile/')) {
    window.location.hash = `#/profile/${firstRow.row_id}`
  }
  return true
}

export function isNamed(target: GuideTarget): target is NamedTarget {
  return 'list' in target || 'report' in target
}

/** A label points at its associated control when that control is separate and visible */
function controlOf(el: Element, closedContainer?: boolean | Element): HTMLElement | null {
  if (el instanceof HTMLLabelElement && el.control instanceof HTMLElement && !el.contains(el.control) && isShown(el.control, closedContainer)) {
    return el.control
  }
  return el instanceof HTMLElement ? el : null
}

function first(list: NodeListOf<Element>, closedContainer?: boolean | Element): HTMLElement | null {
  const all = Array.from(list).filter((el): el is HTMLElement => el instanceof HTMLElement)
  return uncoveredFirst(all, el => isShown(el, closedContainer)) ?? null
}

function cssEscape(s: string): string {
  return s.replace(/["\\]/g, '\\$&')
}

/** The hash a place opens at, or null for a record page (which needs a record) */
export function placeHash(place: HelpPlace): string | null {
  switch (place.screen) {
    case 'grid': return '#/grid'
    case 'profile': return null
    case 'dashboard': return '#/dashboard'
    case 'calendar': return '#/calendar'
    case 'reports': return '#/reports'
    case 'tasks': return '#/tasks'
    case 'contacts': return '#/contacts'
    case 'trash': return '#/trash'
    case 'snippets': return '#/snippets'
    case 'templates': return '#/templates'
    case 'letters': return '#/letter-templates'
    case 'settings': return place.tab ? `#/settings?tab=${place.tab}` : '#/settings'
    case 'help': return '#/help'
  }
}

/** The screen a hash is on, for the ranking nudge and to know whether a step's place is already open */
export function screenOfHash(hash: string): HelpPlace | null {
  const [path, query] = hash.replace(/^#/, '').split('?')
  const first = (path ?? '').split('/')[1] ?? ''
  const tab = new URLSearchParams(query ?? '').get('tab')
  const map: Record<string, HelpPlace['screen']> = {
    '': 'grid', grid: 'grid', profile: 'profile', dashboard: 'dashboard', calendar: 'calendar', reports: 'reports',
    tasks: 'tasks', contacts: 'contacts', trash: 'trash', snippets: 'snippets', templates: 'templates',
    'letter-templates': 'letters', settings: 'settings', help: 'help',
  }
  const screen = map[first]
  if (!screen) return null
  return screen === 'settings' ? { screen, tab: (tab ?? 'workspace') as HelpPlace['tab'] } : { screen }
}

/** Whether the person is already where a place is */
export function atPlace(place: HelpPlace, hash: string): boolean {
  const here = screenOfHash(hash)
  if (!here || here.screen !== place.screen) return false
  return place.screen !== 'settings' || !place.tab || place.tab === here.tab
}

/** The screen the person is on, kept up to date as the hash changes (works with or without the router) */
export function useHereScreen(): HelpPlace['screen'] | null {
  const [hash, setHash] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash))
  useEffect(() => {
    const on = () => setHash(window.location.hash)
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return screenOfHash(hash)?.screen ?? null
}
