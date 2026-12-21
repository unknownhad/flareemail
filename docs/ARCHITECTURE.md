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

Authentication and origin checks apply to every route. Shared authentication
does not grant a feature access to another feature's storage. Multi-user
hosting would need per-account authorization throughout the app.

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
persisted only if the owner saves an event or message. There is no media
proxy, meeting-account integration, recording store or invitation sender.
For private meetings use a separate Meet deployment with Realtime SFU
credentials and its own admission policy. Do not give guests mailbox access.

## Drive and Office

Drive saves a new object at `drive/<file UUID>/<revision>` and publishes
the pointer with a conditional D1 write. Every file lookup and mutation
checks the verified owner; `version` covers metadata and contents. Old
objects are retired by triggers into `drive_cleanup` in the same transaction.
The Worker retries bounded R2 deletes on writes. If a Worker stops between
the R2 upload and D1 commit, an unreferenced object can remain. Reconcile
against a consistent D1 snapshot before removing any such bytes. A D1-only
rollback cannot restore a deleted object.

Files up to 16 MiB use a single PUT. For larger files (up to 10 GiB), the
browser sends two 8 MiB slices at a time through the authenticated Worker
using [R2 multipart uploads](https://developers.cloudflare.com/r2/api/workers/workers-multipart-usage/).
Each request derives the same revision key from the authenticated owner,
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

## Multi-user assessment

**For a small team today, provision separate instances.** Give each person a
distinct Worker, hostname, Access application/audience and exact owner policy,
D1 database, private R2 bucket, Queue and dead-letter queue. Assign each
receiving alias to one instance, verify its allowed senders and set forwarding
per person. This keeps private accounts separate with the existing installer.
It adds deployment and backup work per person. Account administrators retain
infrastructure access. Meetings can use shared links; files, mailboxes and
events stay separate.

**One shared deployment needs a migration first.** The current application
maps a verified email to the sole configured owner. Mail, drafts, search,
counts, rules and calendar events have no tenant boundary. Changing the Access
policy and accepting a second address would expose the first owner's data.
Drive has owner-scoped queries, but its email key also needs a stable identity
before email changes or reassignment. Keep owner-only checks in place.

1. Map verified Access issuer and subject to an immutable user ID with active
   membership and explicit permissions for each mailbox, sending alias and
   calendar. Bind each incoming recipient to one tenant server-side.
2. Back up D1 and R2 together. Assign existing rows and objects to the
   original owner, including FTS joins, counters, drafts, attachments, spam
   rules, events, Drive revisions, rate limits and idempotency records.
   Rebuild indexes and triggers with tenant keys. Reconcile row counts and
   object ownership before inviting anyone.
3. Pass the authenticated principal to every API query and mutation. Bind
   R2 reads to authorized metadata; scope cleanup and delivery jobs, recheck
   permissions before sending and revoke access on membership removal.
4. Test with two real test identities in staging. Verify isolation of list,
   search, count, detail, bulk changes, attachment and file downloads, stale
   writes, calendar joins, sender permissions, retries and restore. Exercise
   explicit sharing and revocation separately. Keep public meeting admission
   independent from workspace permissions.

## Mail privacy and spam

`mail_counts` stores per-address folder totals and unread counts. Migration
0003 backfills them and installs triggers for inserts, moves, read-state changes
and deletes. The polling API sums those rows within the domain/address scope.
The message filters apply before pagination and do not affect the folder totals.

Spam rules are stored separately from messages and are evaluated at receipt
for new mail. Exact sender and subject rules can move mail to Spam or reject it
before archiving. Source-IP rules are accepted only when a trusted runtime
adapter supplies the IP; spoofable `Received` headers are never used for
enforcement.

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
