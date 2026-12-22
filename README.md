# Flaremail

Run email for your domains in your own Cloudflare account. Each person signs in through Cloudflare Access and gets a private inbox, calendar and Drive. Open attachments in Office, save changes to Drive and add a meeting to your calendar from a message.

**[Install on Cloudflare](docs/QUICKSTART.md)** · [Upgrade an existing mailbox](docs/DEPLOYMENT.md) · [Add users](docs/INSTALLER.md#private-user-accounts) · [Screenshots](docs/screenshots/README.md) · [User guide](docs/USAGE.md)

[![Flaremail inbox showing unread mail, two domains, the five apps and the owner's Manage users control](docs/screenshots/mail-01-inbox.png)](docs/screenshots/mail-01-inbox.png)

Flaremail is in beta. **Receiving and sending are separate.** Changing MX records affects every address on a domain. Sending is disabled on a new installation. Cloudflare permits [transactional email only](https://developers.cloudflare.com/email-service/reference/faq/). Check that your use qualifies before enabling it.

## Features

| App | What you can do |
| --- | --- |
| [Mail](docs/USAGE.md#everyday-use) | Filter by address, domain, unread status or attachments. Search sender, subject and message text. Save drafts, reply, forward, organize up to 50 messages at a time and export `.eml` files. |
| [Calendar](docs/USAGE.md#flare-calendar) | Plan timed or all-day events in month, week and agenda views. Turn a message subject into an event and export `.ics` files. |
| [Calls](docs/USAGE.md#flare-calls) | Create a room link, schedule it and see upcoming calls. Rooms open in Cloudflare's public Meet demo. **Anyone with the link can join.** |
| [Drive](docs/USAGE.md#flare-drive) | Upload files up to **10 GiB** each, save mail attachments, search, star and restore files. Attach copies to outgoing mail, up to **10 MiB** total. |
| [Office](docs/USAGE.md#flare-office) | Edit documents, spreadsheets and slides up to **16 MiB**, or text and Markdown up to **1 MiB**. Save to Drive, download changes or save a copy after a version conflict. |

## Screenshots

These are local captures with fictional accounts and content. Select any image to open it at full size.

| Reading in dark mode | Writing a message |
| :---: | :---: |
| [![Expanded message with an attached image and external images blocked](docs/screenshots/mail-02-reader-dark.png)](docs/screenshots/mail-02-reader-dark.png) | [![Compose with a selected From address, To and Cc](docs/screenshots/mail-03-compose.png)](docs/screenshots/mail-03-compose.png) |
| **Weekly calendar** | **Upcoming calls** |
| [![Week view with timed events and an all-day deadline](docs/screenshots/mail-09-week.png)](docs/screenshots/mail-09-week.png) | [![Create a meeting or join a scheduled call](docs/screenshots/mail-05-calls.png)](docs/screenshots/mail-05-calls.png) |
| **Private files** | **Document editor** |
| [![Drive showing starred files and download controls](docs/screenshots/mail-06-drive.png)](docs/screenshots/mail-06-drive.png) | [![Editing a DOCX document in the browser](docs/screenshots/mail-10-editor.png)](docs/screenshots/mail-10-editor.png) |

[Mobile inbox](docs/screenshots/mail-08-mobile.png) · [Month view](docs/screenshots/mail-04-calendar.png) · [Office launcher](docs/screenshots/mail-07-office.png) · [Manage users](docs/screenshots/mail-11-users.png) · [Spam](docs/screenshots/mail-12-spam.png) · [Trash](docs/screenshots/mail-13-trash.png) · [Installer walkthrough](docs/QUICKSTART.md)

## Install

For a **new** installation, use Node.js 24 or newer, npm, a Cloudflare DNS-managed domain, an unused inbox subdomain and a Zero Trust organization with a login provider or One-time PIN. Choose an owner login **outside every hosted mail domain** so you can sign in if mail delivery stops.

You need Workers, D1, R2 and Queues. Review [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Email Service pricing](https://developers.cloudflare.com/email-service/platform/pricing/) first. Cloudflare usage can incur charges.

The clone command below downloads the default branch. If you are reading another branch, use **Code → Download ZIP** on that branch and start with `npm ci` in the extracted project. The web editors are included. For optional desktop LibreOffice, [prepare the runtime](docs/USAGE.md#enabling-the-office-engine) after `npm ci` and before setup.

```sh
git clone https://github.com/unknownhad/flareemail.git
cd flareemail
npm ci
npm run setup
```

1. Open the full `127.0.0.1` URL printed by the installer. Keep its temporary key private. Connect with OAuth or a [scoped API token](docs/INSTALLER.md#api-token).
2. Protect the entire inbox hostname with an exact-email, owner-only Access policy. Preview the resources and confirm **Provision & deploy**. The installer leaves mail routing and sender DNS unchanged.
3. Verify owner access and denied access for an unlisted identity. Review the domain's existing mail setup before enabling Email Routing. Connect **one test address** and check a message and attachment from an independent inbox.
4. Stop the installer. The deployed workspace runs on Cloudflare. Enable [outgoing mail](docs/INSTALLER.md#6-enable-sending) separately if eligible.

**[Follow the illustrated setup guide](docs/QUICKSTART.md)** for each screen and confirmation. The [installation reference](docs/INSTALLER.md) covers permissions, Access, interrupted setup, receiving rollback and manual Wrangler deployment.

## Multiple users

| Example | Purpose |
| --- | --- |
| `owner@example.net` | Independent Cloudflare Access login for the installation owner |
| `me@example.com` | Owner mailbox in `MAILBOX_ADDRESSES` |
| `maya@example.net` | An independent Access login for a member |
| `maya@example.com` | A fresh address in `MEMBER_ADDRESSES`, permanently assigned to that member |

Reserve fresh addresses in the private configuration. In **Manage users**, assign them to the verified login. Then allow that exact email in Access, test sign-in and connect the receiving routes. [Follow the onboarding steps](docs/INSTALLER.md#private-user-accounts) in that order.

The owner can manage membership. Flaremail limits mail, search, drafts, rules, events and files to the signed-in account, including for the owner. Suspension keeps the address and data reserved. Optional forwarding copies apply only to owner mail. Cloudflare and administrators with storage access can read the underlying data.

## Spam and retention

| Mail folder | Automatic deletion | How to keep a message |
| --- | --- | --- |
| Spam | After **30 days** | Choose **Move to Inbox** or move it to Archive. |
| Trash | After **90 days** | Choose **Restore message** before the deadline. |

The clock starts when a message enters the folder. Moving it out cancels the timer; moving it back starts a fresh one. Open a message to see the local deadline. The [scheduled cleanup](docs/DEPLOYMENT.md#mail-cleanup) removes the original, body, attachments and search entry. Separately saved Drive files, forwarded copies and backups are independent.

An explicit SPF or DKIM failure reported by Cloudflare moves mail to Spam unless DMARC passes or the same method also passes. Missing checks, soft failures and temporary errors alone do not trigger this rule. Personal spam rules take priority. **Review Spam regularly:** forwarded messages can fail authentication, and unwanted messages can pass it.

## Usage and safety

- Mail HTML opens in a sandbox. Loading external images can disclose your IP, site cookies and that you opened a message. Attachments have no malware scan. Only open trusted files in Office.
- [Search](docs/USAGE.md#search) matches word prefixes in messages outside Spam and Trash. It excludes drafts and attachment contents.
- Drafts keep text and recipients. Reattach files when reopening a draft. A `send_unknown` result needs a delivery check before you retry.
- The workspace has no IMAP/POP service, mail-history importer, shared inboxes, simultaneous document editing or end-to-end encryption.

See [usage and limits](docs/USAGE.md) and [security and private reporting](SECURITY.md). Flaremail has not undergone an independent security audit.

## How it works

```text
Browser → Cloudflare Access → Worker → D1: accounts, message index, drafts, events, file metadata
                                    → private R2: original mail, bodies, attachments, Drive files

Incoming mail → Email Routing → Worker → Queue → MIME parsing and indexing
Outgoing mail → Worker → private archive → Queue → Cloudflare Email Sending
Cron Trigger  → Worker → expired mail and pending R2 cleanup
```

One Worker serves the app and checks identity and membership. Queue jobs carry message IDs. Editors run in the browser. Shared infrastructure means shared Cloudflare quotas. See [architecture and account isolation](docs/ARCHITECTURE.md#private-workspaces).

## Development and deployment

**Already running Flaremail?** Use the [deployment and recovery guide](docs/DEPLOYMENT.md). Back up D1, R2 and private configuration together, review the migrations, and deploy the matching Worker in a maintenance window. Never run single-user code against a database containing member data.

### Configuration and credentials

The installer keeps [private configuration](docs/DEPLOYMENT.md#select-the-installation) outside the repository. The package name and `EMAILFLARE_*` variables retain their original spelling for compatibility. Never publish the installer URL, tokens, configuration, mail or backups.

### Mailbox export and backup

Open a message and choose **Export .eml** to download it. Sent mail exports use the archived copy. For all accounts, use the [D1 and R2 backup and restore procedure](docs/DEPLOYMENT.md#back-up-d1-and-r2). `npm run export:template` exports source code only.

### Contributing

```sh
npm ci
npm run check
```

This runs TypeScript, Worker, installer and release tests and builds the UI. [Contributor instructions](CONTRIBUTING.md#local-checks) cover Chromium, Firefox, WebKit and privacy checks. GitHub Actions runs tests without production credentials or a deployment step. See [maintainer notes](docs/RELEASING.md) for the release policy.

## License

No license has been selected. Flaremail is an independent project unaffiliated with Cloudflare.
