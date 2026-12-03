/**
 * Offline read-only catalog overview of ready-made .pulse setups and free
 * personal setups (metadata only—no paid template schemas or data). Kept
 * separate from HELP_TOPICS so built-in how-to rankings stay clean while
 * trade discovery questions find clear answers and DIY guidance.
 */
import type { HelpTopic } from './types'

export const CATALOG_PREFIX = 'catalog:'

interface CatalogSpec {
  id: string
  name: string
  tier: 'commercial' | 'free'
  tracks: string
  diySteps: string[]
  asks: string[]
  words: string[]
  blueprint: string
  extraRelated?: string[]
}

function makeCatalogTopic(spec: CatalogSpec): HelpTopic {
  const pricing = spec.tier === 'commercial'
    ? 'or get the ready-made setup ($79, or $349 tailored to your workflow) as a .pulse file on baringasoft.com.'
    : 'or download this free personal setup as a .pulse file on baringasoft.com.'
  const tierSummary = spec.tier === 'commercial'
    ? 'a $79 ready-made .pulse setup or $349 tailored setup on baringasoft.com'
    : 'a free personal .pulse setup on baringasoft.com'

  return {
    id: `${CATALOG_PREFIX}${spec.id}`,
    area: 'templates',
    title: `${spec.name}: ready-made setup or build your own`,
    intro: `${spec.tracks} You can build a simple version yourself right inside Pulse for free using lists, deadline rules, forms, letters and reports, ${pricing}`,
    steps: [
      ...spec.diySteps,
      'Or download the .pulse file from baringasoft.com and open it via Settings → Words & features → "Open a template file…".',
    ],
    asks: spec.asks,
    words: [...spec.words, 'baringasoft', 'baringasoft.com', 'ready-made', 'diy', spec.tier === 'commercial' ? '$79' : 'free'],
    go: { screen: 'grid' },
    needs: [],
    guide: [
      {
        target: { tour: 'new-caseload' },
        do: 'Click the + next to {List:many} in the sidebar to start building your own {list} for free.',
        why: `You can build a simple ${spec.name.toLowerCase()} setup yourself in Pulse at no cost, or load ${tierSummary}.`,
        next: 'A box opens asking what to call your first {list}.',
        place: { screen: 'grid' },
      },
    ],
    related: ['list-new', spec.blueprint, 'start-template-file', ...(spec.extraRelated ?? [])],
    sections: {
      why: [
        `Build the core lists yourself right inside Pulse for free when you want a simple tracker, or save setup time with ${tierSummary}.`,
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
    tier: 'commercial',
    tracks: 'Tracks storage units, renters, monthly rent and balances, move-in/move-out checklists, late-rent reminders, payment forms, statements and occupancy reports.',
    diySteps: [
      'Build it yourself for free: create a Units list (Unit, Size, Rate, Status, Paid through) and a Renters list linked together.',
      'Add a Payments list linked to Units, use a Summary column to total payments, and put a deadline rule on Paid through for late rent alerts.',
      'Add a payment form and a late-notice letter template if you send written notices.',
    ],
    asks: [
      'do you have something for self storage',
      'self storage setup',
      'self storage software',
      'ready made self storage',
      'storage units and renters setup',
    ],
    words: ['self-storage', 'storage unit', 'storage locker', 'mini storage', 'rent roll', 'gate code', 'move-out'],
    blueprint: 'start-blueprint-customers-payments',
  },
  {
    id: 'boat-storage',
    name: 'Boat storage and winterizing',
    tier: 'commercial',
    tracks: 'Tracks boats, owners, slip or yard spaces, winterizing and haul-out work stages, service checklists, seasonal billing, reminders and yard reports.',
    diySteps: [
      'Build it yourself for free: create a Boats list linked to Owners, with columns for Length, Space, Stage, and Haul-out / Launch dates.',
      'Turn on the board for your winterizing and spring launch stages, and attach checklists for haul-out and commissioning.',
      'Add a Charges or Payments list linked to Boats and put deadline rules on seasonal service dates.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks waterfront customers, dock and lift jobs, spring install and fall removal schedules, work-order stages, crew checklists, invoices and seasonal reports.',
    diySteps: [
      'Build it yourself for free: create a Customers list and a Dock Jobs list with columns for Lake/Location, Dock sections, Stage, and Target date.',
      'Use Board view to move jobs from Scheduled to Installed or Removed, with checklists for hardware and pins.',
      'Link a Charges list for seasonal install/removal billing and add a summary report by stage.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks seasonal campsites, campers, vehicle/trailer details, seasonal rent and utility balances, site inspection checklists, renewal rules and occupancy reports.',
    diySteps: [
      'Build it yourself for free: create a Sites list and a Campers list linked together, plus a Payments list for seasonal deposits and balances.',
      'Add columns for Site number, Season dates, Electric meter readings (with a Formula column for usage), and Status.',
      'Put deadline rules on lease renewals and safety checks, and build a seasonal statement letter.',
    ],
    asks: [
      'do you have something for campgrounds',
      'campground setup',
      'campground seasonal sites',
      'rv park setup',
      'ready made campground setup',
    ],
    words: ['campground', 'campsite', 'rv park', 'seasonal site', 'camper', 'trailer', 'meter reading'],
    blueprint: 'start-blueprint-customers-payments',
  },
  {
    id: 'rental-properties',
    name: 'Rental properties',
    tier: 'commercial',
    tracks: 'Tracks properties, units, leases, rent payments, maintenance requests, lease-renewal and inspection reminders, checklists, notice letters and income reports.',
    diySteps: [
      'Build it yourself for free: create Properties, Units, and Leases lists linked together, with a Payments list for monthly rent.',
      'Put deadline rules on Lease ends, Insurance renewal, and Safety inspections so upcoming dates appear on the dashboard.',
      'Add a maintenance log or linked Repairs list with stages from Reported to Fixed.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks client homes, scheduled property checks, visit logs, alarm/utility details, issue follow-ups, inspection checklists, owner summary letters and visit reports.',
    diySteps: [
      'Build it yourself for free: create a Homes list (Address, Owner, Key/Alarm notes, Visit frequency) and a Visits list or deadline rule for check-ins.',
      'Add a checklist template for every walk-through (heat, water shutoff, locks, storm check).',
      'Log issues on the home record and print owner visit reports or letters when needed.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks homeowners, chimneys and stoves, annual sweep and inspection reminders, service jobs on a board, safety checklists, inspection letters and service reports.',
    diySteps: [
      'Build it yourself for free: create a Customers list and a Sweeps/Jobs list with Stove type, Flue size, Last swept, and Next due date.',
      'Put an annual deadline rule on Last swept so repeat customers surface before fall busy season.',
      'Add a Level 1 / Level 2 safety checklist and a post-sweep summary letter.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks drivers, trucks/trailers, CDL and medical card expirations, drug/clearinghouse checks, vehicle inspections, driver qualification checklists and compliance reports.',
    diySteps: [
      'Build it yourself for free: create a Drivers list and a Vehicles list with date columns for CDL, Medical card, MVR, and Annual DOT inspection.',
      'Attach 60/30/14-day deadline rules to every expiration date so upcoming renewals show on the morning dashboard.',
      'Add an onboarding qualification checklist and a compliance summary report.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks funders, grant opportunities and awards, pipeline stages from prospect to awarded, reporting and renewal deadlines, deliverables checklists and award reports.',
    diySteps: [
      'Build it yourself for free: create a Funders list and a Grants list linked together, with Amount requested, Amount awarded, and Stage.',
      'Turn on Board view for your grant pipeline and put deadline rules on Application due and Interim/Final report due.',
      'Set your organization fiscal year in Settings → Appearance so grant reports count by your own year.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks horses, boarders/owners, stalls/pastures, Coggins/vaccine/farrier/dental schedules, monthly board and extra charges, care checklists and barn reports.',
    diySteps: [
      'Build it yourself for free: create a Horses list linked to Owners, with Stall, Feed notes, Coggins date, Farrier due, and Vaccine due.',
      'Put deadline rules on Coggins, Vaccines, and Farrier intervals so care due dates stay visible.',
      'Link a Board & Charges list for monthly stalls and add-ons with a boarder statement letter.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks properties, tank sizes and locations, 2–5 year pumping recall reminders, pumping jobs on a board, inspection checklists, service forms and route reports.',
    diySteps: [
      'Build it yourself for free: create a Properties list (Address, Tank size, Access notes, Pump interval, Last pumped) and a Jobs list.',
      'Set an interval deadline rule reading each property\'s Pump every N years column so customers come due automatically.',
      'Add a job completion form that copies Last pumped back to the property and moves the job stage to Done.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks staff members, licenses, CPR/first-aid and continuing-education renewals, onboarding checklists, expiration rules, reminder letters and compliance reports.',
    diySteps: [
      'Build it yourself for free: create a Staff list and a Credentials list linked together, or put key renewal date columns directly on Staff.',
      'Attach deadline rules with 60-day and 30-day lead times and "Only when Status is Active" so former staff stay quiet.',
      'Add a new-hire onboarding checklist and an expiring-credentials report pinned to the dashboard.',
    ],
    asks: [
      'do you have something for staff certifications',
      'staff credentials and training setup',
      'employee license tracking setup',
      'ready made staff credentials',
    ],
    words: ['certification', 'credential', 'training', 'cpr', 'ceu', 'onboarding', 'hr compliance', 'staff'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'subcontractor-compliance',
    name: 'Subcontractor insurance and paperwork',
    tier: 'commercial',
    tracks: 'Tracks subcontractors, trade categories, COI/general liability/workers comp and W-9 expirations, compliance status, request letters and vendor compliance reports.',
    diySteps: [
      'Build it yourself for free: create a Subcontractors list with columns for Trade, W-9 on file, GL expires, Workers Comp expires, and Status.',
      'Put deadline rules on every insurance expiration date and use a Formula or Rule filter to flag missing W-9s.',
      'Build a COI renewal request letter and pin an expired-insurance report to the dashboard.',
    ],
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
    tier: 'commercial',
    tracks: 'Tracks members, gear/SCBA/fit-test expirations, apparatus inspections, training hours, drill attendance, onboarding checklists and readiness reports.',
    diySteps: [
      'Build it yourself for free: create a Members list (Certifications, Physical due, Fit test due) and an Apparatus/Gear list.',
      'Put deadline rules on annual physicals, SCBA fit tests, and truck pump/ladder inspections.',
      'Track drill and call notes with time/attendance and build a readiness report for officers.',
    ],
    asks: [
      'do you have something for volunteer fire companies',
      'volunteer fire company setup',
      'fire department member and gear setup',
      'ready made fire company setup',
    ],
    words: ['fire company', 'fire department', 'firefighter', 'scba', 'apparatus', 'fit test', 'drill', 'turnout gear'],
    blueprint: 'start-blueprint-renewals',
  },
  {
    id: 'home-maintenance',
    name: 'Home maintenance',
    tier: 'free',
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
    tier: 'free',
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

const CATALOG_BY_ID = new Map(CATALOG_TOPICS.map(t => [t.id, t]))

export function catalogTopics(): readonly HelpTopic[] {
  return CATALOG_TOPICS
}

export function catalogTopic(id: string): HelpTopic | undefined {
  return CATALOG_BY_ID.get(id)
}
