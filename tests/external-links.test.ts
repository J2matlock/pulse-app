/**
 * What may leave the app (security sweep L2): only Pulse's own pages, from
 * either door; and from the window, a plain email address or phone number
 * that is really in the data, so a record's contact links still open the mail
 * or phone app (3.6, R-35).
 */
import { describe, it, expect, afterEach } from 'vitest'
import { contactLinkValue, isAppLink, mayOpenFromWindow } from '../src/main/external-links'
import { isKnownContactValue } from '../src/main/contact-links'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

describe('the window\'s open handler (mayOpenFromWindow)', () => {
  const known = () => true
  it('opens Pulse\'s own pages', () => {
    expect(mayOpenFromWindow('https://github.com/J2matlock/pulse-app', () => false)).toBe(true)
    expect(isAppLink('https://github.com/sponsors/J2matlock')).toBe(true)
    expect(isAppLink('https://github.com/sponsors/someone-else')).toBe(false)
  })
  it('refuses every other web page, even one a person typed in a note', () => {
    expect(mayOpenFromWindow('https://example.org', known)).toBe(false)
    expect(mayOpenFromWindow('https://attacker.example/?d=Sam%20Lee%20DOB%201990', known)).toBe(false)
    expect(mayOpenFromWindow('http://github.com/J2matlock/pulse-app', known)).toBe(false)
    expect(mayOpenFromWindow('file:///etc/passwd', known)).toBe(false)
    expect(mayOpenFromWindow('javascript:alert(1)', known)).toBe(false)
    expect(mayOpenFromWindow('not a url', known)).toBe(false)
  })
  it('opens a plain email or phone link only when the data has it', () => {
    expect(mayOpenFromWindow('mailto:ann@example.org', known)).toBe(true)
    expect(mayOpenFromWindow('tel:+15550199', known)).toBe(true)
    expect(mayOpenFromWindow('mailto:ann@example.org', () => false)).toBe(false)
    expect(mayOpenFromWindow('mailto:ann@example.org', () => { throw new Error('Database is not open') })).toBe(false)
  })
  it('refuses an email link that carries anything but one address', () => {
    for (const url of [
      'mailto:ann@example.org?body=Sam%20Lee%20DOB%201990',
      'mailto:ann@example.org?subject=x',
      'mailto:ann@example.org,bob@example.org',
      'mailto:ann%40example.org',
      'mailto:ann@example.org#x',
      'mailto:',
      'tel:+1555?x=1',
      'tel:555-0199',
    ]) expect(contactLinkValue(url)).toBeNull()
    expect(contactLinkValue('MAILTO:Ann@Example.org')).toEqual({ kind: 'email', value: 'Ann@Example.org' })
  })
})

describe('isKnownContactValue', () => {
  let t: TestDb
  afterEach(() => cleanupTestDb(t))

  it('finds addresses and numbers in email and phone columns and in contact info, not in the Trash', () => {
    t = createTestDb()
    const { columnIds, rowIds } = seedGrid(t.db, { columnCount: 3, rowCount: 3, columnTypes: ['text', 'email', 'phone'] })
    const cell = t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
    cell.run(rowIds[0], columnIds[1], ' Ann@Example.org ')
    cell.run(rowIds[0], columnIds[2], '(555) 019-9000')
    t.db.prepare('UPDATE rows SET manual_contacts = ? WHERE id = ?').run(JSON.stringify([{ type: 'email', label: 'Work', value: 'case@agency.example' }, { type: 'phone', label: 'Cell', value: '+1 555 222 3333' }]), rowIds[1])
    cell.run(rowIds[2], columnIds[1], 'gone@example.org')
    t.db.prepare("UPDATE rows SET deleted_at = datetime('now'), is_active = 0 WHERE id = ?").run(rowIds[2])
    // A text column holding an address doesn't count
    cell.run(rowIds[1], columnIds[0], 'text@example.org')

    expect(isKnownContactValue(t.db, { kind: 'email', value: 'ann@example.org' })).toBe(true)
    expect(isKnownContactValue(t.db, { kind: 'phone', value: '5550199000' })).toBe(true)
    expect(isKnownContactValue(t.db, { kind: 'email', value: 'case@agency.example' })).toBe(true)
    expect(isKnownContactValue(t.db, { kind: 'phone', value: '+15552223333' })).toBe(true)
    expect(isKnownContactValue(t.db, { kind: 'email', value: 'gone@example.org' })).toBe(false)
    expect(isKnownContactValue(t.db, { kind: 'email', value: 'text@example.org' })).toBe(false)
    expect(isKnownContactValue(t.db, { kind: 'email', value: 'someone@else.example' })).toBe(false)
  })
})

describe('isAppLink (F-035)', () => {
  it.each([
    ['https://github.com/J2matlock/pulse-app', true],
    ['https://github.com/J2matlock/pulse-releases/releases/download/v2.4.0/Pulse.AppImage', true],
    ['https://github.com/J2matlock/pulse-app/blob/main/TERMS.md', true],
    ['https://github.com/J2matlock/pulse-app/blob/main/PRIVACY.md', true],
    ['http://github.com/J2matlock/pulse-app/blob/main/TERMS.md', false],
    ['https://www.baringasoft.com/terms.html', true],
    ['https://github.com/J2matlockx/repo', false],
    ['https://github.com/someone/J2matlock/', false],
    ['https://user:pw@github.com/J2matlock/', false],
    ['https://baringasoft.com/', true],
    ['https://www.baringasoft.com.evil.example/', false],
    ['mailto:help@baringasoft.com', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isAppLink(url)).toBe(expected)
  })
})
