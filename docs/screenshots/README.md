# Documentation screenshots

## Mailbox

`mail-01-inbox.png` through `mail-10-editor.png` show the local Flaremail UI
with fictional messages, events, files and reserved example addresses. They
cover the light inbox, dark reader, compose, monthly and weekly calendar,
calls, Drive, Office, the web document editor and the mobile app bar.
To show the extra desktop LibreOffice option in the Office launcher,
[prepare the engine](../USAGE.md#enabling-the-office-engine) first.

Recreate them with:

```sh
npm ci
# On Linux/macOS, install the test browser first:
npx playwright install chromium
npm run screenshots:mailbox
```

The capture script starts a loopback-only Vite server and mocks the mailbox API.
It blocks external browser requests, rejects sending/draft writes and stops
unmocked API calls before the development proxy. It does not load private
deployment configuration, connect to Cloudflare or read real messages.

## Setup

These images were captured from Flaremail's real local installer using a read-only, synthetic Cloudflare fixture. Addresses, identifiers and resource names are examples. They are not screenshots of a deployed Cloudflare account, and do not establish that a live installation passed.

Recreate them with:

```sh
npm ci
# On Linux/macOS, install the test browser first:
npx playwright install chromium
npm run screenshots:setup
```

Windows uses the installed Edge browser, as the browser tests do. The capture script blocks non-local browser requests, Cloudflare control-plane writes and CLI calls. It does not load your real Cloudflare credentials.

Review image contents before committing. The publication scanner checks PNG structure/checksums and rejects metadata chunks, but it cannot tell whether a screenshot visibly contains personal data. Do not replace these examples with real account or mailbox screenshots.
