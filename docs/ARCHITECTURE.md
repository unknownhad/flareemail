# Code layout

Mail, Calendar, Calls, Drive and Office share the authenticated application
frame in `src/platform/Workspace.tsx`. Only the inbox polls every ten seconds.
Tasks remains outside the active navigation.

## Boundaries

```text
shared/services.ts       provider-neutral service catalog
shared/calendar.ts       calendar event format and shared limits
shared/drive.ts          file metadata, editable formats and limits
src/platform/            client shell, service navigation and shared UX
src/MailPage.tsx          mailbox state, selection and refresh
src/calendar/             calendar views, date conversion and shared event editor
src/calls/                Cloudflare Meet URL handling, scheduling and join UI
src/drive/                file browser, uploads, downloads and Office launcher
src/office/               text, web and optional LibreOffice editors, export and save
public/office-thread.js   UNO bridge for the optional editor
src/components/           reusable UI components
src/MessageBody.tsx       mail-specific untrusted-content rendering
worker/api.ts             authenticated API entry point and feature dispatch
worker/accounts.ts        Access identity binding and envelope recipient lookup
worker/api/               one handler module per API area
worker/inbound.ts         mail receipt and indexing
worker/outbound.ts        mail archive and provider submission
worker/spam.ts            spam rule validation and matching
worker/content.ts         bounded message-link and remote-content analysis
migrations/               append-only, feature-owned schema changes
```

Keep mail parsing in the mail modules. New features need their own components,
Worker handlers and migrations rather than more conditions in `App.tsx`.

## Appearance and naming

The repository is `flareemail` and the display name is Flaremail. Internal
package and resource names and `EMAILFLARE_*` configuration remain unchanged
for compatibility.
`src/theme.tsx` owns the light/dark/system preference, startup initialization,
OS changes and cross-tab synchronization. Browser preferences are
`flaremail.theme`, `flaremail.accent` and `flaremail.compact`. Storage errors must not block access.

`src/themes.css` contains palette tokens and theme overrides. New UI surfaces
should use these tokens instead of adding unrelated dark-mode logic.
`MessageBody.tsx` applies the selected palette inside the sandboxed HTML
document without allowing scripts or access to app state. `src/email-content.ts`
owns sanitization and per-view image consent. Supported CID images use the
authenticated `worker/api/inline-images.ts` endpoint and `shared/images.ts`
header/size validation; external HTTPS images remain opt-in browser requests,
not a server-side fetch proxy.

## Adding a service

1. Add a service definition to `shared/services.ts`.
2. Add a client feature module under `src/` and a route namespace such as
   `/calendar`, `/calls` or `/tasks`.
3. Add Worker handlers under `worker/api/` and keep domain logic in a
   feature-specific module.
4. Give the feature its own D1 tables, R2 object prefix and Queue job kinds.
   Do not reuse `messages`, `attachments` or mail objects for unrelated data.
5. Add migrations, authorization tests, malformed-input tests, browser tests
   and provider-mocked integration tests before enabling the catalog entry.
6. Keep planned entries out of the app switcher until their workflows work.

All private routes require authentication and origin checks. Keep each
service's storage queries scoped to the verified account.

## Provider adapters

Keep provider-specific code in adapters. Planned integrations can use paths such as:

```text
worker/integrations/google/calendar.ts
worker/integrations/google/drive.ts
worker/integrations/cloudflare/calls.ts
```

Adapters should:

- request the minimum scope or capability;
- keep refresh tokens and API credentials in private secret storage, never in
  the repository, D1 message rows or browser local storage;
- use stable provider IDs, ETags/sync tokens and idempotency keys;
- isolate rate limits, retries and provider outages from mail;
- support disconnect/revoke and expired-credential states;
- never silently overwrite local data or delete a remote object.

The local-first path is the default. A Google Calendar or Drive adapter is
optional and must not be required for the local Calendar or mail service to
work.

## Calendar and video calls

`/calendar` loads the same Worker-served app as mail. The calendar uses
`/api/calendar/events` behind the same Access and origin checks. D1's
`calendar_events` table stores UTC timestamps for timed events and date-only
strings for all-day events, with exclusive ends. The client supplies the
visible date range and both local midnights as UTC instants, so daylight-saving
changes can fall inside the range. Queries return overlapping events in pages
of 200 across at most six weeks. Stable IDs and conditional version checks
protect retries and prevent stale edits and deletes.
Week view uses the same range, grouping events by their local start hour.
The browser exports saved events to iCalendar, preserving exclusive dates
and UTC instants and folding UTF-8 content lines at 75 octets.

The reader opens the same editor with the message subject as a suggested title.
Calendar text is displayed as plain text. There is no calendar provider, mail
queue job or automatic invitation handling.

`src/calls/meet.ts` accepts a room code or an exact HTTPS room URL on the
[Cloudflare Meet demo](https://github.com/cloudflare/meet). An explicit
join opens it with no opener or referrer. A URL is generated locally and is
persisted only if the user saves an event or message. There is no media
proxy, meeting-account integration, recording store or invitation sender.
For private meetings use a separate Meet deployment with Realtime SFU
credentials and its own admission policy. Do not give guests mailbox access.

## Drive and Office

Drive saves a new object at `drive/<file UUID>/<revision>` and publishes
the pointer with a conditional D1 write. Every file lookup and mutation
checks the file owner's account ID; `version` covers metadata and contents. Old
objects are retired by triggers into `drive_cleanup` in the same transaction.
The Worker retries bounded R2 deletes on writes. If a Worker stops between
the R2 upload and D1 commit, an unreferenced object can remain. Reconcile
against a consistent D1 snapshot before removing any such bytes. A D1-only
rollback cannot restore a deleted object.

Files up to 16 MiB use a single PUT. For larger files (up to 10 GiB), the
browser sends two 8 MiB slices at a time through the authenticated Worker
using [R2 multipart uploads](https://developers.cloudflare.com/r2/api/workers/workers-multipart-usage/).
Each request derives the same revision key from the authenticated account ID,
file ID, server nonce, file name, expected version and size. R2 binds the
upload ID to this key. The Worker checks part sizes and order, completes
the upload and verifies the object size before publishing it in D1.
Cancellation requests an abort; R2 expires abandoned parts after seven days
by default. Downloads stream from R2 and support single byte ranges.

Mail copies attachments through the authenticated download and Drive upload
routes. Compose and Drive both fetch a version-specific copy before attaching
it to a message. No public object URL is created.

`/office/edit` loads one document per page. The standard build lazy-loads
[`@p10node/office-engine`](https://github.com/p10node/office-engine) and
a same-origin module worker for documents, workbooks and presentations.
`fflate` generates blank Office packages and checks the declared ZIP sizes
before parsing. These limits help manage memory usage. The
editor accepts a local File and waits for progressive DOCX parsing to finish
before enabling save. Each save flushes the editor, checks the output format
and writes against the last Drive version. Converted documents get a fresh
ID. Text mode uses a UTF-8 textarea. No document bytes go to an external
conversion service. Both editors should receive trusted inputs only.

The optional
[ZetaOffice](https://github.com/allotropia/zetajs/tree/main/examples/web-office)
build uses a 1 GiB shared memory allocation. Workers have a
[128 MB isolate limit and 25 MiB per static file](https://developers.cloudflare.com/workers/platform/limits/).
The preparation script verifies five source files, substitutes static
JavaScript bindings for Emscripten's dynamic function generators and splits
the gzipped WASM and data across six assets. Vite includes only the named
assets in prepared builds. The browser reconstructs them in memory on demand.
No Office binary is linked into the Worker or stored in the public repository.

Only `/office/edit?desktop=1` and its `soffice.js` worker receive COOP/COEP and CSP
`wasm-unsafe-eval`. JavaScript `unsafe-eval` stays disabled. The UNO bridge
uses fixed in-memory paths, disallows macros and suppresses external document
updates when opening a file. Cross-origin isolation enables threads; the
editor is still on the same origin as the private app. Treat this
experimental engine as trusted application code, keep it current and open
only trusted documents. Before processing arbitrary shared files, move the
engine to a dedicated origin with no mailbox credentials.

## Private workspaces

One Worker serves individually provisioned accounts. `workspace_users` binds
an exact login to the verified Access issuer and subject at first sign-in.
Every request checks active membership. The owner has the fixed ID `owner`;
members get random UUIDs. The owner can manage membership and see assignments.
The content APIs enforce the same user scope for everyone, including the owner.
Tabs pin the workspace ID and revision and lock when the account changes.
After the initial `GET /api/session`, AJAX requests must send the returned
`workspace` in `X-Flare-Workspace`. This also stops old tabs from submitting
single-user edits after an upgrade. The verified Access identity determines
which account can read or write data.

`mailboxes` reserves each normalized address for exactly one ID. Both the
deployment allowlist and that reservation must agree. Receipt uses the SMTP
envelope recipient, applies that user's rules, and forwards only owner mail.
Queue consumers resolve immutable message IDs through D1. Delivery checks
the stored sender, current allowlist, reservation, membership and revision
when claiming a send. Suspensions change the revision. Original owner
send keys and rate buckets survive migration; members get separate namespaces.

Migration 0006 preserves original message rowids, FTS entries, message and
attachment IDs, R2 keys and queue references. It assigns existing mail,
counts, drafts, rules and calendar events to the owner. The verified owner's
first login adopts only matching Drive rows. Search filters matching rowids
by user before pagination. Draft and event identifiers are local to each
user. Drive checks ownership and version before serving or changing files;
multipart keys bind upload details to that same ID. Office uses Drive, and
Calls uses the current calendar. Meet links remain public to their holders.

See [provisioning, testing and recovery](INSTALLER.md#private-user-accounts).
Cloudflare resources, quotas and infrastructure administration are shared.

## Mail privacy and spam

`mail_counts` stores per-user, per-address folder totals and unread counts. Migration
0003 backfills them and installs triggers for inserts, moves, read-state changes
and deletes. The polling API sums those rows within the domain/address scope.
The message filters apply before pagination and do not affect the folder totals.

Spam rules are stored separately from messages and are evaluated at receipt
for new mail. Exact sender and subject rules can move mail to Spam or reject it
before archiving. Source-IP rules are accepted only when a trusted runtime
adapter supplies the IP; spoofable `Received` headers are never used for
enforcement.

For Cloudflare as the receiving MX, `worker/mail-authentication.ts` reads the
[first physical Authentication-Results field](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results)
from the bounded raw header block. Only `mx.cloudflare.net` is accepted.
The `Headers` interface would combine repeated fields. Unsupported syntax
leaves the result unknown. A hard SPF or DKIM failure moves the message
to Spam unless that method also passed or DMARC passed. The automatic
filter never rejects mail. Explicit user rules take priority.

Migration 0007 starts the retention timer on entry to Spam or Trash and
clears it on exit. A scheduled Worker deletes due rows in bounded batches.
Foreign-key cascades and triggers remove attachments and FTS entries, update
counts and stage immutable message prefixes in `mail_cleanup`. Cleanup retries
R2 failures independently. Each new receipt uses a fresh random message ID;
its delivery digest deduplicates byte-identical copies for the same envelope
recipient. Retries with changed transit headers can create another copy.
The new ID keeps a later delivery
safe from delayed deletion of an earlier copy. After outbound expiry,
`retired_sends` retains only a one-way digest of the scoped send identifier
to prevent accidental resubmission. No message content is retained there.

Message HTML is rendered through the existing DOMPurify plus sandbox path.
Remote resource attributes, CSS URLs and tracker-like resources are removed or
blocked initially. Only validated image sources are restored: bounded CID/data
rasters by default, and external HTTPS images after per-view owner consent.
No arbitrary image URL is fetched by the Worker. Validated `List-Unsubscribe` header/body targets are extracted and
shown to the owner, but Flaremail never visits or submits them automatically.

This is privacy hardening, not a guarantee that every sender's tracking
technique can be detected. The original `.eml` remains available for
investigation.

## Testing contract

Every future service should have:

- pure tests for validation, normalization and provider-neutral domain logic;
- Worker tests for authentication, authorization, limits, retries and
  idempotency;
- malformed/untrusted-content tests;
- browser tests for the owner workflow and failure states;
- a provider mock that proves credentials and message contents do not leak into
  logs or public artifacts.

Keep planned catalog entries disabled until these tests pass.
