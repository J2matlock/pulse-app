import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Migration 051: the DAP, SOAP, BIRP and contact-note formats become the
 * workspace's own.
 *
 * Up to 3.x Pulse offered these four structured note formats on its own to
 * any workspace using the human-services words. From 4.0 it comes with no
 * content of its own, so a workspace that had them keeps them as its own
 * saved formats (the `note_formats` setting), under the same ids, so a note
 * draft or a remembered choice still finds them. Anything already there is
 * kept; a format with the same name isn't added twice; at most 20 are kept,
 * as the app allows. Other workspaces, and new installs, get nothing.
 */
const FORMATS = [
  { id: 'dap', name: 'DAP', fields: ['Data', 'Assessment', 'Plan'] },
  { id: 'soap', name: 'SOAP', fields: ['Subjective', 'Objective', 'Assessment', 'Plan'] },
  { id: 'birp', name: 'BIRP', fields: ['Behavior', 'Intervention', 'Response', 'Plan'] },
  { id: 'contact', name: 'Contact note', fields: ['Who', 'Purpose', 'Outcome', 'Next steps'] },
]
const MAX_FORMATS = 20

function setting(db: Database, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value
}

export function up(db: Database): void {
  let recordWord = ''
  try {
    const vocab = JSON.parse(setting(db, 'workspace_vocab') ?? 'null') as { record?: { one?: unknown } } | null
    if (typeof vocab?.record?.one === 'string') recordWord = vocab.record.one.trim().toLowerCase()
  } catch { /* unreadable words: not a human-services workspace */ }

  if (recordWord === 'client') {
    let existing: unknown[] = []
    try {
      const parsed = JSON.parse(setting(db, 'note_formats') ?? '[]') as unknown
      if (Array.isArray(parsed)) existing = parsed
    } catch { /* unreadable: start from none, as the app reads it */ }
    const names = new Set(existing.map(f => (f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string' ? (f as { name: string }).name.trim().toLowerCase() : '')))
    const ids = new Set(existing.map(f => (f && typeof f === 'object' ? (f as { id?: unknown }).id : undefined)))
    // Only as many as fit next to the workspace's own (never pushing one of those out)
    const added = FORMATS.filter(f => !names.has(f.name.toLowerCase()) && !ids.has(f.id)).slice(0, Math.max(0, MAX_FORMATS - existing.length))
    if (added.length > 0) {
      // They were listed before the workspace's own formats, so they stay first
      const merged = [...added, ...existing]
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('note_formats', JSON.stringify(merged))
    }
  }

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', '51')").run()
}
