import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { CATALOG_PREFIX, CATALOG_TOPICS, catalogPage, catalogTopic, catalogTopics, SETUP_LIBRARY_URL } from '../../src/shared/help/catalog'
import { HELP_TOPICS, helpTopic } from '../../src/shared/help/topics'
import { buildIndex, rankTopics } from '../../src/shared/help/rank'
import { isReadyMade, rankHelp, topicDocs } from '../../src/shared/help/search'

const EXPECTED_BUSINESS = [
  'self-storage',
  'boat-storage',
  'dock-service',
  'campground',
  'rental-properties',
  'house-watch',
  'chimney-sweep',
  'driver-files',
  'grant-manager',
  'horse-barn',
  'septic-service',
  'staff-credentials',
  'subcontractor-compliance',
  'fire-company',
] as const

const EXPECTED_PERSONAL = [
  'home-maintenance',
  'personal-documents',
] as const

describe('offline catalog topics', () => {
  it('contains 14 free business setups and 2 free personal setups', () => {
    const expectedIds = [...EXPECTED_BUSINESS, ...EXPECTED_PERSONAL].map(id => `${CATALOG_PREFIX}${id}`)
    expect(catalogTopics()).toHaveLength(16)
    expect(CATALOG_TOPICS.map(t => t.id)).toEqual(expectedIds)
    for (const id of expectedIds) {
      expect(catalogTopic(id)?.id).toBe(id)
    }
    expect(catalogTopic('catalog:nonexistent')).toBeUndefined()
  })

  it('has complete plain-English metadata, baringasoft.com link, DIY free guidance, and valid related links', () => {
    for (const t of CATALOG_TOPICS) {
      expect(t.title.trim().length, t.id).toBeGreaterThan(0)
      expect(t.intro.trim().length, t.id).toBeGreaterThan(0)
      expect(t.steps.length, t.id).toBeGreaterThan(0)
      expect(t.asks.length, t.id).toBeGreaterThanOrEqual(3)
      expect(t.guide.length, t.id).toBeGreaterThan(0)
      for (const step of t.guide) {
        expect(step.do.trim().length, t.id).toBeGreaterThan(0)
        expect(step.why.trim().length, t.id).toBeGreaterThan(0)
        expect(step.next.trim().length, t.id).toBeGreaterThan(0)
      }
      const combined = [t.intro, ...t.steps].join(' ').toLowerCase()
      expect(combined, t.id).toContain('baringasoft.com')
      expect(combined, t.id).toContain('free')
      if (EXPECTED_PERSONAL.some(id => t.id === `${CATALOG_PREFIX}${id}`)) {
        expect(combined, t.id).toContain('free personal')
      } else {
        expect(combined, t.id).toContain('free business setup')
        expect(combined, t.id).toContain('both guides')
        expect(combined, t.id).toContain('optional')
      }
      expect(JSON.stringify(t), t.id).not.toMatch(/\$\d|payhip|upgrade credit|buy (?:this|the) setup/i)
      for (const rel of t.related ?? []) {
        expect(helpTopic(rel), `${t.id} -> ${rel}`).toBeDefined()
      }
    }
  })

  it('uses only known public pages for catalog links and keeps private words out of URLs', () => {
    expect(SETUP_LIBRARY_URL).toBe('https://baringasoft.com/download#free-business')
    for (const id of EXPECTED_BUSINESS) {
      expect(catalogPage('catalog:' + id)).toBe('https://baringasoft.com/trades/' + id)
    }
    for (const id of EXPECTED_PERSONAL) {
      expect(catalogPage('catalog:' + id)).toBe('https://baringasoft.com/download#demos')
    }
    for (const id of ['catalog:private', 'catalog:self-storage?name=private', 'catalog:../other', 'note:1', '']) {
      expect(catalogPage(id)).toBeUndefined()
    }
  })

  it('never tells people to turn on a password: Pulse always has one, and its data is always encrypted', () => {
    for (const t of CATALOG_TOPICS) {
      const text = [t.intro, ...t.steps, ...t.guide.flatMap(s => [s.do, s.why, s.next])].join(' ')
      expect(text, t.id).not.toMatch(/turn on a (workspace )?password/i)
    }
  })

  it('ships descriptions without .pulse schemas or setup data', () => {
    const src = readFileSync(join(__dirname, '../../src/shared/help/catalog.ts'), 'utf8')
    for (const schemaKey of [
      '"pulse_template"',
      '"alertRules"',
      '"sampleData"',
      '"documentTemplates"',
      '"column_type"',
    ]) {
      expect(src).not.toContain(schemaKey)
    }
    expect(src).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i)
    expect(src).not.toMatch(new RegExp(`/${'home'}/`, 'i'))
    expect(src).not.toMatch(new RegExp(`open[- ]${'source'}|\\b${'gpl'}\\b|${'fsl'}-1\\.1`, 'i'))
  })

  it('ranks #1 for trade discovery queries while preserving built-in how-to rankings', () => {
    const index = buildIndex([...topicDocs(HELP_TOPICS), ...topicDocs(CATALOG_TOPICS)])

    const discovery: Array<[string, string]> = [
      ['do you have something for self storage', 'catalog:self-storage'],
      ['boat yard setup', 'catalog:boat-storage'],
      ['dock install and removal setup', 'catalog:dock-service'],
      ['campground setup', 'catalog:campground'],
      ['rental properties setup', 'catalog:rental-properties'],
      ['house watch business setup', 'catalog:house-watch'],
      ['chimney sweep setup', 'catalog:chimney-sweep'],
      ['driver files and small fleet setup', 'catalog:driver-files'],
      ['grant tracking setup', 'catalog:grant-manager'],
      ['horse barn setup', 'catalog:horse-barn'],
      ['septic pumping', 'catalog:septic-service'],
      ['staff certifications setup', 'catalog:staff-credentials'],
      ['subcontractor insurance tracking setup', 'catalog:subcontractor-compliance'],
      ['volunteer fire company setup', 'catalog:fire-company'],
      ['home maintenance setup', 'catalog:home-maintenance'],
      ['personal documents setup', 'catalog:personal-documents'],
    ]
    for (const [query, expected] of discovery) {
      expect(rankTopics(index, query)[0]?.id, query).toBe(expected)
    }

    // Built-in how-to topics remain #1 and are not hijacked by catalog entries
    expect(rankTopics(index, 'add a column')[0]?.id).toBe('col-add')
    expect(rankTopics(index, 'add a deadline reminder')[0]?.id).toBe('dl-add-rule')
    expect(rankTopics(index, 'how do i put in a new client')[0]?.id).toBe('rec-add')
  })

  it('keeps the same build-it-yourself route for each business', () => {
    const business = CATALOG_TOPICS.filter(t => EXPECTED_BUSINESS.some(id => t.id === `${CATALOG_PREFIX}${id}`))
    const first = business[0]!.steps
    for (const t of business) {
      expect(t.steps, t.id).toEqual(first)
      expect(t.related ?? [], t.id).not.toContain(undefined)
    }
    expect(first.join(' ')).toContain('Build it yourself')
  })

  it('lists ready-made setups after the how-to answers, never in front of them', () => {
    const index = buildIndex([...topicDocs(HELP_TOPICS), ...topicDocs(CATALOG_TOPICS)])
    for (const query of ['how old is the horse', 'keep photos of the boat', 'i did the pump out how do i record it', 'boat yard setup']) {
      const ids = rankHelp(index, query).map(h => h.id)
      const firstReady = ids.findIndex(isReadyMade)
      if (firstReady >= 0) expect(ids.slice(firstReady).every(isReadyMade), query).toBe(true)
      expect(ids.filter(isReadyMade).length, query).toBeLessThanOrEqual(2)
    }
    // A question about a setup still finds it, under the answers
    expect(rankHelp(index, 'boat yard setup').map(h => h.id)).toContain('catalog:boat-storage')
    expect(rankHelp(index, 'how old is the horse')[0]?.id).toBe('col-age')
  })
})
