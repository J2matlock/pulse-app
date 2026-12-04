// @vitest-environment jsdom
/**
 * The small animated demos in Help show the app as it is and to any trade:
 * the labels they borrow exist in the screens they imitate, and their sample
 * content is an invented tool library, not the social-work examples Pulse
 * started with.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import React from 'react'
import { render, cleanup } from '@testing-library/react'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

vi.mock('lucide-react', async () => (await import('./lucideMock')).lucideMock)

import { DemoAvailabilityStatus } from '../../src/renderer/components/shared/help-demos/DemoAvailabilityStatus'
import { DemoTaskPriorities } from '../../src/renderer/components/shared/help-demos/DemoTaskPriorities'
import { DemoRightClick } from '../../src/renderer/components/shared/help-demos/DemoRightClick'
import { DemoImportFlow } from '../../src/renderer/components/shared/help-demos/DemoImportFlow'
import { AVAILABILITY_LABELS } from '../../src/shared/availability'
import { setWords } from './vocabFixture'

const SRC = join(__dirname, '../../src/renderer')
const DIR = join(SRC, 'components/shared/help-demos')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8')
const text = (el: React.ReactElement) => { setWords(); return render(el).container.textContent ?? '' }

afterEach(cleanup)

describe('help demos match the app', () => {
  it('contact availability shows the three chips the app has, and none for "not known"', () => {
    const shown = text(<DemoAvailabilityStatus />)
    for (const label of [AVAILABILITY_LABELS.accepting, AVAILABILITY_LABELS.waitlist, AVAILABILITY_LABELS.full]) expect(shown).toContain(label)
    expect(shown).not.toContain(AVAILABILITY_LABELS.unknown)
    expect(shown).not.toMatch(/\bFull\b/)
  })

  it('task priorities are the four the task list shows, in its words', () => {
    const shown = text(<DemoTaskPriorities />)
    const taskItem = read('components/tasks/TaskItem.tsx')
    for (const label of ['Urgent', 'High priority', 'Normal priority', 'Low priority']) {
      expect(shown).toContain(label)
      expect(taskItem).toContain(`label: '${label}'`)
    }
    expect(shown).not.toContain('Medium')
  })

  it('the right-click demo lists items the real menu has', () => {
    const shown = text(<DemoRightClick />)
    const menu = read('components/grid/GridContextMenu.tsx')
    // The fixture's word for a record is "client"; the menu writes {t('record')}
    for (const item of ['Open', 'Star', 'Duplicate', 'Archive']) {
      expect(shown).toContain(`${item} client`)
      expect(menu).toMatch(new RegExp(`${item} \\{t\\('record'\\)\\}|\`${item} \\$\\{t\\('record'\\)\\}\``))
    }
    expect(shown).not.toMatch(/Move to…|Color rules…/)
  })

  it('the import demo goes file, summary, import, done: matching columns by hand is not the usual path', () => {
    const shown = text(<DemoImportFlow />)
    for (const step of ['Choose a file', 'Summary', 'Import', 'Done']) expect(shown).toContain(step)
    expect(shown).not.toMatch(/Map columns/)
  })

  it('no demo shows the social-work samples Pulse started with', () => {
    const old = /Housing|Mental Health|Youth Services|care plan|Dr\. Rivera|Legal Aid|Safe Haven|Home visit|Referral|stable housing|Medical|Maria/
    const found: string[] = []
    for (const f of readdirSync(DIR).filter(n => /^Demo.*\.tsx$/.test(n))) {
      const m = readFileSync(join(DIR, f), 'utf8').match(old)
      if (m) found.push(`${f}: ${m[0]}`)
    }
    expect(found).toEqual([])
  })
})
