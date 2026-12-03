/**
 * contacts-categories.ts — Category CRUD, custom fields and values.
 */

import { getDb, cachedStmt } from './database'
import type { ProviderCategory, ProviderCustomField } from '../shared/types'

// ──────────────────────────────────────────────────────────────────────────────
// Categories
// ──────────────────────────────────────────────────────────────────────────────

// Each category says how many custom fields it has, so Manage Categories can show
// "Fields: 2" and the feature has a visible handle (UX review E-12)
const CATEGORIES_SQL = `SELECT c.*, (SELECT COUNT(*) FROM provider_custom_fields f WHERE f.category_id = c.id) AS field_count
  FROM provider_categories c ORDER BY c.position ASC`

/** Pulse comes with no categories of its own; people make the ones they need (installs from before 4.0 keep theirs). */
export function getCategories(): ProviderCategory[] {
  return cachedStmt('categories_get_all', CATEGORIES_SQL).all() as ProviderCategory[]
}

export function createCategory(name: string, color: string): ProviderCategory {
  const db = getDb()
  const maxPos = db.prepare(
    'SELECT COALESCE(MAX(position), -1) AS mp FROM provider_categories'
  ).get() as { mp: number }
  const result = db.prepare(
    'INSERT INTO provider_categories (name, color, position) VALUES (?, ?, ?)'
  ).run(name, color, maxPos.mp + 1)
  return db.prepare(
    'SELECT * FROM provider_categories WHERE id = ?'
  ).get(result.lastInsertRowid) as ProviderCategory
}

export function updateCategory(
  id: number,
  data: { name?: string; color?: string; position?: number }
): void {
  const db = getDb()
  const sets: string[] = []
  const params: unknown[] = []
  if (data.name !== undefined) { sets.push('name = ?'); params.push(data.name) }
  if (data.color !== undefined) { sets.push('color = ?'); params.push(data.color) }
  if (data.position !== undefined) { sets.push('position = ?'); params.push(data.position) }
  if (sets.length === 0) return
  params.push(id)
  db.prepare(`UPDATE provider_categories SET ${sets.join(', ')} WHERE id = ?`).run(...params)
}

export function deleteCategory(id: number): void {
  const db = getDb()
  const tx = db.transaction(() => {
    db.prepare('UPDATE providers SET category_id = NULL WHERE category_id = ?').run(id)
    // Clean up orphaned custom field values and definitions for this category
    db.prepare(
      'DELETE FROM provider_custom_values WHERE custom_field_id IN (SELECT id FROM provider_custom_fields WHERE category_id = ?)'
    ).run(id)
    db.prepare('DELETE FROM provider_custom_fields WHERE category_id = ?').run(id)
    db.prepare('DELETE FROM provider_categories WHERE id = ?').run(id)
  })
  tx()
}

// ──────────────────────────────────────────────────────────────────────────────
// Custom Fields & Values
// ──────────────────────────────────────────────────────────────────────────────

export function getCustomFields(categoryId: number): ProviderCustomField[] {
  return cachedStmt('custom_fields_by_category',
    'SELECT * FROM provider_custom_fields WHERE category_id = ? ORDER BY position ASC'
  ).all(categoryId) as ProviderCustomField[]
}

const VALID_FIELD_TYPES = new Set(['text', 'phone', 'email', 'url', 'number'])

export function createCustomField(
  categoryId: number,
  fieldName: string,
  fieldType: string
): ProviderCustomField {
  if (!VALID_FIELD_TYPES.has(fieldType)) throw new Error(`Invalid field type: ${fieldType}`)
  const db = getDb()
  const maxPos = db.prepare(
    'SELECT COALESCE(MAX(position), -1) as maxp FROM provider_custom_fields WHERE category_id = ?'
  ).get(categoryId) as { maxp: number }
  const result = db.prepare(
    'INSERT INTO provider_custom_fields (category_id, field_name, field_type, position) VALUES (?, ?, ?, ?)'
  ).run(categoryId, fieldName, fieldType, maxPos.maxp + 1)
  return db.prepare('SELECT * FROM provider_custom_fields WHERE id = ?').get(result.lastInsertRowid) as ProviderCustomField
}

export function deleteCustomField(fieldId: number): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('DELETE FROM provider_custom_values WHERE custom_field_id = ?').run(fieldId)
    db.prepare('DELETE FROM provider_custom_fields WHERE id = ?').run(fieldId)
  })()
}

export function getCustomValues(providerId: number): Array<{ custom_field_id: number; value: string }> {
  return cachedStmt('custom_values_by_provider',
    'SELECT custom_field_id, value FROM provider_custom_values WHERE provider_id = ? AND value IS NOT NULL'
  ).all(providerId) as Array<{ custom_field_id: number; value: string }>
}

export function saveCustomValue(
  providerId: number,
  customFieldId: number,
  value: string | null
): void {
  getDb().prepare(`
    INSERT INTO provider_custom_values (provider_id, custom_field_id, value)
    VALUES (?, ?, ?)
    ON CONFLICT(provider_id, custom_field_id) DO UPDATE SET value = excluded.value
  `).run(providerId, customFieldId, value)
}

/**
 * Batch-load all custom fields grouped by category ID.
 */
export function getAllCustomFieldsByCategory(): Map<number, ProviderCustomField[]> {
  const db = getDb()
  const rows = db.prepare('SELECT * FROM provider_custom_fields ORDER BY position ASC').all() as ProviderCustomField[]
  const map = new Map<number, ProviderCustomField[]>()
  for (const row of rows) {
    const list = map.get(row.category_id) ?? []
    list.push(row)
    map.set(row.category_id, list)
  }
  return map
}

/**
 * Batch-load all custom values for a set of provider IDs.
 */
export function getBatchCustomValues(providerIds: number[]): Map<number, Array<{ custom_field_id: number; value: string }>> {
  if (providerIds.length === 0) return new Map()
  const db = getDb()
  const placeholders = providerIds.map(() => '?').join(', ')
  const rows = db.prepare(
    `SELECT provider_id, custom_field_id, value FROM provider_custom_values WHERE provider_id IN (${placeholders}) AND value IS NOT NULL`
  ).all(...providerIds) as Array<{ provider_id: number; custom_field_id: number; value: string }>
  const map = new Map<number, Array<{ custom_field_id: number; value: string }>>()
  for (const row of rows) {
    const list = map.get(row.provider_id) ?? []
    list.push({ custom_field_id: row.custom_field_id, value: row.value })
    map.set(row.provider_id, list)
  }
  return map
}
