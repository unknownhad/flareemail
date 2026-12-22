# TODO

Work towards a useful daily email client, with Gmail as a feature reference rather than a promise of full parity. Items below are not implemented unless checked. No dates are committed.

The default deployment should keep mail and application data in the owner's Cloudflare account. Google, Microsoft and other provider connections should be optional.

## Already available

- [x] Receive, store and read mail for multiple owned addresses and domains.
- [x] Compose and reply with To/Cc/Bcc and attachments.
- [x] Search sender fields, subjects and indexed plain text.
- [x] Filter by mailbox address; archive, star, mark unread, move to spam or trash.
- [x] Move explicit SPF/DKIM failures to Spam with exceptions for passing checks and aligned mail.
- [x] Expire mail after 90 days in Trash or 30 days in Spam, with retryable R2 cleanup.
- [x] Save text drafts and download original messages.
- [x] Protect the mailbox with Access and independent owner/JWT checks.
- [x] Install through a localhost OAuth/API-token wizard.
- [x] Right-click/keyboard/mobile message actions and page-scoped bulk read, unread, spam and trash.
- [x] Flaremail display branding and persistent light, dark and system themes.
- [x] New installer-created Access applications and owner policies use 24-hour sessions; document existing-app changes.
- [x] Multi-domain navigation with scoped messages, counts, drafts and compose defaults.
- [x] Full-width reading, bounded CID/data image previews and per-message external-image consent.
- [x] Scoped unread and total Inbox counts, high-contrast unread rows, and combinable unread/attachment filters.
- [x] Reply all, plain-text forwarding with manual reattachment, bulk archive and confirmed draft discard.
- [x] Cloudflare-hosted personal calendar with month, selected-day and agenda views, event editing and creation from email.
- [x] Shared app switcher, mobile tabs, compact inbox and keyboard date navigation.
- [x] Cloudflare Meet demo links, scheduling and joining from Calls and Calendar.
- [x] Private Drive with reversible Trash, confirmed removal and versioned saves.
- [x] Browser editing for documents, spreadsheets, slides, Markdown and text, with optional self-hosted Writer, Calc and Impress.
- [x] Autosave, save as copy, version conflict recovery and local download.
- [x] Drive filters, sorting, attachment saving and a Drive file picker in Compose.
- [x] Private multipart Drive uploads up to 10 GiB, progress, cancellation, part retries and byte-range downloads.
- [x] Five selectable accents across the light and dark themes.

## Before relying on it for important mail

- [ ] Run a documented clean-account install on Windows, Linux and macOS, with both OAuth and API tokens.
- [ ] Confirm Cloudflare's permitted use, sending availability, limits and pricing for the intended workload. General personal correspondence remains a provider-policy dependency.
- [ ] Before any wider release, independently review account isolation and the [usage and safety guide](docs/USAGE.md).
- [ ] Automate D1 and R2 backups, with a tested restore into a separate instance and a way to check completeness.
- [ ] Add an owner-only operations page for parsing, queue/dead-letter, forwarding and sending failures. Show metadata by default, not message contents.
- [ ] Recover messages that reached R2 but were not indexed, without duplicating mail or resending outbound messages with an unknown outcome.
- [ ] Add authenticated delivery/bounce events where the provider supports them; distinguish queued, accepted, delivered, bounced and unknown.
- [ ] Add storage/queue usage alerts, quota warnings and configurable retention. Require confirmation for any future manual permanent-delete action.
- [ ] Test deployment upgrades, failed migrations, routing rollback and recovery from interrupted setup.

## Search

Current behavior: D1 FTS5, literal word-prefix matches joined with AND, newest first. The index contains sender name/address, subject and message text; inbound body indexing stops at 262,144 UTF-16 code units. The UI searches all folders except spam/trash and keeps the selected mailbox filter. It does not search recipients, drafts or attachments, or parse Gmail syntax.

- [ ] Add `from:`, `to:`, `cc:`, `bcc:` and `subject:` operators, including the necessary recipient indexes.
- [ ] Add `after:`, `before:`, `older_than:`, `newer_than:`, `is:unread`, `is:starred`, `has:attachment`, `filename:` and size filters.
- [ ] Support quoted phrases, OR, exclusions and parentheses with a bounded parser and parameterized queries. Do not expose raw SQL/FTS expressions.
- [ ] Add a search form for dates, senders, recipients, attachments, folders and mailbox addresses, plus explicit spam/trash inclusion.
- [ ] Highlight matching text without rendering untrusted HTML; offer relevance and date ordering.
- [ ] Add saved searches, drafts search and an index rebuild/backfill command.
- [ ] Evaluate attachment-text indexing and OCR separately. Keep extraction bounded and isolated, and document costs before adding Workers AI or an external service.
- [ ] Replace offset pagination where needed and benchmark large mailboxes. Cover Unicode, punctuation, long queries, mixed operators and changing results during refresh.

Done when the UI and API produce the same results for documented queries, invalid syntax is reported clearly, and old messages remain searchable after index migrations.

## Mail organization and reading

- [ ] Group conversations using Message-ID, In-Reply-To and References, with missing/malformed-header fallbacks. Do not merge unrelated mail just because subjects match.
- [ ] Support optional selection of original attachments when forwarding and quoted text for HTML-only mail.
- [ ] Add undo for reversible moves, broader keyboard navigation and a shortcut help screen. Page-scoped multi-select and bulk actions are available.
- [ ] Add user-defined labels with multiple labels per message, nested labels and unread counts.
- [ ] Add rules for applying labels, archiving, forwarding, starring and moving to spam. Preview matches before applying a rule to existing mail.
- [ ] Add snooze and follow-up reminders, separate from permanent message folders.
- [ ] Add sender blocking, authentication-header details and phishing warnings without silently discarding mail.
- [ ] Support List-Unsubscribe/List-Unsubscribe-Post with confirmation and URL validation. Never automatically visit links supplied by a message.
- [ ] Expand attachment viewing beyond bounded raster previews without weakening the HTML sandbox or making remote-image consent permanent.

## Composing and sending

- [ ] Autosave drafts, preserve attachments, show save status and detect conflicting edits from another tab.
- [ ] Add a basic rich-text editor with a plain-text alternative, signatures, templates and per-address defaults.
- [ ] Add contacts autocomplete and recipient validation without sending address-book data to third parties.
- [ ] Add scheduled sending with time zones, cancellation and queue recovery. Preserve the existing duplicate-send and unknown-outcome protections.
- [ ] Add undo-send as a short delay *before* submission to Cloudflare. It cannot recall mail already accepted by the provider.
- [ ] Show per-message sending errors and quota state, with clear recovery steps and no automatic resend after an uncertain result.

## Calendar and invitations

### Calendar hosted on Cloudflare

Personal events are stored in D1. The calendar works without an external provider.

- [ ] Show `.ics` invitations as event details: organizer, attendees, location, start/end time, time zone and recurrence. Parse calendar data as untrusted input.
- [x] Add a weekly time grid with event creation by hour.
- [ ] Add multiple named calendars.
- [ ] Handle recurring series and exceptions, organizer updates and cancellations. Keep stable event UIDs.
- [ ] Add Accept/Tentative/Decline with explicit confirmation before sending an RSVP or invitation.
- [ ] Add reminders through scheduled Workers/Queues, subject to the same permitted-use, quota and duplicate-send controls as email.
- [x] Export a saved event, week or month to iCalendar.
- [ ] Import iCalendar files with a preview and duplicate handling.
- [ ] Decide whether CalDAV is worth maintaining. External calendar clients need a separate revocable authentication design; do not bypass Access with a shared permanent token.

Test recurrence exceptions, organizer updates, duplicate invitations, time zones and cancellations before sending real meeting responses. Do not auto-accept invitations or fetch arbitrary subscription/meeting URLs.

### Optional Google Calendar and other provider sync

These connectors would use external APIs. The core mailbox and local calendar must work without them.

- [ ] Add Google Calendar OAuth with minimum required scopes, an explicit calendar selection and a read-only mode first.
- [ ] Keep refresh credentials encrypted in private account storage, using a key managed separately from source. Add disconnect/revoke and token-expiration handling.
- [ ] Add incremental sync with stable provider IDs, sync tokens/ETags, deletion tombstones and rate-limit backoff.
- [ ] Add two-way sync only after conflict resolution, recurring-event mapping and loop prevention are tested. Do not overwrite local edits or delete events silently.
- [ ] Consider Microsoft Graph and remote CalDAV connectors after the Google path is tested; keep each provider optional.

Done when expired credentials do not affect email, reconnecting does not duplicate events, and create/edit/delete/RSVP changes converge across time zones without overwriting newer changes.

## Video calls

- [ ] Evaluate deploying Cloudflare Meet with a private Realtime SFU application. Confirm pricing, access controls, retention and permitted use before enabling private rooms.
- [ ] Add owner-only room creation, expiring join tokens, participant controls and a clear separation between room metadata and media transport.
- [ ] Keep calls behind a provider adapter so a future provider can replace the Cloudflare implementation without changing the calendar or mail UI.
- [x] Add meeting links to calendar events on request. No provider credentials are embedded in room links.
- [x] Copy or email links to upcoming calls.
- [ ] Test expired tokens, revoked rooms, reconnects, concurrent joins, recording access and provider outages.

## Platform extensions

- [x] Keep active services in `shared/services.ts` with shared navigation and feature modules.
- [ ] Add Drive folders, resuming interrupted uploads after closing the tab, quota management and recovery for orphaned objects.
- [ ] Isolate the Office engine on a separate origin before supporting shared or untrusted documents. Test format fidelity across upstream upgrades.
- [ ] Add a local-first implementation before enabling optional Google Calendar, Drive, Tasks or Contacts synchronization.
- [ ] Store provider consent and refresh credentials only in private secret/config storage with minimum scopes, disconnect/revoke and expiry handling.
- [ ] Add per-service backup, retention, export and deletion behavior before storing user data.

## Contacts and tasks

- [ ] Store an address book in D1 with names, multiple addresses, groups, notes, deduplication and compose autocomplete.
- [ ] Import/export vCard and CSV through an owner-controlled workflow.
- [ ] Evaluate CardDAV and optional Google People/Microsoft contacts sync. Provider access needs separate consent, revocation and conflict handling.
- [ ] Create a task or reminder from a message, with due dates, completion state and a link back to the original mail.
- [ ] Add calendar visibility for tasks without turning every task into an invitation.

## Import, mobile and larger mailboxes

- [ ] Build a resumable `.eml`/MBOX importer, with a dry run, progress, deduplication and preserved dates/flags. Imported outgoing mail must never be sent.
- [ ] Document a Google Takeout migration path before considering an optional Gmail API importer.
- [ ] Add owner-controlled mailbox export and verify attachment completeness and checksums.
- [ ] Improve screen-reader support, focus behavior, contrast, mobile reading/compose and touch targets.
- [ ] Add opt-in browser notifications, with no mail content on the lock screen by default.
- [ ] Consider an installable PWA. Offline mail storage must be opt-in with clear local-data removal; the current no-mail-cache default should remain.
- [ ] Load-test D1 queries, FTS, object storage and queues with realistic message sizes and failure cases. Use results to set documented limits.

## Separate design work

- [x] [Private workspaces](docs/ARCHITECTURE.md#private-workspaces) with stable identities, ownership migration and multi-user isolation tests.
- [ ] Rehearse migration, delivery and recovery with separate live test identities before opening production to members.
- [ ] Investigate IMAP/POP/SMTP compatibility separately. A conventional inbound TCP mail service does not fit the current Workers HTTP/email-handler deployment and must not be presented as an all-Cloudflare feature without a supported design.
- [ ] Choose a license, publish contribution/release guidance, and arrange an independent security review.

Suggested order: backups and recovery, search and bulk actions, threads, draft attachments and contacts, invitation handling, then optional sync.
