# Cloudflare installation reference

[Illustrated setup](QUICKSTART.md) · [Access](#3-configure-access-before-deploying) · [Receiving](#5-connect-receiving-addresses) · [Sending](#6-enable-sending) · [Users](#private-user-accounts) · [Manual deployment](#manual-installation-and-maintenance)

Use this guide to create a new instance. For an existing mailbox, follow [deployment, backups and recovery](DEPLOYMENT.md). GitHub Actions runs checks only.

## 1. Before you start

Use Node.js 24+ and npm from the root of the same revision as this guide. Choose a new resource name and unused inbox subdomain. Keep existing mailbox resources separate; the installer rejects names already in use.

Confirm that Workers, D1, R2 and Queues are available in the chosen account. The [template](../wrangler.example.jsonc) requests a `cpu_ms` limit of 30,000. Check [Workers plan limits](https://developers.cloudflare.com/workers/platform/limits/) and [mail processing limits](https://developers.cloudflare.com/email-service/platform/limits/) before provisioning. Large messages may exceed the Workers Free CPU budget. Review account charges first.

Create or review your Cloudflare Zero Trust organization and identity provider in the dashboard. Use an independent recovery/login email with MFA. The wizard does not change account billing, organization-wide login settings or identity providers.

Email Routing must be enabled on each receiving zone before connecting rules. **MX changes affect the whole domain.** Inventory every current destination and record the existing MX, SPF, DKIM, DMARC and catch-all configuration. Preserve delivery for all addresses when planning the switch. The wizard cannot import mail from another provider.

For a forwarding safety copy, verify an independent destination in Cloudflare Email Routing before entering it in setup.

## 2. Start the installer

```sh
npm ci
npm run setup
```

If port 8788 is in use, choose another with `npm run setup -- --port 8789`. For [desktop LibreOffice](USAGE.md#enabling-the-office-engine), prepare the optional runtime between dependency installation and setup. The web editors are included by default.

Open the full `http://127.0.0.1:…/#key=…` URL printed in the terminal. The random launch key authorizes setup API calls; it is not a Cloudflare credential. The page holds it in memory and removes it from the URL. Reopen the full launch URL after reloading.

The server listens on IPv4 loopback and checks Host, Origin, fetch metadata, JSON body limits and the launch key. It allows no cross-origin API access and loads no third-party assets. Do not expose or tunnel the setup port.

Anyone controlling your machine or its browser can still access your setup session. Stop the installer after use.

### OAuth

Choose **Sign in with Cloudflare OAuth**, then open the displayed Cloudflare approval link. Wrangler handles PKCE, state, callback and refresh. The callback uses Wrangler's localhost port 8976; keep it available. In WSL, both the setup URL and callback must be reachable through local port forwarding. For a remote/headless machine, prefer an API token rather than exposing these ports.

Credentials are stored under the private state's isolated `cloudflare-auth` XDG configuration directory. The normal system Wrangler login is not replaced. **Use saved setup OAuth login** reconnects to that isolated store.

Requested scopes cover account/user read, Workers/scripts/routes write, D1 write, zone read, Queues write, Email Routing write and Email Sending write. R2 management uses Workers authorization. Wrangler also requests offline access to refresh the login. No billing scope is requested.

Wrangler OAuth does not grant Access-app creation permissions. Configure Access in the dashboard and supply the team URL/AUD, or use a scoped API token. Keep the Worker's authentication checks enabled.

### API token

Create a custom, narrowly scoped token in the Cloudflare dashboard. Restrict it to the intended account and zones. Current permission labels may vary:

| Scope | Permission used |
| --- | --- |
| Account | Account Settings: Read (account discovery/validation) |
| Account | Workers Scripts: Edit |
| Account | Workers R2 Storage: Edit |
| Account | D1: Edit |
| Account | Queues: Edit |
| Account | Email Routing Addresses: Read (verified safety-copy check) |
| Account/zone, as shown | Email Sending: Read (only for the separate enable-sending check) |
| Zone | Zone: Read |
| Zone | Workers Routes: Edit (custom hostname) |
| Zone | Email Routing Rules: Edit (only for explicit receiving cutover) |
| Optional account | Access: Organizations: Read and Access: Apps and Policies: Edit |

Product availability and permission labels can vary by account. Use scoped tokens rather than a global API key, set an expiration and revoke the token when no longer needed.

Paste the token into the password field. It is sent only to the local setup process, held in memory and passed to the Cloudflare API/CLI. It is not saved to disk or browser storage. Raw CLI output is discarded; Wrangler on-disk logs and telemetry are disabled for installer subprocesses.

## 3. Configure Access before deploying

In **Zero Trust → Access controls → Applications**, create a **Self-hosted** application:

- Domain: the exact inbox hostname, covering all paths.
- One Allow policy with Include → Emails → your exact owner login email.
- No Everyone, email-domain includes, Bypass, public service-token policy or public path override.
- Use a 24-hour application session on a trusted personal device, and your existing identity provider or One-time PIN. Set the owner policy's session duration to 24 hours or **Same as application session timeout**. Prefer a shorter session on shared devices.

Copy the Access team URL (`https://your-team.cloudflareaccess.com`) and application's AUD tag into the wizard.

Alternatively, an API token with Access permissions can create this application. The wizard creates and checks one exact-email policy; it refuses overlapping applications. Complete your Zero Trust organization and login-provider setup first.

The Worker checks the signed Access JWT and active account on each protected request. First sign-in pins the verified issuer and subject. Test the dashboard policy, the intended owner login and a denied identity after deployment. Keep the login and issuer stable.

### Change an existing 8-hour session to 24 hours

Updating the source does not change an existing Cloudflare Access application.
In **Zero Trust → Access controls → Applications**, edit only the inbox app:

1. Set its **Session Duration** to **24 hours** and save.
2. Edit its exact-email Allow policy. Set **Session Duration** to **24 hours** or
   **Same as application session timeout**; a policy-specific 8-hour value
   otherwise takes precedence.
3. Sign out and sign back in to obtain a new token. A previously issued token
   keeps its original expiration.

Keep the exact-email rule, JWT expiry checks, MFA and logout controls.
Longer sessions increase the exposure window of a stolen cookie. The installer
does not change organization-wide, identity-provider or Cloudflare One Client
settings; those may independently require earlier reauthentication. See
[Cloudflare session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/).

## 4. Preview, provision and deploy

Use **Load Cloudflare accounts** to select the account. Enter a fresh instance name (3–40 lowercase letters, digits or hyphens, starting with a letter), an unused hostname and an independent owner login. The wizard accepts addresses at the apex of each Cloudflare zone in this account. Mail subdomains require manual configuration.

| Address field | Use |
| --- | --- |
| Exact mailbox addresses you own | 1–30 addresses for the original owner, without wildcards or display names. |
| Private addresses for other users | Optional, unused addresses reserved for members. Assign them after deployment in **Manage users**. |
| Optional verified safety-copy email | An independent address outside all hosted mail domains. Only incoming owner mail can produce a copy. |

The preview makes no changes. To install, enter `INSTALL your-instance-name` and acknowledge the Access settings and costs.

Setup then:

1. Creates/checks the owner-only Access app if requested.
2. Creates D1, a dedicated R2 bucket with its managed public URL disabled, and main/dead-letter queues.
3. Writes an external private Wrangler configuration with absolute source/build/migration paths.
4. Applies repository D1 migrations, builds the UI and deploys the Worker.
5. Attaches the inbox hostname with existing-origin and existing-DNS overrides disabled.

Generated configurations use `routes: []`; hostname attachment is a separate API call. This avoids Wrangler's non-interactive custom-domain flow, which can replace DNS automatically.

The result gives the instance name, origin and private config path. Save these securely. Sending starts disabled. Connecting receiving aliases is a separate operation. The installer leaves MX records and sender DNS alone.

### Verify the new instance

Open the deployed URL in a fresh browser profile. Sign in as the owner and check the address list. Verify that an unlisted identity is denied in a separate profile. Run the anonymous check from the checkout you deployed:

```sh
npm run verify:private -- https://inbox.example.com
```

Use your exact origin with no trailing slash. Investigate every unexpected result, including `503` responses, before routing mail. Check that R2 public access is disabled and verify the [Cron Trigger](DEPLOYMENT.md#mail-cleanup). See [all deployment checks](DEPLOYMENT.md#verify-the-deployment).

### Failure and resume

Successful steps are recorded in:

```text
<private-state>/instances/<instance-name>/installation.json
<private-state>/instances/<instance-name>/wrangler.jsonc
```

Reconnect authentication, choose **Resume a saved installation** and preview the original settings. Created resources are retained after failure. If an interruption occurred before a resource was journaled, setup reports a conflict. Compare the journal with the dashboard before changing that resource.

Completed instances cannot be reinstalled through this flow. Use the receiving/sending steps or maintenance commands for later changes.

Provisioning uses several API calls, so a failed step can leave partial state. Avoid concurrent deployment or routing edits during setup.

## 5. Connect receiving addresses

1. Complete the [login and privacy checks](#verify-the-new-instance). Enable Email Routing in the dashboard after planning for all addresses on the domain. Verify Cloudflare's MX, SPF and DKIM records. Keep one SPF record per hostname.
2. In **Connect receiving addresses**, enter the installed instance name and confirm the login checks. If you restarted the wizard, authenticate again first.
3. Select one configured owner test alias. For a member address, first [add and verify that person](#add-a-person).
4. Choose **Preview selected receiving routes**. Inspect each action, type `CONNECT your-instance-name` with the actual name, then choose **Connect only these aliases**.
5. Send text, HTML, Unicode and attachment tests from an independent inbox. Check search, downloads and any owner forwarding copy. Check Spam for authentication failures.
6. Only then repeat for other approved aliases. Stop the installer when finished.

The wizard can create exact-address rules. For owner aliases only, it can replace a simple, enabled API-managed forward to the configured safety-copy destination. It refuses rules for other workers, drop actions, compound rules, duplicates and unrelated destinations.

Before editing, it checks anonymous access, compares the complete rule/catch-all state with the preview and writes a private snapshot. Afterwards it verifies the selected rules and that unrelated/catch-all rules are unchanged. It cannot prevent another administrator racing changes between API calls.

### Receiving rollback

Use the private `routing-before-*.json` snapshot. In the dashboard, restore the selected rules' original actions or remove the specific new aliases created by that operation. Partial operations record each changed rule ID. Leave the rest of the zone and stored mail unchanged.

Forwarding is a safety copy, not a guarantee against provider outages, failures or Gmail deduplication. Monitor mail processing.

## 6. Enable sending

[Cloudflare Email Sending](https://developers.cloudflare.com/email-service/reference/faq/) is in beta and supports transactional mail only. Marketing is prohibited. Confirm your intended use before enabling it. [Workers Free](https://developers.cloudflare.com/email-service/platform/pricing/) can send only to verified destinations in your account. Other recipients require Workers Paid and available quota.

In Cloudflare Email Service:

1. Inventory existing senders and DMARC policy. [Domain onboarding](https://developers.cloudflare.com/email-service/configuration/domains/) adds `p=reject` when DMARC is absent, which can affect other senders.
2. Onboard each exact sending domain, including domains configured for members.
3. Verify MX and SPF at `cf-bounce`, DKIM at `cf-bounce._domainkey` and DMARC at `_dmarc` for each domain.
4. Disable **Email preview** on every sending domain. The installer checks this before enabling sending.
5. Check quotas and provider status.

In the wizard, acknowledge these requirements and type `ENABLE SENDING your-instance-name`. It checks the domains and privacy settings, backs up the private config, adds the [sender allowlist](https://developers.cloudflare.com/email-service/configuration/send-bindings/) and deploys. The binding includes **all configured owner and member addresses**, even if you connected only one receiving alias. The app limits each login to its own assignments.

Send one small permitted message to your independent inbox first. Check acceptance, delivery, spam placement, SPF, DKIM, DMARC, replies and bounces. An uncertain send is marked `send_unknown`; confirm its outcome before sending again.

To disable sending, set `vars.SENDING_ENABLED` to `"false"` in the external config and redeploy. Do not remove stored mail.

## Private user accounts

Each person needs an active Flaremail account and their exact login allowed by Cloudflare Access. Keep the initial policy owner-only until the [deployment checks](DEPLOYMENT.md#verify-the-deployment) pass. Use individual identities with MFA and independent email addresses outside the hosted domains. A member login must differ from the owner login and `FORWARD_TO`.

### Prepare the deployment

For a fresh install, enter the owner's addresses in the first mailbox field and unused addresses in **Private addresses for other users**. If you already reserved the desired addresses and deployed this version, proceed to **Add a person**.

For an existing installation, [back up the instance](DEPLOYMENT.md#back-up-d1-and-r2) before editing private settings. Preserve `OWNER_EMAIL`, `MAILBOX_ADDRESSES`, the issuer, audience and existing assignments. Add only new addresses to the member pool:

| Private file | Setting | Example value |
| --- | --- | --- |
| `wrangler.jsonc` | `vars.MEMBER_ADDRESSES` | `"design@example.com,jordan@example.com,maya@example.com"` |
| `installation.json` (wizard only) | `settings.memberAddresses` | `["design@example.com","jordan@example.com","maya@example.com"]` |

Use the same order and spelling in both files. With sending enabled, verify the domains and update `send_email[0].allowed_sender_addresses` to include the full owner and member lists. [Apply pending migrations and redeploy](DEPLOYMENT.md#upgrade-the-worker-and-database) before adding people. Never roll back a database with member data to a single-user Worker.

### Add a person

1. In the owner's sidebar, open **Manage users**. Enter the verified independent login, select 1–30 available addresses and choose **Add user**. Review the permanent assignment carefully. This step sends no invitation and makes no Cloudflare policy changes.
2. In Zero Trust, add the exact login to the existing hostname-wide Allow policy alongside the owner and approved members. Keep the issuer, audience, MFA requirements and path coverage unchanged.
3. Have the person sign in at the same HTTPS origin in a separate browser profile. Verify only their addresses appear in Compose. [Connect the new receiving aliases](#5-connect-receiving-addresses) individually. The Worker rejects mail to unassigned or suspended addresses.
4. Test separate inboxes, counts, search, drafts, attachments, events and Drive files with distinct sample data. Verify that `FORWARD_TO` receives only the owner's test mail.

[![Assigning maya@example.com to the independent login maya@example.net](screenshots/mail-11-users.png)](screenshots/mail-11-users.png)

**Suspend** blocks new requests, receipt and unclaimed outbound sends. Remove the login from Access and revoke its active sessions too. **Reactivate** restores the same identity and assignments. Mail retention still applies during suspension. Never recycle a login or reassign its addresses. Provider-accepted operations cannot be recalled.

Cloudflare administrators with access to storage can read the underlying data. Use separate Cloudflare accounts if users require different infrastructure administrators.

### Mail cleanup

The default five-minute Cron Trigger removes expired mail after 30 days in Spam or 90 days in Trash. Check [scheduling, delays and recovery](DEPLOYMENT.md#mail-cleanup) after deployment. Saved Drive copies and backups have independent lifetimes.

## Manual installation and maintenance

For a new installation without the wizard, configure [Access](#3-configure-access-before-deploying) first. Create a dedicated D1 database, a private R2 bucket with public URLs and custom domains disabled, and two queues (main and dead-letter). Copy [wrangler.example.jsonc](../wrangler.example.jsonc) outside the checkout. Replace the example values in that private copy:

| Field | Value |
| --- | --- |
| `name`, `account_id` | A fresh Worker name and the account that owns the zones and resources |
| `main`, `assets.directory`, `$schema`, `d1_databases[0].migrations_dir` | Absolute paths to `worker/index.ts`, `dist`, `node_modules/wrangler/config-schema.json` and `migrations` in this checkout |
| `d1_databases[0]`, `r2_buckets[0]` | Actual D1 name and ID and bucket name. Preserve the bindings `MAIL_DB` and `MAIL_BUCKET`. |
| `queues` | Point producer `MAIL_QUEUE` and consumer at the same main queue. Put the other queue in `dead_letter_queue`. |
| `vars.APP_ORIGIN`, `vars.OWNER_EMAIL` | HTTPS origin without a trailing slash and the independent owner login |
| `vars.ACCESS_TEAM_DOMAIN`, `vars.ACCESS_AUD` | Exact `https://your-team.cloudflareaccess.com` URL and the hostname application's audience tag |
| `vars.MAILBOX_ADDRESSES`, `vars.MEMBER_ADDRESSES` | Separate comma-delimited lists. Use an empty string for an unused member pool. |
| `vars.FORWARD_TO` | Empty string or the verified external owner destination |
| `vars.SENDING_ENABLED`, `vars.DAILY_SEND_LIMIT` | Start with `"false"`. The default daily limit is 100 per account, subject to provider quota. |

Keep `workers_dev` and `preview_urls` disabled, `assets.run_worker_first` enabled, the Cron Trigger configured and `routes: []`. Use the correct absolute config path in every Wrangler command.

```sh
npm ci
npx wrangler login
npm run check
npx wrangler deploy --dry-run --config /path/to/private/wrangler.jsonc
npx wrangler d1 migrations apply MAIL_DB --remote --config /path/to/private/wrangler.jsonc
npx wrangler deploy --config /path/to/private/wrangler.jsonc
```

Attach the unused custom hostname in the Workers dashboard without replacing existing records. [Verify the instance](#verify-the-new-instance). In Email Routing, create one exact-address rule with the Worker as its destination and test delivery. The setup wizard's route and sending buttons require an installer journal.

For optional outbound mail, complete [sender onboarding](#6-enable-sending). Set `vars.SENDING_ENABLED` to `"true"`, add a top-level binding like this one to the private config and redeploy:

```json
{
  "send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["me@example.com"] }]
}
```

Keep this allowlist synchronized with the union of `MAILBOX_ADDRESSES` and `MEMBER_ADDRESSES`. Each person can send only from their own assigned subset.

For future updates use the [manual upgrade commands](DEPLOYMENT.md#manual-wrangler-upgrades). Installer-managed instances use the [active private configuration](DEPLOYMENT.md#select-the-installation) and `npm run db:remote` followed by `npm run deploy`. The `configure:access` script edits the local active configuration only; changing the issuer can lock out pinned identities.

### Run the checks

```sh
npm ci
npm run check
npx playwright install --with-deps chromium firefox webkit
npm run test:browser:all
npm run scan:public
npm audit
```

See [local checks](../CONTRIBUTING.md#local-checks) to include the optional
LibreOffice runtime and reproduce the full GitHub Actions workflow.

Installer tests use mocked Cloudflare APIs/CLI commands and synthetic local accounts. They do not provision real resources or send mail. Complete live login, DNS, routing, forwarding, sending, attachment and backup/restore verification on every new account before relying on it.
