import type { LetterTemplate } from './types'

/** A record a letter can be made for through a link */
export interface LetterLinkTarget {
  row_id: number
  grid_id: number
  display_name: string
  /** 0 = archived */
  is_active: 0 | 1
}

/**
 * How a letter template fits a record (letter-template:for-record) or a list
 * (letter-template:for-list):
 * - here: every placeholder in it means something in this list;
 * - linked: not here, but it fits a list this record is linked to, and `records` are the linked ones there;
 * - other: it fits another list (`list_name`), or none (null).
 */
export type LetterFit =
  | { fit: 'here' }
  | { fit: 'linked'; list_id: number; list_name: string; records: LetterLinkTarget[] }
  | { fit: 'other'; list_id: number | null; list_name: string | null }

export type LetterTemplateFit = { template: LetterTemplate } & LetterFit
