# Flaremail

Private mail, calendar, files and document editing for your domains, running on Cloudflare.

Flaremail is an independent project unrelated to similarly named mail apps. `flareemail` is the repository; `emailflare` is the legacy package name.

Flaremail uses Workers, Email Routing, Email Sending, D1, R2, Queues and Access.
It supports multiple people with separate private workspaces. There is no mail server or
external SMTP service to maintain.

## Before you route real mail

**Coming from Gmail?** [Google confirmed on December 16, 2026](https://support.google.com/mail/answer/17101213?hl=en)
that “Send as” will keep working for third-party addresses. The January 2027
changes end Gmailify and POP fetching from other accounts in Gmail on the web.

- **Receiving:** Changing MX affects the whole domain. Plan for existing mailboxes
  before switching providers. Verify Cloudflare Email Routing's MX, SPF and DKIM
  records, keeping one SPF record per hostname. Test owner-only access, then
  [connect one address](docs/INSTALLER.md#5-connect-receiving-addresses) and check delivery.
- **From addresses:** Sending is off by default. Each person can use only their assigned
  addresses. [Enabling sending](docs/INSTALLER.md#6-enable-sending)
  copies the **entire list** to the [binding's `allowed_sender_addresses`](https://developers.cloudflare.com/email-service/configuration/send-bindings/),
  even if you've connected only one address for receiving.
  A catch-all or forwarding rule grants no sending rights.
- **Recipients and use:** Cloudflare Email Sending is in beta and permits
  [transactional mail only](https://developers.cloudflare.com/email-service/reference/faq/).
  Marketing is prohibited. Confirm your intended use qualifies. On
  [Workers Free](https://developers.cloudflare.com/email-service/platform/pricing/),
  you can send only to verified destinations in your account. Other recipients
  require Workers Paid and available quota.
- **Sending DNS:** Check other senders on the domain first: Cloudflare adds
  `p=reject` if DMARC is absent. Onboard each sending domain with **Email preview**
  off. Verify [Cloudflare's DNS records](https://developers.cloudflare.com/email-service/configuration/domains/):
  MX and SPF at `cf-bounce`, DKIM at `cf-bounce._domainkey` and DMARC at `_dmarc`.
  Send a test to an independent inbox and check SPF, DKIM and DMARC in the received headers.
- **Export and recovery:** Open a message and choose **Export .eml**. For the
  whole mailbox, [back up both D1 and private R2](#mailbox-export-and-backup)
  and test recovery before relying on it.

## Features

- Inbox, sent mail, drafts, archive, starred messages, spam and trash.
- Sidebar domain navigation and domain/address filters for messages, counts and drafts.
- Search across sender names, sender addresses, subjects and indexed plain text.
- Compose, reply, reply all, plain-text forwarding, To/Cc/Bcc, attachments and original `.eml` downloads.
- Unread and total Inbox counts, high-contrast unread markers, and combinable **Unread** and **Attachments** filters.
- Read/unread, star, archive and bulk actions. Mail in Trash expires after **90 days** and Spam after **30 days**.
- Lightweight SPF/DKIM filtering using Cloudflare's receiving MX results, alongside personal spam rules.
- Flare Calendar with month, week and agenda views, private timed and all-day events, `.ics` export and **Add to calendar** from a message.
- A shared app bar, mobile tabs, compact inbox view and keyboard calendar navigation.
- Flare Calls links, calendar scheduling and upcoming calls via [Cloudflare Meet](https://github.com/cloudflare/meet) (formerly Orange Meets). **Meetings use Cloudflare's public demo. Anyone with a link can join.**
- [Flare Drive](docs/USAGE.md#flare-drive) with private uploads up to **10 GiB per file**, upload progress and cancellation, name search, type filters, sorting, stars, downloads, rename and reversible Trash. Save incoming attachments to Drive or attach a copy within the 10 MiB message attachment limit.
- [Flare Office](docs/USAGE.md#flare-office) edits documents, spreadsheets, slides, text and Markdown in the browser. New files autosave to Drive. [Self-hosted LibreOffice WebAssembly](docs/USAGE.md#enabling-the-office-engine) is optional for native OpenDocument editing.
- Split reading or a full-width panel with double-click and **Expand message**.
- Light, dark and system themes with five accent colors.
- Inbox refresh every ten seconds, and when you return to the tab or reconnect.
- An optional forwarding copy for the original owner's mail only.
- Individual Cloudflare Access logins, exclusive mailbox assignments and owner controls for adding or suspending members.
- Sandboxed formatted email, bounded attached-image previews, and per-message consent before external images load. Scripts, active links and other remote resources remain blocked.
- A local setup wizard with Cloudflare OAuth and API-token options.

## Screenshots

Screenshots use example messages, addresses and files. Select an image to view it full size.

**Light inbox with configured-domain navigation**

[![Flaremail light-theme inbox showing example messages, unread counts and domain navigation](docs/screenshots/mail-01-inbox.png)](docs/screenshots/mail-01-inbox.png)

| Full-width reading in dark mode | Compose with multiple addresses |
| --- | --- |
| [![Flaremail dark-theme full-width reader displaying formatted example mail and a safe attached image](docs/screenshots/mail-02-reader-dark.png)](docs/screenshots/mail-02-reader-dark.png) | [![Flaremail compose window with example From, To and Cc addresses and an unsent draft](docs/screenshots/mail-03-compose.png)](docs/screenshots/mail-03-compose.png) |

**Flare Calendar with the selected day's schedule**

[![Month view of Flare Calendar with fictional timed and all-day events](docs/screenshots/mail-04-calendar.png)](docs/screenshots/mail-04-calendar.png)

| Flare Calls | Flare Drive | Flare Office |
| --- | --- | --- |
| [![Calls and upcoming meetings](docs/screenshots/mail-05-calls.png)](docs/screenshots/mail-05-calls.png) | [![Drive file list](docs/screenshots/mail-06-drive.png)](docs/screenshots/mail-06-drive.png) | [![Office with browser editing enabled](docs/screenshots/mail-07-office.png)](docs/screenshots/mail-07-office.png) |

[View the mobile inbox](docs/screenshots/mail-08-mobile.png) ·
[Weekly calendar](docs/screenshots/mail-09-week.png) ·
[Document editor](docs/screenshots/mail-10-editor.png) ·
[Recreate these screenshots locally](docs/screenshots/README.md#mailbox).

## Install

Requirements:

- Node.js 24+ and npm.
- A Cloudflare account with Workers, D1, R2 and Queues available.
- Domains managed through Cloudflare DNS.
- Cloudflare Zero Trust with a login provider or One-time PIN.
- An owner/recovery email outside the domains you are setting up.

Cloudflare usage can incur charges. The installer does not change subscriptions.

```sh
npm ci
npm run setup
```

Open the full launch URL printed in the terminal. It contains a temporary setup key; reopen that URL if you reload the page.

Follow the **[setup guide](docs/QUICKSTART.md)** to connect Cloudflare, configure
Access, deploy and test one alias before moving the rest.

The installer does not replace MX records, change sender DNS, modify catch-all rules or delete mail. It refuses existing resource names rather than taking over another deployment. Receiving-route changes need a separate preview and confirmation.

Stop the installer when finished. The mailbox runs on Cloudflare without it. Keep the setup port local; do not expose or tunnel it.

See [docs/INSTALLER.md](docs/INSTALLER.md) for token permissions, Access configuration, retries, rollback and manual installation.

## Multiple users

Keep `MAILBOX_ADDRESSES` for the owner. Put fresh member addresses in
`MEMBER_ADDRESSES`. In **Manage users**, assign each person one or more
addresses and an independent login email. Allow those exact logins in
Cloudflare Access and route the addresses to the Worker. Each person sees
only their own mail, drafts, rules, calendar, Drive and Office files.

Read the [upgrade and onboarding steps](docs/INSTALLER.md#private-user-accounts)
before granting access. Existing mail stays with the owner. Never roll back
to a single-user Worker on a database containing member data.

## Usage and safety

Flaremail is in beta. Opening a message
marks it read; **Mark as unread** restores its unread state. Move mail out of
Spam or Trash before expiry to keep the message and its attachments.

External images load only when you allow them for that message view. Loading
them can reveal your IP, site cookies and that you opened the email. Some
tracking-like images are filtered, but not all tracking can be detected.
Unsubscribe links require manual review.

See [usage and safety](docs/USAGE.md) for controls, limits and sending policy.
Attachments are not malware-scanned, and stored mail is not end-to-end encrypted.

## How it works

```text
Incoming mail -> Email Routing -> Worker
                                  |-> R2: original MIME
                                  |-> D1: message index
                                  |-> Queue -> parser -> R2: bodies and attachments
                                  `-> optional forwarding copy (owner mail only)

Browser -> Access -> Worker: JWT, membership and origin checks -> UI/API -> D1 + R2

Compose -> D1: send reservation -> R2: archive -> Queue -> Email Sending
Calendar -> Access -> Worker -> D1: personal events
Calls -> calendar link -> Cloudflare Meet in a separate tab
Office -> browser editor -> Drive API -> D1: file index + R2: private contents
```

Queues contain message IDs, not mail bodies. R2 has no public URL or bucket domain. The Worker checks authentication before serving the UI, API or downloads. `workers.dev` and preview URLs are disabled.

This is not end-to-end encryption. Cloudflare and account administrators can access stored messages.

The five apps share one Worker and Access policy. Only the Meet room itself opens outside the private workspace.
See [usage](docs/USAGE.md#flare-calendar) and [account isolation](docs/ARCHITECTURE.md#private-workspaces).

## Search

Search uses D1 FTS5 and matches word prefixes. Multiple words must all match. It currently indexes sender fields, subjects and message text, with inbound text limited to the first 262,144 UTF-16 code units.

The search box searches across folders other than spam and trash, while keeping the selected domain and address filters. Recipients, attachments and drafts are not searched. Quoted phrases and operators such as `from:`, `after:` and `has:attachment` are not supported yet.

The [search tasks](TODO.md#search) cover operators, filters, result highlighting and larger mailboxes.

## Configuration and credentials

Resource names and `EMAILFLARE_*` settings retain Emailflare for compatibility with existing installations.

Private configuration, installation journals and routing snapshots are stored outside the checkout:

| Platform | Default directory |
| --- | --- |
| Windows | `%LOCALAPPDATA%\emailflare` |
| Linux / macOS | `$XDG_CONFIG_HOME/emailflare`, or `~/.config/emailflare` |

Set `EMAILFLARE_HOME` to use another directory outside the source tree. `EMAILFLARE_INSTANCE` selects an installed instance; otherwise CLI commands use the last active one.

API tokens entered in the wizard stay in process memory and must be entered again after restart. Wrangler stores OAuth credentials in the separate `cloudflare-auth` directory under private state, or its configured OS credential backend. Your normal Wrangler login is not replaced.

Instance files contain addresses, account/resource IDs and Access settings, but not pasted API tokens. Keep this directory private, restrict its OS permissions and back it up separately. Do not commit it or include it in issue reports.

## Development and deployment

```sh
npm run check          # TypeScript, Worker, installer and release tests, build
npm run test:browser   # Workspace and installer in Chromium (Edge on Windows)
npm run test:browser:all  # Chromium, Firefox and WebKit
npm run scan:public    # Source and Git index privacy checks
npm run scan:history   # Reachable historical files and commit metadata
npm audit
```

See [local checks](CONTRIBUTING.md#local-checks) for browser installation and
the optional LibreOffice tests. GitHub Actions runs these checks without
deploying. Tests use local Worker resources and example messages; sending and
provisioning APIs are mocked. Test login, delivery and backup restoration on your own
installation. The project has not had an independent security audit.

`npm run dev` starts the local UI. `npm run dev:worker` uses the active private config and still requires Access authentication.

For an existing installation, [back up D1 and R2](#mailbox-export-and-backup) and apply migrations **before**
deploying the updated Worker. `0003_mail_counts.sql` initializes folder counts
from your existing mail and keeps them updated. `0004_calendar.sql` creates
the personal events table. `0005_drive.sql` adds file metadata and deferred R2 cleanup.
`0006_private_workspaces.sql` assigns existing data to the original owner and adds user accounts.
`0007_mail_retention.sql` starts a full retention period for existing Spam and Trash.
Check the [cleanup schedule](docs/INSTALLER.md#mail-cleanup) when upgrading.
The setup wizard runs migrations on new installs. Prepare the optional [Office runtime](docs/USAGE.md#enabling-the-office-engine) in each checkout before builds that should include it.

```sh
npm run db:remote
npm run deploy
npm run verify:private -- https://inbox.example.com
```

Review migrations before running `db:remote`. Token-based CLI deployments need `CLOUDFLARE_API_TOKEN` in the terminal environment; OAuth deployments use the setup login. Do not save tokens in source files or shell history.

## Known limits

- No conversation view, labels, general-purpose rules, contacts or scheduled sending yet.
- Forwarding quotes plain text. Reattach any files manually. Calendar supports one personal calendar; recurrence, invitations, reminders and provider sync are not implemented.
- SPF and DKIM failures can flag mail for review. Authentication cannot identify every spam message. Source-IP rules require a trusted runtime source IP, currently unavailable.
- External images require per-view consent; the browser then contacts those servers directly, revealing IP/open information and potentially site cookies. Known trackers are filtered, but arbitrary images can still track. Other remote resources and active links stay blocked.
- No IMAP/POP service, mail-history importer, shared inboxes or offline cache.
- Drafts save text and recipients, not attachments. Reattach files when reopening them.
- Mail expiry removes original messages, bodies and attachments. Drive has its own Trash and a confirmed permanent-delete action.
- Office edits trusted documents up to 16 MiB and text files up to 1 MiB. Larger files can be stored and downloaded from Drive. Formatting, fonts and advanced features can change on export. Keep backups of important files. There is no simultaneous editing or version history.
- Message display is capped at 2,097,152 UTF-16 code units each for text and HTML. Original MIME is retained.
- Inbound MIME parsing is bounded by message size, aggregate headers, part count, nesting depth and forwarded-address count; malformed mail remains available as the original `.eml`.
- CID/data raster images support PNG, JPEG, GIF and WebP, up to 2 MiB and 16 megapixels each; CID previews total at most 8 MiB and message previews process at most 24 images. Other attachments can be downloaded or saved to Drive within its size limit.
- Attachments are not malware-scanned. Spam classification and bounce/event handling are limited.
- Provider acceptance does not mean delivery. An uncertain send is recorded as `send_unknown` and is not automatically resent.

Planned work and dependencies are tracked in [TODO.md](TODO.md).

## Mailbox export and backup

**Export .eml** downloads the original received message, including MIME attachments.
For sent mail you get Flaremail's archived copy, which can differ from what
Cloudflare delivered. There is no built-in bulk export or mailbox importer.

For a manual backup, use a quiet period, let queued work finish and pause edits.
D1 exports can temporarily block queries. The two stores are captured separately:

- **D1 (`MAIL_DB`)** holds folders, read status, drafts, rules, calendar events
  and the keys that link messages, attachments and Drive files to R2.
- **Private R2 (`MAIL_BUCKET`)** holds message originals at `messages/<id>/original.eml`,
  parsed bodies, attachment bytes, outgoing payloads and Drive files.

For an installer deployment, confirm the [active instance](#configuration-and-credentials)
and save its private configuration and deployed revision. Create a fresh encrypted
backup directory outside the checkout. Configure an
[rclone remote](https://developers.cloudflare.com/r2/examples/rclone/) named `r2`
with read-only access to the mailbox bucket. Replace `YOUR_BUCKET` and the
example paths, then run from the project directory:

```sh
node scripts/wrangler.mjs d1 export MAIL_DB --remote --compatibility sqlite3_cli_only --output /private/backup/mail.sql
rclone copy r2:YOUR_BUCKET /private/backup/r2
```

Keep Wrangler's temporary download link private. The [SQLite CLI export](https://developers.cloudflare.com/api/d1/methods/export/)
includes the FTS5 search index. To inspect it locally, use an FTS5-enabled
SQLite CLI with a new database:

```sh
sqlite3 -bail /private/backup/mail.db ".read /private/backup/mail.sql"
```

Check that the database's R2 keys match the copied paths and open sample `.eml`
files and attachments. Test recovery in isolation with sending disabled.

- **Recent recovery:** [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
  overwrites D1 in place using up to 7 days of history on Workers Free or
  30 days on Workers Paid. Restore missing R2 files separately under their original keys.
- **Rebuilding from the archive:** D1 cannot import this dump directly. Apply
  the matching migrations to an empty database. Restore `workspace_users`
  (update the seeded owner row), then `mailboxes`. Transfer `messages` with
  their retention dates before `attachments`, then `drafts`, `spam_rules`,
  `calendar_events`, `drive_files`, `rate_limits`, `retired_sends`,
  `mail_cleanup` and `drive_cleanup`. Let the triggers rebuild `messages_fts`
  and `mail_counts`. Restore the matching R2 files under their original keys.

Forwarding covers incoming owner mail only. `npm run export:template` exports source code
and excludes mailbox data.

## Maintenance

Monitor the main and dead-letter queues, parse failures, failed/unknown sends, forwarding failures and Cloudflare quotas. Keep the independent owner email protected with MFA.

For receiving rollback, restore only the selected exact-address rules from the private routing snapshot. Do not restore an entire zone or delete stored mail. Existing mail in other providers is not imported or deleted.

See [SECURITY.md](SECURITY.md) for access controls, storage handling and reporting.

## Contributing

```sh
git config core.hooksPath .githooks
npm run scan:public
npm run export:template
```

The hook checks staged files. Source exports exclude configuration, credentials,
mail, logs and build output. Review diffs and commit metadata too; the scanner
cannot catch every secret.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR. Maintainers can find
repository settings and release checks in [docs/RELEASING.md](docs/RELEASING.md).

## License

No license has been selected. Flaremail is not an official Cloudflare product.
