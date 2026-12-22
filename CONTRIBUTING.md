# Contributing

Flaremail hosts separate private workspaces on Cloudflare. Please discuss
architecture, provider or authorization changes before opening a PR.

No license has been selected yet. Public-source publication and open-source
licensing are different decisions; do not assume a license or submit
third-party code without clear permission and attribution.

## Pull requests and approval

- Work in a fork or feature branch and open a pull request against `main`.
- Every file is owned by `@unknownhad` in `.github/CODEOWNERS`.
- Passing tests is necessary, but not permission to merge. The owner's approval
  must apply to the latest changes; new commits dismiss earlier approvals.
- Do not request write access or bypasses for bots. Dependency updates are
  ordinary pull requests and are not auto-merged.
- The owner cannot approve their own pull request in GitHub. The release
  policy permits only that owner's account to bypass the *review* rule through
  a pull request; it does not bypass required CI, force-push or deletion rules.

These are enforced only after the corresponding GitHub rulesets are active.
Local hooks and CODEOWNERS alone cannot prevent a push. See the
[maintainer guide](docs/RELEASING.md) for the verification procedure.

## Local checks

Use Node.js 24+ and a clean `npm ci`. To reproduce the full CI suite:

```sh
npm run scan:public
npm run scan:public -- --staged
npm run scan:history
npm run check
npm audit
npx playwright install --with-deps chromium firefox webkit
npm run office:prepare -- --download
npm run build
npm run test:browser:all
```

`npm run test:browser` runs Chromium alone (Microsoft Edge on Windows).
For one other browser, use e.g. `npm run test:browser:all -- --project=webkit`.
Playwright starts its own Vite server on `127.0.0.1:5174` with the local
Worker proxy disabled. The integration tests use disposable Miniflare D1 and
R2 storage, synthetic messages and mock delivery. Do not connect live mail.

The required `verify` status combines the source, Chromium, Firefox and
WebKit jobs. Each browser tests the standard editor and recovery when the
optional desktop engine is unavailable. Chromium also runs the three
LibreOffice save/reopen tests with the verified runtime. Without the
[preparation step](docs/USAGE.md#enabling-the-office-engine), these three
tests are absent. Preparation also enables the runtime for later builds in
that checkout; `npm run office:prepare -- --remove` removes it.
CI has read-only permissions and no deployment step or Cloudflare credentials.

## Documentation screenshots

Use Node.js 24+ and `npm ci`. On Windows the scripts use Microsoft Edge. On
Linux or macOS install Chromium with `npx playwright install chromium` first.
The [optional Office runtime](docs/USAGE.md#enabling-the-office-engine) adds
the desktop LibreOffice entry shown in the Office launcher.

```sh
npm run screenshots
npm run scan:public
```

For one set, run `npm run screenshots:mailbox` or `npm run screenshots:setup`.
The workspace capture starts a loopback Vite server with the development
proxy disabled. It uses a fixed clock, fictional accounts and in-memory API
responses. The installer uses a fresh temporary directory and a simulated
Cloudflare account. Both scripts block external browser requests. They need
no Cloudflare credentials, live mail or deployed Worker.

Review every PNG in the [gallery](docs/screenshots/README.md) at full size.
The scanner checks PNG structure, size, checksums and metadata. It cannot
identify personal information in the pixels.

## Privacy and security

Never commit configuration, tokens, real mail, attachments, account IDs,
private logs, installation journals or production screenshots. Use reserved
example domains. Review staged content and history, not only working files.
Use GitHub's private/noreply commit email if you do not want a personal email
published in history.

Keep Access authentication, account isolation, owner-only administration,
origin checks, HTML isolation and bounded MIME parsing intact. Add regression
tests for changes. Report vulnerabilities
privately as described in [SECURITY.md](SECURITY.md), not in public issues.
