export const IPC = {
  // Grid
  GRID_GET_ALL: 'grid:get-all',
  GRID_GET: 'grid:get',
  GRID_GET_FULL: 'grid:get-full',
  GRID_CREATE: 'grid:create',
  GRID_UPDATE: 'grid:update',
  GRID_DELETE: 'grid:delete',
  GRID_REORDER: 'grid:reorder',

  // Columns
  COLUMN_CREATE: 'column:create',
  COLUMN_UPDATE: 'column:update',
  COLUMN_BATCH_UPDATE_VISIBILITY: 'column:batch-update-visibility',
  COLUMN_BATCH_UPDATE_WIDTHS: 'column:batch-update-widths',
  COLUMN_DELETE: 'column:delete',
  COLUMN_REORDER: 'column:reorder',
  COLUMN_NUMBER_EXISTING: 'column:number-existing',
  COLUMN_DEPENDENTS: 'column:dependents',
  COLUMN_SET_NAME: 'column:set-name',
  COLUMN_OPTION_USAGE: 'column:option-usage',
  COLUMN_SET_OPTIONS: 'column:set-options',
  COLUMN_TYPE_PREVIEW: 'column:type-preview',
  COLUMN_CHANGE_TYPE: 'column:change-type',
  COLUMN_CHANGE_TYPE_UNDO: 'column:change-type-undo',
  COLUMN_DELETED_LIST: 'column:deleted-list',
  COLUMN_RESTORE: 'column:restore',
  COLUMN_PURGE: 'column:purge',
  GRID_DELETED_LIST: 'grid:deleted-list',
  GRID_RESTORE: 'grid:restore',
  GRID_PURGE: 'grid:purge',

  // Rows
  ROW_CREATE: 'row:create',
  ROW_UPDATE: 'row:update',
  ROW_DELETE: 'row:delete',
  ROW_ARCHIVE: 'row:archive',
  ROW_UNARCHIVE: 'row:unarchive',
  ROW_ARCHIVE_REASON: 'row:archive-reason',
  ROW_REORDER: 'row:reorder',
  ROW_DUPLICATE: 'row:duplicate',
  ROW_BULK_ACTION: 'row:bulk-action',
  ROW_HARD_DELETE: 'row:hard-delete',
  ROW_RESTORE_DELETED: 'row:restore-deleted',
  ROW_PURGE: 'row:purge',
  ROW_GET_DELETED: 'row:get-deleted',
  /** How many records are in the Trash (the Trash shows the newest 500) */
  ROW_COUNT_DELETED: 'row:count-deleted',
  ROW_GET: 'row:get',
  /** Which list a record is on and whether it's active, archived or in the Trash (open a record from anywhere) */
  ROW_LOCATE: 'row:locate',
  ROW_TRANSFER_MANY: 'row:transfer-many',
  ROW_TRANSFER_REPLAY: 'row:transfer-replay',
  ROW_MOVE_TO_GRID: 'row:move-to-grid',
  ROW_PURGE_ALL: 'row:purge-all',
  ROW_COPY_TO_GRID: 'row:copy-to-grid',
  ROW_GET_MANUAL_CONTACTS: 'row:get-manual-contacts',
  ROW_SET_MANUAL_CONTACTS: 'row:set-manual-contacts',

  // Cells
  CELL_UPDATE: 'cell:update',
  CELL_GET_HISTORY: 'cell:get-history',
  CELL_FORMAT_SET: 'cell-format:set',
  CELL_FORMAT_BATCH_SET: 'cell-format:batch-set',

  // Sort & Filter
  SORT_UPDATE: 'sort:update',
  SAVED_FILTER_GET_ALL: 'saved-filter:get-all',
  SAVED_FILTER_CREATE: 'saved-filter:create',
  SAVED_FILTER_DELETE: 'saved-filter:delete',
  SAVED_VIEW_GET_ALL: 'saved-view:get-all',
  SAVED_VIEW_CREATE: 'saved-view:create',
  SAVED_VIEW_DELETE: 'saved-view:delete',

  // Alerts
  ALERT_RULE_GET_ALL: 'alert-rule:get-all',
  ALERT_RULE_CREATE: 'alert-rule:create',
  ALERT_RULE_UPDATE: 'alert-rule:update',
  ALERT_RULE_DELETE: 'alert-rule:delete',
  ALERT_RULE_RESTORE: 'alert-rule:restore',
  ALERT_RULE_USAGE: 'alert-rule:usage',

  // Checklists
  CHECKLIST_GET: 'checklist:get',
  CHECKLIST_CREATE_ITEM: 'checklist:create-item',
  CHECKLIST_UPDATE_ITEM: 'checklist:update-item',
  CHECKLIST_DELETE_ITEM: 'checklist:delete-item',
  CHECKLIST_APPLY_TEMPLATE: 'checklist:apply-template',
  CHECKLIST_REORDER: 'checklist:reorder',
  CHECKLIST_GET_URGENT: 'checklist:get-urgent',
  CHECKLIST_RESET_CYCLE: 'checklist:reset-cycle',
  CHECKLIST_RESTORE_ITEM: 'checklist:restore-item',
  CHECKLIST_GET_DUE: 'checklist:get-due',

  // Checklist Groups
  CHECKLIST_GROUP_GET_ALL: 'checklist:group-get-all',
  CHECKLIST_GROUP_CREATE: 'checklist:group-create',
  CHECKLIST_GROUP_UPDATE: 'checklist:group-update',
  CHECKLIST_GROUP_DELETE: 'checklist:group-delete',
  CHECKLIST_GROUP_REORDER: 'checklist:group-reorder',
  CHECKLIST_MOVE_ITEM_TO_GROUP: 'checklist:move-item-group',

  // Case Log
  CASE_LOG_GET: 'case-log:get',
  /** How many notes match (for "Showing 50 of 312") */
  CASE_LOG_COUNT: 'case-log:count',
  /** The count for the current filter plus what it hides (changes, voided notes), in one call */
  CASE_LOG_COUNTS: 'case-log:counts',
  CASE_LOG_CREATE: 'case-log:create',
  CASE_LOG_UPDATE: 'case-log:update',
  CASE_LOG_DELETE: 'case-log:delete',
  CASE_LOG_TOGGLE_PIN: 'case-log:toggle-pin',
  CASE_LOG_COMPLETE_FOLLOWUP: 'case-log:complete-followup',
  CASE_LOG_UNCOMPLETE_FOLLOWUP: 'case-log:uncomplete-followup',
  CASE_LOG_VOID: 'case-log:void',
  CASE_LOG_UNVOID: 'case-log:unvoid',
  CASE_LOG_RESTORE: 'case-log:restore',
  CASE_LOG_GET_EDITS: 'case-log:get-edits',
  CASE_LOG_SET_MEASURES: 'case-log:set-measures',
  CASE_LOG_SET_OCCURRED: 'case-log:set-occurred',
  MENU_COMMAND: 'menu:command', // push: main → renderer, arg: 'undo' | 'redo' (macOS menu bar)
  CASE_LOG_CHANGED: 'case-log:changed', // push: main → renderer, arg: rowId

  // Scrap Notes
  SCRAP_NOTE_GET: 'scrap-note:get',
  SCRAP_NOTE_UPDATE: 'scrap-note:update',
  GLOBAL_NOTE_GET: 'global-note:get',
  GLOBAL_NOTE_UPDATE: 'global-note:update',


  // Tags
  TAG_GET_ALL: 'tag:get-all',
  TAG_GET_FOR_ROW: 'tag:get-for-row',
  TAG_CREATE: 'tag:create',
  TAG_UPDATE: 'tag:update',
  TAG_DELETE: 'tag:delete',
  TAG_ASSIGN: 'tag:assign',
  TAG_UNASSIGN: 'tag:unassign',

  // Templates
  SETUP_TEMPLATE_GET_ALL: 'setup-template:get-all',
  SETUP_TEMPLATE_IMPORT: 'setup-template:import',
  SETUP_TEMPLATE_EXPORT: 'setup-template:export',
  SETUP_TEMPLATE_EXPORT_SAVED: 'setup-template:export-saved',
  SETUP_TEMPLATE_APPLY: 'setup-template:apply',
  SETUP_TEMPLATE_DELETE: 'setup-template:delete',
  CL_TEMPLATE_GET_ALL: 'cl-template:get-all',
  CL_TEMPLATE_CREATE: 'cl-template:create',
  CL_TEMPLATE_UPDATE: 'cl-template:update',
  CL_TEMPLATE_DELETE: 'cl-template:delete',
  CL_TEMPLATE_EXPORT: 'cl-template:export',
  CL_TEMPLATE_IMPORT: 'cl-template:import',
  LETTER_TEMPLATE_GET_ALL: 'letter-template:get-all',
  LETTER_TEMPLATE_CREATE: 'letter-template:create',
  LETTER_TEMPLATE_UPDATE: 'letter-template:update',
  LETTER_TEMPLATE_DELETE: 'letter-template:delete',
  LETTER_TEMPLATE_GENERATE: 'letter-template:generate',
  LETTER_TEMPLATE_FOR_RECORD: 'letter-template:for-record',
  LETTER_TEMPLATE_FOR_LIST: 'letter-template:for-list',
  PLACEHOLDER_FIELDS: 'letter-template:placeholder-fields',
  DOC_BATCH: 'documents:batch',
  DOC_BATCH_PREVIEW: 'documents:batch-preview',
  DOC_LABELS: 'documents:labels',
  LETTER_TEMPLATE_EXPORT_PDF: 'letter-template:export-pdf',

  // Snippets
  SNIPPET_GET_ALL: 'snippet:get-all',
  SNIPPET_CREATE: 'snippet:create',
  SNIPPET_UPDATE: 'snippet:update',
  SNIPPET_DELETE: 'snippet:delete',
  LIBRARY_RESTORE: 'library:restore',

  // Dashboard
  DASHBOARD_GET_ALL: 'dashboard:get-all',
  DASHBOARD_GET_DEADLINES: 'dashboard:get-deadlines',
  DASHBOARD_RECENT_ACTIVITY: 'dashboard:recent-activity',
  DASHBOARD_GET_FOLLOWUPS: 'dashboard:get-followups',
  DASHBOARD_GET_BRIEFING: 'dashboard:get-briefing',
  EXPORT_AUDIT_REPORT: 'export:audit-report',
  EXPORT_HANDOFF_PACKET: 'export:handoff-packet',
  EXPORT_ICS: 'export:ics',

  // Monthly contact requirements (per caseload)
  CONTACT_REQ_GET: 'contact-req:get',
  CONTACT_REQ_SAVE: 'contact-req:save',
  CONTACT_REQ_STATUS: 'contact-req:status',

  // Missing information report (required fields)
  MISSING_INFO_GET: 'missing-info:get',
  MISSING_INFO_EXPORT_CSV: 'missing-info:export-csv',

  // Monthly compliance summary
  COMPLIANCE_SUMMARY_GET: 'compliance:summary',
  EXPORT_COMPLIANCE_SUMMARY: 'compliance:export-summary',

  // Totals: time, mileage and your own numbers on notes
  TOTALS_GET: 'totals:get',
  TOTALS_EXPORT_CSV: 'totals:export-csv',

  // Backup (3 layers)
  BACKUP_AUTO_LIST: 'backup:auto-list',
  BACKUP_SCHEDULED_RUN_NOW: 'backup:scheduled-run-now',
  BACKUP_MANUAL_CREATE: 'backup:manual-create',
  BACKUP_RESTORE_AUTO: 'backup:restore-auto',
  BACKUP_RESTORE_FILE: 'backup:restore-file',
  BACKUP_RESTORE_OTHER: 'backup:restore-other',
  BACKUP_GET_INFO: 'backup:get-info',
  BACKUP_VERIFY: 'backup:verify',
  BACKUP_SCHEDULED_GET_CONFIG: 'backup:scheduled-get-config',
  BACKUP_SCHEDULED_SET_CONFIG: 'backup:scheduled-set-config',
  BACKUP_GET_STATUS: 'backup:get-status',
  BACKUP_VALIDATE_DESTINATION: 'backup:validate-destination',
  BACKUP_PREVIEW: 'backup:preview',

  // Export / Import
  EXPORT_CSV: 'export:csv',
  EXPORT_PDF_PROFILE: 'export:pdf-profile',
  EXPORT_PDF_GRID: 'export:pdf-grid',
  EXPORT_SUPERVISOR_REPORT: 'export:supervisor-report',
  EXPORT_PDF_CONTACT: 'export:pdf-contact',
  EXPORT_PDF_DIRECTORY: 'export:pdf-directory',
  EXPORT_ALL_CSV: 'export:all-csv',
  IMPORT_FILE: 'import:file',
  IMPORT_UNDO: 'import:undo',
  IMPORT_FILE_PREVIEW: 'import:file-preview',
  IMPORT_DETECT_COLUMNS: 'import:detect-columns',
  IMPORT_PROGRESS: 'import:progress',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_GET_ALL: 'settings:get-all',
  SETTINGS_UPDATE: 'settings:update',

  // Workspace (words and feature switches)
  WORKSPACE_GET: 'workspace:get',
  WORKSPACE_UPDATE: 'workspace:update',
  WORKSPACE_CHANGED: 'workspace:changed', // push: main → renderer, no args
  GRID_SETTINGS_UPDATE: 'grid:settings-update',

  // Note types (activity types)
  ACTIVITY_TYPE_GET_ALL: 'activity-type:get-all',
  ACTIVITY_TYPE_SAVE: 'activity-type:save',
  ACTIVITY_TYPE_ARCHIVE: 'activity-type:archive',
  ACTIVITY_TYPE_DELETE: 'activity-type:delete',
  ACTIVITY_TYPE_REORDER: 'activity-type:reorder',
  ACTIVITY_TYPES_CHANGED: 'activity-types:changed', // push: main → renderer, no args

  // Your own numbers on notes (definitions come with WORKSPACE_GET)
  MEASURE_SAVE: 'measure:save',
  MEASURE_ARCHIVE: 'measure:archive',

  // Days off for business-day deadlines (read with WORKSPACE_GET)
  HOLIDAYS_SET: 'holidays:set',

  // Deadline engine (W05)
  DEADLINES_GET: 'deadlines:get',
  GRID_DEADLINE_CONTEXT: 'deadlines:grid-context',
  DEADLINE_METER_DONE: 'deadlines:meter-done',
  DEADLINE_STEP_DONE: 'deadlines:step-done',
  DEADLINE_STEP_UNDO: 'deadlines:step-undo',
  DEADLINE_PROGRESS_REANCHOR: 'deadlines:progress-reanchor',
  DEADLINE_MARK_DONE: 'deadlines:mark-done',
  DEADLINE_MARK_DONE_UNDO: 'deadlines:mark-done-undo',
  DEADLINE_EXTEND: 'deadlines:extend',
  DEADLINE_EXTENSION_REVOKE: 'deadlines:extension-revoke',
  DEADLINE_EXTENSION_RESTORE: 'deadlines:extension-restore',

  // Linked records (W04)
  LINK_TYPE_GET_ALL: 'links:types-get-all',
  LINK_TYPE_SAVE: 'links:type-save',
  LINK_SETUP: 'links:setup',
  LINK_TYPE_DELETE: 'links:type-delete',
  LINK_TYPE_COUNT: 'links:type-count',
  RECORD_LINKS_GET: 'links:get',
  RECORD_LINK_ADD: 'links:add',
  RECORD_LINK_REPLAY: 'links:replay',
  RECORD_LINK_REMOVE: 'links:remove',
  RECORD_LINK_SEARCH: 'links:search',
  RECORD_LINK_CREATE: 'links:create-record',
  GRID_LINK_VALUES: 'links:grid-values',
  RECORD_LINKS_MOVE_CHECK: 'links:move-check',
  LINK_COUNTS_FOR_GRID: 'links:counts-for-grid',
  /** main → window: links on these records changed */
  RECORD_LINKS_CHANGED: 'links:changed',
  CARRIED_WRITTEN: 'carry:written', // push: main → renderer, arg: ids of records an amount or date a form carried was kept in step on

  // Stages and the board (W06)
  STAGE_CONFIG_SAVE: 'stages:config-save',
  STAGE_MOVE: 'stages:move',
  STAGE_UNDO: 'stages:undo',
  STAGE_DURATIONS: 'stages:durations',
  STAGE_SUMMARY: 'stages:summary',

  // Appointments and the calendar (W07)
  APPT_LIST: 'appointments:list',
  APPT_FOR_RECORD: 'appointments:for-record',
  APPT_CREATE: 'appointments:create',
  APPT_UPDATE: 'appointments:update',
  APPT_DELETE: 'appointments:delete',
  APPT_RESTORE: 'appointments:restore',
  APPT_SET_STATUS: 'appointments:set-status',
  APPT_UPCOMING_COUNT: 'appointments:upcoming-count',
  APPT_CANCEL_UPCOMING: 'appointments:cancel-upcoming',
  APPT_END_SERIES: 'appointments:end-series',
  CALENDAR_ITEMS: 'calendar:items',
  CALENDAR_DEADLINE_OPTIONS: 'calendar:deadline-options',
  /** main → window: appointments changed */
  APPOINTMENTS_CHANGED: 'appointments:changed',

  // Forms (W08)
  FORM_LIST: 'forms:list',
  FORM_SAVE: 'forms:save',
  FORM_DELETE: 'forms:delete',
  FORM_SUBMIT: 'forms:submit',
  FORM_UNDO: 'forms:undo',
  FORM_REDO: 'forms:redo',
  FORM_PRINT: 'forms:print',

  // Attachments (W09)
  ATTACHMENT_ADD: 'attachments:add',
  ATTACHMENT_ADD_PATHS: 'attachments:add-paths',
  ATTACHMENT_LIST: 'attachments:list',
  ATTACHMENT_COUNT: 'attachments:count',
  ATTACHMENT_DESCRIBE: 'attachments:describe',
  ATTACHMENT_DELETE: 'attachments:delete',
  ATTACHMENT_RESTORE: 'attachments:restore',
  ATTACHMENT_USAGE: 'attachments:usage',
  ATTACHMENT_PURGE: 'attachments:purge',
  ATTACHMENT_TRASH_LIST: 'attachments:trash-list',
  ATTACHMENT_OPEN: 'attachments:open',
  ATTACHMENT_SAVE_AS: 'attachments:save-as',
  ATTACHMENT_PREVIEW: 'attachments:preview',
  /** main → window: files on these records changed */
  ATTACHMENTS_CHANGED: 'attachments:changed',

  // Report builder (W10 §6)
  REPORT_FIELDS: 'reports:fields',
  REPORT_RUN: 'reports:run',
  REPORT_RUN_SAVED: 'reports:run-saved',
  REPORT_LIST: 'reports:list',
  REPORT_SAVE: 'reports:save',
  REPORT_DELETE: 'reports:delete',
  REPORT_EXPORT: 'reports:export',

  // Desktop reminders (W11)
  REMINDERS_GET: 'reminders:get',
  REMINDERS_SET: 'reminders:set',
  REMINDERS_TEST: 'reminders:test',
  /** main → window: a reminder was clicked; open this route */
  REMINDER_OPEN: 'reminders:open',
  /** The route of a reminder clicked while locked, asked for once after unlock (null: none) */
  REMINDER_PENDING_ROUTE: 'reminders:pending-route',
  /** Background mode and start with the computer (W11 §3–4) */
  BACKGROUND_GET: 'background:get',
  BACKGROUND_SET: 'background:set',

  // Template files (.pulse, a whole setup)
  STARTER_PREVIEW: 'starter:preview',
  STARTER_APPLY: 'starter:apply',
  STARTER_OPEN_FILE: 'starter:open-file',
  /** Who the applied template file was made for (null when none said) */
  STARTER_MADE_FOR: 'starter:made-for',
  /** License terms from the applied template file (null when none said) */
  STARTER_TERMS: 'starter:terms',
  WORKSPACE_EXPORT_TEMPLATE: 'workspace:export-template',

  // Onboarding
  ONBOARDING_CHECK: 'onboarding:check',
  ONBOARDING_COMPLETE: 'onboarding:complete',
  ONBOARDING_SETUP_GRID: 'onboarding:setup-grid',
  ONBOARDING_DATE_RULES: 'onboarding:date-rules',
  ONBOARDING_SAVE_PROGRESS: 'onboarding:save-progress',
  ONBOARDING_GETTING_STARTED: 'onboarding:getting-started',
  SAMPLE_DATA_STATUS: 'sample-data:status',
  SAMPLE_DATA_REMOVE: 'sample-data:remove',
  SAMPLE_DATA_PREVIEW: 'sample-data:preview',
  SAMPLE_ROW_ANSWER: 'sample-data:answer',

  // App utilities
  APP_GET_INFO: 'app:get-info',
  APP_OPEN_EXTERNAL: 'app:open-external',
  APP_OPEN_LICENSE: 'app:open-license',
  APP_SHOW_FILE_DIALOG: 'app:show-file-dialog',
  APP_SHOW_SAVE_DIALOG: 'app:show-save-dialog',
  APP_FACTORY_RESET: 'app:factory-reset',
  APP_CHECK_FOR_UPDATES: 'app:check-for-updates',
  APP_UPDATE_SKIPPED_GET: 'app:update-skipped-get',
  APP_UPDATE_SKIP: 'app:update-skip',
  APP_INTEGRITY_CHECK: 'app:integrity-check',
  APP_RELAUNCH: 'app:relaunch',
  APP_CREATE_DESKTOP_SHORTCUT: 'app:create-desktop-shortcut',
  CELL_HISTORY_COMPACT: 'cell-history:compact',
  CELL_HISTORY_SERIES: 'cell-history:series',

  // File association
  FILE_ASSOC_GET_PENDING: 'file-assoc:get-pending',
  FILE_ASSOC_CLEAR_PENDING: 'file-assoc:clear-pending',
  FILE_ASSOC_OPEN_DROPPED: 'file-assoc:open-dropped',
  FILE_ASSOC_REGISTER: 'file-assoc:register',
  FILE_ASSOC_IS_REGISTERED: 'file-assoc:is-registered',
  FILE_ASSOC_PENDING_ARRIVED: 'file-assoc:pending-arrived',

  // Auth & Security
  AUTH_SETUP_PASSWORD: 'auth:setup-password',
  AUTH_VERIFY_PASSWORD: 'auth:verify-password',
  AUTH_CHANGE_PASSWORD: 'auth:change-password',
  AUTH_LOCK: 'auth:lock',
  AUTH_FORCE_LOCK: 'auth:force-lock',
  AUTH_ACTIVITY_PING: 'auth:activity-ping',
  /** Main → renderer: save pending edits now, the database is about to close (lock or quit) */
  APP_FLUSH_PENDING: 'app:flush-pending',
  /** Renderer → main: pending edits have been sent */
  APP_FLUSH_DONE: 'app:flush-done',
  AUTH_GET_HINT: 'auth:get-hint',
  AUTH_IS_SETUP: 'auth:is-setup',
  AUTH_GENERATE_RECOVERY_KEY: 'auth:generate-recovery-key',
  AUTH_VERIFY_RECOVERY_KEY: 'auth:verify-recovery-key',
  AUTH_REVOKE_RECOVERY_KEY: 'auth:revoke-recovery-key',
  AUTH_HAS_RECOVERY_KEY: 'auth:has-recovery-key',
  AUTH_LOCKOUT_REMAINING: 'auth:lockout-remaining',
  AUTH_RESET_PASSWORD_AFTER_RECOVERY: 'auth:reset-password-after-recovery',
  AUTH_CREDENTIALS_UNREADABLE: 'auth:credentials-unreadable',
  AUTH_RESTORE_FROM_BACKUP: 'auth:restore-from-backup',

  // Caseload tasks
  TASK_GET_ALL: 'task:get-all',
  TASK_CREATE: 'task:create',
  TASK_UPDATE: 'task:update',
  TASK_DELETE: 'task:delete',
  TASK_DELETE_MANY: 'task:delete-many',
  TASK_RESTORE_KEPT: 'task:restore-kept',
  TASK_COMPLETE: 'task:complete',
  TASK_SNOOZE: 'task:snooze',
  TASK_GET_DUE: 'task:get-due',
  TASK_REORDER: 'task:reorder',
  TASK_RESTORE: 'task:restore',
  TASK_UNCOMPLETE: 'task:uncomplete',
  TASK_GROUP_GET_ALL: 'task:group-get-all',
  TASK_GROUP_CREATE: 'task:group-create',
  TASK_GROUP_UPDATE: 'task:group-update',
  TASK_GROUP_DELETE: 'task:group-delete',
  TASK_GROUP_REORDER: 'task:group-reorder',
  TASK_MOVE_TO_GROUP: 'task:move-to-group',
  TASK_APPLY_TEMPLATE: 'task:apply-template',

  // ── Contacts / Provider Directory ──────────────────────────────────────────
  CONTACTS_GET_ALL: 'contacts:get-all',
  CONTACTS_GET_ONE: 'contacts:get-one',
  CONTACTS_CREATE: 'contacts:create',
  CONTACTS_UPDATE: 'contacts:update',
  CONTACTS_DELETE: 'contacts:delete',
  CONTACTS_DELETE_MANY: 'contacts:delete-many',
  CONTACTS_RESTORE: 'contacts:restore',
  CONTACTS_GET_CATEGORIES: 'contacts:get-categories',
  CONTACTS_CREATE_CATEGORY: 'contacts:create-category',
  CONTACTS_UPDATE_CATEGORY: 'contacts:update-category',
  CONTACTS_DELETE_CATEGORY: 'contacts:delete-category',
  CONTACTS_ADD_TAG: 'contacts:add-tag',
  CONTACTS_REMOVE_TAG: 'contacts:remove-tag',
  CONTACTS_GET_CLIENT_LINKS: 'contacts:get-client-links',
  CONTACTS_LINK_CLIENT: 'contacts:link-client',
  CONTACTS_UNLINK_CLIENT: 'contacts:unlink-client',
  CONTACTS_ADD_INTERACTION: 'contacts:add-interaction',
  CONTACTS_UPDATE_INTERACTION: 'contacts:update-interaction',
  CONTACTS_DELETE_INTERACTION: 'contacts:delete-interaction',
  CONTACTS_GET_INTERACTIONS: 'contacts:get-interactions',
  CONTACTS_MARK_AVAILABILITY_CHECKED: 'contacts:mark-availability-checked',
  CONTACTS_GET_CUSTOM_FIELDS: 'contacts:get-custom-fields',
  CONTACTS_CREATE_CUSTOM_FIELD: 'contacts:create-custom-field',
  CONTACTS_DELETE_CUSTOM_FIELD: 'contacts:delete-custom-field',
  CONTACTS_GET_CUSTOM_VALUES: 'contacts:get-custom-values',
  CONTACTS_SAVE_CUSTOM_VALUE: 'contacts:save-custom-value',
  CONTACTS_IMPORT_VCF: 'contacts:import-vcf',
  CONTACTS_CONFIRM_IMPORT_VCF: 'contacts:confirm-import-vcf',
  CONTACTS_EXPORT_VCF: 'contacts:export-vcf',


  // Acuity
  ACUITY_GET_LEVELS: 'acuity:get-levels',
  ACUITY_CREATE_LEVEL: 'acuity:create-level',
  ACUITY_UPDATE_LEVEL: 'acuity:update-level',
  ACUITY_DELETE_LEVEL: 'acuity:delete-level',
  ACUITY_RESTORE_LEVEL: 'acuity:restore-level',
  ACUITY_REORDER_LEVELS: 'acuity:reorder-levels',
  ACUITY_SET_ROW_LEVEL: 'acuity:set-row-level',
  ACUITY_BULK_SET_LEVEL: 'acuity:bulk-set-level',
  ACUITY_TOGGLE: 'acuity:toggle',

  // Clipboard
  CLIPBOARD_WRITE: 'clipboard:write',

  // Cross-grid search
  SEARCH_CLIENTS_CROSS_GRID: 'search:clients-cross-grid',

  // Logging
  LOG_FORWARD: 'log:forward',

  // Unsent note drafts (kept in the encrypted database)
  NOTE_DRAFT_GET: 'note-draft:get',
  NOTE_DRAFT_PUT: 'note-draft:put',
  NOTE_DRAFT_LIST: 'note-draft:list',

  // Show a file Pulse saved (a backup) in the system file manager
  APP_SHOW_IN_FOLDER: 'app:show-in-folder',

  // The current recovery key has unlocked Pulse once (Settings suggests a new one)
  AUTH_RECOVERY_KEY_USED: 'auth:recovery-key-used',
  // Persona study R3
  /** Delete a record Add just made, only if nothing was put in it (no value, note, file, tag…) */
  ROW_DISCARD_IF_EMPTY: 'row:discard-if-empty',
  /** Search found nothing in the list: is a match in the Trash or archived? (names and counts only) */
  ROW_SEARCH_ELSEWHERE: 'row:search-elsewhere',
  // Print what's due (overdue and the next N days, as a PDF)
  EXPORT_WHATS_DUE: 'export:whats-due',
  // Updating a setup from a newer version of its template file (6c)
  STARTER_UPDATE_PLAN: 'starter:update-plan',
  STARTER_UPDATE_APPLY: 'starter:update-apply',
  STARTER_UPDATE_UNDO: 'starter:update-undo',
  STARTER_UPDATE_REDO: 'starter:update-redo',
  STARTER_SOURCES: 'starter:sources',
  // A second place for backups (6d)
  BACKUP_PLACE_STATUS: 'backup:place-status',
  BACKUP_PLACE_CHOOSE: 'backup:place-choose',
  BACKUP_PLACE_COPY_NOW: 'backup:place-copy-now',
  BACKUP_PLACE_TEST: 'backup:place-test',
  BACKUP_PLACE_SNOOZE: 'backup:place-snooze',
  BACKUP_PLACE_FORGET: 'backup:place-forget',
  BACKUP_PLAN_PDF: 'backup:plan-pdf',
  // Opt-in direct Cloud Backup (Google Drive)
  CLOUD_BACKUP_STATUS: 'cloud-backup:status',
  CLOUD_BACKUP_DETECT_FOLDERS: 'cloud-backup:detect-folders',
  CLOUD_BACKUP_USE_SYNC_FOLDER: 'cloud-backup:use-sync-folder',
  CLOUD_BACKUP_CONNECT_GOOGLE: 'cloud-backup:connect-google',
  CLOUD_BACKUP_UPLOAD_NOW: 'cloud-backup:upload-now',
  CLOUD_BACKUP_TEST: 'cloud-backup:test',
  CLOUD_BACKUP_DOWNLOAD_RESTORE: 'cloud-backup:download-restore',
  CLOUD_BACKUP_DISCONNECT: 'cloud-backup:disconnect',
  CLOUD_BACKUP_DISCARD_DOWNLOAD: 'cloud-backup:discard-download',

  // Reports: columns one link away (app features 2026-11, feature 4)
  /** Each link on a list and whether a report can show its columns, or why not */
  REPORT_LINK_NOTES: 'reports:link-notes',
  // Worked-out columns (summary of linked records, calculated)
  /** The links from a list, with the other list's columns: what a summary can use */
  COLUMN_WORKED_OUT_SOURCES: 'column:worked-out-sources',
  /** Just the summary and calculated values of a list's records, after an edit changed what they use */
  GRID_WORKED_OUT_VALUES: 'grid:worked-out-values',

  // Template help tips (kept when a template file is applied; searched by the help box)
  /** The help tips of the templates this workspace was set up from */
  TEMPLATE_TIPS_LIST: 'starter:tips-list',

  // Forms, second round: a question that starts from a value on the linked record
  /** The starting values of a form's questions, from the records linked on it */
  FORM_START_VALUES: 'forms:start-values',

  // "How do I…?" help box (it also reads TEMPLATE_TIPS_LIST above)
  /** The open workspace in plain words: lists, boards, rules, forms, reports, checklists, letters ("This setup") */
  HELP_SETUP_SUMMARY: 'help:setup-summary',

  // Tables of linked records in letters ({{table: … }})
  /** What a list's links offer a table: each link's other list and its columns, and the list's own */
  LETTER_TABLE_OPTIONS: 'letter-table:options',
  /** A table placeholder filled in for a real record, or why it can't be */
  LETTER_TABLE_PREVIEW: 'letter-table:preview',

  // Export for your bookkeeper (a file for their software to import; not the books)
  /** A list's columns, Pulse's guesses for each destination, and its saved matches */
  BOOKKEEPER_OPTIONS: 'bookkeeper:options',
  /** The first rows exactly as they'll be written, and anything that stops the file */
  BOOKKEEPER_PREVIEW: 'bookkeeper:preview',
  /** Write the file through the save dialog */
  BOOKKEEPER_EXPORT: 'bookkeeper:export',
  BOOKKEEPER_PRESET_SAVE: 'bookkeeper:preset-save',
  BOOKKEEPER_PRESET_DELETE: 'bookkeeper:preset-delete',

  // Renames that follow (rename-follow.ts)
  /** push: main → renderer, a RenameNotice after a rename that changed or left something */
  RENAME_FOLLOWED: 'rename:followed',
  /** "Fix them": the rewrites a rename left, by its notice's token */
  RENAME_FIX: 'rename:fix',
  // A record moves along its board by itself (PLAN 6b-3)
  /** Make the automatic moves due now (a new day while open) */
  AUTO_MOVES_RUN: 'auto-moves:run',
  /** The moves since the person last looked, for the dashboard line */
  AUTO_MOVES_RECENT: 'auto-moves:recent',
  /** The person has looked at the moves up to this one */
  AUTO_MOVES_SEEN: 'auto-moves:seen',
  /** Undo automatic moves, as Undo of a move on the board does */
  AUTO_MOVES_UNDO: 'auto-moves:undo',
  /** The overdue and step moves a deadline column's rule makes (set from the rule editor) */
  AUTO_MOVES_SET_FOR_COLUMN: 'auto-moves:set-for-column',
  /** push: main → renderer, records moved by themselves ({ moved, rowIds, gridIds }) */
  AUTO_MOVES_HAPPENED: 'auto-moves:happened',
  // Help notes written in the app ("Write a help note for this setup…"); listed by TEMPLATE_TIPS_LIST
  /** Write a new note (id null) or change one already shown in This setup */
  HELP_NOTE_SAVE: 'help:note-save',
  /** Delete one; returns what it was, for Undo */
  HELP_NOTE_DELETE: 'help:note-delete',
  /** Undo of a delete: the note back where it was */
  HELP_NOTE_RESTORE: 'help:note-restore',
  // Documents left on disk, unencrypted, by Pulse 1.x (leftover-documents.ts, Settings → Security)
  /** Where they are and how many, or null when there are none */
  LEFTOVER_DOCS_STATUS: 'leftover-docs:status',
  /** Show the folder in the file manager */
  LEFTOVER_DOCS_SHOW: 'leftover-docs:show',
  /** Remove them for good */
  LEFTOVER_DOCS_REMOVE: 'leftover-docs:remove',
  // A web link clicked in a note: main checks it and asks before the browser opens it (ipc-web-links.ts)
  /** true: opened; false: the person chose Cancel */
  APP_OPEN_WEB_LINK: 'app:open-web-link',
} as const

export type IPCChannel = typeof IPC[keyof typeof IPC]

/**
 * Channels main sends to the renderer (window.api.on); nothing invokes them. The preload lets the
 * renderer listen on these only, and invoke only the rest (Q-055).
 */
export const EVENT_CHANNELS = [
  IPC.MENU_COMMAND, IPC.CASE_LOG_CHANGED, IPC.IMPORT_PROGRESS, IPC.WORKSPACE_CHANGED,
  IPC.ACTIVITY_TYPES_CHANGED, IPC.RECORD_LINKS_CHANGED, IPC.APPOINTMENTS_CHANGED,
  IPC.ATTACHMENTS_CHANGED, IPC.REMINDER_OPEN, IPC.FILE_ASSOC_PENDING_ARRIVED, IPC.APP_FLUSH_PENDING,
  IPC.AUTH_FORCE_LOCK,
  IPC.RENAME_FOLLOWED,
  IPC.AUTO_MOVES_HAPPENED,
  IPC.CARRIED_WRITTEN,
] as const
