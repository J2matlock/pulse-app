/**
 * Deeper expandable sections ("Why you would use this", "How it fits with the
 * rest", "Examples", "Common mistakes", "What it does not do") for high-impact
 * DIY topics across lists, columns, records, deadlines, reports, dashboard,
 * import/export, backups, and security.
 *
 * Merged non-destructively in topics/index.ts so short intros and guided steps
 * remain concise by default while giving DIY builders thorough plain-English help.
 */
import type { TopicSections } from '../types'
import { WINDOWS_BUILD_SIGNED } from '../../buildSigning'

export const DIY_SECTIONS: Record<string, TopicSections> = {
  // ── Lists (18) ───────────────────────────────────────────────────────────────
  'list-name-format': {
    why: ['When {record:many} are vehicles, rental units, or parcels rather than people, building a display name like 2024 Ford F-350 or Unit B-14 saves typing the same title twice.'],
    fits: ['Every place that shows the record — the Dashboard, search box, link pickers, and calendar — uses this combined title automatically.'],
    mistakes: ['Picking columns that are frequently left blank creates empty-looking titles; include at least one column that is always filled in.'],
  },
  'list-switch': {
    why: ['A growing workspace splits customers, units, payments, and jobs into separate {list:many} so nothing turns into a giant cluttered sheet.'],
    fits: ['The active list in the sidebar drives the Grid, Board, Forms, and Add Record actions.'],
  },
  'list-reorder': {
    why: ['Put the list you open ten times a day at the very top of the sidebar and push rarely edited lookup lists to the bottom.'],
    not: ['Reordering lists in the sidebar never changes any links, formulas, or saved reports between them.'],
  },
  'list-delete': {
    why: ['Clean up experimental lists you made while learning without cluttering the sidebar.'],
    mistakes: ['Deleting a list deletes all records inside it and breaks links pointing into it from other lists. Back up first if the list holds live history.'],
  },
  'list-saved-views': {
    why: ['Instead of re-picking the same filters and sorts every morning (such as Past Due Renters or Active Crew), save the view once and switch with one click.'],
    fits: ['Saved views only change what you see on screen; linked reports and Dashboard alerts always check all active records.'],
    examples: [
      {
        goal: 'Create a one-click Overdue Active Customers view',
        steps: [
          '1. Filter Status equals Active.',
          '2. Sort Paid Through ascending.',
          '3. Save the current view as Overdue Active.',
        ],
        example: ['Clicking Overdue Active shows the oldest unpaid customer right at the top.'],
      },
    ],
  },
  'list-group': {
    why: ['Group {record:many} visually by Status, Building, or Crew so you see subtotals and counts per group without building a formal report.'],
    not: ['Grouping changes screen layout temporarily; it does not move data or modify any record.'],
  },
  'list-find-replace': {
    why: ['Fix a misspelled vendor name, updated area code, or old category label across dozens of {record:many} in seconds instead of cell by cell.'],
    mistakes: ['Replacing short words like OR or IN without checking whole-cell match can rewrite words inside notes or addresses. Back up before large replacements.'],
  },
  'list-show-columns': {
    why: ['Hide reference IDs or seldom-needed columns in your daily table view so the key dates, names, and balances fit without horizontal scrolling.'],
    not: ['Hiding a column never deletes its stored values and never hides it from the record page, letters, or reports.'],
  },
  'list-column-width': {
    why: ['Widen long address or note columns and tighten short Yes/No checkboxes so more columns stay readable at once.'],
    fits: ['Widths are remembered on this computer per list.'],
  },
  'list-freeze': {
    why: ['On wide tables with 15+ columns, freezing the Name or Unit column keeps you oriented while scrolling right across inspection dates or payment totals.'],
    not: ['Freezing only affects scrolling on screen; printed exports and reports choose their own columns.'],
  },
  'list-tags': {
    why: ['Drop quick flexible tags like VIP, Call First, or Snowbird onto records when you do not want to create another formal column.'],
    fits: ['You can filter any list or build reports filtering by a specific tag.'],
  },
  'list-color-rules': {
    why: ['Highlight high balances, overdue returns, or VIP flags with instant cell colors so eye-scans catch exceptions immediately.'],
    mistakes: ['Putting ten bright colors on one table makes everything blend together — save strong red/amber colors for urgent issues.'],
  },
  'list-copy-color-rules': {
    why: ['Copy a polished color scheme from one list to another so Active, Warning, and Inactive colors stay consistent everywhere.'],
  },
  'list-share-layout': {
    why: ['When sharing a finished setup file with another computer or staff member, export your carefully tuned columns and views together.'],
  },
  'list-priority-on': {
    why: ['Mark urgent repairs or high-risk renewals with Priority flags so they float above routine tasks in lists and the Dashboard.'],
  },
  'list-priority-levels': {
    why: ['Match priority labels to how your team talks — for example High / Normal / Low or Urgent / Routine.'],
  },
  'list-restore-deleted-columns': {
    why: ['Rescue a column and all of its entered values immediately if someone accidentally deleted it while tidying up.'],
    fits: ['A deleted column waits in the Trash with its values for 30 days, where it can be restored, rather than vanishing on click.'],
  },
  'list-density': {
    why: ['Switch to Compact rows to fit more tenants on screen at once, or Comfortable rows for easier clicking and reading.'],
  },

  // ── Columns (22) ─────────────────────────────────────────────────────────────
  'col-rename': {
    why: ['Rename columns to match your business terminology — for example changing Name to Unit # or Due Date to Next Inspection.'],
    fits: ['Renaming a column updates headings, form builders, and report pickers cleanly. If a formula or letter explicitly typed the old placeholder name, update that template text to match.'],
  },
  'col-move': {
    why: ['Put your three daily columns (Name, Phone, Paid Through) on the far left and push secondary details further right.'],
    fits: ['Reordering columns in Table view does not affect CSV imports matched by name or existing formulas.'],
  },
  'col-delete': {
    why: ['Remove leftover columns from an old spreadsheet import once their data has been consolidated elsewhere.'],
    mistakes: ['Check whether any formula, deadline rule, or letter uses a column before deleting it — you can restore a deleted column if needed, but rules depending on it will pause.'],
  },
  'col-change-type': {
    why: ['Upgrade plain text columns imported from Excel into real Date, Number, Currency, Phone, or Dropdown columns so sorting, math, and deadline alerts work accurately.'],
    mistakes: ['Before switching a text column to Number or Date, glance for stray words like N/A or TBD in those cells so values parse cleanly.'],
  },
  'col-required': {
    why: ['Stop half-finished records by requiring essential fields (like Phone Number or Monthly Rate) whenever someone submits a form.'],
    fits: ['Required checks guide form entry cleanly without blocking quick table drafts when you only know a name so far.'],
  },
  'col-status': {
    why: ['Give every customer, unit, job, or asset one clear present state — Active, Past Due, Pending, or Closed — so filters and boards stay organized.'],
    fits: ['Status and Stage columns can drive the visual Board view, Filter rules, and Only-when deadline conditions.'],
  },
  'col-date': {
    why: ['Real Date columns sort chronologically (never alphabetically), unlock Calendar view, and let you attach yellow/orange/red deadline reminders.'],
    mistakes: ['Do not leave expiration dates inside a plain Text column — Pulse cannot alert on a date unless the column type is Date.'],
  },
  'col-number': {
    why: ['Store quantities, unit sizes, hours, fees, and balances as clean numeric or currency values so Reports and Summary columns sum and average them accurately.'],
    mistakes: ['Never type dollar signs or words like approx inside a plain text field if you plan to add totals later; use a Number/Currency column instead.'],
  },
  'col-text': {
    why: ['Store notes, gate codes, license plates, serial numbers, or free-form instructions that differ from one entry to the next.'],
  },
  'col-contact-types': {
    why: ['Dedicated Phone, Email, and Address columns format numbers consistently and make one-click copy, mail, or contact-card lookup easy.'],
    not: ['Clicking an email or phone column never dials or sends email behind your back without your system app.'],
  },
  'col-checkbox': {
    why: ['Track clear Yes/No facts — such as Key Returned, Deposit Paid, SCRA Checked, or Paperwork Signed — with one click.'],
    fits: ['Forms and Deadline rules can filter cleanly on Checked vs Unchecked conditions.'],
  },
  'col-tag': {
    why: ['Allow multiple labels per {record} (such as Climate + Drive-Up + Autopay-Request) when a single dropdown choice is too narrow.'],
  },
  'col-auto-number': {
    why: ['Assign sequential Invoice Numbers, Permit IDs, or Work Order numbers automatically so two jobs never share the same number.'],
    not: ['Auto-numbers stay fixed once generated so deleting an older {record} never renumbers everyone else\'s receipts.'],
  },
  'col-age': {
    why: ['Automatically know a person\'s age from Date of Birth or how many years an asset has been in service without manually editing it every birthday.'],
  },
  'col-days-until': {
    why: ['Show a live countdown (such as 14 days left or -5 days overdue) right beside an expiration date for faster sorting and scanning.'],
  },
  'col-deadline-type': {
    why: ['Pick the exact reminder rhythm for a date column — countdown before expiry, overdue since last service, or recurring monthly/annual schedule.'],
  },
  'col-name-column': {
    why: ['Identify which column acts as the main display name on profile tabs, breadcrumbs, search results, and linked-record badges.'],
  },
  'col-update-from-notes': {
    why: ['Automatically stamp a Latest Contact or Last Inspection date column whenever a specific activity type is logged, eliminating double entry.'],
  },
  'col-summary-last-value': {
    why: ['Pull the most recent meter reading, balance, or inspection outcome from a child Payments or Visits list straight onto the main {record}.'],
  },
  'col-calc-blank-zero': {
    why: ['Keep balance formulas clean even for brand-new records that have no linked payments yet by treating blank amounts as $0 instead of blank.'],
    examples: [
      {
        goal: 'Compute Balance Safely Before First Payment',
        steps: [
          '1. Turn on Treat blank as zero in the Balance formula.',
          '2. Use Total Charges - Total Paid.',
        ],
        example: ['New customer with $150 charge and zero linked payments displays $150 instead of empty/missing math.'],
      },
    ],
  },
  'col-calc-today': {
    why: ['Compare any stored date against Today dynamically — ideal for calculating days held, warranty time left, or tenure automatically.'],
  },
  'col-link': {
    why: ['Connect records across lists — like tying every Payment to its Customer, or every Work Order to a Unit — without copying names and phone numbers twice.'],
    fits: ['Once a Link column exists, Summary (Rollup) columns can count linked items or sum their dollar amounts automatically.'],
  },

  // ── Records (8) ──────────────────────────────────────────────────────────────
  'rec-open': {
    why: ['Click the small icon at the left of {a record} to open its page where long notes, linked payments, attachments, checklists, activity logs, and print letters live side by side.'],
  },
  'rec-duplicate': {
    why: ['Speed up adding a second unit or family member who shares the same address, rate tier, or standard fields.'],
    mistakes: ['Remember to change unique IDs, unit numbers, or names immediately on the copy so you do not confuse two identical {record:many}.'],
  },
  'rec-move-list': {
    why: ['Shift someone from a Waiting List to Active Customers, or from Current Rentals to Past History, when they graduate between lists.'],
    mistakes: ['Values carry across only into a column with the same name that can hold them (text that is not a date will not go into a date column); check whether list-specific columns differ before moving {record:many}.'],
  },
  'rec-unarchive': {
    why: ['Bring back a seasonal camper or returning tenant next spring with all of their prior notes, vehicle info, and payment history intact.'],
  },
  'rec-select-many': {
    why: ['Select several {record:many} at once to apply a tag, archive finished accounts in bulk, or generate batch letters and mailing labels.'],
  },
  'rec-cell-history': {
    why: ['See exactly when a rent rate, gate code, or status changed — and what value was there previously — if an entry looks surprising.'],
    not: ['Cell history records changes inside the encrypted database only and never uploads audit logs off your machine.'],
  },
  'rec-star': {
    why: ['Pin three or four accounts you are actively working on today to the top of your attention without altering their Status or sorting.'],
  },
  'rec-contact-info': {
    why: ['Store primary and emergency phone numbers, emails, and mailing addresses cleanly on one record so letters fill in envelopes automatically.'],
  },

  // ── Deadlines & Reminders (12) ───────────────────────────────────────────────
  'dl-what': {
    why: ['Turn passive dates in a table into an active early-warning system that turns yellow, amber, and red as obligations approach or pass due.'],
    fits: ['Deadline rules power the morning Dashboard queue and list-level color highlights across every trade setup.'],
  },
  'dl-add-rule': {
    why: ['Attach a reminder rule directly to any Date column so nothing slips through the cracks during busy weeks.'],
    examples: [
      {
        goal: 'Add a 30-day warning before a permit expires',
        steps: [
          '1. Click the ⋯ on your Expiration Date column\'s name (or right-click it).',
          '2. Choose Before a date arrives.',
          '3. Enter 30 days soon, 7 days urgent, and save.',
        ],
        example: ['An expiration date 25 days out lights up yellow today and climbs to urgent at 7 days out.'],
      },
    ],
  },
  'dl-kind-after': {
    why: ['Use Days After rules when a step depends on how long ago something happened — like a reminder 7 days after a loan, a call 14 days after a lesson, or a 90-day maintenance check.'],
  },
  'dl-kind-from': {
    why: ['Track how often something should repeat from its last completion date (like Quarterly Septic Pump or Annual Safety Drill).'],
  },
  'dl-kind-usage': {
    why: ['Trigger maintenance by mileage, engine hours, or service count instead of only calendar days.'],
  },
  'dl-colors': {
    why: ['Tune how many days ahead yellow (upcoming), orange (soon), and red (overdue) start so each rule reflects your real legal or operational lead time.'],
  },
  'dl-only-when': {
    why: ['Silence noise! Tell a rent or inspection rule to run ONLY when Status equals Active (or Occupied), so vacant units and closed accounts never trigger false alerts.'],
    mistakes: ['Adding a rent deadline rule without an Only-when filter is the #1 reason vacant units show up on past-due dashboards.'],
  },
  'dl-days-off': {
    why: ['Push due dates cleanly off weekends or holidays when an office or agency rule counts business days.'],
  },
  'dl-extend': {
    why: ['Grant a documented grace-period extension on a specific record without rewriting your overall deadline rule for everyone else.'],
  },
  'dl-manage-rules': {
    why: ['See every active deadline rule across your entire workspace in one screen under Settings so you can adjust day counts as policies change.'],
  },
  'dl-remove-rule': {
    why: ['Stop watching a date column cleanly without deleting the stored historical dates themselves.'],
  },
  'dl-reminders': {
    why: ['Check one morning screen for every deadline across all lists instead of opening seven lists manually every day.'],
  },

  // ── Import / Export / Files / Tasks (15) ─────────────────────────────────────
  'import-match': {
    why: ['Preview how each CSV or Excel column lines up with Pulse columns before importing anything so dates and phones land in the right places.'],
    mistakes: ['Check date formats and trim summary Total footer rows from your spreadsheet before confirming import.'],
  },
  'export-csv': {
    why: ['Hand a clean filtered spreadsheet to your accountant, tax preparer, or lender without sharing your entire encrypted workspace.'],
  },
  'export-pdf': {
    why: ['Print or archive clean snapshots of a single record, report, or filled form with no spreadsheet clutter.'],
  },
  'export-everything': {
    why: ['Export all of your lists cleanly to CSV/JSON files anytime — zero vendor lock-in. Your records remain completely yours forever.'],
  },
  'file-add': {
    why: ['Store signed leases, driver license scans, insurance certificates, and photos directly inside Pulse\'s encrypted attachment store rather than loose Desktop folders.'],
    not: ['Attached files stay encrypted inside your local Pulse data folder and are included in encrypted backups; Pulse itself never uploads them; if your second backup place is a folder a cloud service syncs, that service uploads the encrypted backup.'],
  },
  'file-open': {
    why: ['Open attached PDFs or photos right from a record\'s profile with your default viewer.'],
  },
  'file-room': {
    why: ['Keep attachment folders tidy and check disk space used by scanned PDFs and photos.'],
  },
  'task-add': {
    why: ['Jot quick one-off follow-ups (Call Unit 14 about check, Order dock cleats) with a due date and checkbox without inventing a whole new list.'],
  },
  'task-repeat': {
    why: ['Auto-recreate recurring weekly or monthly chores (Bank deposit, Backup check, Fire pump test) as soon as you check off this week\'s occurrence.'],
  },
  'task-snooze': {
    why: ['Push a non-urgent task forward cleanly to tomorrow or next Monday when priorities shift mid-day.'],
  },
  'contact-add': {
    why: ['Maintain a shared rolodex of town clerks, electricians, tow companies, insurance agents, and vendors separate from daily customer lists.'],
  },
  'contact-link': {
    why: ['Attach vendors or emergency contacts directly to jobs or properties so numbers are one click away during an urgent repair.'],
  },
  'contact-vcard': {
    why: ['Import or export standard .vcf contact cards smoothly without retyping phone numbers and street addresses.'],
  },
  'task-done': {
    why: ['Clear finished tasks from today\'s queue while keeping a dated trail of when each chore was completed.'],
  },
  'import-layout': {
    why: ['Reuse a clean column/report layout from an earlier setup without carrying over old customers.'],
  },

  // ── Reports, Dashboard & Calendar (16) ───────────────────────────────────────
  'report-filter': {
    why: ['Slice any list by Status, Date Range, Tag, or Balance > $0 to get instant operational answers instead of sorting manually in Excel.'],
  },
  'report-dates': {
    why: ['Compare This Month, Last Month, Quarter-to-Date, or Your Fiscal Year cleanly across payments, move-ins, or completed jobs.'],
  },
  'report-group': {
    why: ['Summarize counts and dollar totals by Unit Size, Lead Source, Service Type, or Status in two clicks.'],
  },
  'report-ranges': {
    why: ['Bucket past-due balances into 1–14 days, 15–30 days, and 31+ days late automatically.'],
  },
  'report-pin': {
    why: ['Pin your top two or three executive reports right onto the home Dashboard so totals greet you every morning.'],
  },
  'report-export': {
    why: ['Save any filtered report table as a clean CSV or printable PDF for board meetings, partners, or your CPA.'],
  },
  'report-totals': {
    why: ['Sum collected payments, calculate averages, and count active units automatically at the bottom of any report.'],
  },
  'report-monthly': {
    why: ['Spot seasonal peaks and slow months across payments or bookings using side-by-side monthly rollups.'],
  },
  'dash-overdue': {
    why: ['Review every overdue inspection, late payment, and expiring document across all lists sorted by urgency.'],
  },
  'dash-customize': {
    why: ['Reorder or hide Dashboard sections so your morning cockpit shows only the lists and pinned reports that matter most.'],
  },
  'dash-select-many': {
    why: ['Check off multiple due renewals or open batch notices straight from your morning Dashboard queue.'],
  },
  'dash-print-due': {
    why: ['Print a clean clipboard sheet of everything due this week to carry around the yard, barn, marina, or property.'],
  },
  'cal-open': {
    why: ['See leases ending, scheduled service visits, check-ins, and renewal dates laid out on a familiar monthly calendar.'],
  },
  'cal-columns': {
    why: ['Choose exactly which Date columns from which lists appear on the Calendar so personal reminders never get buried by less urgent dates.'],
  },
  'appt-add': {
    why: ['Schedule move-ins, walkthroughs, or pump-outs on the calendar and link them straight to the customer or property record.'],
  },
  'appt-reminders': {
    why: ['See upcoming scheduled visits inside Pulse before the day begins.'],
  },

  // ── Backup, Security, Settings, Templates, Trash, Keys (16) ──────────────────
  'backup-now': {
    why: ['Create an immediate full encrypted snapshot before bulk imports, mass edits, or Windows updates.'],
    fits: ['Every backup uses your workspace password so storing a copy on a USB drive or external disk keeps your data private.'],
  },
  'backup-second-place': {
    why: ['If your office laptop breaks or gets stolen, a backup saved only on the same hard drive is lost with it. Keeping a second backup copy on a USB thumb drive saves your business.'],
    mistakes: ['Never treat a Windows Recycle Bin or single local folder as a backup — test restoring from your USB copy once a quarter.'],
  },
  'backup-scheduled': {
    why: ['Let Pulse create automatic local encrypted backups on a schedule so busy weeks never leave you exposed.'],
  },
  'backup-test': {
    why: ['Verify cleanly inside Pulse that your backup archive is intact, readable, and unlocks with your current password — without disturbing live records.'],
  },
  'backup-restore': {
    why: ['Recover safely after an accidental mass edit, hardware failure, or moving to a replacement office PC.'],
  },
  'sec-recovery': {
    why: ['Your 28-character recovery key is the ONLY safety net if you forget your workspace password. Write it down on paper and lock it in a safe or filing cabinet.'],
    not: ['BARINGASOFT LLC never stores your password or recovery key and cannot reset or unlock your database for you.'],
  },
  'sec-autolock': {
    why: ['Automatically lock Pulse after a few idle minutes (and immediately on computer sleep) so counter staff or passersby cannot browse records while you step away.'],
  },
  'sec-encrypted': {
    why: ['Your SQLite database and attached documents are encrypted with AES-256 (SQLCipher) on disk — even copying the raw file yields unreadable noise without your password.'],
  },
  'sec-checkup': {
    why: ['Run a quick built-in security self-check to confirm strong password protection, recovery-key status, auto-lock timeout, and recent backup freshness.'],
  },
  'set-words': {
    why: ['Customize what Pulse calls a record, list, activity, or contact across menus and Help — for example Unit, Renter, Slip, Camper, or Horse.'],
  },
  'set-features': {
    why: ['Keep the screen uncluttered by switching off advanced modules you do not need yet (like Letters, Forms, or Tasks), and turning them back on anytime.'],
  },
  'set-updates': {
    why: ['Keep complete control over software versions: check manually when you want to see if a newer desktop build is available without surprise restarts mid-shift.'],
    fits: [
      WINDOWS_BUILD_SIGNED
        ? 'Windows 10/11 downloads (PULSE.exe) are Authenticode-signed by BARINGASOFT LLC, and SHA256SUMS.txt checksums are posted on every release.'
        : 'Pulse is not signed with a paid Microsoft certificate, so on Windows 10/11 SmartScreen may show "Windows protected your PC" the first time you open a newly downloaded PULSE.exe — click More info, then Run anyway (SHA256SUMS.txt checksums are posted on every release).',
    ],
  },
  'tpl-share-setup': {
    why: ['Package your lists, columns, deadline rules, forms, letters, and reports as a portable .pulse file, without any of your own records, notes or sample data.'],
  },
  'tpl-file-only': {
    why: ['Understand advanced pre-wired automation features (like multi-step board rules, sample-data removal metadata, and embedded license terms) included in ready-made .pulse systems.'],
  },
  'trash-vs-archive': {
    why: ['Use Archive when a renter moves out or a boat leaves for the winter (you may need their tax/history records later). Use Trash only for mistakes or duplicates.'],
    mistakes: ['Deleting an old customer sends them to the Trash, where they are removed for good after 30 days with their notes; Archive keeps them and their history while hiding them from everyday views.'],
  },
  'key-shortcuts': {
    why: ['Press F1 for instant Help, Ctrl+K for the command palette, and Esc to close panels quickly without hunting menus.'],
  },
}

/** Extra natural phrasing & typo keywords merged into Help search */
export const DIY_WORDS: Record<string, string[]> = {
  'start-what-first': ['downloaded', 'where to begin', 'just installed', 'first day'],
  'list-new': ['build list', 'build a list', 'tenants', 'leases', 'vehicles'],
  'list-freeze': ['sticky', 'pinned column', 'first column visible', 'hiding first column'],
  'list-color-rules': ['highlight row', 'overdue row', 'yellow row', 'color code cell', 'conditional color'],
  'list-density': ['table spacing', 'row spacing', 'row height', 'compact'],
  'list-restore-deleted-columns': ['undo deleting column', 'deleted column oops', 'accidentally deleted column'],
  'col-date': ['expiration date column', 'expiry column', 'due date column'],
  'col-move': ['slide column', 'left right column', 'reorder columns'],
  'col-text': ['serial number column', 'plain notes column'],
  'col-required': ['force field', 'required on form', 'must fill'],
  'col-summary': ['count linked', 'sum linked', 'add up payments', 'money owed'],
  'col-calculated': ['subtract column', 'formula math', 'discount price math'],
  'col-done-checklist': ['finished checklist count'],
  'col-default-description': ['default note text column'],
  'link-setup': ['tie two lists', 'work order customer link'],
  'link-record': ['assign boat to owner', 'attach car to owner', 'connect record'],
  'stage-setup': ['kanban board', 'work orders board', 'cards on board'],
  'stage-board': ['switch back table'],
  'stage-on-enter': ['auto checklist on stage'],
  'form-print': ['filled paper copy', 'customer signature', 'blank paper form'],
  'form-move-self': ['mark job finished form', 'move current card done'],
  'form-only-when': ['move only if inspection'],
  'form-start': ['already filled rent'],
  'cl-add': ['attach checklist to job'],
  'letter-batch': ['batch late payment letters', '20 renters letters', 'bulk mailings'],
  'report-totals': ['sum average bottom'],
  'report-monthly': ['monthly breakdown', 'month by month'],
  'report-values': ['dollar amount over zero'],
  'report-any-of': ['missing any document'],
  'report-export': ['export past due spreadsheet'],
  'dash-customize': ['reorder panels', 'arrange dashboard'],
  'dash-select-many': ['check off many due'],
  'dash-archived': ['archived on dashboard'],
  'dash-add-calendar': ['subscribe external calendar', 'outlook', 'ical'],
  'file-open': ['view attached pdf', 'preview attachment'],
  'contact-add': ['vendor directory', 'save vendor phone'],
  'export-everything': ['whole database', 'every single list csv'],
  'backup-new-computer': ['windows 11 computer', 'move records new pc', 'transfer laptop'],
  'dl-add-rule': ['days ahead renewal', 'yellow before due'],
  'dl-only-when': ['not vacant', 'stop dead alerts', 'closed archived units'],
  'dl-extend': ['another week before red', 'grace period extend'],
  'dl-remove-rule': ['turn off deadline rule'],
  'dl-kind-after': ['days after pump'],
  'dl-kind-from': ['days from move in'],
  'dl-kind-fixed': ['1st of every month', 'monthly fixed day'],
  'dl-kind-limited': ['cap authorized sessions'],
  'set-cell-history': ['audit log toggle', 'logging on off'],
  'set-updates': ['smartscreen', 'windows protected your pc', 'unknown publisher', 'more info run anyway', 'unsigned'],
  'tpl-share-setup': ['custom template from scratch', 'share setup coworker', 'my own template'],
  'tpl-update': ['apply update .pulse', 'installed setup update'],
  'tpl-made-for': ['madefor', 'who setup made for'],
}

