# Code layout

Mail and Flare Calendar share authentication and navigation. They have separate
UI and API modules. Flare Calls, Flare Drive and Tasks are planned; their
catalog entries are disabled.

## Boundaries

```text
shared/services.ts       provider-neutral service catalog
shared/calendar.ts       calendar event format and shared limits
src/platform/            client shell, service navigation and shared UX
src/MailPage.tsx          mailbox state, selection and refresh
src/calendar/             calendar views, date conversion and shared event editor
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
OS changes and cross-tab synchronization. Only `flaremail.theme` is stored in
the browser; storage errors must not block mailbox access.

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
6. Turn on the entry only when the feature is complete. Planned entries are
   visible as non-interactive placeholders and do not create credentials,
   routes or external connections.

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

The reader opens the same editor with the message subject as a suggested title.
Calendar text is displayed as plain text. There is no calendar provider, mail
queue job or automatic invitation handling.

Video calls should be an adapter boundary, not a promise that the DNS
orange-cloud proxy itself provides conferencing. A future implementation can
use a supported Cloudflare media/WebRTC product (for example Calls or Stream
where enabled), while keeping room, participant and recording metadata in
feature-owned storage. The UI should not depend directly on a vendor SDK.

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
