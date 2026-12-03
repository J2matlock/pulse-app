/**
 * contact-links.ts — is this email address or phone number really in the
 * data? The main window's open handler opens a `mailto:` or `tel:` link only
 * when it is (security sweep L2), so the profile's contact links still open
 * the mail or phone app while a compromised window can't use them to send
 * something of its own choosing. The values come from a record's email and
 * phone columns and its contact info (rows.manual_contacts), the same places
 * the profile header reads them from. Records in the Trash don't count.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { notTrashedRow } from '../shared/liveRecords'
import type { ContactLinkValue } from './external-links'

/** How the profile header turns a stored value into its link (ProfileHeader.contactLink) */
function asLinkValue(kind: ContactLinkValue['kind'], stored: string): string {
  return kind === 'email' ? stored.trim().toLowerCase() : stored.replace(/[^\d+]/g, '')
}

export function isKnownContactValue(db: Database, c: ContactLinkValue): boolean {
  const want = c.kind === 'email' ? c.value.toLowerCase() : c.value
  const rows = db.prepare(`
    SELECT ce.value AS v FROM cells ce
      JOIN columns col ON col.id = ce.column_id
      JOIN rows r ON r.id = ce.row_id
     WHERE col.column_type = ? AND ce.value IS NOT NULL AND ${notTrashedRow('r')}
    UNION ALL
    SELECT json_extract(j.value, '$.value') AS v
      FROM rows r, json_each(CASE WHEN json_valid(r.manual_contacts) THEN r.manual_contacts ELSE '[]' END) j
     WHERE json_extract(j.value, '$.type') = ? AND ${notTrashedRow('r')}
  `).all(c.kind, c.kind) as Array<{ v: unknown }>
  return rows.some(r => typeof r.v === 'string' && asLinkValue(c.kind, r.v) === want)
}
