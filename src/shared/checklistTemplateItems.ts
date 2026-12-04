/**
 * checklistTemplateItems.ts — reading a checklist template's stored item list.
 *
 * `checklist_templates.items` is JSON written in two shapes: the editors save
 * `[{ title, priority }]`, and a template file (.pulse) or an imported
 * checklist brings plain text, `["Check for damage", …]`. Every reader goes
 * through here so both shapes show their words: an editor that only knew the
 * first shape opened a template file's checklist as the right number of
 * empty boxes.
 */
import type { ChecklistPriority } from './types'

export interface ChecklistTemplateItemDef {
  title: string
  priority: ChecklistPriority
}

const PRIORITIES: readonly ChecklistPriority[] = ['low', 'normal', 'high', 'urgent']

function priorityOf(value: unknown): ChecklistPriority {
  return PRIORITIES.includes(value as ChecklistPriority) ? value as ChecklistPriority : 'normal'
}

/** The items of a template, whichever shape they were stored in; [] when the JSON is damaged or isn't a list. */
export function readChecklistTemplateItems(itemsJson: string | null | undefined): ChecklistTemplateItemDef[] {
  if (!itemsJson) return []
  let parsed: unknown
  try { parsed = JSON.parse(itemsJson) } catch { return [] }
  if (!Array.isArray(parsed)) return []
  return parsed.map((item: unknown): ChecklistTemplateItemDef => {
    if (typeof item === 'string') return { title: item, priority: 'normal' }
    if (item && typeof item === 'object') {
      const o = item as { title?: unknown; priority?: unknown }
      return { title: typeof o.title === 'string' ? o.title : '', priority: priorityOf(o.priority) }
    }
    return { title: '', priority: 'normal' }
  })
}
