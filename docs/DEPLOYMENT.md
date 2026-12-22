# Deploy updates and recover a mailbox

Use this guide for an **existing** installation. For a new hostname, follow the [setup wizard](QUICKSTART.md) or [manual installation](INSTALLER.md#manual-installation-and-maintenance). Merging a pull request runs checks only. Deployment is a separate, authenticated operation.

[Select the installation](#select-the-installation) · [Back up](#back-up-d1-and-r2) · [Upgrade](#upgrade-the-worker-and-database) · [Verify](#verify-the-deployment) · [Recover](#recovery)

> **Before the first multi-user upgrade:** keep Cloudflare Access restricted to the original owner. Migration `0006` changes the draft and calendar keys. Deploy the compatible Worker to all traffic before adding anyone. Never run single-user code against a database that contains member data.

## Select the installation

Run commands from the root of the reviewed checkout using Node.js 24 or newer. Installer-managed commands read an external directory:

| Platform | Default private state |
| --- | --- |
| Windows | `%LOCALAPPDATA%\emailflare` |
| Linux and macOS | `$XDG_CONFIG_HOME/emailflare`, falling back to `~/.config/emailflare` |

`EMAILFLARE_HOME` overrides this location and must be outside the checkout. The installer records its last selection in `active.json`. On machines with multiple installations, explicitly select one for this terminal. Replace `emailflare-demo` with the instance name.

```sh
# bash or zsh
export EMAILFLARE_INSTANCE=emailflare-demo
```

```powershell
# PowerShell
$env:EMAILFLARE_INSTANCE = 'emailflare-demo'
```

Inspect `instances/<name>/wrangler.jsonc` and `installation.json` privately. Confirm the account, Worker, hostname, D1 ID, bucket, queues, addresses, Access team and AUD against the dashboard. Check that `main`, `assets.directory`, `$schema` and `migrations_dir` point to this checkout. Update absolute paths after moving it. Keep the private files in JSON format and restrict OS access to them.

- **Wizard OAuth:** the CLI wrapper uses the installer's separate Wrangler login under `cloudflare-auth`. If it expired, sign in through `npm run setup` again and stop the wizard. Do not reinstall the instance.
- **API token:** the wizard holds pasted tokens in memory. For a CLI upgrade, supply a [scoped token](INSTALLER.md#api-token) through `CLOUDFLARE_API_TOKEN` in the deployment environment. Keep credentials out of files in the checkout, command history and screenshots.
- **Manual Wrangler installation:** use your original authentication method and absolute private config path. Use the [manual commands](#manual-wrangler-upgrades) instead of the installer wrappers for remote operations.

## Prepare the release

Install dependencies and run the checks before the maintenance window. If the current deployment includes desktop LibreOffice, [prepare the pinned runtime](USAGE.md#enabling-the-office-engine) again in a fresh checkout before building.

```sh
npm ci
npm run check
node scripts/wrangler.mjs d1 migrations list MAIL_DB --remote
node scripts/wrangler.mjs deploy --dry-run
```

Review the binding names and each pending file under `migrations/`. A dry run packages the Worker without publishing it. A clean build does not validate remote resources or the user's ability to sign in.

| Migration | Effect on an existing installation |
| --- | --- |
| `0003_mail_counts.sql` | Initializes folder counts from stored mail. |
| `0004_calendar.sql` | Creates the events table. |
| `0005_drive.sql` | Adds file metadata and cleanup records for replaced Drive objects. |
| [0006_private_workspaces.sql](../migrations/0006_private_workspaces.sql) | Assigns existing mail, drafts, rules, counts and events to the owner. Reserves historical addresses. The verified owner's first login adopts matching legacy Drive files. |
| [0007_mail_retention.sql](../migrations/0007_mail_retention.sql) | Starts a full 30-day Spam or 90-day Trash period at migration for existing messages, regardless of receipt date. Adds cleanup and duplicate-send records. |

Test the upgrade on disposable storage first. Keep `OWNER_EMAIL`, `MAILBOX_ADDRESSES`, the Access issuer and application audience unchanged. Leave `MEMBER_ADDRESSES` empty on the initial upgrade unless you have reviewed a pool of fresh addresses. Preserve all existing assignments on later upgrades.

## Back up D1 and R2

1. Record the deployed Worker version and source revision. Save the private configuration, installation journal, routing snapshots and existing DNS, Access and schedule settings in protected storage.
2. Arrange a quiet period. Finish Office edits and uploads, pause user changes and let pending ingestion and sends finish. Check both queues. Plan how to hold or safely route incoming mail while writes are paused. Avoid running cleanup or making routing changes during the copy. D1 exports can briefly block queries.
3. Create a **new encrypted backup directory outside the checkout**. D1 and R2 have separate snapshots. D1 holds accounts, mail metadata, drafts, rules, calendar events and object keys. R2 holds original MIME, message bodies, attachments, outgoing payloads and Drive bytes. You need both stores from the same period.
4. Configure a [read-only rclone remote](https://developers.cloudflare.com/r2/examples/rclone/) named `r2` for the specific bucket. Replace `YOUR_BUCKET` and the example paths in these commands. Keep Wrangler's temporary export URL private.

```sh
node scripts/wrangler.mjs d1 export MAIL_DB --remote --compatibility sqlite3_cli_only --output /private/backup/mail.sql
rclone copy r2:YOUR_BUCKET /private/backup/r2
rclone check r2:YOUR_BUCKET /private/backup/r2
```

The [SQLite CLI export](https://developers.cloudflare.com/api/d1/methods/export/) includes FTS5 virtual tables. Open it with an FTS5-enabled SQLite CLI in a **new** database. This format cannot be imported directly into D1.

```sh
sqlite3 -bail /private/backup/mail.db ".read /private/backup/mail.sql"
sqlite3 -bail /private/backup/mail.db "PRAGMA integrity_check; PRAGMA foreign_key_check;"
```

Expect `ok` and no foreign-key violations. Compare nonempty `messages.raw_key`, `content_key`, `payload_key`, `attachments.object_key` and, when present, `drive_files.object_key` with the copied paths. Open sample originals, attachments and files privately. Reconcile changes made during the backup and rehearse [recovery](#recovery) before proceeding. Forwarding and `npm run export:template` cannot replace these backups.

## Upgrade the Worker and database

Keep writes paused. Confirm the backup is readable, the queued work is drained and the selected instance still matches the reviewed configuration. Keep existing mail routes, access restrictions and sender settings intact. Stop on any failed step.

```sh
npm run db:remote
npm run deploy
node scripts/wrangler.mjs d1 migrations list MAIL_DB --remote
npm run verify:private -- https://inbox.example.com
```

Replace the last URL with your own HTTPS origin, **without** a trailing slash. `db:remote` applies pending migrations. `deploy` rebuilds the UI and publishes the Worker. Avoid gradual rollouts across incompatible schema versions. Check that the new version serves 100% of traffic and that no migrations remain.

### Manual Wrangler upgrades

For a configuration maintained outside the installer, use the same reviewed checkout, backup procedure and maintenance window. Replace `/private/wrangler.jsonc` with the actual absolute path. Include the [Cron Trigger](#mail-cleanup) in this file. Run `npm ci` and `npm run check` before the preview.

```sh
npx wrangler d1 migrations list MAIL_DB --remote --config /private/wrangler.jsonc
npx wrangler deploy --dry-run --config /private/wrangler.jsonc
```

For the D1 backup above use `npx wrangler d1 export MAIL_DB --remote --config /private/wrangler.jsonc --compatibility sqlite3_cli_only --output /private/backup/mail.sql`. After verifying the backup, apply the update:

```sh
npx wrangler d1 migrations apply MAIL_DB --remote --config /private/wrangler.jsonc
npx wrangler deploy --config /private/wrangler.jsonc
npx wrangler d1 migrations list MAIL_DB --remote --config /private/wrangler.jsonc
npm run verify:private -- https://inbox.example.com
```

## Verify the deployment

| Check | Expected result |
| --- | --- |
| Anonymous browser and `verify:private` | Cloudflare Access redirects or denies the UI, API, assets and downloads. Investigate any `503` even if the privacy check passes: a locked Worker can block anonymous traffic while all logins fail. |
| Original owner | Sign in afresh. Check old mail, counts, search, drafts, rules, events and Drive downloads. Save and reopen a test Office file. Reopen tabs from before the upgrade. |
| Access and storage | An unlisted identity is denied. The hostname is fully protected, `workers.dev` and previews are disabled, and R2 has no public URL or custom domain. |
| Mail | Resume the intended routes and consumers. Receive one external test message with an attachment. Verify parsing, search and the owner safety copy if configured. Only test outbound mail after [sending setup](INSTALLER.md#6-enable-sending). |
| Background work | Confirm a successful scheduled invocation, check both queues and investigate pending parsing, forwarding, `send_failed` or `send_unknown` outcomes. |
| Members | After the owner checks pass, follow [private user setup](INSTALLER.md#private-user-accounts). Use two separate browser profiles and distinct test subjects and files. Each account should see only its own content and From addresses. |

Resume normal edits after the checks pass. Monitor Workers errors and CPU use, D1 and R2 usage, queue retries and dead-letter messages. Access session length is controlled in [Zero Trust](INSTALLER.md#change-an-existing-8-hour-session-to-24-hours).

## Mail cleanup

New installs schedule cleanup every five minutes. Installer-managed deploys supply this default when an older config omits schedules. For direct Wrangler deployments, put this at the top level of the private config:

```json
{
  "triggers": { "crons": ["*/5 * * * *"] }
}
```

Explicit schedules take precedence. An empty `crons` list disables cleanup. Verify the trigger and recent invocations in the Worker's Cloudflare dashboard. A test message in Spam or Trash shows the deadline; move it out to cancel expiry. Do not age real messages to test deletion.

Each run processes up to 15 expired messages and 15 pending R2 prefixes. The Worker removes the D1 row, search entry and attachment metadata and updates counts together. Failed R2 deletions stay in `mail_cleanup` for retry. Incomplete inbound parses get a 20-minute delay before object cleanup to catch late writes. Outgoing messages still preparing, queued or sending are skipped. Provider failures, stalled work or backlogs can delay deletion.

## Recovery

| Symptom | Response |
| --- | --- |
| Installation interrupted before completion | Keep `installation.json` and use [Resume a saved installation](INSTALLER.md#failure-and-resume). |
| Login fails after deployment | Check hostname, Access policy, team URL, AUD, active membership and the original identity provider. An account pins the issuer and subject on first login. Keep authentication enabled. |
| A new receiving rule sends mail to the wrong destination | Restore only the affected rule from its [routing snapshot](INSTALLER.md#receiving-rollback). Leave unrelated rules and stored mail intact. |
| Send status is unknown | Check delivery with the provider and recipient before sending again. A queued retry or a second submission may duplicate delivery. |
| Migration succeeded but deployment failed | Limit access, preserve new mail and retry the matching, reviewed Worker. Use an older Worker only when it supports the current schema and account boundaries. |

**Never revert to a pre-`0006` Worker over member data.** It can read across accounts even if Access allows only the owner. Preserve current D1 and R2 state before recovery, including mail received since the last backup.

For recent recovery, [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) overwrites D1 in place within the plan's recovery window. Restore matching R2 files separately under their original keys. Database history cannot recover deleted objects.

For an archive restore, work in an isolated installation with receiving, sending, queue consumption and scheduled cleanup disabled. Apply the matching migrations to an empty D1 database. Transfer rows from the verified SQLite copy using the matching schema:

1. Restore `workspace_users` (update the seeded owner row), then `mailboxes`. Preserve IDs, pinned identities, revisions and suspensions.
2. Restore `messages` with their retention timestamps, then `attachments`. Let the triggers rebuild `messages_fts` and `mail_counts`.
3. Restore `drafts`, `spam_rules`, `calendar_events`, `drive_files`, `rate_limits`, `retired_sends`, `mail_cleanup` and `drive_cleanup` where present.
4. Restore the corresponding private R2 objects under the same keys. Reconcile pending sends and cleanup entries before restarting consumers or schedules. Repeat the deployment checks in isolation.

Flaremail has no one-click archive importer. Keep earlier backups and the original installation until the recovered data and account separation have been verified.
