# Bookkeeper export formats

What "Export for your bookkeeper…" writes, and why. Read from the vendors' own help pages on **2026-11-27**. Pulse doesn't do the books: the file is for the bookkeeper to import into their software and check. A destination is offered in the app only when its format was confirmed from a page the vendor publishes; everything else below is marked **not confirmed** and left out of the menu.

## Shipped

### QuickBooks Online: bank transactions (3 columns and 4 columns)

Sources:
- Intuit, "Manually upload transactions into QuickBooks Online" (US): https://quickbooks.intuit.com/learn-support/en-us/help-article/import-transactions/manually-upload-transactions-quickbooks-online/L0rE9OXBz_US_en_US
- Intuit, "Prepare your CSV file for bank upload to QuickBooks" (UK, with the worked examples): https://quickbooks.intuit.com/learn-support/en-uk/help-article/bank-transactions/format-csv-files-excel-get-bank-transactions/L4BjLWckq_GB_en_GB

What they say:
- "Each file needs either 3 (Date, Description, Amount) or 4 (Date, Description, Credit, and Debit) columns." Headers are exactly `Date`, `Description`, `Amount`, or `Date`, `Description`, `Credit`, `Debit`, with no extra words.
- 3 columns: "Use negative values for money out (payments)", positive for money in (deposits). Example rows: `1/1/2018, Payment, -100.00` and `1/1/2018, Deposit, 200.00`.
- 4 columns: "Enter the amount in either the Credit or Debit column (not both)" and leave the other blank. Pulse writes money in as Credit and money out as Debit, as a bank statement does; QuickBooks asks which is which when the file is mapped, and has "reverse all values" if they come out flipped.
- Cells that are only zero must be left blank. Pulse leaves zero rows out and says how many.
- "Enter all Dates in the same format." The pages recommend dd/mm/yyyy; QuickBooks asks for the format while mapping. Pulse writes every date in the workspace's date format (Settings → Appearance) and the dialog says which, so it can be chosen there.
- Up to 1,000 lines per upload, and the file must be 350 KB or less. Pulse refuses a bigger file in plain words and asks for a shorter date range.
- The pages also say to remove numbers and special characters from Description. Pulse doesn't change people's text; the bookkeeper sees the preview's exact rows. (Noted as a limit, not enforced.)
- Encoding: not stated. Pulse writes UTF-8 without a byte-order mark, so the first header reads exactly `Date`.

### QuickBooks Online: invoices

Source: Intuit, "Import multiple invoices at once" (US): https://quickbooks.intuit.com/learn-support/en-us/help-article/import-export-data-files/import-multiple-invoices/L7E9Xrd8l_US_en_US

What it says:
- A .csv "containing the following columns": Invoice number, Customer, Invoice date, Due date, Item amount. "Each line item needs its own invoice number, customer, invoice date, due date, and item amount." Columns are matched to QuickBooks fields during import. Pulse writes `Invoice number,Customer,Invoice date,Due date,Item amount,Item description`.
- "Select the date format you used, like DD/MM/YYYY": Pulse uses the workspace's date format, as above.
- Up to 1,000 rows per file and "a maximum of 100 invoices at a time". Pulse refuses more, in plain words.
- "You can't add negative charges, such as discounts or credit memos." Pulse leaves out rows with a negative amount and says how many.
- "If you have set up sales tax in your account, you can't import invoices this way." (Said in the dialog's notes for this destination.) The global and Canadian pages also require an item tax code; this destination is the US one.
- New customers can be added during import; a customer without a currency is taken as USD.

### Any accountant: plain CSV

Not a vendor format: the columns most tax preparers and bookkeepers ask for, so they can sort and total it in a spreadsheet: `Date,Description,Category,Amount,Payee,Reference`. Dates are written `YYYY-MM-DD` (no day/month confusion), amounts as plain numbers with a minus sign for money out (`-100.00`), UTF-8 with a byte-order mark so Excel shows accents correctly.

## Rules Pulse applies to every file

- Exactly the headers above, in that order; one row per record of the list.
- Text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets the same formula-injection guard as every Pulse spreadsheet export (a leading `'`); amounts are numbers and aren't guarded.
- Commas, quotes and line breaks are quoted the CSV way (`"Guest pass, ""deluxe"""`).
- Archived records and those in the Trash are never written; sample records only when "Include sample records" is ticked.
- Nothing leaves the computer: the file goes where the save dialog says, with the usual note that it isn't encrypted.

## Not confirmed (left out of the menu)

- **Xero** (bank statement CSV, sales invoices CSV template, contacts). Xero Central's articles ("Import a bank statement in CSV format", https://central.xero.com/s/article/Import-a-CSV-bank-statement; "Import customer invoices", https://central.xero.com/s/article/Import-customer-invoices) only load in a browser running their scripts; they returned no text when read on 2026-11-27. Search extracts of Xero's PayPal articles name the bank statement fields it maps to (Transaction Date, Payee, Description, Transaction Amount, Reference), and third-party guides give the invoice template headers (`*ContactName, EmailAddress, …, *InvoiceNumber, Reference, *InvoiceDate, *DueDate, InventoryItemCode, *Description, *Quantity, *UnitAmount, Discount, *AccountCode, *TaxType, …`, case- and space-sensitive, region date format, about 500 lines), but none of that could be read on a Xero page. Add it once the template file downloaded from a Xero organisation can be checked.
- **QuickBooks Online: sales receipts.** The UK page (https://quickbooks.intuit.com/learn-support/en-uk/help-article/import-transactions/import-sales-receipts/L5BrcgXyh_GB_en_GB) describes an import needing receipt number, customer, date, deposit account and item amount; in the US it is only in QuickBooks Online Advanced (batch transactions). Not added: it needs a deposit account name that must match the books.
- **QuickBooks Online: customers.** Name is the only required field; up to 1,000 rows or 2 MB; names unique, no colons or quotation marks (https://quickbooks.intuit.com/learn-support/en-uk/help-article/customer-list/import-customers-suppliers-email-contacts-online/L12erg8Db_GB_en_GB). Not a money export, so not in this feature.
- **QuickBooks Desktop (IIF).** Intuit still documents importing IIF files (File → Utilities → Import → IIF Files, "Export, import, and edit IIF files", https://quickbooks.intuit.com/learn-support/en-us/help-article/import-export-data-files/export-import-edit-iif-files/L56LT9Z0Q_US_en_US, updated 2026), but says it gives no technical support for them, that imports can't be undone, and IIF transactions are double-entry lines that must name accounts exactly as they are in the company file. Too easy to damage someone's books from a record-keeping app; left out.
- **Wave** (transactions CSV). The help article (https://support.waveapps.com/hc/en-us/articles/208621626-Upload-a-bank-or-credit-card-statement-in-csv-format) refused to be read directly (HTTP 403). Search extracts of it say: 3 or 4 columns (date, description, amount, or deposits and withdrawals separately), dates YYYY-MM-DD or YYYY/MM/DD and not in the future, negatives with a minus sign or brackets, a description must contain words, nothing but those columns. Not shipped until the page itself can be read.
- **Sage Accounting** (bank statement CSV). The help pages redirect to a knowledge base that returned no article text. Search extracts say 3 columns `Date, Description, Amount` in that order (payments out negative) or 4 columns `Date, Description, Money in, Money out`, dates with slashes, description required. Not confirmed.
- **FreshBooks.** Its help says expenses import needs Amount, Category, Date, Description and Merchant headers, and bank reconciliation takes Date and Amount (or Amount Spent and Amount Earned), up to 500 transactions (https://support.freshbooks.com/hc/en-us/articles/360001651111-How-do-I-import-expenses-from-a-file). Read only through search extracts; not confirmed.
- **Zoho Books** (bank statements). Zoho's knowledge base (https://www.zoho.com/us/books/kb/banking/how-to-import-a-bank-statement.html) describes mapping any headers, choosing "double column", "single column and amount type" or "single column with negative values", and DD-MM-YYYY dates in its troubleshooting article. Zoho maps columns itself, so the plain CSV works there; no separate destination.
