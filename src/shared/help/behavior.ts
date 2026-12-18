/** Keep the safety and correction details consistent in Pip and the FAQ. */
export const AUTO_BACKUP = 'Pulse tries to make an encrypted backup on this computer when you quit while unlocked. When you lock Pulse or it locks after inactivity, it tries again unless an auto-backup succeeded in the past hour. Quitting while locked skips the backup.'

export const VAULT_SETUP = 'If the password vault is unavailable during setup, you can continue. Pulse still encrypts your data, but your hint may be stored as plain text. Leave private details out.'
export const VAULT_UNLOCK = 'If Pulse needs the vault to unlock existing data, wait a moment after signing in to your computer and try again. On Linux, check that your keyring is unlocked.'

export const OPENED_FILE = 'To open a file in your usual viewer, Pulse makes an unencrypted copy in a private folder inside your computer\'s temporary files folder. If it can\'t use that location, it uses the private tmp-open folder inside your Pulse data folder. A sync service watching either location could upload that copy. Pulse tries to remove it after 10 minutes and when Pulse locks, quits or starts. Close the viewer when you finish. An open file can block removal, and the viewer may keep its own copy or a recent-files entry.'

export const EMPTY_AMOUNT_OR_DATE = 'When a form empties a number, amount or date, earlier entries stop adjusting that value, even if you restore them from the Trash. This also applies when the box was already empty. Undoing the form lets those entries adjust the value again.'

export const OPTIONAL_AMOUNT_LINK = 'If the form lets you leave the link blank, Pulse keeps a positive amount to add or take off. Linking the new entry later applies the amount once. Adding a link later does not copy an answer or advance a date.'
