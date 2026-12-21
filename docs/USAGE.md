# Usage and safety

Flaremail is a single-user beta for domains you own.

## Everyday use

- Sign in through the exact owner identity allowed by Cloudflare Access.
- Use **Domains** in the sidebar or **Filter mail domain** in the top bar to
  select a configured mail domain; **All domains** combines them. The address
  filter then lists addresses from that domain. Messages, folder counts and
  drafts follow the scope, and new messages default to a From address in it.
  This lists mailbox domains configured in `MAILBOX_ADDRESSES`, not every
  Cloudflare DNS zone. It does not create addresses, routes or sending domains.
- Use **Color theme** in the top bar to choose **Light**, **Dark** or **System**.
  System follows your device appearance. The preference synchronizes across
  tabs and is saved locally without storing mail, addresses or authentication
  tokens. If browser storage is blocked, the control still works for that tab.
- The sidebar badge shows the unread Inbox count, including zero. The Inbox
  heading shows unread and total messages for the chosen domain and address,
  across all pages. A dash means the count is loading or unavailable.
- Unread messages have a colored edge, a dot and bold text. Opening a message
  marks it read. Use **Mark as unread** to reverse that. **Unread** and
  **Attachments** can be combined in folders or search results. The counts
  still cover the whole scoped Inbox. Opening mail in **Unread** removes the
  row from that list and leaves the message open for reading.
- Double-click a message or use **Expand message** for a full-width reading
  panel. **Return to split view** or Escape restores the split view. Formatted
  HTML is shown when available; **Plain text** switches to the text version.
- Use archive, star, spam and trash for organization. Trash is retained until a
  retention or permanent-delete workflow is implemented.
- Right-click a message, press **Shift+F10** on its Open button, or use its
  **More actions** button for read/unread, archive, Spam and Trash actions.
  If the message is already checked, the menu acts on the checked selection;
  right-clicking an unchecked message targets only that message.
- Check individual messages or **Select all messages on this page** for bulk
  read/unread, Archive, Spam or Trash actions (up to 50 messages). Selection is cleared
  when changing folders, filters or pages. It never means the entire mailbox.
  **Move to trash** is reversible and does not delete original mail or
  attachments; use the Trash folder and **Restore message** to recover it.
  Open an archived or spam message to move it back to Inbox or Sent.
- **Reply all** uses visible To and Cc recipients, removes your configured
  aliases and duplicate addresses, and leaves out blind copies. Check the
  recipients before sending. **Forward** starts with empty recipient fields.
  Replies and forwards quote up to 40,000 characters of the plain-text body.
  HTML-only messages may have no text to quote. Download and attach any files
  you want to forward yourself.
- **Save draft** keeps the recipients and text in D1. Use **Discard draft**
  in the compose window and confirm to permanently remove an unwanted draft.
- Add sender or subject rules from **Spam rules**. A rule can move matching
  mail to Spam or reject it before storage. Source-IP rules only apply when a
  trusted runtime adapter supplies the IP; an email's `Received` header is not
  trusted. Rules apply across configured domains, not only the selected view.
- Keep sending disabled unless Cloudflare has approved the intended
  transactional use. Test sending to an independent mailbox before enabling
  more aliases.

## Flare Calendar

Open **Flare Calendar** from the sidebar. Select a date to see its schedule,
then choose **New event** or the plus next to the date. Use **Agenda** to
list that month's events. Select an event in the schedule or agenda to edit
it or confirm permanent deletion. If another tab has changed the event, copy
your changes before closing the editor and refreshing the calendar.

Timed events use the device's time zone. On another device they display in
that device's local time. **All day** keeps the same calendar dates everywhere
and includes the end date you choose. Events can span more than one day.

**Add to calendar** below an email copies the subject into an editable event
title. Choose the dates and times and save. The mail body, attachments and
recipient list are left out. No invitations or replies are sent.

This is a single owner-only calendar for all your addresses. Events are stored
in the same Cloudflare D1 database as the mailbox index and are included in
its backups. There is no external sync, recurrence, invitation processing or
reminder delivery.

## Privacy and message safety

- HTML stays in a sandbox without scripts or same-origin access. Scripts,
  forms, active links, remote CSS and other active content remain blocked.
  The original `.eml` is unchanged and available for download.
- Supported attached CID images and raster data images appear automatically.
  Previews support PNG/JPEG/GIF/WebP, with a 2 MiB and 16-megapixel limit per
  image, an 8 MiB CID budget, and at most 24 images per message preview.
  SVG, oversized or unsupported files remain available as downloads.
- External images do **not** load automatically. **Load external images**
  permits validated HTTPS images for the current message view only, not future
  messages or a permanently trusted sender. Closing/reopening resets consent.
  **Block external images** removes them again.
- Loading external images contacts third-party servers directly: it may expose
  your IP, browser-managed cookies and the fact that you opened the email.
  Referrers are suppressed; the iframe uses credentialless isolation where
  supported, but this is not a universal guarantee of cookie removal. Known
  tracking-like images remain blocked, not all tracking can be detected.
  Load images only from senders you trust.
- Review downloads before opening them; Flaremail does not malware-scan attachments.
- Valid `https:` and `mailto:` unsubscribe choices are displayed for manual
  review. Do not assume a link is trustworthy, and do not use an unsubscribe
  link for a message that looks like phishing.
- This is not end-to-end encryption. Cloudflare, the account owner and
  authorized administrators may be able to access stored mail.

## Limits

- Multi-user, family, shared-inbox or hosted customer mail until per-user
  authorization and isolation are implemented and independently tested.
- Bulk, marketing, newsletter, automated campaign or unsolicited sending.
  Cloudflare Email Sending is documented as transactional-only and provider
  limits still apply.
- Emergency, regulated, legal-hold or business-critical retention without
  tested D1 **and** R2 backups, restore procedures and a suitable retention
  policy.
- End-to-end encrypted communication, malware scanning, phishing detection or
  guaranteed delivery. These are not provided by the current application.
- Automatic unsubscribe, automatic link opening, invitation acceptance or
  fetching arbitrary meeting/calendar URLs.
- Capturing aliases or domains you do not own, bypassing Cloudflare Access, or
  storing API tokens, mailbox contents or personal data in the repository.

Before relying on the mailbox, enable MFA for the owner and recovery account,
review Cloudflare's current terms, quotas and pricing, connect one test alias,
verify login and delivery, and practice restoring a separate instance.
