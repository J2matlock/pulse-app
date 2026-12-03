/** Short ways to write topics, so each area's file reads as help text rather than syntax. */
import type { GuideStep, GuideTarget, HelpPlace, SettingsTab } from '../types'

export const tour = (id: string): GuideTarget => ({ tour: id })
export const label = (text: string): GuideTarget => ({ label: text })
export const css = (selector: string): GuideTarget => ({ css: selector })

export const GRID: HelpPlace = { screen: 'grid' }
export const PROFILE: HelpPlace = { screen: 'profile' }
export const DASHBOARD: HelpPlace = { screen: 'dashboard' }
export const CALENDAR: HelpPlace = { screen: 'calendar' }
export const REPORTS: HelpPlace = { screen: 'reports' }
export const TASKS: HelpPlace = { screen: 'tasks' }
export const CONTACTS: HelpPlace = { screen: 'contacts' }
export const TRASH: HelpPlace = { screen: 'trash' }
export const SNIPPETS: HelpPlace = { screen: 'snippets' }
export const TEMPLATES: HelpPlace = { screen: 'templates' }
export const LETTERS: HelpPlace = { screen: 'letters' }
export const HELP: HelpPlace = { screen: 'help' }
export const settings = (tab: SettingsTab): HelpPlace => ({ screen: 'settings', tab })

/** One guide step: what to do, what it's for, what happens next */
export function step(target: GuideTarget, what: string, why: string, next: string, place?: HelpPlace): GuideStep {
  return place ? { target, do: what, why, next, place } : { target, do: what, why, next }
}

/** The first step of most settings guides: the tab itself */
export function tabStep(tab: SettingsTab, name: string, why: string): GuideStep {
  return step(css(`[data-settings-tab="${tab}"]`), `Click "${name}" in the Settings list.`, why, 'The tab opens on the right.', settings(tab))
}
