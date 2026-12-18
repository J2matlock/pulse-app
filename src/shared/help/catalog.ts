/**
 * Offline overview of free business and personal .pulse setups. Only the
 * descriptions and public links are included in the app. Kept
 * separate from HELP_TOPICS so built-in how-to rankings stay clean while
 * trade discovery questions find clear answers and DIY guidance.
 */
import type { HelpTopic } from './types'

export const CATALOG_PREFIX = 'catalog:'

interface CatalogSpec {
  id: string
  name: string
  kind: 'business' | 'personal'
  tracks: string
  /** Personal setups have short outlines. Business setups point to the related goals in Help. */
  diySteps?: string[]
  asks: string[]
  words: string[]
  blueprint: string
  extraRelated?: string[]
}

/** The same steps work offline for every business. */
const BUILD_IT_YOURSELF = [
  'To build your own, open Help and use "Build it yourself": follow "Build your own setup, step by step", or start from "Build by picking a goal".',
  'Then ask Pip for each piece in your own words, like "link two lists", "remind me before a date runs out" or "a form that takes a payment"; "Show me" points at every step.',
]

function makeCatalogTopic(spec: CatalogSpec): HelpTopic {
  const download = spec.kind === 'business'
    ? 'Get the free business setup and both guides on baringasoft.com. You can edit it for your own business. Hiring someone to tailor it is optional.'
    : 'Get the free personal setup on baringasoft.com and edit it for your own use.'

  return {
    id: `${CATALOG_PREFIX}${spec.id}`,
    area: 'templates',
    title: `${spec.name} · free setup or build your own`,
    intro: `${spec.tracks}\n\n${download} You can also build your own in Pulse for free, even offline.`,
    steps: [
      ...(spec.diySteps ?? BUILD_IT_YOURSELF),
      'If you downloaded the .pulse file, choose "Open a template file…" at first setup or in Settings → Words & features. Review the preview and terms before adding it.',
    ],
    asks: spec.asks,
    words: [...spec.words, 'baringasoft', 'baringasoft.com', 'ready-made', 'diy', 'free', 'download'],
    go: { screen: 'grid' },
    needs: [],
    guide: [
      {
        target: { tour: 'new-caseload' },
        do: 'Click the + next to {List:many} in the sidebar to start building your own {list} for free.',
        why: 'This starts a setup of your own. To use the free file, choose "Open a template file…" in Settings → Words & features.',
        next: 'A box opens asking what to call your first {list}.',
        place: { screen: 'grid' },
      },
    ],
    related: ['list-new', spec.blueprint, 'start-template-file', ...(spec.extraRelated ?? [])],
    sections: {
      why: [
        'Start with your own {list} for a simple tracker. A free .pulse file gives you a working setup with examples you can try first.',
      ],
      fits: [
        'Every ready-made setup uses standard Pulse lists, columns, deadline rules, forms, letters and reports, so you can customize anything after opening it.',
      ],
    },
  }
}

const CATALOG_SPECS: readonly CatalogSpec[] = [
  {
    id: 'self-storage',
    name: 'Self-storage',
    kind: 'business',
    tracks: 'Tracks storage units, renters, monthly rent and balances, move-in/move-out checklists, late-rent reminders, payment forms, statements and occupancy reports.',
    asks: [
      'do you have something for self storage',
      'self storage setup',
      'self storage software',
      'ready made self storage',
      'storage units and renters setup',
    ],
    words: ['self-storage', 'storage unit', 'storage locker', 'mini storage', 'rent roll', 'gate code'],
    blueprint: 'start-blueprint-customers-payments',
  },
  {
    id: 'boat-storage',
    name: 'Boat storage and winterizing',
    kind: 'business',
    tracks: 'Tracks boats, owners, slip or yard spaces, winterizing and haul-out work stages, service checklists, seasonal billing, reminders and yard reports.',
    asks: [
      'do you have something for boat storage',
      'boat yard setup',
      'boat storage and winterizing',
      'marina and boat yard setup',
      'ready made boat storage',
    ],
    words: ['boatyard', 'marina', 'winterize', 'winterizing', 'haul-out', 'shrink wrap', 'slip', 'mooring'],
    blueprint: 'start-blueprint-pipeline',
  },
  {
    id: 'dock-service',
    name: 'Dock install and removal',
    kind: 'business',
    tracks: 'Tracks waterfront customers, dock and lift jobs, spring install and fall removal schedules, work-order stages, crew checklists, invoices and seasonal reports.',
    asks: [
      'do you have something for dock service',
      'dock install and removal setup',
      'dock and boat lift business setup',
      'ready made dock service',
    ],
    words: ['dock', 'boat lift', 'pier', 'waterfront', 'spring install', 'fall removal', 'shoreline'],
    blueprint: 'start-blueprint-pipeline',
  },
  {
    id: 'campground',
    name: 'Campground seasonal sites',
    kind: 'business',
    tracks: 'Tracks seasonal campsites, campers, vehicle/trailer details, seasonal rent and utility balances, site inspection checklists, renewal rules and occupancy reports.',
    asks: [
      'do you have something for campgrounds',
      'campground setup',
      'campground seasonal sites',
      'rv park setup',
      'ready made campground setup',
    ],
    words: ['campground', 'campsite', 'rv park', 'seasonal site', 'camper', 'trailer'],
    blueprint: 'start-blueprint-customers-payments',
  },
  {
    id: 'rental-properties',
    name: 'Rental properties',
    kind: 'business',
    tracks: 'Tracks properties, units, leases, rent payments, maintenance requests, lease-renewal and inspection reminders, checklists, notice letters and income reports.',
    asks: [
      'do you have something for rental properties',
      'rental properties setup',
      'landlord and property management setup',
      'ready made rental property setup',
    ],
    words: ['landlord', 'rental', 'lease', 'apartment', 'duplex', 'property management', 'rent roll'],
    blueprint: 'start-blueprint-customers-payments',
  },
  {
    id: 'house-watch',
    name: 'Caretaker and house watch',
    kind: 'business',
    tracks: 'Tracks client homes, scheduled property checks, visit logs, alarm/utility details, issue follow-ups, inspection checklists, owner summary letters and visit reports.',
    asks: [
      'do you have something for house watch',
      'caretaker and house watch setup',
      'home watch business setup',
      'property caretaker setup',
      'ready made house watch',
    ],
    words: ['house watch', 'home watch', 'caretaker', 'vacation home', 'property check', 'snowbird'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'chimney-sweep',
    name: 'Chimney sweep',
    kind: 'business',
    tracks: 'Tracks homeowners, chimneys and stoves, annual sweep and inspection reminders, service jobs on a board, safety checklists, inspection letters and service reports.',
    asks: [
      'do you have something for chimney sweeps',
      'chimney sweep setup',
      'chimney service business setup',
      'ready made chimney sweep',
    ],
    words: ['chimney', 'flue', 'wood stove', 'pellet stove', 'sweep', 'creosote', 'fireplace'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'driver-files',
    name: 'Driver files and small fleet',
    kind: 'business',
    tracks: 'Tracks drivers, trucks/trailers, CDL and medical card expirations, drug/clearinghouse checks, vehicle inspections, driver qualification checklists and compliance reports.',
    asks: [
      'do you have something for driver files',
      'driver files and small fleet setup',
      'dot driver qualification setup',
      'small trucking fleet compliance setup',
      'ready made driver files',
    ],
    words: ['cdl', 'dot', 'fleet', 'trucking', 'medical card', 'driver qualification', 'dq file', 'mvr'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'grant-manager',
    name: 'Grant tracking for small nonprofits',
    kind: 'business',
    tracks: 'Tracks funders, grant opportunities and awards, pipeline stages from prospect to awarded, reporting and renewal deadlines, deliverables checklists and award reports.',
    asks: [
      'do you have something for grant tracking',
      'grant manager setup',
      'nonprofit grant tracking setup',
      'ready made grant tracking',
    ],
    words: ['grant', 'nonprofit', 'funder', 'foundation', 'award', 'deliverable', 'fiscal year'],
    blueprint: 'start-blueprint-pipeline',
  },
  {
    id: 'horse-barn',
    name: 'Horse boarding barn',
    kind: 'business',
    tracks: 'Tracks horses, boarders/owners, stalls/pastures, Coggins/vaccine/farrier/dental schedules, monthly board and extra charges, care checklists and barn reports.',
    asks: [
      'do you have something for horse boarding',
      'horse barn setup',
      'equestrian stable management setup',
      'ready made horse barn',
    ],
    words: ['horse', 'barn', 'stable', 'boarding', 'farrier', 'coggins', 'equine', 'pasture', 'stall'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'septic-service',
    name: 'Septic pumping and service',
    kind: 'business',
    tracks: 'Tracks properties, tank sizes and locations, 2–5 year pumping recall reminders, pumping jobs on a board, inspection checklists, service forms and route reports.',
    asks: [
      'do you have something for septic service',
      'septic pumping',
      'septic service setup',
      'septic tank pumping setup',
      'ready made septic service',
    ],
    words: ['septic', 'pumping', 'tank', 'leach field', 'drainfield', 'grease trap', 'baffle'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'staff-credentials',
    name: 'Staff certifications and training',
    kind: 'business',
    tracks: 'Tracks staff members, licenses, CPR/first-aid and continuing-education renewals, onboarding checklists, expiration rules, reminder letters and compliance reports.',
    asks: [
      'do you have something for staff certifications',
      'staff credentials and training setup',
      'employee license tracking setup',
      'ready made staff credentials',
    ],
    words: ['certification', 'credential', 'cpr', 'ceu', 'onboarding', 'hr compliance'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'subcontractor-compliance',
    name: 'Subcontractor insurance and paperwork',
    kind: 'business',
    tracks: 'Tracks subcontractors, trade categories, COI/general liability/workers comp and W-9 expirations, compliance status, request letters and vendor compliance reports.',
    asks: [
      'do you have something for subcontractor compliance',
      'subcontractor insurance tracking setup',
      'coi tracking setup',
      'ready made subcontractor compliance',
    ],
    words: ['subcontractor', 'coi', 'certificate of insurance', 'workers comp', 'w-9', 'general liability', 'contractor'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'fire-company',
    name: 'Volunteer fire company',
    kind: 'business',
    tracks: 'Tracks members, gear/SCBA/fit-test expirations, apparatus inspections, training hours, drill attendance, onboarding checklists and readiness reports.',
    asks: [
      'do you have something for volunteer fire companies',
      'volunteer fire company setup',
      'fire department member and gear setup',
      'ready made fire company setup',
    ],
    words: ['fire company', 'fire department', 'firefighter', 'scba', 'apparatus', 'fit test', 'turnout gear'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'home-maintenance',
    name: 'Home maintenance',
    kind: 'personal',
    tracks: 'Tracks home systems, appliances, warranties, seasonal maintenance tasks (HVAC filters, gutters, chimney, smoke detectors), contractor contacts and service history.',
    diySteps: [
      'Build it yourself for free: create a Home Systems list with Location, Brand/Model, Installed on, Warranty ends, and Next service.',
      'Attach recurring deadline rules to seasonal chores like filter changes and gutter cleaning.',
      'Keep repair receipts and service dates in notes or files on each item.',
    ],
    asks: [
      'do you have something for home maintenance',
      'home maintenance setup',
      'free home maintenance template',
      'household chores and appliances setup',
    ],
    words: ['home maintenance', 'appliance', 'warranty', 'hvac', 'gutter', 'household', 'chores'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'personal-documents',
    name: 'Personal documents',
    kind: 'personal',
    tracks: 'Tracks family passports, driver licenses, vehicle registrations, insurance policies, wills, emergency contacts and renewal reminders in one private offline place.',
    diySteps: [
      'Build it yourself for free: create a Family Members list and a Personal Records list (Category, Holder, Number, Where kept, Expires).',
      'Put 90-day and 30-day deadline rules on Passport, License, and Policy expiration dates.',
      'Your data is already encrypted with your Pulse password; keep a backup somewhere safe as well (Settings → Backup).',
    ],
    asks: [
      'do you have something for personal documents',
      'personal documents setup',
      'free personal documents template',
      'family ids and passport renewals setup',
    ],
    words: ['passport', 'family records', 'household paperwork', 'birth certificate', 'insurance policy', 'will', 'emergency'],
    blueprint: 'start-blueprint-renewals',
  },
]

export const CATALOG_TOPICS: readonly HelpTopic[] = CATALOG_SPECS.map(makeCatalogTopic)

export const SETUP_LIBRARY_URL = 'https://baringasoft.com/download#free-business'

// Only built-in entries can supply a destination. A search, imported topic or
// workspace name must never become part of an address sent to the browser.
const CATALOG_PAGES = new Map(CATALOG_SPECS.map(spec => [
  CATALOG_PREFIX + spec.id,
  spec.kind === 'business' ? 'https://baringasoft.com/trades/' + spec.id : 'https://baringasoft.com/download#demos',
]))

export function catalogPage(id: string): string | undefined {
  return CATALOG_PAGES.get(id)
}

const CATALOG_BY_ID = new Map(CATALOG_TOPICS.map(t => [t.id, t]))

export function catalogTopics(): readonly HelpTopic[] {
  return CATALOG_TOPICS
}

export function catalogTopic(id: string): HelpTopic | undefined {
  return CATALOG_BY_ID.get(id)
}
