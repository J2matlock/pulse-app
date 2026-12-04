import React, { useState } from 'react'
import { Info, ChevronDown, ChevronRight } from 'lucide-react'
import { useVocab } from '../../hooks/useVocab'

/** Exported for tests/renderer/vocabStaticText.test.tsx, which checks every label and description uses word tokens */
export const PLACEHOLDER_GROUPS = [
  {
    label: '{Record} details',
    items: [
      { key: '{{name}}', desc: 'Name of the {record}' },
      { key: '{{field:Column name}}', desc: 'Any column, formatted (dates written out)' },
      { key: '{{deadline:Column name}}', desc: 'When that column is next due' },
      { key: '{{used:Column name}}', desc: 'A limited number: how many are used, like 6 of 10' },
      { key: '{{left:Column name}}', desc: 'A limited number: how many are left, like 4' },
      { key: '{{linked:Owner.Phone}}', desc: 'A column of a linked {record}' },
      { key: '{{if field:Column name}}', desc: 'Put on a line to leave the whole line out when that column is blank or 0' },
    ]
  },
  {
    label: 'Your profile (Settings)',
    items: [
      { key: '{{my_name}}', desc: 'Your name' },
      { key: '{{my_title}}', desc: 'Your title' },
      { key: '{{my_org}}', desc: 'Your organization' },
      { key: '{{my_phone}}', desc: 'Your phone' },
      { key: '{{my_email}}', desc: 'Your email' },
    ]
  },
  {
    label: 'Tables of linked {record:many}',
    items: [
      { key: '{{table: Charges | show Date, Item, Amount | total Amount}}', desc: 'The linked {record:many} as a table, with a total (use Insert a table…)' },
    ]
  },
  {
    label: 'Dates',
    items: [
      { key: '{{today}}', desc: 'Today, like Oct 2, 2026' },
      { key: '{{today:long}}', desc: 'Today, like October 2, 2026' },
      { key: '{{today+14}}', desc: 'A date that many days from today (or {{today-7}} for days before)' },
      { key: '{{now}}', desc: 'The time the letter is made, like 2:05 pm' },
    ]
  }
]

export function PlaceholderReference(): React.ReactElement {
  const { f } = useVocab(null)
  const [open, setOpen] = useState(false)

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 px-4 py-3 text-left
                   bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800
                   focus:outline-hidden focus:ring-3 focus:ring-inset focus:ring-blue-500 min-h-[44px]"
      >
        <Info className="w-4 h-4 text-blue-500 flex-shrink-0" />
        <span className="text-base font-medium text-slate-700 dark:text-slate-200 flex-1">
          Details you can insert
        </span>
        {open
          ? <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400 flex-shrink-0" />
          : <ChevronRight className="w-4 h-4 text-slate-500 dark:text-slate-400 flex-shrink-0" />
        }
      </button>

      {open && (
        <div className="px-4 py-4 space-y-4 bg-white dark:bg-slate-900/30">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Use these tags in your template content. They will be replaced with real values when you generate a letter.
          </p>

          {PLACEHOLDER_GROUPS.map(group => (
            <div key={group.label}>
              <h4 className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-2">
                {f(group.label)}
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
                {group.items.map(item => (
                  <div key={item.key} className="flex items-baseline gap-2 py-1">
                    <code className="text-sm font-mono text-blue-600 dark:text-blue-400 whitespace-nowrap">
                      {item.key}
                    </code>
                    <span className="text-sm text-slate-500 dark:text-slate-400">
                      — {f(item.desc)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
            <h4 className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-1">
              How a table is written
            </h4>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {f('"Insert a table…" writes it for you. It starts with the name of the link, then parts after a |, each on the same line: show (the columns; give one its own heading with "as", like "Date as Day, Site.Address as Property"), only (like "Paid is not ticked", "Amount is more than 0" or "Status is one of Open, Part paid"; up to two joined by "and", or any one of several joined by "or"), period (like "Date this month", "Date last 30 days", or "Date from Start to End" with two dates of the {record}), sort (like "Date oldest first"), total (columns to add up), running total (like "Charge minus Payment as Balance"), carried forward (a first line with the balance from before the period; "carried forward from Opening balance" also starts from a number of the {record}), then (a column of the {record} under the table, like "Amount owed as Amount due") and if none (the sentence printed when there is nothing to list). Those in the Trash are left out; archived {record:many} are left out too, except in a table with a running total or a balance carried forward, where they still count.')}
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-2">
              {f('Charges and payments kept in two {list:many} go in one statement with "from" parts, one per link (up to three), put in date order with one running balance: {{table: from Charges, date Date, about Item, adds Amount | from Payments, date Paid on, about Method, takes off Amount | period this month | running total as Balance | carried forward}}. Each "from" names the link, then its date, what the line is about (if you like), the amount and whether it "adds" or "takes off", and its own "only" last. Then come headings (like "headings Date, For, Charged, Paid"), period and sort without a column, "total", running total, carried forward, then and if none.')}
            </p>
          </div>

          <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
            <h4 className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Older placeholders
            </h4>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Templates made before keep working: {'{{client_name}}'}, {'{{case_manager_name}}'}, {'{{today_date}}'}, {'{{dob}}'}, {'{{age}}'}, and column names written in lowercase with underscores, like {'{{annual_assessment_due}}'}.
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-2">
              A placeholder Pulse doesn't recognize is left as typed, and you'll see a note about it when you fill in the document.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
