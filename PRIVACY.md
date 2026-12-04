# Privacy

Last updated: December 3, 2026 · [Terms of use](TERMS.md)

**The short version:** Pulse doesn't collect anything. What you put in it stays on your computer (and in the encrypted backups you choose to keep), and we never see it. The only information we ever get is what you choose to send us: an email, a bug report, or a purchase/custom intake request on [baringasoft.com](https://baringasoft.com).

This page explains what BaringaSoft LLC ("we" or "us") collects, and what we don't. It covers the Pulse desktop app.

## 1. Data you store in Pulse

Everything you enter into Pulse (names, notes, deadlines, appointments, forms, attached files and anything else) is stored on your computer, in an encrypted database (SQLCipher, AES-256). Its backups are encrypted too. Pulse sends none of it to BaringaSoft, and none of it leaves your computer unencrypted. A backup goes to a cloud folder only if you pick one (a folder Dropbox, OneDrive or a similar service syncs) as the second place for backups, and then your sync service copies that encrypted backup, not Pulse. Pulse itself never uploads a backup.

One exception for computers that used Pulse version 1: documents attached there were kept as ordinary files, not encrypted. If any are still on the computer, Settings → Security says so, shows where they are and can remove them.

BaringaSoft cannot see, read or retrieve any of it. There's no account, no server that receives it and no way for us to get at it. You don't have to take our word for it: Pulse's source code is public, so anyone can check.

Because Pulse never sends your data to us, you're responsible for:

- Keeping your password and recovery key safe
- Keeping backups (Pulse makes them automatically and can save copies elsewhere)
- Keeping your computer physically and digitally secure

## 2. When Pulse goes online

Pulse never sends your data anywhere. On its own it goes online for one thing only, and you can turn it off:

- **Optional update check** (can be turned off in Settings → About): reads a small public file on GitHub that says what the newest version is. It sends nothing about you or your data. Like any web request, it lets GitHub see your computer's IP address; GitHub's privacy statement covers that.

Direct Google Drive backup (Pulse signing in to Google Drive itself) is not in Pulse 4.0. To keep a copy in Google Drive, OneDrive or Dropbox, choose a folder that service's app syncs on your computer as the second place for backups (section 1): Pulse writes the encrypted backup there and that app uploads it. If an earlier test build was signed in to Google Drive, Pulse 4.0 forgets that sign-in the next time you unlock it and asks Google to cancel its access; copies already in your Google Drive stay there until you delete them.

When you download Pulse, the file comes from GitHub, so GitHub's privacy statement applies to the download.

Pulse has no analytics, no crash reporting, no telemetry and no advertising.

## 3. Email, bug reports, and optional template orders

If you email baringasoft@tuta.com, we receive your email address, what you write and anything you attach. We use it only to answer you and to fix what you report. We don't add you to any mailing list and we don't share your email with anyone.

Please don't send client information or other sensitive details by email. Describe the problem without names, or use sample data from a template file.

Bug reports on GitHub are public. Don't include personal information there.

If you purchase an optional Ready-Made, Tailored, or Built From Scratch `.pulse` template setup on [baringasoft.com](https://baringasoft.com), Payhip and its payment providers handle checkout and payment; BaringaSoft LLC never sees your card or bank details. Payhip shares only the order confirmation details needed to deliver your file and support the 14-day refund / 30-day upgrade credit. On custom or tailored order questionnaires, our spreadsheet helper reads only Row 1 column headings in your own browser and strips every data row before submission so you never send real customer or tenant records.

If you've emailed us or placed an order and want to know what we have, or want it deleted, email baringasoft@tuta.com and we'll take care of it, except for anything we're required to keep, such as basic accounting or tax records of purchases.

## 4. You are the data controller

Because Pulse stores everything on your computer and BaringaSoft has no access to it, you, not BaringaSoft, are the data controller for any personal information you keep in Pulse, including information about other people.

That means following data protection rules (HIPAA, state privacy laws, your organization's policies) is up to you and your organization. Pulse is designed to help, with local storage, strong encryption and nothing sent over the internet unencrypted, but software alone can't make you compliant. That depends on how it's used, how your computer is secured, and your organization's own policies.

## 5. Children

Pulse doesn't collect personal information from anyone, including children. If you email us about a child, we'll use it only to answer you.

## 6. Changes to this page

If we change how Pulse handles information, we'll update this page and the "Last updated" date at the top.

## 7. Contact

Questions about privacy? Email baringasoft@tuta.com.

BaringaSoft LLC, New York, USA
