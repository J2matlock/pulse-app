import {
  DemoCellEdit, DemoDeadlineColors, DemoRightClick, DemoImportFlow,
  DemoUndoRedo, DemoPasswordChange, DemoSearchFilter,
  DemoGrouping, DemoSnippetExpand, DemoAvailabilityStatus, DemoMultipleCaseloads,
  DemoActivityTimeline, DemoContactLink, DemoCaseLog,
  DemoRecoveryKey, DemoTaskPriorities, DemoContactCategories, DemoKeyboardNav,
} from '../../components/shared/HelpDemos'
import type { FAQItem } from './types'

export const FAQ_ITEMS: FAQItem[] = [
  // Getting Started (11)
  {
    id: 'gs-add-first-client',
    question: 'How do I add my first {record}?',
    answer: 'Click the "Add {Record}" button in the toolbar above your {list}. A new blank line appears \u2014 just click any cell and start typing to fill in the details. You can also import existing {record:many} from an Excel or CSV file.',
    category: 'getting-started',
    tourStepIds: ['add-client'],
  },
  {
    id: 'gs-customize-columns',
    question: 'How do I customize columns for my {list}?',
    answer: 'Click "Add column" in the toolbar (or "More" → "Add a column…" on smaller screens) to create new columns. You can choose from many types: text, dates, phone numbers, dropdowns, checkboxes, and more. To rename a column, double-click its name, type the new one and press Enter (or click the ⋯ on its header, or right-click the header, and choose "Rename"). The column\'s menu opens under the name at the same time, so you can change anything else about the column there. To reorder columns, drag a column header left or right.',
    keywords: ['rename column', 'new column', 'move column'],
    category: 'getting-started',
    tourStepIds: ['add-column'],
  },
  {
    id: 'gs-import-excel',
    question: 'Can I import {record:many} from an Excel spreadsheet?',
    answer: 'Yes! Click "More" in the toolbar, choose "Import from CSV or Excel…", and pick an Excel (.xlsx) or CSV file. Pulse matches the columns, puts first and last names together and guesses which dates come due again, then shows you a summary before anything is added. Click "Import" to bring them in; if something went wrong, "Undo this import" (before you click Done) moves what it added to the Trash.',
    keywords: ['spreadsheet', 'xlsx', 'csv', 'bring in'],
    category: 'getting-started',
    tourStepIds: ['import-btn'],
    demo: <DemoImportFlow />,
  },
  {
    id: 'gs-data-storage',
    question: 'What happens to my data? Is it stored online?',
    answer: 'Your data is kept on your computer, in an encrypted file that opens only with your password or recovery key. Pulse doesn\'t send it over the internet. Backups are saved on this computer, and also in a second place if you choose one (a USB drive, or a folder your cloud service syncs); they\'re encrypted too, and that service\'s own app does the uploading.',
    category: 'getting-started',
  },
  {
    id: 'gs-change-password',
    question: 'How do I change my password?',
    answer: 'Go to Settings (the gear in the sidebar) and open the Security tab. Click "Change…" next to Password, enter your current password, then the new one twice.',
    keywords: ['new password', 'passphrase'],
    category: 'getting-started',
    tourStepIds: ['settings', 'settings-security-tab', 'settings-change-password'],
    demo: <DemoPasswordChange />,
  },
  {
    id: 'gs-multiple-caseloads',
    question: 'Can I have multiple {list:many}?',
    answer: 'Absolutely! Look at the sidebar for your list of {list:many}. Click the + button next to "{List:many}" to create a new one. You can have as many {list:many} as you need \u2014 for different programs, teams, or groups.',
    category: 'getting-started',
    tourStepIds: ['new-caseload'],
    demo: <DemoMultipleCaseloads />,
  },
  {
    id: 'gs-dark-mode',
    question: 'How do I switch between light, dark, or Bliss themes?',
    answer: 'Go to Settings (the gear in the sidebar) and open Appearance. Choose Light, Dark, System (match your computer), or Bliss. Dark mode uses darker colors that are easier on the eyes in low light, and Bliss gives Pulse a sleek sky-and-emerald look. Your choice is saved automatically.',
    category: 'getting-started',
    tourStepIds: ['settings'],
  },

  {
    id: 'gs-workspace-words',
    question: 'Can I change the words Pulse uses?',
    answer: 'Yes. Go to Settings > Words & features and look under Words. Type what you call the things you track (for example "customer" and "customers"), your lists, your {activity:many} and the rest, then click "Save words". Your words show everywhere at once: the sidebar, buttons, the dashboard, and the PDFs you save. "Use general words" fills in plain defaults you can start from.',
    category: 'getting-started',
    keywords: ['rename', 'vocabulary', 'terminology', 'what things are called'],
  },
  {
    id: 'gs-workspace-features',
    question: 'How do I turn features on or off?',
    answer: 'Go to Settings > Words & features and look under Features. Turn off anything you don\'t use \u2014 for example letters, time tracking or the {ContactDirectory} page \u2014 and it disappears from the sidebar, menus and shortcuts. Each switch says where the feature shows once it\'s on. Nothing is deleted: turn it back on and everything is where you left it.',
    category: 'getting-started',
    keywords: ['hide', 'switch off', 'enable', 'disable', 'optional'],
  },
  {
    id: 'gs-workspace-template-file',
    question: 'Someone gave me a template file. How do I use it?',
    answer: 'A template file is a setup someone made for you; its name ends in .pulse. Go to Settings > Words & features and click "Open a template file\u2026" under "Add {list:many} from a template file" (it\'s also one of the ways to start on the first screen, and on Windows you can optionally turn on double-clicking .pulse files in Settings > Data). Pulse shows what is in it: choose which of its {list:many} you want, and review before adding. You get the columns, deadline rules and checklists; it can also turn on the features it uses and, if you tick it, use its words. Nothing else you already have is changed, and a rule, checklist or letter that only shares a name with yours is added beside it. If it comes with sample data to try it out, you can remove that later in Settings > Data. A template file can say who it was made for: Pulse shows that when you open the file, and afterwards in Settings > About. Pulse doesn\'t come with templates of its own.',
    category: 'getting-started',
    keywords: ['.pulse', 'template file', 'setup file', 'ready-made', 'example'],
  },
  {
    id: 'gs-workspace-share',
    question: 'Can I share my setup with a coworker?',
    answer: 'Yes. Go to Settings > Words & features, open "More settings" at the bottom and click "Save my setup as a template file\u2026" under "Share my whole setup". The template file holds your {list:many}, columns, choices, deadline rules, checklists, forms, letters, saved reports (up to 20; the ready-made ones Pulse makes again are left out unless you changed or pinned them), help notes and words \u2014 never your {record:many}, {activity:many}, the files kept on them or anything about you. Anything typed into the setup itself goes with it, though, such as a name in a letter, a help note or a dropdown choice, so check those first. Your coworker opens Pulse first and clicks "Open a template file\u2026" on the first screen or in Settings > Words & features.',
    category: 'getting-started',
    keywords: ['coworker', 'colleague', 'team', 'copy my setup'],
  },

  {
    id: 'gs-start-blank',
    question: 'How do I start from scratch?',
    answer: 'Click the + next to "{List:many}" in the sidebar. Name the {list}, say what it holds (people, things, or jobs and tasks), and check the words: Pulse guesses them from the name, like "Vehicles" becomes vehicle and vehicles. Then start with a few suggested columns or just a name column (or, if someone gave you a template file, open it instead). You can change all of it later.',
    category: 'getting-started',
  },

  // {List} Grid (13)
  {
    id: 'grid-edit-cell',
    question: 'How do I edit a cell in {a list}?',
    answer: 'Just click on any cell and start typing. For date cells, a date picker will appear. For dropdowns, you\'ll see a list of options. Everything saves automatically \u2014 no need to press a save button. Press Escape to cancel an edit.',
    category: 'caseload-grid',
    tourStepIds: ['grid'],
    demo: <DemoCellEdit />,
  },
  {
    id: 'grid-add-remove-columns',
    question: 'How do I add or remove columns?',
    answer: 'To add: click "Add column" in the toolbar (or "More" → "Add a column…"). To hide a column: click the ⋯ on its header (or right-click the header) and choose "Hide column". "More" then shows how many are hidden, and "Show or hide columns…" there shows or hides any of them. To delete a column, open the same menu and choose "Move column to the Trash". It goes to the Trash with its values (the Trash page lists it under Deleted columns). An empty column goes at once; when it holds values, or rules, forms or views use it, Pulse asks first and says how many {record:many} have a value. You can undo that with Ctrl+Z, or restore it from the Trash page (or {List} settings) for 30 days.',
    keywords: ['hide column', 'delete column', 'remove column', 'deleted column'],
    category: 'caseload-grid',
    tourStepIds: ['add-column'],
  },
  {
    id: 'grid-list-settings',
    question: 'How do I rename my {list} or change what it\'s called?',
    answer: 'Click "{List} settings" at the right of the toolbar, or "{List} settings…" in the sidebar menu for that {list}. There you can rename it, say what it holds, give it its own words (like "vehicle" in one {list} and "customer" in another), choose how each one\'s name is shown, and turn {priority:many} on or off. Lists of things and jobs leave out details meant for people, like age next to a birth date.',
    category: 'caseload-grid',
    keywords: ['list settings', 'rename list', 'what it holds'],
  },
  {
    id: 'grid-name-format',
    question: 'Can a name be built from several columns, like 2017 Honda Civic?',
    answer: 'Yes. Open {List} settings and use "How to show each one\'s name." Click columns to add them in the order you want, for example Year, Make, Model and Plate. That name is used everywhere: the dashboard, each {record}\'s page, reports and PDFs. Empty columns drop out on their own. Leave it empty to use the name column.',
    category: 'caseload-grid',
  },
  {
    id: 'grid-auto-number',
    question: 'Can each one get a number automatically, like J-0001?',
    answer: 'Yes. Click "Add column", choose "Auto number," and optionally type what it starts with (like J-) and how many digits. Each new {record} gets the next number, including copies. You can number the ones already in the {list} at the same time. Numbers can\'t be typed over and are never reused.',
    category: 'caseload-grid',
  },
  {
    id: 'grid-sort',
    question: 'How do I sort my {list} by a column?',
    answer: 'Click a column\'s name to sort by that column. Click again to reverse the sort direction. (Double-clicking the name renames the column instead.) You can hold Shift and click additional headers for multi-column sorting \u2014 the secondary sort breaks ties in the first column (for example, sort by status first, then alphabetically by name within each status group).',
    category: 'caseload-grid',
  },
  {
    id: 'grid-filter',
    question: 'How do I filter to see only certain {record:many}?',
    answer: 'Click the "Filter" button in the toolbar. Add filter rules like "Status equals Active" or "Program contains Evening". You can combine several filters, and save a set you use often so it\'s one click next time.',
    keywords: ['only show', 'narrow down', 'hide others'],
    category: 'caseload-grid',
    tourStepIds: ['filter-controls'],
  },
  {
    id: 'grid-group',
    question: 'How do I group {record:many} by a column value?',
    answer: 'Click the "Group" button in the toolbar and select the column you want to group by. Your {record:many} will be organized into collapsible sections \u2014 great for {list} reviews. Click the group header to collapse or expand each section.',
    category: 'caseload-grid',
    tourStepIds: ['grouping-btn'],
    demo: <DemoGrouping />,
  },
  {
    id: 'grid-date-colors',
    question: 'How do I set up a deadline on a date column?',
    answer: 'Click the ⋯ on a date column\'s header (or right-click it) and choose "Deadline rule", then pick a rule. Rules decide when the cells change color — for example, yellow 14 days before the date, orange 7 days before, red 3 days before. Change or remove the rule from the same menu, and manage rules you reuse in Settings > Deadlines & reminders. Dates with a rule show on your dashboard so you never miss one.',
    category: 'caseload-grid',
    tourStepIds: ['deadline-colors'],
    demo: <DemoDeadlineColors />,
  },
  {
    id: 'grid-archive',
    question: 'How do I archive {a record} instead of deleting it?',
    answer: 'Click the \u22ef at the left of the {record}\'s line in the {list} (or right-click the {record}) and choose "Archive". Archived {record:many} are hidden from your {list} but not deleted. To see them, open the "Show" menu in the toolbar and tick "Show archived {record:many}"; you can unarchive any of them at any time. Archiving is different from deleting: archived {record:many} stay for good, while deleted {record:many} go to the Trash and are removed for good after 30 days.',
    category: 'caseload-grid',
    tourStepIds: ['archived-toggle'],
    keywords: ['inactive', 'closed', 'hide', 'unarchive'],
  },
  {
    id: 'grid-trash',
    question: 'What happens when I delete {a record}?',
    answer: 'Deleting {a record} moves it to the Trash \u2014 nothing is removed for good right away. Deleted {list:many}, columns and files go there too. You have 30 days to recover a deleted {record} from the Trash view (click "Trash" in the sidebar). After 30 days, {record:many} in the Trash are removed for good automatically. This gives you a safety net if you delete something by accident.',
    category: 'caseload-grid',
  },
  {
    id: 'grid-trash-restore',
    question: 'How do I recover a deleted {record} from the trash?',
    answer: 'Click "Trash" in the sidebar to open the Trash view. You\'ll see a list of all deleted {record:many} with the name, which {list} each came from, when they were deleted, and how many days remain before permanent removal. Click the "Restore" button next to any {record} to bring it back to its original {list}.',
    category: 'caseload-grid',
  },
  {
    id: 'grid-trash-purge',
    question: 'How do I permanently delete {a record} from the trash?',
    answer: 'In the Trash, click "Delete forever" next to {a record} and confirm to remove it and everything about it for good. To empty the whole Trash at once, click "Empty the Trash" at the top and type EMPTY to confirm; that removes everything in it, deleted columns included. This can\'t be undone.',
    keywords: ['purge', 'erase', 'remove for good'],
    category: 'caseload-grid',
  },
  {
    id: 'grid-search',
    question: 'How do I search for a specific {record}?',
    answer: 'Use the search box at the top of the {list} \u2014 just start typing a name and matching {record:many} appear instantly. Press Ctrl+K to open the search box that looks through all your {list:many} at once. A phone number is found by its digits however it was typed, and an amount however it is written (1200, 1,200 or $1,200.00). When the only match is archived or in the Trash, the search says so.',
    keywords: ['find', 'look up'],
    category: 'caseload-grid',
    tourStepIds: ['search'],
    demo: <DemoSearchFilter />,
  },
  {
    id: 'grid-duplicate',
    question: 'How do I duplicate {a record}?',
    answer: 'Click the ⋯ at the left of the {record}\'s line in the {list} (or right-click the {record}) and choose "Duplicate {record}". A copy with the same details appears in the {list} (with "(copy)" after a typed name), ready for you to change what differs; its {activity:many} aren\'t copied, and Undo on the message takes it away again. This is handy when adding {a record} much like an existing one.',
    keywords: ['copy', 'clone'],
    category: 'caseload-grid',
  },
  {
    id: 'grid-copy-paste',
    question: 'Can I copy and paste between cells?',
    answer: 'Yes! Select a cell and press Ctrl+C to copy its value, then navigate to another cell and press Ctrl+V to paste. You can also use Ctrl+Shift+C to copy a cell with its column name for pasting into documents.',
    category: 'caseload-grid',
  },
  {
    id: 'grid-saved-views',
    question: 'Can I save a filter or sort I use often?',
    answer: 'Yes. Set up the {list} the way you want it (sort, filters, grouping, whether archived ones show), then click "Saved views" in the toolbar and save it with a name, like "Due this week". Pick it from the same place to get that arrangement back in one click.',
    category: 'caseload-grid',
    keywords: ['saved view', 'remember filter', 'favorite', 'preset'],
  },
  {
    id: 'grid-conditional-format',
    question: 'How do I color a cell when its value changes?',
    answer: 'Click the ⋯ at the left of {a record} (or right-click a cell), open "More…" and choose "Color rules for this cell…". A color rule colors the cell by its own value or by another of the {record}\'s cells — for example green when a box is ticked, or orange when Status is Inactive. For a whole column, click the ⋯ next to the column name, choose "Column settings…" and then "Color rules for this column…".',
    category: 'caseload-grid',
    keywords: ['highlight', 'conditional formatting', 'color code', 'colour'],
  },
  {
    id: 'grid-cell-history',
    question: 'Can I see what a cell\'s previous value was?',
    answer: 'Yes! Right-click the cell and choose "View history". It shows the last 50 changes to the cell: what the value was, when it changed, and what it became. Handy for checking when a status was last updated. Settings > Data > More settings says how long history is kept.',
    category: 'caseload-grid',
    keywords: ['old value', 'who changed', 'when did it change', 'audit'],
  },
  {
    id: 'grid-activity-tracking',
    question: 'Can Pulse record when a status or date changed?',
    answer: 'Yes. Click the \u22ef on the column\'s header (or right-click it), open the column\'s settings, open "More settings" and turn on "Keep a history of changes". From then on, every change to a cell in that column is written to the {record}\'s {activityLog} as a "Change" entry with the old and new values. It\'s set per column, and it carries over when you save the {list}\'s layout to share.',
    category: 'caseload-grid',
    keywords: ['track changes', 'log changes', 'history', 'status changed', 'audit trail'],
  },
  {
    id: 'grid-acuity-what',
    question: 'How do I show which {record:many} need the most attention?',
    answer: 'Give each {record} {a priority} \u2014 for example Low, Medium or High. Each level has a point value, and the total points for your {list} show in the "Show" menu and in the bar at the bottom of the screen. Many teams balance their {list:many} this way: someone sets the levels and points, each person rates their {record:many}, and the total says at a glance how heavy {a list} is.',
    category: 'caseload-grid',
    feature: 'priority',
    keywords: ['acuity', 'complexity', 'intensity', 'workload', 'weight', 'points'],
  },
  {
    id: 'grid-acuity-enable',
    question: 'How do I turn {priority:many} on?',
    answer: 'Open the "Show" menu in the {list} toolbar and choose "Turn on {priority:many}\u2026". Three levels are made for you: Low (1 point), Medium (3 points) and High (5 points). You can change them or add your own.',
    category: 'caseload-grid',
    feature: 'priority',
    keywords: ['enable', 'acuity', 'scoring'],
  },
  {
    id: 'grid-acuity-assign',
    question: 'How do I give {a record} {a priority}?',
    answer: 'With {priority:many} on, a small badge column appears in the {list} just before your first column. Click the empty circle next to {a record} to open the list of {priority:many}, and pick one \u2014 the badge shows its short name in its color. Click the badge again to change it, or choose "None" to take it off.',
    category: 'caseload-grid',
    feature: 'priority',
    keywords: ['assign', 'rate', 'level'],
  },
  {
    id: 'grid-acuity-customize',
    question: 'How do I change the {priority:many} and their points?',
    answer: 'Open the "Show" menu in the toolbar and choose "{Priority:many}\u2026". Each level has a color, a name, a short name (1 to 4 letters, shown on the badge) and a point value. Change any of them in place \u2014 they save when you click away. Use the arrows to put levels in order, the trash icon to remove one, or "Add a level" to make a new one.',
    category: 'caseload-grid',
    feature: 'priority',
    keywords: ['levels', 'points', 'customize', 'acuity'],
  },
  {
    id: 'grid-acuity-total',
    question: 'Where can I see my total {priority} points?',
    answer: 'In two places: next to "{Priority:many}\u2026" in the toolbar\'s "Show" menu (like "156 pts"), and in the bar at the bottom of the screen next to the {record} count (like "9 {record:many} | 47 pts"). The total updates as soon as you change a level.',
    category: 'caseload-grid',
    feature: 'priority',
    keywords: ['total', 'points', 'how heavy'],
  },

  // {Record} Profiles (6)
  {
    id: 'profile-open',
    question: 'How do I open {a record}\'s page?',
    answer: 'Click the small icon at the left edge of the {record}\'s line in the {list}, or press Ctrl+Enter in any of its cells. The {record}\'s page opens with all the details, scratch notes, {activityLog}, deadlines, and more. Use the back arrow at the top to return to the {list}.',
    category: 'client-profiles',
    tourStepIds: ['open-profile'],
    keywords: ['profile', 'details', 'open record'],
  },
  {
    id: 'profile-scratch-pad',
    question: 'What are scratch notes for?',
    answer: 'Scratch notes are a free-form space attached to each {record}. Use it for quick reminders, observations, meeting prep, or anything you want to remember. It supports rich text \u2014 bold, italics, bullet lists, and more.',
    category: 'client-profiles',
    tourStepIds: ['scratch-pad'],
  },
  {
    id: 'profile-case-log',
    question: 'How do I log {a activity} or interaction?',
    answer: 'Open {a record}\'s page. The box for a new {activity} is at the top, just under the name: click it (or the "+ {Activity}" button), pick the kind, type, and click "Add" or press Ctrl+Enter. Past {activity:many} are listed further down in the {activityLog}, where you can pin important ones to the top and search all of them.',
    category: 'client-profiles',
    tourStepIds: ['case-log'],
    demo: <DemoCaseLog />,
  },
  {
    id: 'profile-unsent-note',
    question: 'What happens to {a activity} I haven\'t saved?',
    answer: 'It\'s kept. While you type, Pulse keeps what\'s in the box for that {record} inside your encrypted Pulse data, so it\'s still there after Pulse locks, after you close the window, and even after the computer shuts down suddenly (at most the last second of typing is lost). When you unlock, Pulse says which {record:many} have one waiting, and the {record}\'s page shows Unsent {activity} next to the name. Saving the {activity} removes the kept copy. Because it\'s part of your encrypted data, it\'s also in your backups, and restoring a backup brings back the unsent {activity:many} it had.',
    category: 'client-profiles',
    keywords: ['draft', 'unsaved', 'lost note', 'closed window', 'crash', 'battery'],
  },
  {
    id: 'profile-note-kinds',
    question: 'Can I change the kinds of {activity:many}, like Visit or Phone?',
    answer: 'Yes. Go to Settings > {Activity:many} and look under "Kinds of {activity:many}." Rename a kind, give it an emoji and a color, drag to change the order, or add your own, like Session or No-show. Renaming a kind changes it on older {activity:many} too. A kind that is already used can be archived: it stops showing for new {activity:many}, and older ones keep it. Only a kind that was never used can be deleted.',
    category: 'client-profiles',
  },
  {
    id: 'profile-own-numbers',
    question: 'Can I record my own numbers on {activity:many}, like labor hours or parts cost?',
    answer: 'Yes. Go to Settings > {Activity:many}, turn on "Record your own numbers," then add each number with a name and what kind it is: a count (with a unit like boxes), hours, or money. Each one adds a box under the {activity} you are writing, and the numbers show on the {activity} afterwards. You can correct them later with Edit. Archiving a number hides its box; numbers already saved stay on their {activity:many}.',
    category: 'client-profiles',
  },
  {
    id: 'profile-mileage',
    question: 'How do I record my miles for a mileage claim?',
    answer: 'Turn on "Mileage on {activity:many}" in Settings > Words & features. A "Miles" box then appears under each {activity} you write; type the miles for that trip. At the end of the month, click "Reports" in the {list} toolbar and choose "Totals…" for the month\'s miles (and time, if you record it), with the amount at your rate if you set one.',
    category: 'client-profiles',
    feature: 'mileage',
    keywords: ['mileage', 'miles', 'travel', 'reimbursement', 'claim', 'driving'],
  },
  {
    id: 'profile-requirement-setup',
    question: 'How do I set how many contacts each {record} needs a month?',
    answer: 'Go to Settings > Deadlines & reminders > {Requirement:many} and click "Set up…" next to your {list} (or open the menu next to the {list} in the sidebar and choose "{Requirement:many}…"). Pick one of the ready-made choices or add your own, like 1 visit and 2 phone calls a month, counted from the {activity:many} you log. A date column that updates from {activity:many} (like Last Contact) counts too: its date is one contact that day, unless {a activity} of that kind was logged that day. The Dashboard then shows who is behind, and each {record}\'s page shows progress for the current month.',
    category: 'client-profiles',
    feature: 'requirements',
    keywords: ['contacts per month', 'minimum visits', 'required calls', 'face to face', 'monthly contact', 'compliance'],
  },
  {
    id: 'profile-requirement-periods',
    question: 'Can a requirement be per week, quarter or year instead of per month?',
    answer: 'Yes. Go to Settings > Deadlines & reminders > {Requirement:many} and click "Change…" next to your {list} (or open the menu next to the {list} in the sidebar and choose "{Requirement:many}…"). Choose "a week," "a month," "a quarter" or "a year" next to each one, like 2 check-ins a week. The Dashboard shows how many days are left in each period, and each {record}\'s page shows progress for the current one. Weeks start on the day set in Settings > Appearance.',
    category: 'client-profiles',
    feature: 'requirements',
    keywords: ['weekly', 'quarterly', 'yearly', 'period'],
  },
  {
    id: 'profile-activity',
    question: 'How do I see {a record}\'s full activity history?',
    answer: 'Open the {record}\'s page \u2014 below the {activity} box, deadlines and details, the {activityLog} lists everything in date order. Set "Show" to "{Activity:many}, column changes and checklist items" to include what the app recorded (edits, status changes, ticked checklist items and more), pick one kind to see only that, and tick "Show voided {activity:many}" to see voided ones as well. "Column changes only" leaves checklist items out, and "Checklist items only" lists just the checklist items ticked off or reopened.',
    category: 'client-profiles',
    demo: <DemoActivityTimeline />,
  },
  {
    id: 'profile-letter',
    question: 'How do I write a letter to or about {a record}?',
    answer: 'Open the {record}\'s page and click "Make a letter\u2026" at the top. Choose one of your letter templates \u2014 the details in it (like {{name}} and {{today}}) are filled in from the {record} for you, and you can change the text before saving it as a PDF or printing. A letter written for another {list} that this {record} is linked to is filled in from the linked {record}; Pulse says which one, or asks you when there are several. A letter written for {a list} this {record} isn\'t linked into can\'t be filled in from here, and Pulse says so before you make it.',
    category: 'client-profiles',
    feature: 'letters',
    keywords: ['generate letter', 'mail merge', 'correspondence'],
  },
  {
    id: 'profile-link-provider',
    question: 'How do I link a service {contact} to {a record}?',
    answer: 'Open the {record}\'s page. In the "Linked {Contact:many}" section, click "Link {Contact}" and search for the {contact} you want to connect. The link works both ways \u2014 the {contact}\'s page in {ContactDirectory} lists the {record:many} linked to them.',
    category: 'client-profiles',
    feature: 'contactsDirectory',
    demo: <DemoContactLink />,
  },

  // Dashboard & Deadlines (6)
  {
    id: 'dash-deadline-colors',
    question: 'How do deadlines work?',
    answer: 'Any date column can be turned into a deadline \u2014 click the \u22ef on the column header and choose "Deadline rule". Once set, dates are colored automatically: green means plenty of time, yellow means approaching, orange means close, red means urgent, and pulsing red means overdue. Your dashboard pulls from these deadlines to show what needs attention each day.',
    category: 'dashboard-deadlines',
    demo: <DemoDeadlineColors />,
  },
  {
    id: 'dash-overview',
    question: 'What does the dashboard show me each day?',
    answer: 'The Dashboard gives you a quick summary: how many {record:many} you have, what\'s overdue (in red) and due soon, and cards you choose with "Customize". Use the tabs to switch between "What\'s due", "Overdue", "Next 7 days" and "Next 30 days" (counted from today; the Calendar shows calendar weeks and months). "Recently archived" is a card further down.',
    category: 'dashboard-deadlines',
    tourStepIds: ['dashboard', 'dashboard-tabs'],
    keywords: ['today', 'home', 'overview', 'start of day'],
  },

  {
    id: 'dash-overdue',
    question: 'How do I see what\'s overdue right now?',
    answer: 'Open the Dashboard \u2014 the "What\'s due" tab puts overdue items at the top, most overdue first, and the "Overdue" tab shows only those. Items with a pulsing red marker are the furthest past due. Click any {record}\'s name to open its page.',
    category: 'dashboard-deadlines',
    tourStepIds: ['dashboard'],
    keywords: ['late', 'past due', 'missed'],
  },
  {
    id: 'dash-archived',
    question: 'How do I see recently archived {record:many}?',
    answer: 'Open the Dashboard and scroll to "Recently archived", below the deadlines (turn it on with "Customize" if you hid it). It lists {record:many} you\'ve archived lately and which {list} each came from, and you can unarchive any of them there.',
    category: 'dashboard-deadlines',
    tourStepIds: ['dashboard-tabs'],
    keywords: ['unarchive', 'bring back', 'closed'],
  },

  // Tasks (4)
  {
    id: 'tasks-create',
    question: 'How do I create a task?',
    answer: 'Click "Tasks" in the sidebar, then "+ Add task" (or press Ctrl+Shift+T from anywhere). Give the task a title, and if you like a priority and a due date, then click "Add task". It appears in the matching section of the page.',
    category: 'tasks',
    tourStepIds: ['tasks', 'tasks-area'],
    keywords: ['to-do', 'todo', 'reminder for me', 'new task'],
  },
  {
    id: 'tasks-snooze',
    question: 'How do I snooze a task for later?',
    answer: 'Click the ⋯ next to the task and choose "Snooze…". Choose "Tomorrow", "In 3 days" or "In a week", or pick a date. The task is hidden until then, and comes back as due.',
    keywords: ['postpone', 'later', 'hide task', 'defer'],
    category: 'tasks',
  },
  {
    id: 'tasks-priorities',
    question: 'What do the priority levels mean?',
    answer: 'Tasks have four priority levels: Low, Normal, High and Urgent. Tasks stay in the order you put them in; to put the most urgent first, choose Order: Priority at the top of the Tasks page, or Order: Due date to put overdue ones first. Checklist items marked Urgent on {a record}\'s checklist also show up on the Tasks page.',
    category: 'tasks',
    demo: <DemoTaskPriorities />,
  },

  // Contacts / {Contact:many} (5)
  {
    id: 'contacts-add',
    question: 'How do I add a service {contact}?',
    answer: 'Click "{ContactDirectory}" in the sidebar (or press Ctrl+Shift+P), then "Add {Contact}". Fill in their name, organization, phone, email, and other details. You can also say whether they\'re taking new referrals and how referrals work.',
    category: 'contacts',
    feature: 'contactsDirectory',
    tourStepIds: ['contacts', 'add-provider'],
    keywords: ['new contact', 'agency', 'referral', 'directory'],
  },
  {
    id: 'contacts-availability',
    question: 'What does the availability status mean?',
    answer: 'Each {contact} can be marked Accepting (green \u2014 taking new referrals), Waitlist (amber \u2014 accepting but with a wait), Not Accepting (red) or Unknown (gray \u2014 not checked yet). On the {contact}\'s page, the Availability box shows the status and when you last checked; click "I checked today" after you confirm it, or "Change status…" to pick a different one. {Contact:many} that haven\'t been checked show no status on the list.',
    category: 'contacts',
    feature: 'contactsDirectory',
    demo: <DemoAvailabilityStatus />,
    keywords: ['accepting', 'waitlist', 'taking referrals', 'open'],
  },
  {
    id: 'contacts-link-client',
    question: 'How do I link {a contact} to {a record}?',
    answer: 'Open {a contact}\'s page in {ContactDirectory} and click the "{Record:many}" tab, then "Link {Record}". Or open {a record}\'s page and use the "Linked {Contact:many}" section. Links work both ways \u2014 you\'ll see the connection from either side.',
    category: 'contacts',
    feature: 'contactsDirectory',
    demo: <DemoContactLink />,
    keywords: ['connect', 'assign provider', 'who works with'],
  },
  {
    id: 'contacts-import-export',
    question: 'Can I bring in {contact:many} from another program, or send mine out?',
    answer: 'Yes. In {ContactDirectory}, click "More" → "Import…", then "Choose a file…" and pick a vCard (.vcf) file; tick the ones you want and they\'re added (ones that look like {contact:many} you already have start unticked). Undo on the message takes the whole import back. To send yours out, click "More" → "Export…", then "Export all {contact:many} as vCard". vCard is the standard format most address books and email programs use.',
    category: 'contacts',
    feature: 'contactsDirectory',
    keywords: ['vcard', 'vcf', 'outlook', 'address book', 'import contacts', 'export contacts'],
  },
  {
    id: 'contacts-categories',
    question: 'How do I organize {contact:many} into categories?',
    answer: 'Click "More" in the {ContactDirectory} toolbar, then "Categories…". Make categories with colors, and give a category its own extra details (like a license number for one kind of {contact}) with its "Edit" button.',
    category: 'contacts',
    feature: 'contactsDirectory',
    demo: <DemoContactCategories />,
    keywords: ['group contacts', 'kinds of contacts', 'custom fields'],
  },

  // Import & Export (5)
  {
    id: 'ie-import-excel',
    question: 'How do I import from Excel or CSV?',
    answer: 'In {a list}, click "More" → "Import from CSV or Excel…" in the toolbar and pick your Excel (.xlsx) or CSV file. Pulse reads it and shows one summary: how many {record:many}, the columns, and which dates come due again (click "Change these" to change them). Click "Import" to bring the data in; if something\'s wrong, "Undo this import" (before you click Done) moves the {record:many} and columns it made to the Trash and puts back what it changed. To say where each column goes yourself, click "Match the columns myself instead" before choosing the file.',
    category: 'import-export',
    tourStepIds: ['import-btn'],
    demo: <DemoImportFlow />,
    keywords: ['spreadsheet', 'xlsx', 'csv', 'bring in', 'upload'],
  },
  {
    id: 'ie-export-pdf',
    question: 'How do I print my {list} or save it as a PDF?',
    answer: 'Click "More" in the toolbar and choose "Save as PDF…". Pick which columns to include and where to save the file. The PDF is a clean table, ready to print or send to a supervisor.',
    category: 'import-export',
    tourStepIds: ['export-btn'],
    keywords: ['print list', 'export pdf', 'printout'],
  },
  {
    id: 'ie-export-profile',
    question: 'How do I print everything about one {record}, or save it as a PDF?',
    answer: 'Open the {record}\'s page, click "Print or save" at the top and choose "Save as PDF\u2026". Tick the sections you want \u2014 details, deadlines, the {activityLog}, scratch notes \u2014 and Pulse makes one PDF of them, useful for a handover or an audit.',
    category: 'import-export',
    keywords: ['print profile', 'export record', 'handover', 'one page'],
  },
  {
    id: 'ie-pulse-file',
    question: 'How do I share my {list}\'s columns and checklists with a coworker?',
    answer: 'Save the {list}\'s layout as a file: on the Templates page, click "Save this {list}\'s layout\u2026". The layout file (it ends in .pulse) holds the columns, deadline rules and checklists — never any {record:many}. Your coworker opens it with "Open a layout file\u2026" on their Templates page. To share your whole setup instead (every {list}, your words and rules), use Settings > Words & features > More settings > Share my whole setup.',
    category: 'import-export',
    keywords: ['.pulse', 'layout file', 'template file', 'share columns', 'coworker'],
  },
  {
    id: 'ie-supervisor-report',
    question: 'How do I make a summary report to share?',
    answer: 'Click "Reports" in the toolbar and choose "Report for my supervisor…". Choose which columns and counts to include, add your name and title if you like, and save it as a PDF. To build and keep your own reports instead, use Reports in the sidebar.',
    category: 'import-export',
    feature: 'summaryReport',
    tourStepIds: ['export-btn'],
    keywords: ['supervisor', 'monthly report', 'statistics'],
  },

  // Snippets & Templates (4)
  {
    id: 'st-snippets',
    question: 'What are snippets and how do I use them?',
    answer: 'Snippets are short codes that turn into longer text. For example, typing "/fu" could become "Followed up by phone; no changes since last time." Make them on the Snippets page (sidebar). They work in scratch notes and the {activity} box \u2014 type the code and press Tab.',
    category: 'snippets-templates',
    feature: 'snippets',
    demo: <DemoSnippetExpand />,
    keywords: ['shortcut', 'autotext', 'boilerplate', 'phrases I type often'],
  },
  {
    id: 'st-letter-template',
    question: 'How do I create a letter template?',
    answer: 'Click "Letters" in the sidebar, then "New letter". Type the letter in the box. Where a detail should go, click "Insert a detail" and pick it \u2014 the {record}\'s name, today\'s date, your name, or any column \u2014 and Pulse puts a placeholder like {{name}} there. The preview beside the box shows how it reads. Those placeholders are filled in for each {record} when you make a letter.',
    category: 'snippets-templates',
    feature: 'letters',
    keywords: ['new letter', 'form letter', 'mail merge', 'template'],
  },
  {
    id: 'st-variables',
    question: 'What details can a letter fill in by itself?',
    answer: 'Placeholders like {{name}} (the name), {{field:Status}} (any column, by name), {{deadline:Annual Review}} (when that column is next due), {{my_name}} (your name, from Settings > Profile) and {{today}}. Older ones such as {{client_name}} keep working. Click "Insert a detail" in the template editor to pick from your {list}\'s columns instead of typing them. Pulse lists any placeholder it doesn\'t recognize, and warns when your name or title is still empty in Settings > Profile.',
    category: 'snippets-templates',
    feature: 'letters',
    keywords: ['placeholder', 'variable', 'merge field', 'my name'],
  },
  {
    id: 'st-generate',
    question: 'How do I use a template to make a letter?',
    answer: 'Open {a record}\'s page and click "Make a letter\u2026" at the top. Pick a template. Pulse fills in the details from that {record} and shows a preview. You can change the text before printing or saving it as a PDF. The choices are grouped: letters for this {record}, letters made for something linked to it, and letters written for another {list}. When a letter is written for {a list} this {record} is linked to, Pulse fills it in from the linked {record} and adds an entry to the {activityLog} of both. To make the same letter for many {record:many} at once, select them in the {list} and click "Letters and labels\u2026".',
    category: 'snippets-templates',
    feature: 'letters',
    keywords: ['generate letter', 'print letter', 'many letters'],
  },

  // Security & Backups (5)
  {
    id: 'sec-backups',
    question: 'How do backups work?',
    answer: 'Pulse backs up your data on its own when you close it. You can also save one any time with "Back up now\u2026" in Settings > Backup, and turn on "Scheduled backups" there to copy to another drive or a network folder on a schedule. Backups are encrypted like your data, so they open only with your password or recovery key. To keep a copy off this computer, choose a second place there, like a USB drive or a folder your cloud service syncs.',
    category: 'security-backups',
    tourStepIds: ['settings', 'settings-backup-tab'],
    keywords: ['copy of my data', 'save a backup', 'scheduled', 'usb', 'network folder'],
  },
  {
    id: 'sec-restore',
    question: 'How do I restore from a backup?',
    answer: 'Go to Settings > Backup. Under "Auto-backups" (and "Scheduled backups" if they\'re on) each backup has a date and a "Restore" button; for a backup saved somewhere else, click "Restore from file\u2026" and pick it. Type RESTORE to confirm. Pulse saves a copy of today\'s data first (it says where when the restore is done), then puts the backup in its place. Locking or closing Pulse waits until a restore has finished. If you used your recovery key to open the backup, Settings > Security suggests making a new one.',
    category: 'security-backups',
    tourStepIds: ['settings', 'settings-backup-tab'],
    keywords: ['go back', 'recover', 'undo everything', 'yesterday'],
  },
  {
    id: 'sec-recovery-key',
    question: 'What is the recovery key and why is it important?',
    answer: 'Your recovery key is a code that unlocks your data if you forget your password \u2014 the only thing that can. Pulse offers to make one when you first set up a password; if you skipped it, go to Settings > Security and click "Make a recovery key". Print it or keep it somewhere safe, away from the computer. The Security checkup at the top of that tab says whether you have one.',
    category: 'security-backups',
    demo: <DemoRecoveryKey />,
    keywords: ['forgot password', 'locked out', 'reset password', 'recovery'],
  },
  {
    id: 'sec-change-password',
    question: 'How do I change my password?',
    answer: 'Go to Settings > Security and click "Change\u2026" next to Password. Enter your current password and the new one twice. Your data stays as it is, and your recovery key keeps working. The advanced choice to also re-encrypt your data is for when someone may know your old password; after that, old backups open only with the old password, and you make a new recovery key.',
    category: 'security-backups',
    tourStepIds: ['settings', 'settings-security-tab', 'settings-change-password'],
    demo: <DemoPasswordChange />,
    keywords: ['new password', 'passphrase'],
  },
  {
    id: 'sec-encrypted',
    question: 'Is my data encrypted?',
    answer: 'Yes. What you keep in Pulse, including attached files, is stored in a file encrypted with strong 256-bit encryption. The key is protected by your password. Without your password or recovery key, nobody can read it, even with a copy of the file. Files you export or save a copy of (a PDF, a CSV, a saved attachment) are ordinary files and aren\'t encrypted. If this computer used attached documents in Pulse version 1, those old files may still be on it, not encrypted: Settings > Security says so and can remove them.',
    category: 'security-backups',
  },

  // Tips & Shortcuts (5)
  {
    id: 'tips-shortcuts',
    question: 'What keyboard shortcuts are available?',
    answer: 'Press ? (question mark) at any time to see the full list. Some favorites: Ctrl+K to search everything, Ctrl+F to search the {list}, Ctrl+Z to undo, Ctrl+\\ to show or hide the sidebar, Ctrl+Shift+T for a new task, and Ctrl+Shift+P for {ContactDirectory}.',
    category: 'tips-shortcuts',
    demo: <DemoKeyboardNav />,
    keywords: ['keys', 'hotkeys', 'keyboard'],
  },
  {
    id: 'tips-palette',
    question: 'Is there one place to search everything?',
    answer: 'Yes. Press Ctrl+K anywhere (or, away from {a list}, click the search box at the top) to search every {list} at once. On {a list}, the box at the top searches only that {list}. Start typing a name to find {a record}, a page name like "dashboard" or "tasks" to go there, or an action like "new {record}" to do it. It finds only what your {list:many} show; when more match than it lists, the last line opens the {list} with every match, and when the only match is archived or in the Trash, it says so. It\'s the fastest way around Pulse.',
    category: 'tips-shortcuts',
    keywords: ['command palette', 'quick search', 'jump to', 'find anything'],
  },
  {
    id: 'tips-undo',
    question: 'How do I undo a mistake?',
    answer: 'Click the Undo arrow at the top of the window (or press Ctrl+Z) to undo your last change. You can undo several times to go back further. Click the small arrow next to Undo to see the list of everything you did and jump back to any point; clicking a step you undid there redoes everything up to it. Press Ctrl+Y to redo.',
    category: 'tips-shortcuts',
    tourStepIds: ['undo-redo'],
    demo: <DemoUndoRedo />,
    keywords: ['oops', 'take back', 'revert', 'redo'],
  },
  {
    id: 'tips-right-click',
    question: 'What else can I do with {a record} from the {list}?',
    answer: 'Click the \u22ef on the left side of the {record}\'s line in the {list} (or right-click the {record}) for its actions: copy and paste cell values, duplicate it, archive it, move it to another {list}, or move it to the Trash. The same actions are under "More" on the {record}\'s page. The \u22ef on a column header holds the column\'s own actions.',
    category: 'tips-shortcuts',
    tourStepIds: ['right-click-rows'],
    demo: <DemoRightClick />,
    keywords: ['right-click', 'row menu', 'actions', 'context menu', 'move to another list'],
  },
  {
    id: 'tips-focus-mode',
    question: 'Is there a way to see just what\'s due today?',
    answer: 'Yes: focus mode. Click "Focus mode" in the sidebar (or press Ctrl+Shift+F) for a full-screen list of only what needs you today \u2014 anything late or due today (deadlines, tasks, follow-ups and checklist items) and deadlines whose warning color has started \u2014 with a Done button on each. Each part lists 20 at first, with a button to show all of them, and Not now puts one aside until you next open focus mode. Press Ctrl+Shift+F again or click "Exit focus mode" to go back.',
    category: 'tips-shortcuts',
    feature: 'focusMode',
    keywords: ['focus mode', 'distraction free', 'one at a time', 'work through'],
  },
  // Deadlines: kinds, days off, extensions, reminders (W16, P2)
  {
    id: 'dl-kinds',
    question: 'What kinds of deadlines can Pulse work out?',
    answer: 'Click the ⋯ on a date column\'s header, choose "Deadline rule" and pick a rule, or make a new one. Under "How is this deadline worked out?" pick one of six: after the date in this column (every 30 days, 6 months, a year); from another date (45 days after the referral date, 60 days before a lease ends); on fixed dates (every March 31, or quarterly on the 15th); by usage (every 5,000 miles or 6 months, whichever comes first); a limited number of visits (12 sessions until an authorization ends); or a series of steps (a 30-day review, a 90-day review, then every year). The preview at the bottom shows what the rule says for one of your {record:many} before you save. "Only when…" (under "More settings") makes a deadline apply only while, say, Status is Active.',
    category: 'dashboard-deadlines',
  },
  {
    id: 'dl-days-off',
    question: 'Can a deadline count working days only, or skip holidays?',
    answer: 'Yes. In a deadline rule, open "More settings", then under "If it lands on a weekend or day off" choose whether the due date stays, moves to the working day before, or moves to the next one. A rule counted in "working days" (like 10 school days before) skips weekends and days off as it counts. Set your weekend and days off in Settings > Deadlines & reminders > Days off, where you can add a single day, a break such as a school vacation, or the US federal holidays for this year or next.',
    category: 'dashboard-deadlines',
    keywords: ['business days', 'holidays', 'weekend', 'school days'],
  },
  {
    id: 'dl-extend',
    question: 'How do I give more time on a deadline?',
    answer: 'On the dashboard or on the {record}\'s page, click "Extend…" next to the deadline, choose the new date and say why. The reason goes in the {activityLog} and the audit trail, and the {Requirement:many} summary counts extensions given that month. The extension lasts until the date it extended changes, which starts a new cycle. "Remove extension" takes it back, and Undo works too.',
    category: 'dashboard-deadlines',
  },
  {
    id: 'dl-reminders',
    question: 'Can Pulse remind me each morning?',
    answer: 'Yes. In Settings > Deadlines & reminders > Reminders, turn on "Desktop notification at a set time" and choose a time. While Pulse is open and unlocked, you get a notification like "3 due today, 1 overdue". It never shows names. Clicking it opens the dashboard. If nothing appears, click "Send a test reminder" and check that notifications are allowed for Pulse in your computer\'s settings.',
    category: 'dashboard-deadlines',
    feature: 'notifications',
  },

  // Linking, the board, documents, dashboard cards, number charts (W16, P3)
  {
    id: 'links-setup',
    question: 'How do I connect two {list:many}, like customers and their vehicles?',
    answer: 'Click "Add column" in the toolbar and choose "Link to another {list}…". Pick the other {list} (or make a new one right there), check the names for each side (for example "Owner" on vehicles and "Vehicles" on customers), and say how many each can have. Then press Enter or double-click a link cell to search the other {list} and link one, or type a new name to add it there. Each {record}\'s page has a "Linked" section showing both directions, with any overdue deadlines of the linked {record:many}.',
    category: 'caseload-grid',
    feature: 'links',
  },
  {
    id: 'board-view',
    question: 'How do I see my {list} as a board?',
    answer: 'Click "Board" next to "Table" in the toolbar. If your {list} doesn\'t have lanes yet, Pulse offers to add a Stage column or turn an existing dropdown column into lanes in one click. You can also click the ⋯ on any dropdown or status column and choose "Set up board lanes…". On the board, drag a card to another stage, or use "Move to…" or Ctrl+Shift+Left or Right to move it. Cards show how long they\'ve been in their stage, and filters and search work as in the table.',
    category: 'caseload-grid',
    feature: 'stages',
  },
  {
    id: 'board-on-enter',
    question: 'Can moving to a stage do something automatically?',
    answer: 'Yes. In the stage settings, open "When moved here…" for a stage. Pulse can add a checklist, fill in today\'s date in a date column (which can start a deadline), and log {activity:many} like "Moved to Ready". One Undo puts it all back. The dashboard\'s {Stage:many} card shows how many are in each stage and who has waited longest.',
    category: 'caseload-grid',
    feature: 'stages',
  },
  {
    id: 'docs-batch',
    question: 'How do I print letters or address labels for many at once?',
    answer: 'Select {record:many} in the {list} and click "Letters and labels…", or choose "Letters and labels…" in the More menu. Make one PDF with a document for each, either everyone you selected, everyone with a deadline due in a date range, or everyone in the {list}. Documents can be full pages or 4×6 postcards, two per sheet. Address labels print on Avery 5160 or 5163 sheets. In a document template, "Insert a detail" adds any column, a deadline\'s due date, or a column of a linked {record}.',
    category: 'snippets-templates',
    feature: 'letters',
  },
  {
    id: 'dash-customize',
    question: 'Can I choose what the dashboard shows?',
    answer: 'Yes. Click "Customize" at the top of the dashboard. Tick the cards you want and use the arrows to put them in order: summary counts, what\'s due, today on the calendar, {requirement:many}, {stage:many}, missing information, due for service, running low on visits, recent {activity:many} and recently archived {record:many}. Reports you show on the dashboard and cards a template file added are listed too. Cards for features that are turned off aren\'t listed.',
    category: 'dashboard-deadlines',
  },
  {
    id: 'profile-number-chart',
    question: 'Can I see a number change over time, like scores?',
    answer: 'Yes. On {a record}\'s page, a number or currency column that has changed shows a small line next to its value. Click it for a chart of every value and date, starting from the first one entered.',
    category: 'client-profiles',
  },

  // Appointments, the calendar, forms (W16, P4)
  {
    id: 'cal-overview',
    question: 'What does the calendar show?',
    answer: 'Click "Calendar" in the sidebar. It shows deadlines, follow-ups and tasks, and {appointment:many} when they\'re turned on, by month, week, day or as a list (Agenda). Use the chips at the top to show or hide each kind. Click a deadline to open its {record}. Keys: arrows move between days, Enter opens a day, T jumps to today, and M, W, D and A switch views.',
    category: 'dashboard-deadlines',
  },
  {
    id: 'appt-schedule',
    question: 'How do I schedule {appointment:many}, including repeating ones?',
    answer: 'On the calendar, click "Add…" and choose {Appointment}, click an empty time in the week or day view, or press N. On {a record}\'s page, use "Schedule {a appointment}". Choose who it\'s with, the date and time, and where. Under "Repeats", pick daily, weekly on chosen days, or monthly, and when it ends: on a date, after a number of times, or on a date in one of the {record}\'s columns, such as when an authorization ends. Drag {a appointment} in the week view to move it, or drag its bottom edge to change its length. For repeating ones, Pulse asks whether to change only this one, this and the following ones, or all of them.',
    category: 'dashboard-deadlines',
    feature: 'appointments',
  },
  {
    id: 'appt-done',
    question: 'What happens when I mark {a appointment} done?',
    answer: 'Pulse writes {a activity} on the {record}, of the kind you chose for the {appointment} (a visit if none), dated the day it happened. It counts toward {requirement:many} and visit limits, and its length is recorded as minutes when you track time. No-show and Cancel are logged too if you have those kinds of {activity:many}. Undo puts everything back. The dashboard\'s Today card has quick Done and No-show buttons.',
    category: 'dashboard-deadlines',
    feature: 'appointments',
  },
  {
    id: 'forms-make',
    question: 'How do I make a form for adding or updating {record:many}?',
    answer: 'Open the menu next to {a list} in the sidebar and choose "Forms…", then "New form". Add the columns you want, section headings, and questions whose answers go into {a activity}. Give each a label, help text, and mark which are required. Then use "Use a form" in the toolbar to add {a record}, or the form buttons on {a record}\'s page to update it. "Print blank" makes a paper version with lines and checkboxes, and "Print filled" prints the saved answers for signing.',
    category: 'caseload-grid',
    feature: 'forms',
  },
  {
    id: 'forms-linked',
    question: 'Can a form also update a linked {record}, or start from {a record}\'s page?',
    answer: 'Yes, once the {list} has a link to another {list}. In the form builder, open a question\'s "Also update a linked {record}" and pick the link, the column at the other end, and whether to copy the answer there, keep the later date, take an amount off or add an amount on. Saving the form then changes that linked {record} too, and Undo puts both back. To start a form for something new from {a record}\'s page, open its Linked section, click "New", and choose a form under "Or use a form". The new {record} is added already linked, with any other links it can fill in ahead of time.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Files, the report builder, background mode (W16, P5)
  {
    id: 'files-add',
    question: 'How do I keep documents and photos with {a record}?',
    answer: 'On {a record}\'s page, open the Files section and click "Add files…", or drag files from your computer onto it. To attach a file to {a activity}, click the paperclip under it. You can add PDFs, pictures (PNG, JPEG, GIF, WebP, HEIC), Word, Excel and PowerPoint files, OpenDocument text and spreadsheets, plain text, CSV and RTF files, up to 15 MB each and 50 at a time; programs, scripts, zip files and web pages are refused, whatever their name says. A file that is already on the {record} asks before it is added again. Click a file to open it; the buttons beside it save a copy somewhere else, rename it or give it a description, or remove it (Undo on the message brings it back). To see how many files each {record} has in the {list}, add a column of the type "Files (how many)".',
    category: 'client-profiles',
    feature: 'attachments',
  },
  {
    id: 'files-safety',
    question: 'Are attached files safe? What about files I open?',
    answer: 'Files are stored inside your encrypted Pulse data, so they\'re protected by your password and included in your backups. When you open one, Pulse puts a temporary copy in your computer\'s temporary files folder (not with your Pulse data, so a synced folder never uploads it), readable only by your account, so another program can show it. That copy is deleted after a few minutes, and always when Pulse locks or closes (if the other program still has it open, it goes the next time Pulse locks or starts), though the program that shows the file may keep its own copy or a recent-files entry. Changes you make in that program aren\'t saved back into Pulse: save them as a new file and add it. A copy you save with "Save a copy" is not encrypted, so keep it somewhere safe. A template file made with "Save my setup as a template file…" never holds files. The handoff packet lists {a record}\'s files and can include pictures as pages.',
    category: 'security-backups',
    feature: 'attachments',
  },
  {
    id: 'files-room',
    question: 'How much room can files use, and how do I clear them out?',
    answer: 'Settings → Data → Files shows how many files you have and how much room they use, and lets you set the limit (1,000 MB unless you change it). The room counts files in the Trash, and the files of {record:many} in the Trash, until they are deleted for good. Removed files go to the Trash, where you can restore them or delete them for good; they\'re deleted for good after 30 days. "Remove files in the Trash now" frees the room straight away, after asking, since it can\'t be undone. Files are part of every backup, so a lot of them makes backups bigger and slower. CSV exports don\'t include files.',
    category: 'security-backups',
    feature: 'attachments',
  },
  {
    id: 'reports-build',
    question: 'How do I use reports?',
    answer: 'A report answers a question about your work, like how many {record:many} are at each stage, how busy each month was, or what is overdue. Click "Reports" in the sidebar: your reports are shown as cards, each saying what it answers with a glance at the answer. A template file someone gave you may come with a few ready-made reports. Click a card to see the whole answer, change it, export it as a PDF or CSV, or pin it to the dashboard. To ask your own question, click "New report" and either pick one of the common reports at the top or go through the four steps: which list and what to count, only some of them (optional), split into lines by stage, month or a column (optional), and which numbers to show. A sentence above the preview says in plain words what the report is counting, and split reports are drawn as bars too. Save it to keep it; it suggests a name if you don\'t type one.',
    category: 'import-export',
  },
  {
    id: 'reports-pin',
    question: 'Can a report show on my dashboard?',
    answer: 'Yes. Click "Show on dashboard" on any report (a new one is saved first). The dashboard shows its first 10 lines as a card, with Open to see the whole report and Unpin to take it off. Deleting a report also takes it off the dashboard; Undo on the message puts the report back.',
    category: 'dashboard-deadlines',
  },
  {
    id: 'background-mode',
    question: 'Can Pulse remind me about things when its window is closed?',
    answer: 'Yes. In Settings → Deadlines & reminders, turn on "Keep Pulse running in the background". Closing the window then backs up and locks Pulse, and it keeps running next to the clock, where you can open it, lock it or quit. While it\'s locked, reminders show only counts and times, never names. You can also turn on "Open Pulse when I sign in" (Windows and Mac) so it starts in the tray. Until you unlock it once after the computer starts, Pulse can\'t see your data: at your daily reminder time it only says to unlock, and counts and appointment reminders begin after that.',
    category: 'tips-shortcuts',
  },
  // ── Updating a setup from a newer template file (6c) ──
  {
    id: 'gs-template-update',
    question: 'I got a newer version of my template file. Will it change my data?',
    answer: 'No. Open the file with "Open a template file…" in Settings > Words & features. If your setup came from an earlier version of it, Pulse offers "Update this setup…". Before anything changes it lists, {list} by {list}, what will be added or updated, what it leaves alone because you changed it yourself, and anything it couldn\'t match. An update only adds or adjusts the setup: new {list:many}, columns, choices, deadline rules, forms, letters, reports and checklists. It never deletes or renames anything and never touches your {record:many}, {activity:many}, files, links or dates. A letter, checklist, report or form you reworded stays yours, and the new version is added beside it with "(updated)" after its name. For a deadline rule or column you changed, switch on "Use the template\'s version instead" if you want the new one. Pulse makes a backup first and says where it is, and "Undo the update" puts your setup back exactly as it was. Settings > About shows which version your setup is at and when it was last updated. If your setup is older than this feature, Pulse matches your {list:many} and columns by their names and shows the matches first.',
    category: 'getting-started',
    keywords: ['update template', 'new version', 'template file', '.pulse', 'upgrade setup'],
  },
  // ── A second place for backups (6d) ──
  {
    id: 'backup-second-place',
    question: 'How do I keep a copy of my {record:many} somewhere other than this computer?',
    answer: 'Choose "A second place for backups" in Settings > Backup (it\'s also offered when you finish setting up): a folder on a USB drive, or a folder that Mega, Dropbox, Google Drive or OneDrive already keeps in sync on this computer. Click "Choose a folder…". Pulse copies a backup there straight away, then once a day while it\'s open and every time you click "Back up now…", checks each copy opens, and keeps the newest 10 of its own copies (it never deletes anything else in the folder, even a file named like one of its copies). Pulse itself never goes on the internet: it only saves files into the folder, and your sync service does the rest. Each copy is encrypted, so nobody can read it without your Pulse password or recovery key. A copy can only be as safe as your password, since someone who has the file can keep guessing: use a long one, and keep the recovery key on paper somewhere other than next to the computer. The dashboard says when the last copy outside this computer was made, and reminds you, with one button, when there isn\'t one, the drive isn\'t plugged in, or the last copy is older than your reminder days; "Remind me in 3 days" puts it off. "Test my backup" asks for your password or recovery key and opens the newest copy the way a new computer would, then counts what is in it without changing anything, and "Print the backup plan" saves one page to keep on paper with what to do on a new computer.',
    category: 'security-backups',
    keywords: ['usb', 'dropbox', 'google drive', 'onedrive', 'mega', 'cloud', 'offsite', 'second copy', 'test backup', 'backup plan'],
  },

  // A form adds to a linked record's number (app features 2026-11, feature 1)
  {
    id: 'forms-add-on',
    question: 'Can a form add an amount to a number on a linked {record}?',
    answer: 'Yes. In the form builder, open the amount question\'s "Also update a linked {record}", pick the link and a number or money column at the other end, and choose "Add this amount on". When the form is saved with an amount above 0, that amount is added to the linked {record}\'s number (a blank one counts as 0). It is added once, when the amount is first entered; changing the entry later through the form doesn\'t add it again. Undo takes it back off.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // A form moves a linked record along its board (app features 2026-11, feature 2)
  {
    id: 'forms-move-linked',
    question: 'Can a form move a linked {record} to another stage?',
    answer: 'Yes, when the {list} at the other end of a link has stages. In the form builder, open "Also move a linked {record}" on the right, choose the link to follow, and pick the stage under "Also move the linked {record} to". To move it only from certain stages, tick them under "Only when it is now in". When the form adds {a record}, the linked {record} moves as if you had dragged it there on the board: the stage\'s date is filled in, its checklist is added and the change is noted. It doesn\'t move when it is already in that stage. Under "When to do it" you choose whether it moves only when the form adds {a record}, also the first time the form is saved on {a record} already there, or every time. Undo puts it back where it was, with everything the move added.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // A deadline rule reads how often from a column on the record (app features 2026-11, feature 3)
  {
    id: 'rule-every-column',
    question: 'Can each {record} have its own "how often" for a deadline?',
    answer: 'Yes. Add a number column for it (for example how many months or years between visits). Then edit the deadline rule, keep "After the date in this column", choose how often it is due when that number is blank, and tick "Each {record} can say how often, in a number column". Pick the number column and whether it counts days, weeks, months or years. A Calculated column, or a summary that counts or adds up linked {record:many}, can be the number too. With 2 there, {a record} is due 2 of those after its date; one with the number blank, zero or not a number uses the rule\'s own choice. Changing the number re-times that {record}\'s deadline straight away, and Done starts its next one on its own schedule.',
    category: 'dashboard-deadlines',
  },

  // Reports: any number of days, columns one link away, deadlines over several lists, match any (app features 2026-11, feature 4)
  {
    id: 'reports-days-links-lists',
    question: 'Can a report cover the next 60 days, show a linked {record}\'s column, or count deadlines from several {list:many}?',
    answer: 'Yes. Under Dates, choose "Next … days (you choose)" or "Last … days (you choose)" and type how many days, from 1 to 730; today counts. A report can also show, filter by and split by the columns of the {record} at the other end of a link, when each line has only one there (a job\'s customer, say): they are listed under "Linked" and the link\'s name. A link where a line can have several isn\'t offered, and the report says why. To count deadlines from several {list:many} at once, choose Deadlines under "What do you want to count?" and tick the other {list:many} under "Also count deadlines from"; the {list} then becomes a column you can show, filter or split by.',
    category: 'import-export',
  },
  {
    id: 'reports-match-any',
    question: 'Can a report find {record:many} where any one of several things is true?',
    answer: 'Yes. Add two or more filters, then choose "Match any of these" above them. A line is then counted when at least one filter is true: for example, everyone whose medical date, licence date or yearly review is blank. "Match all of these" (the usual) counts a line only when every filter is true. The sentence above the preview, the report\'s card and its PDF say which one it uses.',
    category: 'import-export',
  },

  // Worked-out columns: summary of linked records
  {
    id: 'column-summary',
    question: 'Can a column count or add up the {record:many} linked to each one?',
    answer: 'Yes, once the {list} has a link to another {list}. Click "Add a column", choose the type "Summary of linked {record:many}", then pick the link and what to show: how many there are, the total of a number or money column, or the earliest or latest date. Turn on "Count only some of them" to count only those whose dropdown, status or checkbox is (or isn\'t) one you pick, and "Only those in a period" to count only dates this month, this year, or the last or next so many days. Pulse works it out again every time you look, so it\'s always up to date; archived {record:many} and those in the Trash don\'t count. Nobody types into it. Point at a cell to see how it\'s worked out, or choose "How it\'s worked out…" in the column\'s menu to change it. A summary that shows a date can have a deadline rule, so a covered-through date turns red when the earliest expiry passes, and a limited number rule can count from a summary instead of {activity:many}. Summaries show in reports, letters, exports and forms, and travel in template files.',
    category: 'caseload-grid',
    feature: 'links',
  },

  // Worked-out columns: calculated
  {
    id: 'column-calculated',
    question: 'Can a column work a number out from other columns?',
    answer: 'Yes. Click "Add a column" and choose "Calculated". In "Work out", type the calculation using the names of number, money, date and summary columns, numbers, + − × ÷ and brackets, for example (This reading − Last reading) × Rate; "Put in a column" adds a name for you. Taking one date away from another gives the days between them. Pulse checks it as you type and says what\'s wrong in plain words. Choose "Show it as" a number (with how many decimal places) or money. The value is worked out again whenever something it uses changes, and stays blank while one of them is blank or it would divide by zero. If a column it uses is deleted, its header shows a warning; choose "How it\'s worked out…" to fix it. A calculation can\'t use itself, even through other calculations.',
    category: 'caseload-grid',
  },

  // Our year starts in (an organization's own year)
  {
    id: 'reports-our-year',
    question: 'Our year starts in July. Can reports count by that year instead of January to December?',
    answer: 'Yes. Go to Settings > Appearance, open "More settings" and choose the month under "Our year starts in". Reports then split by year and by quarter from that month, labelled with the months they cover (Jul 2026 – Jun 2027, Q1 (Jul – Sep 2026)), and "This year", "Last year", "Year to date" and "This quarter" follow it too; so do "this year" in summary columns, the sentence above a report\'s preview, its card, its PDF and its CSV. Months, weeks and days don\'t change. A template file can suggest the month: it is used when you set up a new workspace with it, and otherwise left as you chose. "Save my setup as a template file…" keeps it, along with your saved reports (up to 20) and the template\'s help tips.',
    category: 'import-export',
  },

  // Forms, second round 1: a form moves the record it is filled in on, and on a record already saved
  {
    id: 'forms-move-this-record',
    question: 'Can a form move the {record} it is filled in on to another stage?',
    answer: 'Yes, when the {list} has stages and the stage itself isn\'t a question on the form. In the form builder, open "Also move this {record}" on the right and pick the stage. Under "When to do it" choose "Only when the form adds {a record}", "When the form adds {a record}, or the first time it is saved on one" (the usual for a new move: a form filled in on {a record} already there moves it the first time, not again on later saves), or "Every time the form is saved". The move is the same as dragging the card on the board: the stage\'s date, checklist and {activity} come with it. The form says what it will do before you save, and Undo puts it back.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 2: a move that depends on an answer
  {
    id: 'forms-move-only-when',
    question: 'Can a form move {a record} only when a certain answer is given?',
    answer: 'Yes. In "Also move this {record}" or "Also move a linked {record}", choose a question under "Only when" (a dropdown, status or checkbox question on the same form) and tick the answers that should move it, for example only when the result is Not qualified. With any other answer nothing moves. If that question is later taken off the form or its answer no longer exists, the move is left off rather than happening every time.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 3: add on and take off on this record
  {
    id: 'forms-also-this-record',
    question: 'Can a form add an amount to another column of the same {record}?',
    answer: 'Yes. In the form builder, open the amount question\'s "Also update this {record}", choose the column under "Column on this {record} to update" and "Add this amount on" or "Take this amount off" under "What to do there" (copying and keeping the later date work too). The column must not be a question on the same form. As with a linked {record}, an amount is added or taken off once, when it is first entered, and Undo puts it back.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 4: one answer to several places
  {
    id: 'forms-also-several',
    question: 'Can one answer on a form update more than one column?',
    answer: 'Yes. Once one place is set under "Also update a linked {record}" or "Also update this {record}", click "Add another place for this answer" and set the next one, for example a reading copied to both a current reading column and a last-service reading column. Each place can have its own way of updating and its own "Only when". Undo puts every one back.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 5: an "also" that depends on an answer
  {
    id: 'forms-also-only-when',
    question: 'Can a form pass an answer on only when another answer says so?',
    answer: 'Yes. When a question\'s "Also update a linked {record}" or "Also update this {record}" is set, choose a question under "Only when" and tick the answers that allow it, for example move the test date on only when the result is Passed. If the answer changes to one of those later, saving the form passes the answer on then.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 6: a question starts from a value on the linked record
  {
    id: 'forms-start-from-linked',
    question: 'Can a form question start with a value from the linked {record}?',
    answer: 'Yes. In the form builder, open the question\'s "Start this from a linked {record}", choose the link and the column to start from; summary and calculated columns can be used too. When the form is opened from that {record}, or the {record} is picked on the form, the box fills in with its value, which the person can change. It only fills an empty box, never over something typed, and only when exactly one {record} is linked.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 7: fixed or limited dropdown answers
  {
    id: 'forms-fix-or-limit',
    question: 'Can a form always save the same dropdown answer, or offer only some choices?',
    answer: 'Yes. On a dropdown or status question, open "Fix or limit the answer". Choose "Always the same answer" and the answer to save: the question isn\'t shown and that answer is saved every time. Or choose "Only some of its choices" and tick the ones to offer: the others aren\'t in the list on that form (a value {a record} already has stays). The column itself keeps all its choices everywhere else.',
    category: 'caseload-grid',
    feature: 'forms',
  },

  // Forms, second round 8: empty columns on the linked record
  {
    id: 'forms-empty-linked',
    question: 'Can a form empty columns on the linked {record}?',
    answer: 'Yes. In the form builder, open "Also empty columns on a linked {record}", choose the link and tick the columns to empty; a link column there can be ticked too, which takes its links away. Summary and calculated columns and the stage can\'t be emptied this way. Each column is emptied as if it were cleared by hand, so its change history and {activity:many} are kept and its deadline updates. Choose under "When to do it" when it happens. Undo puts every value and link back.',
    category: 'caseload-grid',
    feature: 'forms',
  },
  // Deadline rules: due while something is missing (app features 2026-11, second round)
  {
    id: 'rule-missing',
    question: 'Can a deadline show something nobody has entered yet, like a missing certificate?',
    answer: 'Yes. Open the column\'s "Deadline rule…" and choose "Due while this is empty". Each {record} then shows as overdue from the day it was added, on the {list}, the dashboard, the calendar, the briefing and in reports, until someone fills the column in; then it goes away by itself. To give some time first, type a number after "Allow" and choose whether the days count from the day it was added or from a date column (a hire date, say). On a summary column that counts linked {record:many}, choose "fewer than" and how many are needed, so any {record} with nothing linked is overdue too. "Only when…" works as on any rule, so nothing shows once someone has left. The deadline\'s card says "Missing:" and the column\'s name; Done isn\'t offered, because entering it is what clears it, but Extend… still gives more time.',
    category: 'dashboard-deadlines',
  },
  // Usage rules: how much use and the time limit from each record (second round)
  {
    id: 'rule-meter-columns',
    question: 'Can each {record} have its own service interval, like every 3,000 or every 5,000 miles?',
    answer: 'Yes. In the column\'s "Deadline rule…", choose "By usage" and fill in the rule\'s own numbers as usual. Then tick "Each {record} can say how much use, in a number column" and pick the number column, and, if the time limit differs too, "Each {record} can say its time limit, in a number column" with its unit. Each {record} with a number there is due by its own numbers; one with that column blank, zero or not a number uses the rule\'s. Whichever comes first, the use or the time, is still what counts.',
    category: 'dashboard-deadlines',
  },
  // Summary columns: two conditions, between two dates of the record, the most recent value, own notes (second round)
  {
    id: 'column-summary-more',
    question: 'Can a summary column use two conditions, count between two of each {record}\'s own dates, show the latest reading, or count its {activity:many}?',
    answer: 'Yes, in "How it\'s worked out…" for a "Summary of linked {record:many}" column. After "Count only some of them", turn on "And also where" to add a second choice: only the linked {record:many} that match both count (policies of this coverage that are not Replaced). Under "Only those in a period", choose "Between two dates of this one" and pick "From this one\'s" and "To this one\'s" date columns: only linked {record:many} dated between them count, and a blank date leaves that end open. Under Show, "A value from the most recent one" shows a column of the linked {record} with the latest date you choose in "The most recent by" (the last meter reading, say). And under "Linked through", choose this {record}\'s own {activity:many} to count the {activity:many} of the kinds you tick, in a period if you like (lessons used between bought-on and use-by). Archived {record:many}, those in the Trash and voided {activity:many} never count.',
    category: 'caseload-grid',
  },
  // Calculated columns: treat a blank as 0, and Today (second round)
  {
    id: 'column-calculated-today',
    question: 'Can a calculation count a blank as 0, or work out how many days late something is?',
    answer: 'Yes. In a "Calculated" column\'s settings, turn on "Treat a blank as 0" so a blank number it uses counts as 0 (a total of optional charges still adds up); off, it stays blank until everything it uses is filled in. A blank date still leaves it blank. To work with today\'s date, type Today or click the Today button: Today − Due date gives the days late, and Due date − Today the days until. It\'s worked out for the day you look, so it changes by itself each day. A report can then split it into ranges: under "Split into lines by…", choose the column and type where to split, such as 30, 60, 90, to get 30 or less, 31 to 60, 61 to 90 and 91 or more.',
    category: 'caseload-grid',
  },
  // Reports: and any of these; overdue and the next N days (second round)
  {
    id: 'reports-any-of-overdue',
    question: 'Can a report find {record:many} that match some things and also any one of several others, or include what is already overdue?',
    answer: 'Yes. Add the filters every line must match, then click "Also any of these" and add the others: a line is counted only when it matches all of the first ones and at least one of the second (active drivers with any paper missing). A saved report with one group of filters works as before. For deadlines and appointments, the date range "Overdue and the next … days (you choose)" counts everything already late as well as what is due in the days you type, where "Next … days" starts today.',
    category: 'import-export',
  },
  // Letters: a limited number's progress (second round)
  {
    id: 'letter-limited-number',
    question: 'Can a letter say how many visits or lessons are used and how many are left?',
    answer: 'Yes, for a column whose deadline rule is "A limited number of {activity:many}". In the letter, type {{used:Column name}} for how many are used out of how many allowed (6 of 10) and {{left:Column name}} for how many are left (4), with the column\'s own name. They are offered with the columns you can put in a letter, and so are summary and calculated columns. They are blank while the column\'s start or end date or its limit isn\'t filled in. A letter that uses them is offered for the {list} that has that column.',
    category: 'snippets-templates',
  },
  // Deadline rules: days before or after from a column; only when a number; two only-when tests (second round)
  {
    id: 'rule-only-when-more',
    question: 'Can a notice period differ per {record}, or a reminder apply only when an amount is above 0 and a status is set?',
    answer: 'Yes. In a "From another date" rule, tick "Each {record} can say how many, in a number column" and choose the column: each {record} is due that many days (or months) before or after its date, and one with that column blank uses the rule\'s own number. Under "Only when…", a number, money, summary or calculated column can be tested with "is above", "is at least", "is below", "is at most" or "is exactly" and a number (only when Rent owed is above 0), and a date column with "has a date" or "is empty" (only once the notice was mailed). Tick "And also…" to add a second test: the rule applies only when both are true. When a column it tests is blank, the deadline still counts and says the column is blank, unless the test is "is empty" or "has a date".',
    category: 'dashboard-deadlines',
  },
  // Letters: a table of linked records (statements, invoices, ledgers)
  {
    id: 'letter-table-linked',
    question: 'Can a letter list the {record:many} linked to one, like a statement of charges with a total?',
    answer: 'Yes, once the {list} has a link to the {list} that holds them. In Letters, edit a template and click "Insert a table…". Choose the link under "List the {record:many} linked through", tick the "Columns to show" (summary and calculated columns too), and if you like: "Only include those where" (a dropdown, status or checkbox is or isn\'t something, or a number is more or less than one), "Which dates" (this month, last month, this year as your year runs, the last so many days, or between two dates of the {record}), the order by a date, totals, "Add a running total column" for a balance, and "Lines under the table" taken from the {record} such as "Amount due". The preview fills it in for a real {record}. Those in the Trash are left out; archived {record:many} are too, except in a table with a running total or a balance carried forward, where they still count. When there is nothing to list the letter says your sentence from "When there\'s nothing to list, say" instead of an empty table. On screen and when copied the table is lined up as text; "Save as PDF…" and "Make letters for many…" print it as a real table that carries on over pages with its headings repeated. It is written into the letter as {{table: …}} by names, so it travels in template files.',
    category: 'import-export',
  },
  // Export for your bookkeeper (a file for their software to import)
  {
    id: 'export-bookkeeper',
    question: 'Can I give my bookkeeper the payments and charges in a file their software imports?',
    answer: 'Yes, from {a list} with a date column and an amount. Open "More" above the {list} and choose "Export for your bookkeeper…". Under "Where it\'s going" choose QuickBooks Online (bank transactions with 3 or 4 columns, or invoices) or "Any accountant: plain CSV". Choose "Which dates" (this month, last month, this year as your year runs, or dates you choose), then "Match the columns": Pulse guesses which column is the date, the money, who it was from or to, what it was for, a reference and a category, and you can change any of them. Tick "These amounts are money paid out" for {a list} of bills. The first lines show exactly as they will be written, with what was left out and why, and Pulse says in plain words when the {list} can\'t give what a format needs. Archived {record:many}, those in the Trash and sample {record:many} are left out. Type a name under "Keep these choices as" and next month they are filled in when you open it: "Save the file…" and you are done. It is a file for your bookkeeper to import and check, not a tax return or a set of books, and nothing is sent anywhere. Template files can carry these choices too.',
    category: 'import-export',
  },
  // Renames that follow: letters, reports, rules and forms keep working after a rename
  {
    id: 'rename-follows',
    question: 'If I rename a column, a link or a choice, do my letters and reports still work?',
    answer: 'Yes. Renaming a column, a link, {a list}, a choice, {a stage} or a type of {activity} changes the old name everywhere it is used by name, in the same step: placeholders in letters such as {{field:Paid through}}, {{linked:…}} and tables, report filters, deadline rules\' "only when", forms\' answers and moves, saved views and filters, groupings, color rules, the board\'s moves by themselves, and your setup\'s own help topics that point at it. A letter written for another {list} that has its own column with the same name is left alone. When a letter could mean either, Pulse lists it and asks: "Fix them" makes it use the new name, "Leave them" keeps it as it is. Letters with {{dob}}, {{age}} or {{medicaid_cin}} find their column by “birth”, “DOB”, “Medicaid” or “CIN” in its name: if a rename takes that away, Pulse lists the letter, and "Fix them" makes {{dob}} and {{medicaid_cin}} name the column ({{age}} needs the name kept). Undo puts everything back, fixes included. Renaming a choice still asks whether to change the {record:many} that hold it.',
    category: 'caseload-grid',
  },
  // A column's description, shown and editable
  {
    id: 'column-description',
    question: 'Can I write down what a column is for, so others know what to put in it?',
    answer: 'Yes. Open the column\'s menu, choose "Column settings…" and type a sentence under "What this column is for". It shows when you point at the column\'s name or reach it with Tab (and is read out by a screen reader), under the value on each {record}\'s page, and on forms when the question has no help of its own. "Save my setup as a template file…" keeps it, and a template file can bring one.',
    category: 'caseload-grid',
  },
  // A column's default value, editable
  {
    id: 'column-default',
    question: 'Can new {record:many} start with a value already filled in, like today\'s date or a status?',
    answer: 'Yes. In the column\'s "Column settings…", choose a value under "Start new {record:many} with": for a date, the day it\'s added; for a dropdown or status, one of its choices; for a checkbox, ticked; for a number or text, type it. Every {record} added in the {list}, from another {record}\'s page or with a form starts with it, and you can change it like any value. It never replaces a value already there. A new {record} that holds only these values still counts as empty, so leaving it without typing anything removes it as before. Summary and calculated columns are worked out, so they can\'t have one.',
    category: 'caseload-grid',
  },
  // A record moves along its board by itself (6b-3)
  {
    id: 'stage-moves-by-itself',
    question: 'Can {a record} move to another {stage} by itself, like a unit going to Past due when its rent is late?',
    answer: 'Yes, on {a list} with a board. In a date column\'s deadline rule, under "Move on the board by itself", choose {a stage} in "When this becomes overdue, move the {record} to" and tick the {stage:many} under "Only when it is now in" (a rented unit moves, a vacant one doesn\'t); a rule with steps can move it as each step comes due. For the way back, open the {stage} settings and, under "Move by itself", click "Add a move": when a number, summary or calculated column reaches, goes above or goes below a number, it moves to {a stage}, only from the {stage:many} you tick (rent owed reaches 0: back to Rented). Pulse makes the move when it opens or unlocks, when the day changes, and a moment after a change is saved, exactly as a drag on the board would (the {stage}\'s checklist and date happen too), and writes {a activity} on the {record} saying why. The dashboard says how many moved since you last looked; "See what moved" lists them with an Undo each and "Undo all". Pulse moves {a record} only once for the same reason, so if you move it back yourself it stays until a new due date passes or the number crosses the line again. Archived {record:many} and those in the Trash never move; sample {record:many} do, so an example looks alive. Two moves that would send {a record} back and forth on the same number are refused when you save.',
    category: 'dashboard-deadlines',
  },
  // The next due date among linked deadlines (a summary)
  {
    id: 'column-summary-next-due',
    question: 'Can a column show the next date something is due across the linked {record:many}?',
    answer: 'Yes. Add a "Summary of linked {record:many}" column (or open "How it\'s worked out…" on one), choose the link, and under "Show" choose "The next due date of a deadline". Under "The next due date of", choose a column of the linked {list} that has a deadline rule. It shows the soonest due date among the linked {record:many}, worked out exactly as the dashboard and the deadline colors are: each {record}\'s own "how often", "only when", done dates, extensions and "due while empty". Overdue ones count; paused and finished ones, archived {record:many} and those in the Trash don\'t. Like any summary date it can have a deadline rule of its own, such as a reminder 7 days before the next due date, and it shows in reports, letters and exports.',
    category: 'caseload-grid',
  },
  // Help notes written in the app, and a template's own guide
  {
    id: 'help-note-own',
    question: 'Can I add our own instructions to the help, for the people who use this setup?',
    answer: 'Yes. Press F1, open "This setup" and click "Write a help note for this setup…". Give it a title (‘How we take a deposit’), say in a sentence what it is, and list the questions people would type to find it, one per line. Add the steps: each says what to do, what it is for and what happens next, and under "What it points at" you can choose one of your own {list:many}, columns, forms, stages or reports, so "Show me" points at it on the screen. Click "Save the help note". It is found by the help search like any answer, listed under "Your help notes", and goes into the file when you use "Save my setup as a template file…". Change or delete it there; Undo brings a deleted one back. A template file can bring a whole guide written the same way, under "Tips from your template". You can change one of those too, with the pencil beside it: it is marked "Changed by you", and when the template is updated your wording is kept and the template\'s new version is added beside it, as for a letter you changed.',
    category: 'getting-started',
  },
  // Updating a setup whose columns were renamed (6c-2)
  {
    id: 'update-renamed',
    question: 'I renamed a column. Will updating from a newer template file add it a second time?',
    answer: 'Not if you say which one it is. In "Update this setup…", what is in the template but has no match here by name is listed under "Not found by name", each with "This is the same as…": choose your renamed column (or {list}, link or form) there. Pulse may say which one it thinks it is (the same kind of column, in the same place, with the same deadline rule or asked for by the same form), with a button to say yes, but nothing is paired until you choose. A paired one keeps your name and everything in it, takes the template\'s newer settings like anything else, and the rules, forms, letters and reports from the template use your name. Pulse remembers the pairing, so the next update knows it without asking. Leave it as "Nothing here: add it as new" if it really is new.',
    category: 'getting-started',
  },
  // A dated rule also counting an empty date as missing
  {
    id: 'rule-missing-when-empty',
    question: 'Can an empty expiry date count as missing, so {a record} with no date typed in doesn\'t look fine?',
    answer: 'Yes. Open the column\'s "Deadline rule…", edit its rule and tick "Also count it as missing while the date is empty". It works on rules that count from a date: after the date in this column, from another date (there it is the date the rule counts from that must be filled in), a series of steps, and the same date every year. While the date is empty the {record} shows "Missing" and is overdue from the day it was added, or after the days you allow ("Allow" so many days from the day it was added or from another date column), on the {list}, the dashboard, the calendar, the briefing, reports, the monthly summary and exports, just as "Due while this is empty" does. There is no Done while it is missing; entering the date clears it, and "Extend…" still gives more time. "Only when…" applies exactly as it does to the rule, so {a record} the rule leaves out never shows it. If the column is also set to "Must be filled in", the gap is shown once, as the deadline, and not again in Missing information.',
    category: 'dashboard-deadlines',
  },
  // A form's emptying on this record, or only for some answers
  {
    id: 'form-clear-when',
    question: 'Can a form empty a column only for some answers, or on the {record} it is filled in on?',
    answer: 'Yes. In the form builder, "Also empty columns on this {record}" empties the columns you tick on the {record} the form is filled in on (the ones the form doesn\'t ask), and "Also empty columns on a linked {record}" does the same on the {record} at the other end of a link. Under "Only when", choose a dropdown, status or checkbox question on the form and tick the answers that should empty them: a failed exam can empty the certification date, and a payment in full can empty the sale date while a part payment leaves it. "When to do it" works as for a move. Each column is emptied as if cleared by hand (its history of changes is kept), and the whole save is one Undo step.',
    category: 'caseload-grid',
  },
  // A summary's second date limit
  {
    id: 'summary-and-within',
    question: 'My summary counts policies ending today or later. Can it leave out ones that haven\'t started yet?',
    answer: 'Yes. Open the summary column\'s "How it\'s worked out…". Keep "Only those in a period" on the end date, then turn on "And also a second date", choose the start date after "And its" and ‘today or earlier’ after "is". Only linked {record:many} whose second date is also in its limit count: today or earlier, today or later, this month, this year, or the last or next so many days. One with that date blank isn\'t counted, and archived {record:many} and those in the Trash never are. The sentence under the settings says it in words, and the count shows on the {list}, in reports, letters and exports like any summary.',
    category: 'caseload-grid',
  },
  // A letter table's column one link away
  {
    id: 'letter-table-far',
    question: 'Can a letter\'s table show, for each line, something from the {record} that line is linked to, like each job\'s property address?',
    answer: 'Yes, when that link gives each line at most one {record}. In "Insert a table…", under "Columns to show", the columns of each such link are offered below the list\'s own, under the link\'s name; tick one and the preview shows it. In the table it is written with a dot, like ‘Site.Address’, and headed by the column\'s own name, ‘Address’, or ‘Site: Address’ when another column of the table has the same name. A line with nothing linked that way, or whose linked {record} is archived or in the Trash, shows nothing there. A link that can hold several isn\'t offered, because a line wouldn\'t know which one to show.',
    category: 'snippets-templates',
  },
  // A letter table's balance carried forward
  {
    id: 'letter-table-carried',
    question: 'My statement shows one month. Can it start with the balance from before that month?',
    answer: 'Yes. In "Insert a table…", choose the month under "Which dates", tick "Add a running total column" under "Totals", then tick "Start with the balance carried forward". The table then opens with a line holding the running total of everything dated before the period, and the running total carries on from it. Type another label in the box, like ‘Opening balance’, if you prefer. Only the {record:many} the table would list count, so "Only include those where" applies to it too.',
    category: 'snippets-templates',
  },
  // Amounts a form added on or took off stay true
  {
    id: 'form-also-in-step',
    question: 'I moved a duplicate payment to the Trash. Does the balance it took money off go back up?',
    answer: 'Yes, for amounts a form added on or took off ("Add this amount on" or "Take this amount off"). Pulse remembers how much each {record} added or took, and where. Move it to the Trash and the amount is put back; restore it and it is applied again; change its amount in the {list}, on its page or by filling the form in again and the balance moves by the difference; link it to another {record} and the amount moves with it. Each correction is written in the {activity:many} of the {record} whose number changed, like ‘Balance owed went back up by $105.00: payment R-1042 was moved to the Trash’, and Undo takes it back. Copied answers are not changed back. Amounts saved before this version are left alone, and archiving doesn\'t put an amount back.',
    category: 'caseload-grid',
  },
  // A fixed date never marked done stays overdue
  {
    id: 'calendar-never-done',
    question: 'A yearly date passed and nobody marked it done. Does it still show?',
    answer: 'Yes. A rule on fixed dates (every March 1, quarterly on the 15th, the same date every year) that was never marked done stays overdue from the date it missed until someone marks it done, on the {list}, the dashboard, the calendar and in reports. Only dates after the {record} was added, and after the rule was made, count, and only the most recent one shows, so a new rule doesn\'t bring back years of old dates. Marking it done late counts for the date it missed; the next one is then due as usual.',
    category: 'dashboard-deadlines',
  },
  // "Show as missing only when…"
  {
    id: 'rule-missing-when',
    question: 'Only some {record:many} need this date. Can an empty one count as missing only for those?',
    answer: 'Yes. In the column\'s "Deadline rule…", tick "Also count it as missing while the date is empty", then "Show as missing only when…" under it, and choose the column and the answer that means the date is needed (a dropdown, status, checkbox or number, as for "Only when…"; "And also…" adds a second test). An empty date then shows "Missing" only on those {record:many}. A blank in the column you test doesn\'t count as needing it, and the rest show nothing until a date is typed in. A date that is filled in counts down as usual on every {record}. The tick is offered on usage rules too ("Also count it as missing while the current reading is empty") and on a limited number, where an empty end date is what counts as missing.',
    category: 'dashboard-deadlines',
  },
  // A summary that counts archived records too
  {
    id: 'summary-archived',
    question: 'I archived last year\'s payments and the balance went up. How do I stop that?',
    answer: 'Open the summary column\'s "How it\'s worked out…" and turn on "Also count archived {record:many}". Archived linked {record:many} then still count, so archiving a paid charge or an old payment doesn\'t change a total or a count; only moving one to the Trash takes it out. A new summary that adds up a total has it on already; summaries made before keep working as they did until you turn it on. It isn\'t offered for "The next due date of a deadline" or for counting {activity:many}.',
    category: 'caseload-grid',
  },
  // A form's move fills in the stage's date from an answer
  {
    id: 'form-move-date',
    question: 'A form moves {a record} to {a stage} that fills in a date. Can it use the date on the form instead of today?',
    answer: 'Yes. In the form builder, under "Also move this {record}" or "Also move a linked {record}", choose the {stage}, then under "Date to fill in when it moves" choose one of the form\'s date questions instead of "Today\'s date". Something done on Friday and entered on Monday then keeps Friday, and any deadline counted from that date starts from the right day. If the answer is left blank, today\'s date is used, as when you drag it there. {A stage} set to keep a date already filled in still keeps it. Undo puts the old date back.',
    category: 'caseload-grid',
  },
  // A date a form moved on goes back when its entry goes to the Trash
  {
    id: 'form-later-date-trash',
    question: 'A payment moved the paid-through date on. If I move that payment to the Trash, does the date go back?',
    answer: 'Yes, for dates a form moved on with "Keep the later date". Pulse remembers what the date was before. Move the {record} that moved it to the Trash and the date goes back to that, as long as it still holds the date this {record} set; if it has changed since (by hand, or by a later payment), it is left as it is and {a activity} on that {record} says why. Restore it from the Trash and the date goes forward again, unless it is already that date or later. Each change is written in the {activity:many} of the {record} whose date changed. Archiving changes nothing, and editing the date on the {record} afterwards doesn\'t move it.',
    category: 'caseload-grid',
  },
  // Letters: one statement from two linked lists
  {
    id: 'letter-table-two-lists',
    question: 'Charges are in one {list} and payments in another. Can one statement list both, by date, with one balance?',
    answer: 'Yes. Write the table with a ‘from’ part for each link, up to three, like {{table: from Charges, date Date, about Item, adds Amount | from Payments, date Paid on, about Method, takes off Amount | period this month | running total as Balance | carried forward}}. Each ‘from’ names the link, the date that puts its lines in order, what each line is about (if you like), the amount and whether it ‘adds’ or ‘takes off’, and last its own ‘only’, like ‘only Bounced is not ticked’. The lines are put in date order; on the same day, in the order the links are written. The table shows the date, what it is about, a column for what adds and one for what takes off, and the running balance; ‘headings Date, For, Charged, Paid’ names those columns. The period, the order, ‘total’, the running total and the balance carried forward cover both lists. Archived {record:many} still count toward the balance; those in the Trash never do. If a column or link the table names is renamed, the letter follows; if one is deleted, the letter shows the table as typed and the preview says what is missing, instead of printing a wrong number. "Details you can insert" on the Letters page shows the whole form.',
    category: 'snippets-templates',
  },
  // Letters: a table column's own heading
  {
    id: 'letter-table-headings',
    question: 'Can a column in a letter\'s table have a heading of my own?',
    answer: 'Yes. In the table\'s ‘show’ part, write ‘as’ and the heading after the column, like ‘show Date as Day, Site.Address as Property, Amount’. Columns without one keep their own name. "Insert a table…" writes the table for you; change the text in the letter afterwards to add headings.',
    category: 'snippets-templates',
  },
  // Letters: a balance carried forward that starts from a number of the record
  {
    id: 'letter-table-opening',
    question: 'Each {record} has an opening balance typed in when it was set up. Can a statement start from it?',
    answer: 'Yes. Write ‘carried forward from Opening balance’ (the name of a number or money column of the {record}) in the table, with a running total. The first line then holds that number plus everything dated before the period, if the table has one; without a period it holds just that number. A blank number counts as 0. Add ‘as Brought forward’ to name the line.',
    category: 'snippets-templates',
  },
  // Letters: "or" in a table's conditions
  {
    id: 'letter-table-or',
    question: 'Can a letter\'s table list the {record:many} where a status is one of several, or where either of two things is true?',
    answer: 'Yes. Write ‘only Status is one of Open, Part paid’ (or ‘is not one of’), or join two conditions with ‘or’, like ‘only Status is Open or Amount is more than 100’. Conditions joined by ‘and’ go in an ‘only’ of their own beside them, like ‘| only Status is Open or Status is Part paid | only Amount is more than 0’, so it is clear which goes with which.',
    category: 'snippets-templates',
  },
  // Letters: a line left out when its detail is blank or zero
  {
    id: 'letter-line-if',
    question: 'Can a letter leave out a line like ‘Sales tax: $0.00’ when there is nothing to show?',
    answer: 'Yes. Put {{if field:Sales tax}} on that line, like ‘{{if field:Sales tax}}Sales tax: {{field:Sales tax}}’. When Sales tax is blank or 0 the whole line is left out; otherwise it prints as usual and {{if …}} itself prints nothing. It works with any detail you can insert, like {{if linked:Owner.Phone}} or {{if my_phone}}. If the name inside isn\'t one Pulse knows, the line is kept and the letter warns about it, as for any detail it doesn\'t recognize.',
    category: 'snippets-templates',
  },
  // Web links in scratch notes open only after Pulse asks
  {
    id: 'web-link-ask',
    question: 'Why does Pulse ask before opening a web link in my scratch notes?',
    answer: 'A web address in {a record}\'s scratch notes (like a county office\'s or an insurer\'s page) opens in your browser when you click it, but first Pulse shows the address in full, with the website\'s name on its own line, and asks whether to open the page in your browser. Check that it\'s the site you expect, then choose Open; Cancel leaves it. Only addresses that start with https:// or http:// open. Pulse\'s own pages (like its terms) open without asking.',
    category: 'security-backups',
  },
]
