# Usage and safety

Flaremail is a beta with separate private accounts. The installation owner
can [add or suspend users](INSTALLER.md#private-user-accounts).

[Screenshots](screenshots/README.md) · [Mail](#everyday-use) · [Search](#search) · [Calendar](#flare-calendar) · [Calls](#flare-calls) · [Drive](#flare-drive) · [Office](#flare-office) · [Privacy](#privacy-and-message-safety)

## Everyday use

- Sign in through Cloudflare Access with your assigned login. Use separate
  browser profiles for simultaneous accounts. Save work before signing out
  or switching identities: open tabs lock when the account changes.
- Switch apps in the left rail or the bottom tabs on a phone. The menu
  opens actions for the current app. Escape dismisses the menu.
  **Compact view** in the inbox footer hides previews and saves the
  density preference in this browser. Ctrl/Cmd+K focuses mail search.
- Use **Domains** in the sidebar or **Filter mail domain** in the top bar to
  select a configured mail domain; **All domains** combines them. The address
  filter then lists addresses from that domain. Messages, folder counts and
  drafts follow the scope, and new messages default to a From address in it.
  This lists your assigned domains. It does not create addresses, routes or sending domains.
- Use **Color theme** in the top bar to choose **Light**, **Dark** or **System**.
  System follows your device appearance. Pick Cobalt, Iris, Berry, Ember or
  Ocean above the account in the sidebar. These settings synchronize across
  tabs and are saved locally without storing mail, addresses or authentication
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
- **Trash expires after 90 days. Spam expires after 30 days.** Time starts
  when a message enters the folder. Moving it out cancels that timer and
  moving it back starts a new one. Marking mail read or starred does not
  pause deletion. Open a message to see its deadline in your local time.
  Archive mail you want to keep. See the [Spam notice](screenshots/mail-12-spam.png)
  and [Trash notice](screenshots/mail-13-trash.png).
- Right-click a message, press **Shift+F10** on its Open button, or use its
  **More actions** button for read/unread, archive, Spam and Trash actions.
  If the message is already checked, the menu acts on the checked selection;
  right-clicking an unchecked message targets only that message.
- Check individual messages or **Select all messages on this page** for bulk
  read/unread, Archive, Spam or Trash actions (up to 50 messages). Selection is cleared
  when changing folders, filters or pages. It never means the entire mailbox.
  Use the Trash folder and **Restore message** before the deadline.
  Scheduled deletion removes the original, message body, attachments and
  search entry. Separately saved Drive copies, forwarded mail and independent
  backups have their own lifetimes.
  Open an archived or spam message to move it back to Inbox or Sent.
- **Reply all** uses visible To and Cc recipients, removes your configured
  aliases and duplicate addresses, and leaves out blind copies. Check the
  recipients before sending. **Forward** starts with empty recipient fields.
  Replies and forwards quote up to 40,000 characters of the plain-text body.
  HTML-only messages may have no text to quote. Attachments are left out.
- **Save to Drive** beside a received attachment stores a private copy. For a
  trusted document, choose **Open in Office** after the copy finishes. In
  Compose, use the drive icon to search Drive and attach a copy, or the
  paperclip to choose local files. Sending shares the bytes in the message;
  recipients get no access to Drive. Attach up to ten files totaling 10 MiB.
- **Save draft** keeps the recipients and text in D1. Drafts are listed
  newest first, 50 per page. Use **Next page** to find older drafts. Use **Discard draft**
  in the compose window and confirm to permanently remove an unwanted draft.
- Add sender or subject rules from **Spam rules**. A rule can move matching
  mail to Spam or reject it before storage. Source-IP rules only apply when a
  trusted runtime adapter supplies the IP; an email's `Received` header is not
  trusted. Rules apply across all your addresses.
- Cloudflare checks incoming mail before the Worker receives it and can
  [reject failures upstream](https://developers.cloudflare.com/email-service/reference/postmaster/#mail-authentication-requirement).
  Flaremail moves a message to Spam for an explicit SPF or DKIM `fail`
  unless DMARC passes or another result for that same method passes. An
  absent signature, missing SPF record, `softfail`, neutral result or
  temporary error alone does not trigger the filter. Personal rules still
  apply. Check Spam regularly: legitimate forwarding can break authentication,
  and unwanted mail can pass it.
- Keep sending disabled unless Cloudflare has approved the intended
  transactional use. Test sending to an independent mailbox before enabling
  more aliases.

## Search

Press **Ctrl/Cmd+K** and enter the beginnings of words from the sender's
name, sender address, subject or message text. For example, `stud post`
matches a message containing both “studio” and “posters”. Results cover
folders other than Spam and Trash, within the selected domain and address.
Combine **Unread** and **Attachments** to narrow them further.

Search uses D1 FTS5 and requires every term to match. It takes the first
200 characters of a query and up to 12 terms. Inbound indexing covers the
first 262,144 UTF-16 code units of plain text. Recipients, attachments and
drafts are excluded. Quoted phrases and operators such as `from:` or
`after:` have no special meaning.

## Flare Calendar

Open **Flare Calendar**. Select a date to see its schedule,
then choose **New event** or the plus next to the date. Use **Agenda** to
list that month's events. Use arrow keys in the month grid to move by day
or week. **Week** shows seven days in local time. Choose an hour to start
an event, or scroll sideways on a narrow screen to see more dates.
Select an event in the schedule or agenda to edit
it or confirm permanent deletion. If another tab has changed the event, copy
your changes before closing the editor and refreshing the calendar.

Timed events use the device's time zone. On another device they display in
that device's local time. **All day** keeps the same calendar dates everywhere
and includes the end date you choose. Events can span more than one day.

Use **Export week (.ics)** or **Export month (.ics)** in the sidebar for
events overlapping that period. Open a saved event to download it separately.
The file includes the full event, including notes, location and any call link.
Review it before sharing. The download reflects the last saved changes.

**Add to calendar** below an email copies the subject into an editable event
title. Choose the dates and times and save. The mail body, attachments and
recipient list are left out. No invitations or replies are sent.

Your private calendar covers your assigned addresses. Events are stored
in the same Cloudflare D1 database as the mailbox index and are included in
its backups. There is no external sync, recurrence, invitation processing or
reminder delivery.

## Flare Calls

**New meeting** generates a random room URL locally. Copy it, add it to a
personal event, or choose **Email link** to review a message before sending.
You can also add a call to a blank event location. Calls lists scheduled
meetings in the next 31 calendar days. Copy or email a link from the list.
The suggested email includes the event title, time and meeting URL; private
notes stay in Calendar. A plain location stays plain text.

**Join call** opens [Cloudflare Meet](https://github.com/cloudflare/meet)
(formerly Orange Meets) on `demo.orange.cloudflare.dev`. That public demo
uses Cloudflare Realtime SFU. It can ask for a display name and device
permissions. Anyone with the URL can join; Flaremail's Access policy does
not control admission, expiry or recording. Removing an event does not
revoke a link. Avoid sensitive conversations. No Realtime account secret
or camera permission is needed by the mailbox Worker.

## Flare Drive

Choose **Upload files** or drop files on the list. Drive accepts **up to
10 GiB per file**. Each upload gets its own ID, even when names match.
Cloudflare storage and operation charges can apply.

Keep the tab open while uploading. Files over 16 MiB upload in parts, with
progress and automatic retries for temporary failures. **Cancel** stops the
current upload and the remaining queue. Completed files stay in Drive. If
you close the tab or your sign-in expires, check Drive and restart unfinished
uploads.

Search by name, filter by type, star files or sort by name, size or last
change. The envelope attaches a copy to a new message for review (10 MiB
total attachment limit). Select a compatible file to open it in Office,
or use the download arrow for the original bytes. Documents over 16 MiB
and text files over 1 MiB download instead of opening in the browser editor.
Open only files you trust.

Trash keeps the contents until you restore the file or confirm **Delete
forever**. Deletion removes access immediately. Old versions and deleted
objects are queued for R2 cleanup in D1; if R2 is unavailable cleanup is
retried on the next upload, save or permanent deletion. Back up both D1
and the private `drive/` objects at a consistent point before maintenance.
Changing `OWNER_EMAIL` does not transfer file ownership.

## Flare Office

Choose **Document** (`.docx`), **Spreadsheet** (`.xlsx`), **Presentation**
(`.pptx`), **Text note** (`.txt`) or **Markdown** (`.md`). **Upload & open**
saves a trusted file to private Drive and opens it. Dropping several files
uploads them together. Editing runs in your browser, with the application
and editor scripts served by your Cloudflare Worker.

- **Save** or Ctrl/Cmd+S writes to Drive. New web files also save after about
  three seconds without typing. Turn on **Autosave** for existing files if
  desired. Wait for **Saved to Drive** before leaving. **Focus mode** hides
  navigation. On a phone, documents start at 100% and follow the cursor
  as you type. Tap the zoom percentage to fit the page on screen.
- OpenDocument (`.odt`, `.ods`, `.odp`), older Office (`.doc`, `.xls`, `.ppt`),
  `.rtf` and spreadsheet imports from `.csv` save as a separate modern Office
  file. The first save switches you to that copy. Check the result: complex
  layouts, formulas and other features can change. For native OpenDocument
  saves, use **Keep … in LibreOffice** before making edits, when available.
- UTF-8 `.txt`, `.md` and `.csv` files are limited to 1 MiB. Markdown starts
  in source mode. Save it first to switch to the visual editor. For CSV, use
  **Edit source** to update the original text. Save before switching modes.
- **Save a copy** creates a new file and switches editing to it. Use this
  after a version conflict. **Download** exports your changes locally even
  if your session expires. Save errors pause autosave. Download your work
  before reloading or signing back in. There is no offline recovery, version
  history or simultaneous editing.
- If a file fails to open, try **Download original**. Use an unlocked, complete
  copy with the right extension. Large documents can exceed browser limits;
  the web app rejects packages declaring more than 4,096 entries, 96 MiB
  expanded in total or 32 MiB in any single entry.

### Enabling the Office engine

The standard build includes the web editors. To add desktop LibreOffice
on a private installation, use Node 24+ and prepare the verified
[ZetaOffice](https://zetaoffice.net/) build before running setup or deploying:

```sh
npm run office:prepare -- --download
npm run check
npm run test:browser
```

The preparation script downloads the pinned LibreOffice-based runtime and
[ZetaJS](https://github.com/allotropia/zetajs), checks each digest and
packages the files in `.wrangler/flare-office-v1` outside version control.
To use a local copy, replace `--download` with the directory containing
`soffice.js`, `soffice.data`, `soffice.data.js.metadata`, `soffice.wasm`
and `zeta.js`. A changed upstream build fails verification. Check upstream
licensing, source availability and updates before redistribution. This is
an experimental, prebuilt engine. Never open untrusted documents with it.

Subsequent builds in this checkout include the runtime. Repeat preparation
in fresh checkouts. `npm run office:prepare -- --remove` excludes it from
future builds and leaves saved files in Drive. Deploy the new build to
apply the change. On an existing instance, apply pending D1 migrations
before deploying (see the [upgrade steps](DEPLOYMENT.md#upgrade-the-worker-and-database)).

The desktop engine runs locally in a cross-origin isolated tab. Expect
about 81 MiB of downloads per full editor launch and at least 1 GiB of
browser memory. Use a recent desktop Chromium browser with SharedArrayBuffer and
DecompressionStream. Firefox can report clipboard errors and WebKit can stall
during startup. Choose **Switch to web editor** while loading or **Use web
editor** after an error. The editor canvas scrolls on narrow screens. Finish
cell edits with Enter. Use the top **Save** button or Ctrl/Cmd+S for Drive;
the desktop File menu works in a temporary browser filesystem. Desktop
LibreOffice has no Drive autosave.
Neither the engine nor documents need a third-party CDN at runtime.

## Privacy and message safety

- HTML stays in a sandbox without scripts or same-origin access. Scripts,
  forms, active links, remote CSS and other active content remain blocked.
  The original `.eml` is unchanged and available for download.
- Inbound text and HTML previews are each capped at 2,097,152 UTF-16 code
  units. If parsing fails, use **Export .eml** to retrieve the stored original.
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

Flaremail supports individual accounts and exact addresses you control. It
has no public registration, shared inboxes, delegated access, file sharing,
collaborative editing, IMAP/POP service or offline mailbox. Calendar events
and meeting links require explicit user actions.

Cloudflare restricts sending to transactional mail. Exclude campaigns, bulk
mail, marketing and unsolicited messages. Delivery is never guaranteed.
Use MFA for the login and recovery accounts, protect API tokens and keep
real messages and private configuration out of the repository.

For important data, [back up both D1 and R2](DEPLOYMENT.md#back-up-d1-and-r2)
and practice restoring a separate instance. Automatic expiry applies even
to suspended accounts. Evaluate legal-hold and regulated retention needs
separately before routing those messages.
