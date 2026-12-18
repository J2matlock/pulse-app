/**
 * Questions a person types while building a setup of their own, in their own
 * words (typos and trade words included), each with the topics that answer it.
 * They run through the help box's real index (built-in topics with the FAQ
 * folded in, the ready-made setups listed apart after the answers) and
 * ranker, as on a blank workspace. The floors only move up: when a change
 * lifts the counts, raise them. Every question has an answer in the top three.
 *
 * Also: a question about something a switched-off feature does gets the
 * help box's one-line "Turn on" offer for that feature.
 */
import { describe, expect, it } from 'vitest'
import { HELP_TOPICS, helpTopic } from '../../src/shared/help/topics'
import { CATALOG_TOPICS } from '../../src/shared/help/catalog'
import { buildIndex } from '../../src/shared/help/rank'
import { rankHelp, topicDocs } from '../../src/shared/help/search'
import { FEATURES, type FeatureKey } from '../../src/shared/features'
import { helpOffer } from '../../src/shared/featureSuggestions'
import { fillVocab, GENERIC_VOCAB } from '../../src/shared/vocab'
import { FAQ_ITEMS } from '../../src/renderer/views/help/faqData'
import { FAQ_TOPIC } from '../../src/renderer/views/help/faqFold'

type Q = [construct: string, question: string, expected: string[]]

const A = (construct: string, expected: string[], ...questions: string[]): Q[] => questions.map(q => [construct, q, expected])

const ASKS: Q[] = [
  // ── Feature switches (blank default off unless noted) ──
  ...A('feature:links', ['link-setup', 'col-link'], 'connect two lists', 'link renters to units', 'how do i link the owner to the boat', 'relate jobs to the customer', 'conect two lists together', 'each tenant belongs to a unit how do i show that'),
  ...A('feature:stages', ['stage-setup', 'stage-board'], 'kanban board', 'drag jobs between stages', 'show my jobs as a board', 'how do i make a pipeline', 'stages like scheduled in progress done', 'work order status board'),
  ...A('feature:forms', ['form-make', 'form-fill'], 'make a form', 'payment form', 'intake form for a new renter', 'fill out a form to add a job', 'how to make a form that adds a record', 'take a payment form'),
  ...A('feature:attachments', ['file-add'], 'attach a pdf', 'keep photos of the boat', 'upload the insurance certificate scan', 'where do i put documents for a driver', 'attach file to a record', 'store a copy of the lease'),
  ...A('feature:appointments', ['appt-add', 'appt-from-record', 'cal-event'], 'schedule an inspection appointment', 'book a site visit', 'put a visit on the calendar at 2pm', 'make an apointment', 'schedule a pump out for a customer'),
  ...A('feature:appointments-repeat', ['appt-repeat'], 'repeating appointment every week', 'appointment that happens every month', 'recurring visit on the calendar'),
  ...A('feature:letters', ['letter-template', 'letter-make', 'letter-batch'], 'send a reminder letter', 'late rent notice letter', 'mail merge letters', 'print a letter for a customer', 'write a form letter', 'make a renewal letter for a subcontractor'),
  ...A('feature:timeTracking', ['note-time', 'report-totals'], 'track time spent on a job', 'record hours on a visit', 'how many minutes did i spend', 'billable hours on notes', 'log labor time'),
  ...A('feature:mileage', ['note-mileage', 'report-totals'], 'track mileage', 'miles driven for reimbursement', 'log miles on visits', 'milage claim', 'how far did i drive this month'),
  ...A('feature:measures', ['note-measures'], 'record gallons pumped on each visit', 'add labor hours and parts cost to notes', 'my own numbers on notes', 'track gallons on each pump out', 'record a number with each note'),
  ...A('feature:requirements', ['req-setup', 'report-monthly'], 'each client needs 2 visits a month', 'who is behind on visits this month', 'minimum number of contacts per month', 'monthly visit quota', 'every member needs 4 drills a quarter'),
  ...A('feature:priority', ['list-priority-on', 'rec-priority', 'list-priority-levels'], 'set a priority level', 'rank by urgency', 'high medium low priority', 'triage my records', 'mark some jobs as urgent priority'),
  ...A('feature:contactsDirectory', ['contact-add', 'contact-link', 'contact-categories'], 'contact directory', 'add a doctor to contacts', 'address book of vendors', 'link a contact to a record', 'keep the vet and farrier phone numbers in one place'),
  ...A('feature:focusMode', ['note-focus'], 'focus mode', 'just show what is due today', 'go through what is late one by one'),
  ...A('feature:summaryReport', ['report-supervisor'], 'report for my supervisor', 'monthly activity report for my boss', 'report of everything i did this month for my boss'),
  ...A('feature:handoff', ['note-handoff', 'note-print-record'], 'handoff packet', 'transfer a client to another worker', 'one pdf with everything about a record'),
  ...A('feature:personFields', ['col-age'], 'show age from birthday', 'calculate age from date of birth', 'how old is the horse'),
  ...A('feature:notifications', ['dl-reminders', 'dl-background'], 'desktop reminder every morning', 'notify me when something is due', 'popup reminder', 'remind me even when pulse is closed'),
  ...A('feature:snippets', ['snippet-make', 'snippet-use'], 'snippet', 'shortcut for text i type a lot', 'canned text'),
  ...A('feature:checklists', ['cl-template', 'cl-add'], 'make a checklist', 'move-in checklist', 'checklist template for winterizing', 'list of steps for each job'),
  ...A('feature:tasks', ['task-add', 'task-repeat'], 'my own to do list', 'add a task', 'repeating task every monday', 'reminder to myself to order feed'),

  // ── Lists ──
  ...A('list:new', ['list-new'], 'make a new list', 'start a list of units', 'i need a second list for payments', 'add a waiting list', 'create a list for trucks'),
  ...A('list:words', ['list-settings', 'set-words'], 'call them units instead of records', 'change the word client to renter', 'rename records to horses', 'use the word tenant'),
  ...A('list:name-format', ['list-name-format'], 'show first and last name together', 'name made from unit number and size', 'build the name from two columns'),
  ...A('list:move-record', ['rec-move-list'], 'move a tenant to past tenancies', 'move a record to another list', 'when someone moves out put them in past rentals'),
  ...A('list:archive', ['rec-archive', 'trash-vs-archive'], 'archive a renter who left', 'hide old jobs without deleting'),

  // ── Column types ──
  ...A('column:text', ['col-text'], 'add a text column', 'column for notes about the unit', 'free text column'),
  ...A('column:number', ['col-number'], 'add a money column', 'column for monthly rent', 'number column for square feet', 'price column in dollars'),
  ...A('column:date', ['col-date'], 'add a date column', 'column for the inspection date', 'date the lease ends', 'expiration date column'),
  ...A('column:checkbox', ['col-checkbox'], 'checkbox column', 'tick box for w-9 on file', 'yes no column'),
  ...A('column:dropdown', ['col-dropdown'], 'dropdown column', 'pick list for unit size', 'choices like 5x10 10x10 10x20'),
  ...A('column:status', ['col-status'], 'status column with colors', 'colored status like active closed'),
  ...A('column:tag', ['col-tag'], 'tags column', 'put more than one label on a record'),
  ...A('column:contact', ['col-contact-types'], 'phone number column', 'email column', 'address column', 'website link column'),
  ...A('column:auto_number', ['col-auto-number'], 'job numbers that count up', 'invoice number automatically', 'number each work order'),
  ...A('column:age_days', ['col-days-until'], 'days until the lease ends', 'how many days since last visit column'),
  ...A('column:deadline', ['col-deadline-type'], 'deadline column', 'a column that works out its own due date'),
  ...A('column:link', ['col-link', 'link-setup'], 'link column to another list', 'column that shows the owner'),
  ...A('column:file_count', ['col-file-count'], 'how many files does each record have', 'file count column'),
  ...A('column:summary', ['col-summary', 'col-summary-some'], 'count the payments for each unit', 'total of payments from the other list', 'how many jobs each customer has', 'add up all the charges for a tenant', 'latest payment date from linked list', 'earliest date of the linked ones'),
  ...A('column:formula', ['col-calculated'], 'formula column', 'balance equals charges minus payments', 'rent times months', 'calculate a total from two columns', 'subtract paid from owed'),
  ...A('column:required', ['col-required'], 'make a column required', 'must fill in this column', 'cant save without the phone number'),
  ...A('column:name', ['col-name-column'], 'use this column as the name', 'which column is the name'),
  ...A('column:history', ['col-history'], 'keep a history of changes to status', 'log every time the rate changes'),
  ...A('column:default', ['col-default'], 'default value for new records', 'start every new unit as vacant'),
  ...A('column:description', ['col-description'], 'say what a column is for', 'add a description to a column', 'explain a column to my staff'),
  ...A('column:width', ['list-column-width'], 'make the column wider'),
  ...A('column:move', ['col-move'], 'move the link column next to the name', 'put the owner column first'),

  // ── Deadline rules ──
  ...A('rule:add', ['dl-add-rule', 'dl-make-rule', 'dl-recipes', 'dl-kind-after', 'dl-kind-fixed'], 'remind me before the insurance expires', 'make the date turn red when it is due', 'inspection due every year', 'warn me 30 days before the license runs out', 'alert when coi expires'),
  ...A('rule:interval', ['dl-kind-after'], 'chimney sweep every 12 months after the last one', 'due again 3 years after the last pump out', 'repeat a year after last done'),
  ...A('rule:relative', ['dl-kind-from'], 'due 30 days after the move in date', 'report due 60 days after the award starts', 'deadline from another date'),
  ...A('rule:calendar', ['dl-kind-fixed'], 'due every april 15', 'same date every year', 'due on the first of every month', 'annual renewal on june 30'),
  ...A('rule:meter', ['dl-kind-usage'], 'service every 100 engine hours', 'oil change every 5000 miles', 'due by odometer reading'),
  ...A('rule:quota', ['dl-kind-limited'], 'limited number of visits until the end date', 'authorized 10 visits until june'),
  ...A('rule:sequence', ['dl-kind-steps'], 'first reminder at 30 days then 60 days then 90', 'several deadlines in a row', 'probation check at 30 60 and 90 days'),
  ...A('rule:missing', ['dl-kind-missing', 'dl-missing-when-empty'], 'overdue until someone enters the certificate', 'flag a blank insurance date', 'new hires have 14 days to turn in paperwork', 'show missing w-9 as late'),
  ...A('rule:missing-count', ['dl-missing-count'], 'overdue when nothing is linked', 'flag a subcontractor with no policy', 'needs at least 2 references'),
  ...A('rule:every-column', ['dl-how-often-column', 'dl-usage-per-record'], 'each unit has its own how often', 'different service interval for each truck', 'every record says how many months'),
  ...A('rule:offset-column', ['dl-offset-column'], 'each record says how many days before'),
  ...A('rule:only-when', ['dl-only-when', 'dl-only-when-number', 'dl-only-when-two'], 'only count the deadline when the unit is rented', 'ignore the deadline if status is closed', 'deadline only while balance is over 0', 'only when two things are true', 'skip the reminder for inactive members'),
  ...A('rule:colors', ['dl-colors'], 'change when it turns yellow', 'start warning 60 days ahead', 'colors too early'),
  ...A('rule:days-off', ['dl-days-off'], 'skip weekends', 'business days only', 'holidays dont count'),
  ...A('rule:end-of-month', ['dl-end-of-month'], 'due by the end of the month', 'make it due on the last day of the month'),
  ...A('rule:done', ['dl-done'], 'mark the inspection done', 'i did the pump out how do i record it', 'check off a deadline'),
  ...A('rule:extend', ['dl-extend'], 'give more time on a deadline', 'extend the due date by two weeks'),
  ...A('rule:done-checklist', ['col-done-checklist'], 'add a checklist every time the inspection is done', 'checklist when a deadline is marked done'),

  // ── Links ──
  ...A('link:one-many', ['link-setup', 'link-settings'], 'one owner has many boats', 'many to many link', 'each unit has only one renter', 'one to one link'),
  ...A('link:record', ['link-record', 'link-page'], 'link this payment to a unit', 'pick which unit a renter is in'),
  ...A('link:page', ['link-page'], 'see the payments on the renter page', 'add a payment from the unit page'),

  // ── Worked out ──
  ...A('worked:summary-where', ['col-summary', 'col-summary-some'], 'count only the unpaid charges', 'total only payments this year', 'count jobs that are not done'),
  ...A('worked:summary-and', ['col-summary-and'], 'count linked records that match two things'),
  ...A('worked:summary-between', ['col-summary-between', 'col-summary-and-within'], 'count visits between the start and end date', 'count linked records between two dates'),
  ...A('worked:summary-last', ['col-summary-last-value'], 'show the last reading from the most recent visit', 'value from the latest linked record'),
  ...A('worked:summary-next-due', ['col-summary-next-due'], 'next due date of the linked trucks', 'show the soonest due inspection from linked equipment'),
  ...A('worked:summary-notes', ['col-summary-own-notes'], 'count notes in a column', 'how many visits logged for each horse'),
  ...A('worked:blank-zero', ['col-calc-blank-zero'], 'blank should count as zero', 'calculation is empty when a column is blank'),
  ...A('worked:today', ['col-calc-today'], 'how many days late', 'days overdue column using today'),
  ...A('worked:deadline-in-formula', ['col-calculated', 'col-calc-today'], 'use a deadline column in a calculation', 'days since last done in a formula'),
  ...A('worked:fix', ['col-worked-out', 'col-calculated', 'col-summary'], 'my calculation shows the wrong number', 'why is the summary blank'),

  // ── Forms ──
  ...A('form:also-subtract', ['form-also'], 'payment takes money off the balance', 'when they pay subtract it from what they owe', 'form updates the unit too'),
  ...A('form:also-later', ['form-also'], 'form sets paid through on the unit', 'keep the later date on the linked record'),
  ...A('form:also-copy', ['form-also'], 'copy an answer to the linked record', 'form fills in the owner record too'),
  ...A('form:also-add', ['form-also'], 'late fee adds to the balance', 'add a charge to what they owe'),
  ...A('form:also-self', ['form-also-self'], 'form adds to a column on the same record'),
  ...A('form:also-several', ['form-also-several'], 'one answer goes to two columns'),
  ...A('form:only-when', ['form-only-when'], 'only move it if the answer is yes', 'update only for some answers'),
  ...A('form:start', ['form-start'], 'fill in the rent from the unit automatically', 'start with the last meter reading', 'prefill the form from the linked record'),
  ...A('form:fix', ['form-fix-limit'], 'always save the same dropdown answer', 'only offer some choices in a form'),
  ...A('form:move-linked', ['form-move'], 'move the unit to rented when the lease form is done', 'form changes the stage of the linked record'),
  ...A('form:move-self', ['form-move-self'], 'form moves this job to done', 'submitting the form changes the stage'),
  ...A('form:clear', ['form-clear', 'form-clear-self'], 'move out form empties the unit', 'form clears the gate code', 'blank out columns when they leave'),
  ...A('form:when', ['form-when-to-do-it'], 'only the first time the form is saved', 'every time the form is saved'),
  ...A('form:note', ['form-note'], 'form answers go into a note', 'save the form as a visit note'),
  ...A('form:print', ['form-print'], 'print a blank form', 'print the inspection form for the truck'),
  ...A('form:from-linked', ['link-page', 'form-fill'], 'start a form from the linked section', 'use a form for a linked record'),
  ...A('form:deadline', ['form-make', 'form-fill'], 'form question for a deadline date', 'can a form fill in the inspection due column'),

  // ── Letters ──
  ...A('letter:placeholders', ['letter-placeholders', 'letter-template'], 'put the customer name in the letter', 'insert the amount owed into a letter', 'letter fills in details by itself'),
  ...A('letter:linked', ['letter-linked'], 'use the owner address in a letter about the boat', 'letter details from another list'),
  ...A('letter:table', ['letter-table', 'letter-table-two-lists'], 'statement with every payment', 'invoice letter with line items', 'list the charges in a letter'),
  ...A('letter:balance', ['letter-table-balance', 'letter-table-carried'], 'running balance on the statement', 'balance carried forward'),
  ...A('letter:month', ['letter-table-dates'], 'only this month charges in the statement'),
  ...A('letter:used-left', ['letter-used-left'], 'how many visits are left in a letter'),
  ...A('letter:me', ['letter-my-details'], 'put my name and title on letters', 'my company name on letters'),
  ...A('letter:today-plus', ['letter-placeholders', 'letter-dates'], 'date 10 days from today in the letter', 'pay by date two weeks from now', 'put todays date in a letter', 'put the time in a letter'),
  ...A('letter:snippet', ['letter-template', 'snippet-use', 'letter-placeholders'], 'use a snippet in a letter template'),
  ...A('letter:batch', ['letter-batch'], 'print letters for everyone who is late', 'mailing labels', 'send the same letter to many'),

  // ── Reports ──
  ...A('report:new', ['report-new', 'report-group'], 'make a report', 'who hasnt paid', 'report of units by status', 'occupancy report', 'how many jobs at each stage'),
  ...A('report:filter', ['report-filter', 'report-any-of'], 'report of only overdue renters', 'only show records where balance is over 0', 'any of these filters'),
  ...A('report:group-month', ['report-group'], 'payments by month', 'group the report by month', 'income per year'),
  ...A('report:year-start', ['set-year-start'], 'our year starts in july', 'fiscal year report', 'count by grant year'),
  ...A('report:values', ['report-values'], 'add up the money in a report', 'total payments in a report'),
  ...A('report:list', ['report-list'], 'list each record with columns in the report', 'rent roll'),
  ...A('report:multi', ['report-multi-list'], 'deadlines from several lists in one report', 'everything expiring across all lists'),
  ...A('report:due', ['report-overdue-next', 'dash-print-due'], 'what is overdue and due in the next 30 days', 'expiring in the next 90 days report'),
  ...A('report:ranges', ['report-ranges'], 'aging report 30 60 90', 'split balances into ranges'),
  ...A('report:pin', ['report-pin'], 'show the report on the dashboard', 'pin a report to the home screen'),
  ...A('report:export', ['report-export'], 'save the report as a pdf', 'export a report to excel'),
  ...A('report:dates', ['report-dates'], 'report for last month', 'report this year only', 'report between two dates'),

  // ── Stages ──
  ...A('stage:on-enter', ['stage-on-enter'], 'fill in the date when it reaches a stage', 'add a checklist when a job moves to scheduled', 'write a note when it moves to done', 'stamp todays date when moved'),
  ...A('stage:done', ['stage-setup'], 'which stages count as done', 'hide finished jobs from the board'),
  ...A('stage:auto-overdue', ['stage-auto-overdue'], 'move to late by itself when the date passes', 'automatically move unpaid units to overdue'),
  ...A('stage:auto-figure', ['stage-auto-figure'], 'move back when the balance reaches 0', 'move by itself when a number hits a value'),
  ...A('stage:move', ['stage-move'], 'move a job to the next stage', 'change the stage of a record'),

  // ── Checklists ──
  ...A('checklist:recurring', ['cl-recurring'], 'checklist that comes back every year', 'repeating checklist items'),
  ...A('checklist:stage', ['stage-on-enter'], 'checklist when a boat is hauled out'),

  // ── Calendar / dashboard ──
  ...A('calendar:event', ['cal-event'], 'put an event on the calendar', 'company meeting on the calendar not tied to anyone'),
  ...A('calendar:columns', ['cal-columns'], 'which dates show on the calendar', 'hide a column from the calendar'),
  ...A('calendar:ics', ['dash-add-calendar'], 'put deadlines in google calendar', 'export to outlook calendar'),
  ...A('dashboard:customize', ['dash-customize'], 'change what the dashboard shows', 'add a card to the dashboard', 'hide a dashboard card'),
  ...A('dashboard:print-due', ['dash-print-due'], 'print what is due', 'print the list of overdue'),

  // ── Notes ──
  ...A('notes:kinds', ['note-kinds'], 'add a note type called inspection', 'kinds of notes like call visit email'),
  ...A('notes:formats', ['note-formats'], 'note with set sections', 'visit note template with headings'),
  ...A('notes:follow-up', ['note-follow-up'], 'follow up date on a note'),
  ...A('notes:update-date', ['col-update-from-notes'], 'last visit date fills in from notes', 'update last contact automatically'),

  // ── Data in and out ──
  ...A('import', ['import-spreadsheet', 'import-match'], 'import my excel', 'bring in my spreadsheet of tenants', 'import csv'),
  ...A('export:bookkeeper', ['export-bookkeeper', 'export-bookkeeper-quickbooks', 'export-bookkeeper-again'], 'send payments to my accountant', 'quickbooks export', 'file for my bookkeeper each month'),
  ...A('export:csv', ['export-csv', 'export-everything'], 'export to excel', 'save the list as a spreadsheet'),
  ...A('export:pdf', ['export-pdf'], 'print the list', 'save the list as a pdf'),
  ...A('backup:cloud', ['backup-cloud', 'backup-second-place'], 'back up to google drive', 'keep a copy in dropbox', 'onedrive backup'),
  ...A('everyday', ['set-everyday-mode'], 'stop my staff changing the setup', 'hide setup tools', 'lock the columns so nobody changes them'),
  ...A('save-setup', ['tpl-share-setup'], 'save my setup as a template', 'share my whole setup with another office', 'copy my setup to another computer without the data'),
  ...A('sample-data', ['tpl-sample-data', 'start-sample-data'], 'add sample data', 'try it with fake records', 'remove the sample records'),
  ...A('trash', ['trash-restore', 'key-undo'], 'i deleted a renter by mistake', 'get back a deleted list'),
  ...A('undo', ['key-undo'], 'undo', 'undo what i just did'),

  // ── Suspected thin spots (options inside a screen) ──
  ...A('rule:late-bands', ['dl-colors'], 'a different color when it is 30 days past due', 'show 31 to 60 days late', 'name each color step', 'color after the due date passes'),
  ...A('link:options', ['link-setup'], 'show the link column on both lists', 'add a count column when i link two lists', 'write a note on both when a link changes'),
  ...A('list:custom-group', ['list-group'], 'group records into my own buckets', 'custom group of several statuses together'),
  ...A('rule:date-is-deadline', ['dl-kind-after', 'dl-add-rule', 'dl-recipes'], 'the date i type is the due date', 'red the day after the paid through date'),
  // ── Combinations of blocks, as goals (invented examples, no sold setup) ──
  ...A('combo:form-also-balance', ['form-also'], 'when a member pays take it off the balance on their account in the other list', 'recording a payment should lower what the customer owes'),
  ...A('combo:letter-from-link', ['letter-linked'], 'letter about a repair that uses the customer address from the customers list'),
  ...A('combo:report-month-calculated', ['report-group', 'report-values'], 'report of the calculated total grouped by month', 'add up a worked out column by month in a report'),
  ...A('combo:board-auto', ['stage-auto-overdue'], 'move cards to the overdue lane automatically when the due date passes'),
  ...A('combo:summary-where', ['col-summary', 'col-summary-some'], 'count only the overdue books each borrower has linked'),
  ...A('combo:rule-on-count', ['dl-missing-count'], 'flag a member who has no emergency contact linked', 'make it overdue when fewer than 3 linked records'),
  ...A('combo:calc-of-summaries', ['col-calculated'], 'balance column that subtracts total payments from total charges', 'calculate using two summary columns'),
  ...A('combo:form-start-and-save', ['form-start', 'form-also'], 'form that starts with the last meter reading and saves the new reading back'),
  ...A('combo:stage-stamp-rule', ['stage-on-enter', 'dl-kind-after'], 'when a job reaches done fill in the date and start a one year reminder from it'),
  ...A('combo:report-pin-multi', ['report-pin', 'report-multi-list'], 'dashboard card showing everything expiring across all lists'),
  ...A('combo:letter-statement', ['letter-table-balance', 'letter-table'], 'statement of the linked invoices with a running total'),
  ...A('combo:checklist-on-done', ['col-done-checklist'], 'each time the yearly check is marked done add the check steps again'),
  ...A('combo:report-linked-col', ['report-list'], 'report listing each loan with the borrower phone from the linked list'),
  ...A('combo:letter-batch-filter', ['letter-batch'], 'print a letter for every member whose dues are overdue'),
  ...A('combo:report-group-link', ['report-group', 'report-list'], 'report of jobs grouped by the customer they are linked to'),
  ...A('combo:calc-today-deadline', ['col-calc-today'], 'days overdue from a deadline column'),
  ...A('combo:rule-only-when-stage', ['dl-only-when'], 'only remind me while the record is in the active stage'),
  ...A('combo:form-move-linked-when', ['form-only-when', 'form-move'], 'move the linked item to returned only if the form says it came back'),
  ...A('combo:summary-latest-to-rule', ['col-summary', 'dl-kind-after'], 'put a reminder on the latest linked visit date'),
  ...A('combo:calendar-deadline', ['cal-columns', 'cal-open'], 'see due dates from a column on the calendar'),
  ...A('trade:build', ['start-what-first', 'list-new', 'start-blueprint-spreadsheet', 'start-blueprint-customers-payments'], 'where do i start', 'how do i set this up from scratch', 'build my own setup without a template'),
]

/** Right answer first, and in the top three, out of ASKS.length: raise these when a change lifts them */
const FLOOR_TOP1 = 424
/** Questions about a switched-off feature that get the "Turn on" offer for it (of 198) */
const FLOOR_OFFERS = 198

const fill = (s: string): string => fillVocab(s, GENERIC_VOCAB)

function index() {
  const docs = topicDocs(HELP_TOPICS).map(d => {
    const faq = FAQ_ITEMS.filter(i => FAQ_TOPIC[i.id] === d.id)
    if (faq.length === 0) return d
    const extra = faq.flatMap(i => [i.question, ...(i.keywords ?? [])]).map(fill)
    return { ...d, words: [...(d.words ?? []), ...extra] }
  })
  return buildIndex([...docs, ...topicDocs(CATALOG_TOPICS)])
}

const blankOn = new Set(FEATURES.filter(f => f.available && f.blankDefault).map(f => f.key))
const isOffBlank = (k: FeatureKey): boolean => !blankOn.has(k)

const idx = index()
const results = ASKS.map(([construct, q, expected]) => {
  const hits = rankHelp(idx, q, { limit: 8 })
  const answers = hits.filter(h => !h.id.startsWith('catalog:'))
  const at = answers.findIndex(h => expected.includes(h.id))
  const wants = helpTopic(expected[0]!)?.feature
  const offer = helpOffer(q, fill, answers[0] ? helpTopic(answers[0].id)?.feature : undefined, isOffBlank)
  return { construct, q, expected, rank: at < 0 ? null : at + 1, top3: answers.slice(0, 3).map(h => h.id), wants, offer }
})

describe('the help box answers plain questions about building a setup', () => {
  it.each([
    ['Where can I find free setups?', 'start-template-file'],
    ['download free templates', 'start-template-file'],
    ['How can I add a picture of my boat?', 'file-add'],
    ['Link a boat to its owner', 'link-setup'],
    ['How do I create a boat checklist?', 'cl-template'],
    ['When I haul the boat out add the inspection checklist', 'stage-on-enter'],
    ['Make a checklist when a job changes status', 'stage-on-enter'],
    ['Send an entire record and history to someone else', 'note-handoff'],
    ['Save a copy of the profile as PDF', 'note-print-record'],
    ['Explain a column with a note', 'col-description'],
    ['Set starter text on a notes column', 'col-default'],
    ['I want to switch to a different sheet', 'list-switch'],
    ['Can I transfer rows between lists?', 'rec-move-list'],
    ['Can I rearrange the tables on the left?', 'list-reorder'],
    ['I misspelled the name on a sheet', 'list-settings'],
    ['How do I fix a misspelled field name?', 'col-rename'],
    ['What happens if I archive a list?', 'trash-vs-archive'],
    ['Trash the old list I made before', 'list-delete'],
    ['Erase just one entry from my old list', 'rec-trash'],
    ['Is there a way to take an employee off without losing their file?', 'rec-archive'],
    ['Find the people that were archived', 'rec-unarchive'],
    ['Can I hide everyone except on hold?', 'list-filter'],
    ['Highlight all jobs on hold', 'list-color-rules'],
    ['When will Pulse alert me about an upcoming visit?', 'appt-reminders'],
    ['Show future appointments for this patient', 'note-scheduled-visit'],
    ['Choose the date columns visible on my calendar', 'cal-columns'],
    ['How to add a date for a lease ending', 'col-date'],
  ])('distinguishes nearby questions when asked “%s”', (question, id) => {
    expect(rankHelp(idx, question, { limit: 1, readyMade: 0 })[0]?.id).toBe(id)
  })

  it.each([
    ['review flagged parts in a letter', 'letter-make'],
    ['unfinished letters in my PDF batch', 'letter-batch'],
    ['undo a form with new people', 'form-fill'],
    ['why did undo cross out my note', 'note-edit'],
    ['stop copying in bulk', 'rec-move-list'],
    ['how many rows can I import', 'import-spreadsheet'],
    ['restore interrupted by auto lock', 'backup-restore'],
    ['why did my report miss archived deadlines', 'report-filter'],
    ['quota overdue report', 'report-overdue-next'],
    ['what is sent to GitHub', 'sec-encrypted'],
    ['a note about your lock', 'sec-checkup'],
    ['why is my password vault unavailable', 'sec-checkup'],
    ['keyring locked on linux', 'sec-checkup'],
    ['where is my recovery card', 'sec-recovery'],
    ['how can I get started for free', 'start-what-first'],
    ['Pip hide companion', 'start-ask'],
    ['can I restart setup after my spreadsheet was saved', 'import-spreadsheet'],
    ['why did my spreadsheet change after I checked the preview', 'import-spreadsheet'],
    ['what happens to old payments if a form clears the balance', 'form-clear'],
    ['how do I prevent a partial payment on this form', 'form-start'],
    ['require the full amount when adding', 'form-start'],
    ['do amounts stop at zero', 'form-also-in-step'],
    ['how do I get the paid through date back after trash', 'form-also-in-step'],
    ['can I open an attached document in the same window', 'file-open'],
    ['how do I add up the payments per member', 'col-summary'],
    ['what letters can I mail merge', 'letter-batch'],
    ['when does the year change for two digit dates', 'col-date'],
    ['where can I find archived jobs on the dashboard', 'dash-archived'],
    ['why did changing my password remove my recovery key', 'sec-password'],
    ['give text a default value', 'col-default'],
    ['narrow down my list', 'list-filter'],
    ['column too narrow', 'list-column-width'],
  ])('finds current guidance for “%s” among the first three how-to answers', (question, id) => {
    expect(rankHelp(idx, question, { limit: 3, readyMade: 0 }).map(h => h.id)).toContain(id)
  })

  it('every expected topic exists', () => {
    const missing = [...new Set(ASKS.flatMap(([, , e]) => e))].filter(id => !helpTopic(id))
    expect(missing).toEqual([])
  })

  it('finds the right topic first, and in the top three, at least as often as before', () => {
    const top1 = results.filter(r => r.rank === 1).length
    const top3 = results.filter(r => r.rank !== null && r.rank <= 3).length
    const report = `${ASKS.length} questions: top1 ${top1}, top3 ${top3}`
    if (process.env.HELP_REPLAY_REPORT) console.log(`setup questions: ${report}`)
    expect(top1, report).toBeGreaterThanOrEqual(FLOOR_TOP1)
    const low = results.filter(r => r.rank === null || r.rank > 3)
      .map(r => `${r.rank ?? 'not found'}: "${r.q}" wants ${r.expected.join('/')}, got ${r.top3.join(', ')}`)
    expect(low, report).toEqual([])
  })

  it('offers to turn on the feature a question needs when it is switched off', () => {
    const asked = results.filter(r => r.wants && isOffBlank(r.wants))
    const offered = asked.filter(r => r.offer === r.wants).length
    if (process.env.HELP_REPLAY_REPORT) console.log(`setup feature offers: ${offered} of ${asked.length}`)
    expect(offered, `${offered} of ${asked.length}`).toBeGreaterThanOrEqual(FLOOR_OFFERS)
    expect(asked.filter(r => r.wants !== r.offer)).toEqual([])
  })
})
