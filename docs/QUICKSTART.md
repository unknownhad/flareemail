# Install Flaremail on Cloudflare

This guide takes a **new installation** from a local wizard to its first incoming message. [Already deployed? Follow the upgrade guide.](DEPLOYMENT.md) For manual Wrangler installation, see the [installation reference](INSTALLER.md#manual-installation-and-maintenance).

The examples use `inbox.example.com` for the app, `owner@example.net` for login and `test@example.com` for the first receiving address. Replace these with values you control. The screenshots use a simulated account.

## Before you start

- Use Node.js 24 or newer and npm on a trusted computer. You can stop the local installer after setup.
- Choose an unused subdomain on Cloudflare DNS. Your account needs Workers, D1, a private R2 bucket, Queues and a Zero Trust organization with a login provider or One-time PIN.
- Use an independent owner login protected by MFA, outside every mail domain you host. Keep a working way to receive sign-in codes while changing mail providers.
- Review [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Email Service limits](https://developers.cloudflare.com/email-service/platform/limits/) and [pricing](https://developers.cloudflare.com/email-service/platform/pricing/). The supplied Worker configuration requests 30 seconds of CPU time. Free-plan CPU limits are much lower. Verify your plan supports the deployment and expected mail volume.

> **Changing MX records affects every address on the domain.** Record existing MX, SPF, DKIM, DMARC, forwarding and catch-all settings first. If the domain already receives important mail elsewhere, plan how every address will continue receiving mail before changing MX. Flaremail does not import mail history.

## 1. Start setup and connect Cloudflare

From a terminal, clone the repository or use **Code → Download ZIP** on the branch you want to install. Use the instructions from that same revision. If the source is already on your machine, start at `npm ci` in the project directory.

```sh
git clone https://github.com/unknownhad/flareemail.git
cd flareemail
npm ci
npm run setup
```

The standard editors ship with the app. If you need [desktop LibreOffice](USAGE.md#enabling-the-office-engine), run `npm run office:prepare -- --download` after `npm ci` and before starting setup.

Open the **entire** `http://127.0.0.1:…/#key=…` address printed in the terminal. Keep the terminal open and the launch key private. Reopen the original URL after a reload. Never expose the setup port to the network.

Choose **Sign in with Cloudflare OAuth** and approve the request, or expand **Or use a scoped API token** and paste a [limited token](INSTALLER.md#api-token). Click **Load Cloudflare accounts**, then choose the account that owns your zones.

[![Local setup with OAuth, saved login and a blank API token field](screenshots/setup-01-connect.png)](screenshots/setup-01-connect.png)

## 2. Configure the mailbox and Access

| Installer field | Example | What it controls |
| --- | --- | --- |
| Fresh instance name | `emailflare-demo` | Names the Worker and dedicated storage and queues. Use a new name. |
| Unused inbox hostname | `inbox.example.com` | The HTTPS address everyone visits. |
| Independent owner login email | `owner@example.net` | The first person allowed to sign in. |
| Exact mailbox addresses you own | `me@example.com`, `test@example.com` | Addresses reserved for the owner. Enter one per line or separate with commas. |
| Private addresses for other users | `maya@example.com` | Optional pool of unused addresses. Leave blank for a personal mailbox. |
| Optional verified safety-copy email | `owner@example.net` | A separate destination already verified in Email Routing. Only owner mail can be forwarded here. |

For OAuth, open **Zero Trust → Access controls → Applications**. Create a **Self-hosted** application for the entire inbox hostname with one **Allow** policy. Include only the exact owner login under **Emails**. Keep every path protected. Do not select Everyone, a whole domain or Bypass.

Copy the Access **team URL** and application **AUD tag** into the wizard. A [token with Access permissions](INSTALLER.md#3-configure-access-before-deploying) can create the owner-only application for you. Set up the Zero Trust organization and login provider first.

[![Mailbox settings with separate owner and member address fields and a hostname-wide Access policy](screenshots/setup-02-settings.png)](screenshots/setup-02-settings.png)

## 3. Review and deploy

Select **Preview installation**. Verify the account, hostname, resources and address lists. When the preview matches your choices, acknowledge costs and the Access configuration, enter the exact phrase shown (here, `INSTALL emailflare-demo`) and choose **Provision & deploy**.

[![Resource preview including member addresses, mail expiry and the install confirmation phrase](screenshots/setup-03-review.png)](screenshots/setup-03-review.png)

The wizard creates D1, private R2 and both queues, applies migrations, builds the app, deploys the Worker and attaches the hostname. **Mail routing and sending remain unchanged.** Save the instance name and [private state directory](DEPLOYMENT.md#select-the-installation) from the terminal or result.

If setup stops, keep the journal. Reconnect and choose **Resume a saved installation** with the original settings. [Resolve any conflicts](INSTALLER.md#failure-and-resume) before retrying.

## 4. Verify access and receive one message

1. Open the new HTTPS hostname. Sign in with the owner login. Check the owner addresses and **Manage users**. In a separate browser profile, verify an unlisted login cannot open the workspace.
2. From the same checkout, run the anonymous check below with your actual hostname, without a trailing slash. A blocked anonymous request alone cannot confirm that an authorized login works.

   ```sh
   npm run verify:private -- https://inbox.example.com
   ```

3. Check that the bucket has no public URL or custom domain. Confirm the Worker has the [five-minute cleanup schedule](DEPLOYMENT.md#mail-cleanup).
4. After reviewing the domain's mail setup, enable Email Routing and verify its DNS records. Keep one SPF record per hostname. In **Connect receiving addresses**, enter the installed instance and check the login verification box.
5. Enter only `test@example.com` or your equivalent. Choose **Preview selected receiving routes**. Check the precise action, type the displayed confirmation (`CONNECT emailflare-demo` in this example) and choose **Connect only these aliases**.
6. Send a message with a small attachment from another provider. Confirm the subject appears in search, the body opens, the attachment downloads, and any owner forwarding copy arrives. Check Spam if the message is missing. [Receiving rollback](INSTALLER.md#receiving-rollback) describes how to restore the selected routes.

[![Test alias, receiving preview and separate controls for enabling outbound mail](screenshots/setup-04-verify.png)](screenshots/setup-04-verify.png)

## 5. Add addresses and choose whether to send

- **Owner aliases:** repeat the preview and delivery test for each address. For multiple domains, review the DNS and routing of each zone separately.
- **Other people:** [assign each member's private addresses](INSTALLER.md#private-user-accounts), allow their independent login in Access and test their session before connecting their addresses. An unassigned or suspended address rejects incoming mail.
- **Receive only:** leave sending disabled.
- **Optional sending:** Cloudflare supports [transactional messages only](https://developers.cloudflare.com/email-service/reference/faq/). Check the use case, plan and quota. [Onboard every sending domain](INSTALLER.md#6-enable-sending) and turn off Email preview. Enabling sending adds **all configured addresses** to the Worker sender binding. Each account can use only its own assignments.

Choose **Stop installer and clear in-memory tokens**. Your workspace stays on Cloudflare.

## After setup

Review [mail safety and retention](USAGE.md#everyday-use). Messages expire after **30 days in Spam** or **90 days in Trash**. Move important mail to Archive before the deadline. [Back up D1 and R2 together](DEPLOYMENT.md#back-up-d1-and-r2) and test recovery before relying on the service.
